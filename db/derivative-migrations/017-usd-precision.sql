SET LOCAL search_path=ta,pg_catalog;

-- Existing revisions and absent policy arguments retain the original quantum.
ALTER TABLE linear_spec ADD COLUMN usd_policy text NOT NULL DEFAULT 'usd-cent.1'
 CHECK (usd_policy IN ('usd-cent.1','usd-18.1'));
ALTER TABLE linear_spec DROP CONSTRAINT linear_spec_check1,
 DROP CONSTRAINT linear_spec_fee_per_lot_check,
 -- Legacy API enrollment reuses synthetic revisions without a policy field.
 ADD CONSTRAINT linear_legacy_policy CHECK (usd_policy='usd-cent.1' OR revision !~ '^synthetic[.][a-z0-9]+[.]1$'),
 ADD CONSTRAINT linear_tick_quantum CHECK (mod(tick*lot*multiplier,
  CASE usd_policy WHEN 'usd-18.1' THEN 1e-18 ELSE 0.01 END)=0),
 ADD CONSTRAINT linear_fee_quantum CHECK (fee_per_lot>=0 AND
  (usd_policy='usd-18.1' OR mod(fee_per_lot,0.01)=0));

-- The accounting policy is stable across a wallet's lifetime, including roll.
CREATE FUNCTION linear_policy_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,ta,pg_temp AS $$
BEGIN
 IF (SELECT usd_policy FROM linear_spec WHERE revision=NEW.revision)
 IS DISTINCT FROM (SELECT usd_policy FROM linear_spec WHERE revision=OLD.revision)
 THEN RAISE EXCEPTION 'incompatible futures accounting policy'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER linear_policy_guard BEFORE UPDATE OF revision ON linear_wallet
 FOR EACH ROW EXECUTE FUNCTION linear_policy_guard();

-- Only the dedicated scoped writer can post fractional USD on an opted-in
-- wallet. The amount domain already rejects scales >18. Keep currency intact.
CREATE OR REPLACE FUNCTION check_quantum() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,ta,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT FROM currency WHERE ccy=NEW.ccy AND mod(NEW.delta,quantum)=0)
 THEN RETURN NEW; END IF;
 IF NEW.ccy='USD' AND current_user=current_database()||'_linear_writer' THEN
  IF EXISTS(SELECT FROM linear_wallet w JOIN linear_spec s USING(revision)
     WHERE w.tenant_id=NEW.tenant_id AND w.account_id=NEW.account_id AND s.usd_policy='usd-18.1')
  THEN RETURN NEW; END IF;
 END IF;
 RAISE EXCEPTION 'posting quantum mismatch';
END $$;

