SET LOCAL search_path=ta,pg_catalog;

-- Isolated offline product. An administrative fixture enrolls a dedicated
-- wallet and immutable revision. No runtime function can create either.
CREATE TABLE linear_spec (
 revision text PRIMARY KEY CHECK(revision ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'),
 market text NOT NULL CHECK(market IN ('crypto','metals','oil','equity-index','equity')),
 tick pos_amount NOT NULL, lot pos_amount NOT NULL, multiplier pos_amount NOT NULL,
 currency text NOT NULL REFERENCES currency CHECK(currency='USD'),
 domain text NOT NULL CHECK(domain IN ('positive','signed')),
 low amount NOT NULL, high amount NOT NULL, expiry bigint NOT NULL CHECK(expiry BETWEEN 1 AND 9007199254740991),
 initial_bps integer NOT NULL, maintenance_bps integer NOT NULL, max_leverage integer NOT NULL,
 fee_per_lot amount NOT NULL CHECK(fee_per_lot>=0 AND mod(fee_per_lot,0.01)=0),
 max_lots integer NOT NULL CHECK(max_lots BETWEEN 1 AND 10000),
 CHECK(low<high AND mod(low,tick)=0 AND mod(high,tick)=0 AND (domain='signed' OR low>0)),
 CHECK(mod(tick*lot*multiplier,0.01)=0),
 CHECK(greatest(abs(low),abs(high))*lot*multiplier*max_lots<1e19 AND fee_per_lot*max_lots<1e19),
 CHECK(maintenance_bps BETWEEN 1 AND initial_bps AND initial_bps<=10000 AND max_leverage BETWEEN 1 AND 100)
);

CREATE TABLE linear_wallet (
 tenant_id uuid, account_id uuid, controller uuid NOT NULL, revision text NOT NULL REFERENCES linear_spec,
 cut bigint NOT NULL DEFAULT 0, mark amount, mark_cut bigint, settlement_cut bigint NOT NULL DEFAULT 0, fill_cut bigint NOT NULL DEFAULT 0,
 PRIMARY KEY(tenant_id,account_id), FOREIGN KEY(tenant_id,account_id) REFERENCES account,
 FOREIGN KEY(tenant_id,controller) REFERENCES member(tenant_id,user_id),
 CHECK((mark IS NULL)=(mark_cut IS NULL)), CHECK(mark_cut<=cut AND settlement_cut<=cut AND fill_cut<=cut)
);

CREATE TABLE linear_order (
 tenant_id uuid, account_id uuid, order_id uuid, attribution uuid NOT NULL,
 side smallint NOT NULL CHECK(side IN (-1,1)), reducing boolean NOT NULL,
 lots integer NOT NULL CHECK(lots BETWEEN 1 AND 10000), filled integer NOT NULL DEFAULT 0 CHECK(filled>=0 AND filled<=lots),
 margin amount NOT NULL CHECK(margin>=0), reserved_fee amount NOT NULL CHECK(reserved_fee>=0),
 guard_price amount NOT NULL, accepted_mark amount NOT NULL, leverage integer NOT NULL,
 expires bigint NOT NULL, prepare_cut bigint, epoch bigint NOT NULL DEFAULT 0,
 state text NOT NULL DEFAULT 'reserved' CHECK(state IN ('reserved','submitting','unknown','complete','canceled','rejected')),
 PRIMARY KEY(tenant_id,account_id,order_id), FOREIGN KEY(tenant_id,account_id) REFERENCES linear_wallet
);
CREATE UNIQUE INDEX linear_one_active ON linear_order(tenant_id,account_id)
 WHERE state IN ('reserved','submitting','unknown');

CREATE TABLE linear_receipt (
 tenant_id uuid, account_id uuid, receipt_id uuid, operation text NOT NULL, request jsonb NOT NULL,
 response jsonb NOT NULL, PRIMARY KEY(tenant_id,account_id,receipt_id),
 FOREIGN KEY(tenant_id,account_id) REFERENCES linear_wallet
);

CREATE TABLE linear_fill (
 tenant_id uuid, account_id uuid, fill_id uuid, order_id uuid NOT NULL, lots integer NOT NULL CHECK(lots>0),
 price amount NOT NULL, fee amount NOT NULL CHECK(fee>=0), cut bigint NOT NULL,
 PRIMARY KEY(tenant_id,account_id,fill_id),
 FOREIGN KEY(tenant_id,account_id,order_id) REFERENCES linear_order
);
CREATE INDEX linear_fill_order ON linear_fill(tenant_id,account_id,order_id);

CREATE TABLE linear_lot (
 tenant_id uuid, account_id uuid, fill_id uuid, ordinal bigint NOT NULL,
 attribution uuid NOT NULL, side smallint NOT NULL CHECK(side IN (-1,1)),
 remaining integer NOT NULL CHECK(remaining>=0), basis amount NOT NULL, margin amount NOT NULL CHECK(margin>=0),
 PRIMARY KEY(tenant_id,account_id,fill_id),
 UNIQUE(tenant_id,account_id,ordinal),
 FOREIGN KEY(tenant_id,account_id,fill_id) REFERENCES linear_fill
);
CREATE INDEX linear_open_fifo ON linear_lot(tenant_id,account_id,ordinal) WHERE remaining>0;

CREATE TABLE linear_match (
 tenant_id uuid, account_id uuid, close_id uuid, open_id uuid, lots integer NOT NULL CHECK(lots>0),
 gross amount NOT NULL, released amount NOT NULL CHECK(released>=0),
 PRIMARY KEY(tenant_id,account_id,close_id,open_id),
 FOREIGN KEY(tenant_id,account_id,close_id) REFERENCES linear_receipt DEFERRABLE INITIALLY DEFERRED,
 FOREIGN KEY(tenant_id,account_id,open_id) REFERENCES linear_lot
);

DO $$ DECLARE rel text; BEGIN
 FOREACH rel IN ARRAY ARRAY['linear_wallet','linear_order','linear_receipt','linear_fill','linear_lot','linear_match'] LOOP
   EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',rel);
   EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',rel);
   EXECUTE format('CREATE POLICY scoped ON %I USING(tenant_id=ta.tenant_key() AND account_id=ta.account_key() AND ta.authorized())',rel);
 END LOOP;
 FOREACH rel IN ARRAY ARRAY['linear_spec','linear_fill','linear_receipt','linear_match'] LOOP
   EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION refuse_change()',rel);
 END LOOP;
END $$;

-- Existing spot/funding routines must not mutate the futures ledger, even
-- when called with the same fixture member's authorized account scope.
CREATE FUNCTION linear_journal_boundary() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,ta,pg_temp AS $$
BEGIN
 IF current_user<>current_database()||'_linear_writer' AND EXISTS(
  SELECT FROM account WHERE tenant_id=NEW.tenant_id AND account_id=NEW.account_id AND provider_id='fixture-linear-v1'
 ) THEN RAISE EXCEPTION 'dedicated futures journal' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER linear_journal_boundary BEFORE INSERT ON journal FOR EACH ROW EXECUTE FUNCTION linear_journal_boundary();

CREATE FUNCTION linear_post(key text, kind text, books text[], values_ numeric[]) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE jid uuid:=gen_random_uuid();
BEGIN
 IF NOT EXISTS(SELECT FROM unnest(values_) AS v WHERE v<>0) THEN RETURN; END IF;
 SET CONSTRAINTS ta.sealed_balanced DEFERRED;
 INSERT INTO journal(tenant_id,account_id,journal_id,source_key,kind,effective_at,recorded_at,request_hash)
 VALUES(tenant_key(),account_key(),jid,'linear:'||key,kind,transaction_timestamp(),transaction_timestamp(),
  encode(sha256(convert_to(jsonb_build_array(books,values_)::text,'UTF8')),'hex'));
 INSERT INTO posting(tenant_id,account_id,journal_id,line_no,book,ccy,delta)
 SELECT tenant_key(),account_key(),jid,n::integer,b,'USD',trim_scale(v)
 FROM unnest(books,values_) WITH ORDINALITY AS x(b,v,n) WHERE v<>0;
 -- Run the existing check with the restricted writer privileges. The service
 -- login has no direct access to postings at COMMIT.
 SET CONSTRAINTS ta.sealed_balanced IMMEDIATE;
END $$;

CREATE FUNCTION linear_price(s linear_spec, p jsonb) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE value_ numeric;
BEGIN
 IF jsonb_typeof(p) IS DISTINCT FROM 'string' OR (p#>>'{}') !~ '^-?(0|[1-9][0-9]{0,19})(\.[0-9]{1,18})?$'
 THEN RAISE EXCEPTION 'invalid futures price'; END IF;
 value_:=(p#>>'{}')::amount;
 IF value_ NOT BETWEEN s.low AND s.high OR mod(value_,s.tick)<>0 THEN RAISE EXCEPTION 'price off grid or outside profile'; END IF;
 RETURN value_;
END $$;

CREATE FUNCTION linear_cents(p jsonb) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,ta,pg_temp AS $$
BEGIN
 IF jsonb_typeof(p) IS DISTINCT FROM 'string' OR (p#>>'{}') !~ '^(0|[1-9][0-9]{0,17})(\.[0-9]{1,2})?$'
 THEN RAISE EXCEPTION 'invalid USD amount'; END IF;
 RETURN (p#>>'{}')::amount;
END $$;

-- Exact upward quantization in native cents, including rational leverage.
CREATE FUNCTION linear_ceil(n numeric,d numeric) RETURNS numeric LANGUAGE sql IMMUTABLE
SET search_path=pg_catalog,ta,pg_temp AS $$
 SELECT (div(n,d)+(mod(n,d)>0)::integer)*0.01
$$;

CREATE FUNCTION linear_lock() RETURNS account LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account;
BEGIN
 SELECT * INTO a FROM account WHERE tenant_id=tenant_key() AND account_id=account_key()
 AND mode=(SELECT mode FROM environment) AND provider_id='fixture-linear-v1' AND base_ccy='USD' AND position_mode='netted'
 FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'futures account unavailable' USING ERRCODE='42501'; END IF;
 PERFORM b11_fence();
 IF NOT EXISTS(SELECT FROM linear_wallet WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND controller=member_key())
 THEN RAISE EXCEPTION 'futures grant denied' USING ERRCODE='42501'; END IF;
 RETURN a;
END $$;

CREATE FUNCTION linear_read(now_cut bigint) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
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
  'maintenanceUSD',trim_scale(linear_ceil(greatest(abs(s.low),abs(s.high))*s.lot*s.multiplier*s.maintenance_bps,100)*(long_lots+short_lots))::text,
  'realizedUSD',trim_scale(-coalesce((balance->>'realized')::numeric,0))::text,
  'unrealizedUSD',trim_scale(pnl)::text,'equityUSD',trim_scale(cash+pnl)::text,'activeOrder',active);
END $$;

CREATE FUNCTION linear_apply(op text, id uuid, at_cut bigint, p jsonb) RETURNS jsonb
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
  px:=linear_cents(p->'amount');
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
   need:=greatest(linear_ceil(stress*s.initial_bps,100),linear_ceil(stress*100,leverage_));
   fee:=s.fee_per_lot;
   mm:=linear_ceil(stress*s.maintenance_bps,100)*(abs(n)+qty);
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
  qty:=(p->>'lots')::integer; px:=linear_price(s,p->'price'); fee:=linear_cents(p->'fee');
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

DO $$
DECLARE writer text:=current_database()||'_linear_writer'; service text:=current_database()||'_linear'; f regprocedure;
BEGIN
 EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT',writer);
 EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT',service);
 EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I',current_database(),service);
 EXECUTE format('GRANT USAGE,CREATE ON SCHEMA ta TO %I',writer);
 EXECUTE format('GRANT USAGE ON SCHEMA ta TO %I',service);
 EXECUTE format('GRANT SELECT ON environment TO %I',service);
 EXECUTE format('GRANT SELECT ON environment,currency,account,journal,posting,linear_spec,linear_wallet,linear_order,linear_fill,linear_lot,linear_receipt,linear_match TO %I',writer);
 EXECUTE format('GRANT UPDATE(version,next_event) ON account TO %I',writer);
 EXECUTE format('GRANT UPDATE ON linear_wallet,linear_order,linear_lot TO %I',writer);
 EXECUTE format('GRANT INSERT ON journal,posting,outbox,audit,linear_order,linear_fill,linear_lot,linear_receipt,linear_match TO %I',writer);
 EXECUTE format('GRANT EXECUTE ON FUNCTION tenant_key(),account_key(),member_key(),authorized(),b11_fence() TO %I',writer);
 FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='ta' AND p.proname IN ('linear_post','linear_price','linear_cents','linear_ceil','linear_lock','linear_read','linear_apply')
 LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  EXECUTE format('ALTER FUNCTION %s OWNER TO %I',f,writer);
 END LOOP;
 EXECUTE format('GRANT EXECUTE ON FUNCTION linear_read(bigint),linear_apply(text,uuid,bigint,jsonb) TO %I',service);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',writer);
END $$;