CREATE FUNCTION linear_usd(s linear_spec,p jsonb) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,ta,pg_temp AS $$
BEGIN
 IF s.usd_policy='usd-cent.1' THEN RETURN linear_cents(p); END IF;
 IF jsonb_typeof(p) IS DISTINCT FROM 'string' OR (p#>>'{}') !~ '^(0|[1-9][0-9]{0,17})(\.[0-9]{1,18})?$'
 THEN RAISE EXCEPTION 'invalid USD amount'; END IF;
 RETURN (p#>>'{}')::amount;
END $$;

-- Inputs are nonnegative dollar numerators. Round up once per lot; avoid
-- numeric division with implicit display scale at rational leverage boundaries.
CREATE FUNCTION linear_requirement(s linear_spec,n numeric,d numeric) RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,ta,pg_temp AS $$
 SELECT trim_scale((div(n*q,d)+(mod(n*q,d)>0)::integer)*unit)
 FROM (SELECT CASE s.usd_policy WHEN 'usd-18.1' THEN 1e18 ELSE 100 END q,
              CASE s.usd_policy WHEN 'usd-18.1' THEN 1e-18 ELSE 0.01 END unit) scale_
$$;

-- One symmetric half-even rounding per net position and confirmed fixing.
CREATE FUNCTION linear_funding(s linear_spec,x numeric) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE magnitude numeric:=abs(x)*1e18; whole numeric:=floor(magnitude);
BEGIN
 IF s.usd_policy='usd-cent.1' THEN RETURN b08b_money(x); END IF;
 IF magnitude-whole>0.5 OR (magnitude-whole=0.5 AND mod(whole,2)=1) THEN whole:=whole+1; END IF;
 RETURN trim_scale(sign(x)*whole*1e-18);
END $$;

DO $$
DECLARE writer text:=current_database()||'_linear_writer';
BEGIN
 REVOKE ALL ON FUNCTION linear_policy_guard(),linear_usd(linear_spec,jsonb),
   linear_requirement(linear_spec,numeric,numeric),linear_funding(linear_spec,numeric) FROM PUBLIC;
 EXECUTE format('GRANT EXECUTE ON FUNCTION linear_usd(linear_spec,jsonb),
   linear_requirement(linear_spec,numeric,numeric),linear_funding(linear_spec,numeric) TO %I',writer);
END $$;

-- Static replacements retain owners, grants, scope checks, receipt replay
-- and transaction boundaries from 012/013. Only policy arithmetic changes.
CREATE OR REPLACE FUNCTION linear_read_v1(now_cut bigint) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=linear_lock(); w linear_wallet; s linear_spec; balance jsonb; active jsonb;
 n integer; pnl numeric; cash numeric; gross numeric; fresh boolean; long_lots integer; short_lots integer; ownership jsonb;
BEGIN
 SELECT * INTO STRICT w FROM linear_wallet WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 SELECT * INTO STRICT s FROM linear_spec WHERE revision=w.revision;
 IF now_cut IS NULL OR now_cut<w.cut OR now_cut>9007199254740991 THEN RAISE EXCEPTION 'invalid projection cut'; END IF;
 SELECT coalesce(jsonb_object_agg(book,trim_scale(v)::text),'{}') INTO balance FROM
 (SELECT book,sum(delta) v FROM posting WHERE tenant_id=a.tenant_id AND account_id=a.account_id GROUP BY book) q;
 SELECT coalesce(sum(remaining*side),0),coalesce(sum(remaining) FILTER (WHERE side=1),0),
  coalesce(sum(remaining) FILTER (WHERE side=-1),0)
 INTO n,long_lots,short_lots FROM linear_lot WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND remaining>0;
 fresh:=coalesce(now_cut-w.mark_cut<=5000 AND now_cut<s.expiry,false);
 IF fresh OR n=0 THEN
  SELECT coalesce(sum(remaining*side*(w.mark-basis)*s.lot*s.multiplier),0) INTO pnl
  FROM linear_lot WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND remaining>0;
 END IF;
 cash:=coalesce((balance->>'available')::numeric,0)+coalesce((balance->>'reserved')::numeric,0)+coalesce((balance->>'collateral')::numeric,0);
 gross:=greatest(abs(s.low),abs(s.high))*s.lot*s.multiplier*(long_lots+short_lots);
 SELECT jsonb_build_object('orderId',order_id,'state',state,'filled',filled,'lots',lots,'epoch',epoch::text,'reduceOnly',reducing)
 INTO active FROM linear_order WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND state IN ('reserved','submitting','unknown');
 SELECT coalesce(jsonb_object_agg(owner_id,lots),'{}') INTO ownership FROM
 (SELECT attribution owner_id,sum(remaining*side) lots FROM linear_lot
  WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND remaining>0 GROUP BY attribution) positions;
 RETURN jsonb_build_object('origin','synthetic' ,'mode',a.mode,'revision',w.revision,'cut',w.cut,
  'valuation',CASE WHEN fresh THEN 'fresh' WHEN w.mark IS NULL THEN 'missing' ELSE 'stale' END,
  'expiry',s.expiry,'attributedLots',ownership,'signedLots',n,'longLots',long_lots,'shortLots',short_lots,'balance',balance,
  'grossStressExposureUSD',trim_scale(gross)::text,
  'maintenanceUSD',trim_scale(linear_requirement(s,greatest(abs(s.low),abs(s.high))*s.lot*s.multiplier*s.maintenance_bps,10000)*(long_lots+short_lots))::text,
  'realizedUSD',trim_scale(-coalesce((balance->>'realized')::numeric,0))::text,
  'unrealizedUSD',trim_scale(pnl)::text,'equityUSD',trim_scale(cash+pnl)::text,'activeOrder',active);
END $$;

CREATE OR REPLACE FUNCTION linear_apply_v1(op text, id uuid, at_cut bigint, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=linear_lock(); w linear_wallet; s linear_spec; o linear_order; r linear_receipt; l linear_lot;
 oid uuid; owner_id uuid; sd smallint; reducing_ boolean; qty integer; leverage_ integer; expires_ bigint; guard_ numeric;
 px numeric; cash numeric; n integer; same_owner integer; seq bigint; used integer; remaining_ integer; lot_margin numeric;
 units numeric; stress numeric; need numeric; mm numeric; worst numeric; all_cash numeric; required numeric; event_id uuid;
 fee numeric; realized numeric:=0; released numeric:=0; provisional numeric; epoch_ bigint; effective_ bigint; state_ text; result jsonb;
BEGIN
 IF id IS NULL OR at_cut IS NULL OR at_cut NOT BETWEEN 1 AND 9007199254740991
 OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>524288 THEN RAISE EXCEPTION 'invalid futures command'; END IF;
 SELECT * INTO r FROM linear_receipt WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND receipt_id=id;
 IF FOUND THEN
  IF r.operation IS DISTINCT FROM op OR r.request IS DISTINCT FROM jsonb_build_array(at_cut,p)
  THEN RAISE EXCEPTION 'futures idempotency conflict' USING ERRCODE='23505'; END IF;
  RETURN r.response;
 END IF;
 SELECT * INTO STRICT w FROM linear_wallet WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 SELECT * INTO STRICT s FROM linear_spec WHERE revision=w.revision;
 IF at_cut<w.cut THEN RAISE EXCEPTION 'rewound futures clock'; END IF;
 units:=s.lot*s.multiplier;
 SELECT coalesce(sum(delta) FILTER(WHERE book='available'),0),
  coalesce(sum(delta) FILTER(WHERE book IN ('available','reserved','collateral')),0)
 INTO cash,all_cash FROM posting WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND ccy=s.currency;
 IF op IN ('prepare','unknown','fill','terminal','cancel') THEN
  oid:=(p->>'orderId')::uuid;
  SELECT * INTO STRICT o FROM linear_order WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
  epoch_:=(p->>'epoch')::bigint;
  IF epoch_ IS DISTINCT FROM o.epoch THEN RAISE EXCEPTION 'stale futures fence'; END IF;
 END IF;
 CASE op
 WHEN 'deposit' THEN
  px:=linear_usd(s,p->'amount');
  IF px<=0 OR EXISTS(SELECT FROM linear_receipt WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND operation='deposit')
  THEN RAISE EXCEPTION 'synthetic deposit already provisioned or invalid'; END IF;
  PERFORM linear_post(id::text,'deposit',ARRAY['available','external'],ARRAY[px,-px]);
 WHEN 'mark' THEN
  px:=linear_price(s,p->'price');
  IF at_cut>=s.expiry OR (w.mark_cut IS NOT NULL AND at_cut<=w.mark_cut) THEN RAISE EXCEPTION 'stale mark cut'; END IF;
  UPDATE linear_wallet SET mark=px,mark_cut=at_cut,cut=at_cut WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 WHEN 'reserve' THEN
  qty:=(p->>'lots')::integer; leverage_:=(p->>'leverage')::integer; expires_:=(p->>'expires')::bigint;
  owner_id:=(p->>'attribution')::uuid;
  sd:=CASE p->>'side' WHEN 'long' THEN 1 WHEN 'short' THEN -1 END;
  reducing_:=(p->>'reduceOnly')::boolean;
  guard_:=linear_price(s,p->'limit');
  IF qty IS NULL OR qty NOT BETWEEN 1 AND s.max_lots OR leverage_ IS NULL OR leverage_ NOT BETWEEN 1 AND s.max_leverage
  OR expires_ IS NULL OR expires_<=at_cut OR expires_>=s.expiry OR expires_-at_cut>5000
  OR owner_id IS NULL OR sd IS NULL OR reducing_ IS NULL OR w.mark IS NULL OR at_cut-w.mark_cut>5000
  THEN RAISE EXCEPTION 'futures admission precondition'; END IF;
  IF EXISTS(SELECT FROM linear_order WHERE tenant_id=a.tenant_id AND account_id=a.account_id
    AND state IN ('reserved','submitting','unknown')) THEN RAISE EXCEPTION 'unresolved futures order'; END IF;
  SELECT coalesce(sum(remaining*side),0),coalesce(sum(remaining) FILTER(WHERE attribution=owner_id AND side=-sd),0)
  INTO n,same_owner FROM linear_lot WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND remaining>0;
  IF reducing_ THEN
   IF qty>same_owner OR sd*n>=0 OR a.state NOT IN ('ready','paused','draining','blocked')
   THEN RAISE EXCEPTION 'unattributed or ineligible reduction'; END IF;
   need:=0; fee:=0;
  ELSE
   IF sd*n<0 OR abs(n)+qty>s.max_lots OR a.state<>'ready' THEN RAISE EXCEPTION 'flat or capacity gate'; END IF;
   stress:=units*greatest(abs(s.low),abs(s.high));
   need:=greatest(linear_requirement(s,stress*s.initial_bps,10000),linear_requirement(s,stress,leverage_));
   fee:=s.fee_per_lot;
   mm:=linear_requirement(s,stress*s.maintenance_bps,10000)*(abs(n)+qty);
   worst:=CASE WHEN sd=1 THEN s.low ELSE s.high END;
   SELECT coalesce(sum(remaining*side*(worst-basis)*units),0) INTO provisional
   FROM linear_lot WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND remaining>0;
   required:=(need+fee)*qty;
   IF cash<required OR all_cash+provisional+qty*sd*(worst-guard_)*units-fee*qty-s.fee_per_lot*(abs(n)+qty)<=mm
   THEN RAISE EXCEPTION 'insufficient futures margin'; END IF;
   PERFORM linear_post(id::text,'reserve',ARRAY['available','reserved'],ARRAY[-required,required]);
  END IF;
  INSERT INTO linear_order(tenant_id,account_id,order_id,attribution,side,reducing,lots,margin,reserved_fee,guard_price,accepted_mark,leverage,expires)
  VALUES(a.tenant_id,a.account_id,id,owner_id,sd,reducing_,qty,trim_scale(need),fee,guard_,w.mark,leverage_,expires_);
  result:=jsonb_build_object('orderId',id,'epoch','0','state','reserved');
 WHEN 'prepare' THEN
  IF o.state<>'reserved' OR at_cut>=o.expires OR at_cut-w.mark_cut>5000 OR w.mark IS DISTINCT FROM o.accepted_mark
  OR (NOT o.reducing AND a.state<>'ready') OR (o.reducing AND a.state NOT IN ('ready','paused','draining','blocked'))
  THEN RAISE EXCEPTION 'futures dispatch precondition'; END IF;
  UPDATE linear_order SET state='submitting',prepare_cut=at_cut,epoch=epoch+1
  WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
  result:=jsonb_build_object('orderId',oid,'epoch',(o.epoch+1)::text,'state','submitting');
 WHEN 'unknown' THEN
  IF o.state NOT IN ('submitting','unknown') THEN RAISE EXCEPTION 'futures order not submitted'; END IF;
  UPDATE linear_order SET state='unknown',epoch=epoch+1 WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
  result:=jsonb_build_object('orderId',oid,'epoch',(o.epoch+1)::text,'state','unknown');
 WHEN 'fill' THEN
  qty:=(p->>'lots')::integer; px:=linear_price(s,p->'price'); fee:=linear_usd(s,p->'fee');
  effective_:=(p->>'effectiveCut')::bigint;
  IF o.state NOT IN ('submitting','unknown') OR qty IS NULL OR qty NOT BETWEEN 1 AND o.lots-o.filled
  OR effective_ IS NULL OR effective_>at_cut
  OR effective_<=greatest(o.prepare_cut,w.settlement_cut,w.fill_cut) OR effective_>=o.expires
  OR o.side*(px-o.guard_price)>0 OR fee>s.fee_per_lot*qty
  THEN RAISE EXCEPTION 'ineligible synthetic fill observation'; END IF;
  INSERT INTO linear_fill VALUES(a.tenant_id,a.account_id,id,oid,qty,px,fee,effective_);
  IF o.reducing THEN
   remaining_:=qty;
   FOR l IN SELECT * FROM linear_lot WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND remaining>0
    AND attribution=o.attribution AND side=-o.side ORDER BY ordinal
   LOOP
    used:=least(remaining_,l.remaining);
    realized:=realized+used*l.side*(px-l.basis)*units;
    released:=released+used*l.margin;
    INSERT INTO linear_match VALUES(a.tenant_id,a.account_id,id,l.fill_id,used,
     trim_scale(used*l.side*(px-l.basis)*units),trim_scale(used*l.margin));
    UPDATE linear_lot SET remaining=remaining-used WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND fill_id=l.fill_id;
    remaining_:=remaining_-used;
    EXIT WHEN remaining_=0;
   END LOOP;
   IF remaining_<>0 THEN RAISE EXCEPTION 'exit inventory unavailable'; END IF;
   PERFORM linear_post(id::text,'trade',ARRAY['available','collateral','realized','fees'],
    ARRAY[realized+released-fee,-released,-realized,fee]);
  ELSE
   INSERT INTO linear_lot VALUES(a.tenant_id,a.account_id,id,a.next_event,o.attribution,o.side,qty,px,o.margin);
   lot_margin:=qty*o.margin; required:=qty*o.reserved_fee;
   PERFORM linear_post(id::text,'trade',ARRAY['available','reserved','collateral','fees'],
    ARRAY[required-fee,-lot_margin-required,lot_margin,fee]);
  END IF;
  UPDATE linear_wallet SET fill_cut=effective_,cut=at_cut WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
  UPDATE linear_order SET filled=filled+qty WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
 WHEN 'terminal','cancel' THEN
  IF op='cancel' THEN
   IF o.state<>'reserved' THEN RAISE EXCEPTION 'cancellation requires terminal proof'; END IF;
   state_:='canceled';
  ELSE
   state_:=p->>'state';
   IF o.state NOT IN ('submitting','unknown') OR state_ IS NULL OR state_ NOT IN ('complete','canceled','rejected')
   OR (state_='complete')<>(o.filled=o.lots) OR (state_='rejected' AND o.filled<>0)
   OR p->'quiesced' IS DISTINCT FROM 'true'::jsonb OR (p->>'filled')::integer IS DISTINCT FROM o.filled
   OR jsonb_typeof(p->'fills') IS DISTINCT FROM 'array'
   OR (SELECT coalesce(jsonb_agg(fill_id::text ORDER BY fill_id::text),'[]') FROM linear_fill
       WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid)
       IS DISTINCT FROM (SELECT coalesce(jsonb_agg(value ORDER BY value#>>'{}'),'[]') FROM jsonb_array_elements(p->'fills'))
   THEN RAISE EXCEPTION 'terminal proof incomplete'; END IF;
  END IF;
  required:=(o.lots-o.filled)*(o.margin+o.reserved_fee);
  PERFORM linear_post(id::text,'release',ARRAY['available','reserved'],ARRAY[required,-required]);
  UPDATE linear_order SET state=state_ WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
 WHEN 'settle','expire' THEN
  px:=linear_price(s,p->'price');
  IF (op='settle' AND (at_cut<=w.settlement_cut OR at_cut>=s.expiry))
  OR (op='expire' AND (at_cut<s.expiry OR (p->>'effectiveCut')::bigint IS DISTINCT FROM s.expiry OR p->'confirmed' IS DISTINCT FROM 'true'::jsonb))
  OR EXISTS(SELECT FROM linear_order WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND state IN ('reserved','submitting','unknown'))
  OR EXISTS(SELECT FROM linear_fill WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND cut>=at_cut)
  THEN RAISE EXCEPTION 'settlement cut unresolved'; END IF;
  SELECT sum(remaining*side*(px-basis)*units) INTO realized FROM linear_lot
  WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND remaining>0;
  IF realized IS NULL THEN RAISE EXCEPTION 'flat settlement'; END IF;
  IF op='expire' THEN
   FOR l IN SELECT * FROM linear_lot WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND remaining>0 ORDER BY ordinal LOOP
    released:=released+l.remaining*l.margin;
    INSERT INTO linear_match VALUES(a.tenant_id,a.account_id,id,l.fill_id,l.remaining,
     trim_scale(l.remaining*l.side*(px-l.basis)*units),trim_scale(l.remaining*l.margin));
   END LOOP;
   PERFORM linear_post(id::text,'settlement',ARRAY['available','collateral','realized'],
    ARRAY[realized+released,-released,-realized]);
   UPDATE linear_lot SET remaining=0 WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND remaining>0;
  ELSE
   PERFORM linear_post(id::text,'settlement',ARRAY['available','realized'],ARRAY[realized,-realized]);
  UPDATE linear_lot SET basis=px WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND remaining>0;
  END IF;
  UPDATE linear_wallet SET settlement_cut=at_cut,cut=at_cut WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
  result:=jsonb_build_object('variationUSD',trim_scale(realized)::text);
 ELSE RAISE EXCEPTION 'unsupported futures operation';
 END CASE;
 UPDATE linear_wallet SET cut=at_cut WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 UPDATE account SET version=version+1,next_event=next_event+1
 WHERE tenant_id=a.tenant_id AND account_id=a.account_id RETURNING next_event-1 INTO seq;
 event_id:=gen_random_uuid();
 INSERT INTO outbox VALUES(a.tenant_id,a.account_id,seq,event_id,'linear.'||op,1,transaction_timestamp(),
  jsonb_build_object('receiptId',id,'cut',at_cut,'orderId',coalesce(oid,CASE WHEN op='reserve' THEN id END),'origin','synthetic'));
 INSERT INTO audit VALUES(a.tenant_id,a.account_id,gen_random_uuid(),member_key()::text,'linear.'||op,event_id,transaction_timestamp(),'synthetic futures');
 result:=coalesce(result,jsonb_build_object('recorded',true));
 INSERT INTO linear_receipt VALUES(a.tenant_id,a.account_id,id,op,jsonb_build_array(at_cut,p),result);
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION perpetual_margin(at_cut bigint) RETURNS jsonb LANGUAGE plpgsql
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE w linear_wallet; s linear_spec; pw perpetual_wallet; o linear_order;
 n integer; basis numeric; pledged numeric; units numeric; cash numeric; avail numeric; held numeric;
 pnl numeric; equity numeric; maintenance numeric; stress_margin numeric; stress numeric; gross numeric;
 threshold numeric; funding numeric; fresh boolean; status text; gap text;
BEGIN
 SELECT * INTO STRICT w FROM linear_wallet WHERE tenant_id=tenant_key() AND account_id=account_key();
 SELECT * INTO STRICT pw FROM perpetual_wallet WHERE tenant_id=w.tenant_id AND account_id=w.account_id;
 SELECT * INTO STRICT s FROM linear_spec WHERE revision=w.revision;
 SELECT * INTO o FROM linear_order WHERE tenant_id=w.tenant_id AND account_id=w.account_id
 AND state IN ('reserved','submitting','unknown');
 SELECT coalesce(sum(side*remaining),0),coalesce(sum(side*remaining*l.basis)*s.lot*s.multiplier,0),
  coalesce(sum(remaining*margin),0) INTO n,basis,pledged FROM linear_lot l
 WHERE l.tenant_id=w.tenant_id AND l.account_id=w.account_id AND l.remaining>0;
 SELECT coalesce(sum(delta) FILTER(WHERE book IN ('available','reserved','collateral')),0),
  coalesce(sum(delta) FILTER(WHERE book='available'),0),coalesce(sum(delta) FILTER(WHERE book='reserved'),0),
  -coalesce(sum(delta) FILTER(WHERE book='funding'),0)
 INTO cash,avail,held,funding FROM posting WHERE tenant_id=w.tenant_id AND account_id=w.account_id AND ccy='USD';
 units:=s.lot*s.multiplier;
 fresh:=coalesce(at_cut-pw.source_cut BETWEEN 0 AND 5000 AND w.mark_cut=pw.source_cut,false);
 status:=CASE WHEN pw.source_cut IS NULL THEN 'missing' WHEN fresh THEN 'fresh' ELSE 'stale' END;
 gap:=CASE WHEN at_cut<pw.next_cut THEN 'scheduled'
  WHEN EXISTS(SELECT FROM perpetual_fixing WHERE tenant_id=w.tenant_id AND account_id=w.account_id AND cutoff=pw.next_cut)
  THEN 'unsettled' ELSE 'missing_rate' END;
 IF n=0 OR fresh THEN
  pnl:=CASE WHEN n=0 THEN 0 ELSE n*units*w.mark-basis END;
  equity:=cash+pnl;
  gross:=CASE WHEN n=0 THEN 0 ELSE abs(n)*units*w.mark END;
  maintenance:=CASE WHEN n=0 THEN 0 ELSE linear_requirement(s,units*w.mark*s.maintenance_bps,10000)*abs(n) END;
  IF n<>0 THEN
   -- Analytical pre-quantization estimate. Only expose a cut inside this profile.
   threshold:=(basis-cash)/nullif(units*(n-abs(n)*s.maintenance_bps*0.0001),0);
   IF threshold<s.low OR threshold>s.high THEN threshold:=NULL; END IF;
  END IF;
 END IF;
 -- Resting entry orders encumber their worst possible fill price and costs.
 IF o.order_id IS NULL OR o.reducing THEN
  stress_margin:=linear_requirement(s,units*s.high*s.maintenance_bps,10000)*abs(n);
  stress:=cash-basis+CASE WHEN n>=0 THEN n*units*s.low ELSE n*units*s.high END
   -stress_margin-abs(n)*s.fee_per_lot;
 ELSE
  stress_margin:=linear_requirement(s,units*s.high*s.maintenance_bps,10000)*(abs(n)+o.lots-o.filled);
  stress:=cash-basis+CASE WHEN o.side=1 THEN n*units*s.low ELSE n*units*s.high END
   +(o.lots-o.filled)*o.side*units*((CASE WHEN o.side=1 THEN s.low ELSE s.high END)-o.guard_price)
   -stress_margin-(abs(n)+o.lots-o.filled)*s.fee_per_lot-(o.lots-o.filled)*o.reserved_fee;
 END IF;
 RETURN jsonb_build_object('policy','synthetic-perpetual.1','asOf',at_cut,'valuation',status,
  'mark',trim_scale(w.mark)::text,'index',trim_scale(pw.index_price)::text,'priceCut',pw.source_cut,
  'equityUSD',trim_scale(equity)::text,'unrealizedUSD',trim_scale(pnl)::text,'availableUSD',trim_scale(avail)::text,
  'collateralUSD',trim_scale(pledged)::text,'reservedUSD',trim_scale(held)::text,'initialMarginUSD',trim_scale(pledged)::text,
  'maintenanceUSD',trim_scale(maintenance)::text,'grossUSD',trim_scale(gross)::text,
  'marginUtilization',CASE WHEN equity>0 THEN trim_scale(round(maintenance/equity,8))::text END,
  'effectiveLeverage',CASE WHEN equity>0 THEN trim_scale(round(gross/equity,8))::text END,
  'stressedHeadroomUSD',trim_scale(stress)::text,'liquidationEstimateUSD',trim_scale(round(threshold,8))::text,
  'liquidationEstimateMethod','linear-pre-quantization-synthetic',
  'fundingUSD',trim_scale(funding)::text,'fundingStatus',gap,'nextFundingCut',pw.next_cut,
  'liquidationState',pw.phase,'breachCut',pw.breach_cut,'mandatoryOrderId',pw.mandatory_order,
  'cancelOpeningOrderId',pw.cancel_order,
  'flatDeficitUSD',CASE WHEN n=0 AND cash<0 THEN trim_scale(-cash)::text END);
END $$;

CREATE OR REPLACE FUNCTION linear_apply_v2(op text, id uuid, at_cut bigint, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=linear_lock(); w linear_wallet; pw perpetual_wallet; s linear_spec; profile perpetual_spec;
 prior linear_receipt; f perpetual_fixing; posted perpetual_funding; o linear_order; owner_ uuid;
 cutoff_ bigint; observed_cut bigint; px numeric; idx numeric; rate_ numeric; result jsonb; risk_ jsonb;
 n integer; direction smallint; cash_delta numeric;
BEGIN
 SELECT * INTO STRICT w FROM linear_wallet WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 SELECT * INTO STRICT s FROM linear_spec WHERE revision=w.revision;
 SELECT * INTO profile FROM perpetual_spec WHERE revision=w.revision;
 IF NOT FOUND THEN
  RETURN linear_apply_v1(op,id,at_cut,p);
 END IF;
 IF s.domain<>'positive' OR s.expiry<>9007199254740991 THEN RAISE EXCEPTION 'unqualified perpetual grid'; END IF;
 SELECT * INTO STRICT pw FROM perpetual_wallet WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 IF id IS NULL OR at_cut IS NULL OR at_cut NOT BETWEEN 1 AND 9007199168340991
 OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>524288 THEN RAISE EXCEPTION 'invalid perpetual command'; END IF;
 SELECT * INTO prior FROM linear_receipt WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND receipt_id=id;
 IF FOUND THEN
  IF prior.operation IS DISTINCT FROM op OR prior.request IS DISTINCT FROM jsonb_build_array(at_cut,p)
  THEN RAISE EXCEPTION 'perpetual idempotency conflict' USING ERRCODE='23505'; END IF;
  RETURN prior.response;
 END IF;
 IF at_cut<w.cut THEN RAISE EXCEPTION 'rewound perpetual clock'; END IF;

 CASE op
 WHEN 'perpObserve' THEN
  observed_cut:=(p->>'effectiveCut')::bigint;
  px:=linear_price(s,p->'mark'); idx:=linear_price(s,p->'index');
  IF p->>'source' IS DISTINCT FROM 'synthetic-perpetual.1' OR observed_cut IS NULL OR observed_cut<=0
  OR at_cut-observed_cut NOT BETWEEN 0 AND 5000 OR observed_cut<=pw.source_cut
  THEN RAISE EXCEPTION 'unqualified or stale perpetual observation'; END IF;
  UPDATE linear_wallet SET mark=px,mark_cut=observed_cut,cut=at_cut WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
  UPDATE perpetual_wallet SET index_price=idx,source_cut=observed_cut WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 WHEN 'perpFixing' THEN
  cutoff_:=(p->>'cutoff')::bigint;
  idx:=linear_price(s,p->'index');
  IF p->>'source' IS DISTINCT FROM 'synthetic-perpetual.1' OR cutoff_ IS NULL OR cutoff_<=0 OR cutoff_>at_cut
  OR mod(cutoff_-pw.next_cut,profile.interval_ms)<>0
  OR jsonb_typeof(p->'rate') IS DISTINCT FROM 'string'
  OR p->>'rate' !~ '^-?(0|[1-9][0-9]{0,19})(\.[0-9]{1,18})?$' THEN RAISE EXCEPTION 'invalid scheduled funding fixing'; END IF;
  rate_:=(p->>'rate')::amount;
  IF abs(rate_)>profile.max_rate THEN RAISE EXCEPTION 'funding rate outside profile'; END IF;
  SELECT * INTO f FROM perpetual_fixing WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND cutoff=cutoff_;
  IF FOUND THEN
   IF f.rate<>rate_ OR f.index_price<>idx THEN RAISE EXCEPTION 'conflicting immutable funding fixing' USING ERRCODE='23505'; END IF;
  ELSE
   IF cutoff_<pw.next_cut THEN RAISE EXCEPTION 'unknown historical funding cutoff'; END IF;
   INSERT INTO perpetual_fixing VALUES(a.tenant_id,a.account_id,cutoff_,at_cut,rate_,idx);
  END IF;
 WHEN 'perpFund' THEN
  cutoff_:=(p->>'cutoff')::bigint;
  SELECT * INTO posted FROM perpetual_funding WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND cutoff=cutoff_;
  IF FOUND THEN
   result:=jsonb_build_object('fundingUSD',trim_scale(posted.cash_delta)::text,'signedLots',posted.signed_lots);
   -- Alias an economic replay without advancing the clock or doing worker work.
   INSERT INTO linear_receipt VALUES(a.tenant_id,a.account_id,id,op,jsonb_build_array(at_cut,p),result);
   RETURN result;
  END IF;
  IF cutoff_ IS DISTINCT FROM pw.next_cut OR at_cut<cutoff_ THEN RAISE EXCEPTION 'funding cutoff must settle in sequence'; END IF;
  SELECT * INTO f FROM perpetual_fixing WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND cutoff=cutoff_;
  IF NOT FOUND THEN RAISE EXCEPTION 'missing funding fixing'; END IF;
  IF EXISTS(SELECT FROM linear_order WHERE tenant_id=a.tenant_id AND account_id=a.account_id
   AND state IN ('submitting','unknown') AND prepare_cut<cutoff_)
  THEN RAISE EXCEPTION 'funding cutoff has unresolved executions'; END IF;
  SELECT coalesce(sum(fx.lots*ord.side),0) INTO n FROM linear_fill fx JOIN linear_order ord USING(tenant_id,account_id,order_id)
  WHERE fx.tenant_id=a.tenant_id AND fx.account_id=a.account_id AND fx.cut<=cutoff_;
  cash_delta:=linear_funding(s,-n*s.lot*s.multiplier*f.index_price*f.rate);
  PERFORM linear_post('funding:'||cutoff_,'funding',ARRAY['available','funding'],ARRAY[cash_delta,-cash_delta]);
  INSERT INTO perpetual_funding VALUES(a.tenant_id,a.account_id,cutoff_,n,cash_delta,at_cut,id);
  UPDATE perpetual_wallet SET next_cut=cutoff_+profile.interval_ms WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
  result:=jsonb_build_object('fundingUSD',trim_scale(cash_delta)::text,'signedLots',n);
 WHEN 'perpLiquidate' THEN
  PERFORM perpetual_supervise(at_cut);
  SELECT * INTO STRICT pw FROM perpetual_wallet WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
  IF pw.phase<>'reduce' OR perpetual_margin(at_cut)->>'valuation'<>'fresh'
  THEN RAISE EXCEPTION 'liquidation requires fresh prices and no unresolved order'; END IF;
  SELECT attribution,side INTO STRICT owner_,direction FROM linear_lot
  WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND remaining>0 ORDER BY ordinal LIMIT 1;
  SELECT sum(remaining) INTO n FROM linear_lot WHERE tenant_id=a.tenant_id AND account_id=a.account_id
   AND remaining>0 AND attribution=owner_ AND side=direction;
  result:=linear_apply_v1('reserve',gen_random_uuid(),at_cut,
   jsonb_build_object('lots',n,'leverage',1,'expires',least(at_cut+5000,s.expiry-1),'attribution',owner_,
    'side',CASE WHEN direction=1 THEN 'short' ELSE 'long' END,'reduceOnly',true,
    'limit',trim_scale(CASE WHEN direction=1 THEN s.low ELSE s.high END)::text));
  UPDATE perpetual_wallet SET mandatory_order=(result->>'orderId')::uuid WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 WHEN 'perpMonitor' THEN
  -- Advance only the trusted observation clock. Later quotes and settlements can recover freshness.
  NULL;
 WHEN 'mark','settle','expire' THEN
  RAISE EXCEPTION 'perpetual requires qualified mark/index or funding';
 ELSE
  IF op IN ('reserve','prepare') THEN
   IF op='prepare' THEN
    SELECT * INTO STRICT o FROM linear_order WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=(p->>'orderId')::uuid;
   END IF;
   IF op='reserve' AND pw.phase<>'clear' THEN RAISE EXCEPTION 'perpetual incident admission fenced'; END IF;
   risk_:=perpetual_margin(at_cut);
   IF risk_->>'valuation'<>'fresh' THEN RAISE EXCEPTION 'perpetual prices unavailable'; END IF;
   IF (op='reserve' AND p->'reduceOnly' IS DISTINCT FROM 'true'::jsonb) OR (op='prepare' AND NOT o.reducing) THEN
    IF pw.phase<>'clear' OR at_cut>=pw.next_cut OR coalesce((risk_->>'stressedHeadroomUSD')::numeric<=0,true)
    THEN RAISE EXCEPTION 'perpetual opening admission fenced'; END IF;
   END IF;
  END IF;
  result:=linear_apply_v1(op,id,at_cut,p);
  PERFORM perpetual_supervise(at_cut);
  RETURN result;
 END CASE;
 UPDATE linear_wallet SET cut=at_cut WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 result:=coalesce(result,jsonb_build_object('recorded',true));
 INSERT INTO linear_receipt VALUES(a.tenant_id,a.account_id,id,op,jsonb_build_array(at_cut,p),result);
 PERFORM perpetual_event('perpetual.'||op,jsonb_build_object('receiptId',id,'cut',at_cut,'origin','synthetic'));
 PERFORM perpetual_supervise(at_cut);
 RETURN result;
END $$;
