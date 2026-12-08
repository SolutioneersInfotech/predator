SET LOCAL search_path=ta,pg_catalog;

-- The base spec supplies the exact linear payoff grid. Perpetuals require its
-- positive domain and sentinel expiry, plus this immutable funding profile.
CREATE TABLE perpetual_spec (
 revision text PRIMARY KEY REFERENCES linear_spec,
 model text NOT NULL CHECK(model='synthetic-perpetual.1'),
 interval_ms bigint NOT NULL CHECK(interval_ms BETWEEN 100 AND 86400000),
 max_rate amount NOT NULL CHECK(max_rate>0 AND max_rate<=0.25)
);
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON perpetual_spec FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TABLE perpetual_wallet (
 tenant_id uuid, account_id uuid, next_cut bigint NOT NULL CHECK(next_cut BETWEEN 1 AND 9007199254740991),
 index_price pos_amount, source_cut bigint,
 phase text NOT NULL DEFAULT 'clear' CHECK(phase IN ('clear','cancel_opening','reduce','reconcile','resolved','deficit')),
 breach_cut bigint, mandatory_order uuid, cancel_order uuid,
 PRIMARY KEY(tenant_id,account_id), FOREIGN KEY(tenant_id,account_id) REFERENCES linear_wallet,
 FOREIGN KEY(tenant_id,account_id,mandatory_order) REFERENCES linear_order,
 FOREIGN KEY(tenant_id,account_id,cancel_order) REFERENCES linear_order,
 CHECK((phase='clear')=(breach_cut IS NULL)),
 CHECK((index_price IS NULL)=(source_cut IS NULL))
);

CREATE TABLE perpetual_fixing (
 tenant_id uuid, account_id uuid, cutoff bigint CHECK(cutoff>0), observed bigint NOT NULL CHECK(observed>=cutoff),
 rate amount NOT NULL, index_price pos_amount NOT NULL,
 PRIMARY KEY(tenant_id,account_id,cutoff), FOREIGN KEY(tenant_id,account_id) REFERENCES perpetual_wallet
);

CREATE TABLE perpetual_funding (
 tenant_id uuid, account_id uuid, cutoff bigint, signed_lots integer NOT NULL,
 cash_delta amount NOT NULL, observed_cut bigint NOT NULL CHECK(observed_cut>=cutoff), receipt uuid NOT NULL,
 PRIMARY KEY(tenant_id,account_id,cutoff),
 FOREIGN KEY(tenant_id,account_id,cutoff) REFERENCES perpetual_fixing,
 FOREIGN KEY(tenant_id,account_id,receipt) REFERENCES linear_receipt DEFERRABLE INITIALLY DEFERRED
);

DO $$ DECLARE rel text; BEGIN
 FOREACH rel IN ARRAY ARRAY['perpetual_wallet','perpetual_fixing','perpetual_funding'] LOOP
   EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',rel);
   EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',rel);
   EXECUTE format('CREATE POLICY scoped ON %I USING(tenant_id=ta.tenant_key() AND account_id=ta.account_key() AND ta.authorized())',rel);
 END LOOP;
 FOREACH rel IN ARRAY ARRAY['perpetual_fixing','perpetual_funding'] LOOP
   EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION refuse_change()',rel);
 END LOOP;
END $$;

ALTER FUNCTION linear_apply(text,uuid,bigint,jsonb) RENAME TO linear_apply_v1;
ALTER FUNCTION linear_read(bigint) RENAME TO linear_read_v1;

-- All callers already hold the account lock. The maintenance breach uses the
-- current mark; stress uses the adverse endpoint plus remaining close fees.
CREATE FUNCTION perpetual_margin(at_cut bigint) RETURNS jsonb LANGUAGE plpgsql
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
  maintenance:=CASE WHEN n=0 THEN 0 ELSE linear_ceil(units*w.mark*s.maintenance_bps,100)*abs(n) END;
  IF n<>0 THEN
   -- Analytical pre-quantization estimate. Only expose a cut inside this profile.
   threshold:=(basis-cash)/nullif(units*(n-abs(n)*s.maintenance_bps*0.0001),0);
   IF threshold<s.low OR threshold>s.high THEN threshold:=NULL; END IF;
  END IF;
 END IF;
 -- Resting entry orders encumber their worst possible fill price and costs.
 IF o.order_id IS NULL OR o.reducing THEN
  stress_margin:=linear_ceil(units*s.high*s.maintenance_bps,100)*abs(n);
  stress:=cash-basis+CASE WHEN n>=0 THEN n*units*s.low ELSE n*units*s.high END
   -stress_margin-abs(n)*s.fee_per_lot;
 ELSE
  stress_margin:=linear_ceil(units*s.high*s.maintenance_bps,100)*(abs(n)+o.lots-o.filled);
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

CREATE FUNCTION perpetual_event(event_type text, body jsonb) RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE seq bigint; event_id uuid:=gen_random_uuid();
BEGIN
 UPDATE account SET version=version+1,next_event=next_event+1 WHERE tenant_id=tenant_key() AND account_id=account_key()
 RETURNING next_event-1 INTO seq;
 INSERT INTO outbox VALUES(tenant_key(),account_key(),seq,event_id,event_type,1,transaction_timestamp(),body);
 INSERT INTO audit VALUES(tenant_key(),account_key(),gen_random_uuid(),member_key()::text,event_type,event_id,transaction_timestamp(),'synthetic perpetual');
END $$;

CREATE FUNCTION perpetual_supervise(at_cut bigint) RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE pw perpetual_wallet; o linear_order; view_ jsonb; exposure boolean; breached boolean; next_phase text; cancel_id uuid;
BEGIN
 SELECT * INTO STRICT pw FROM perpetual_wallet WHERE tenant_id=tenant_key() AND account_id=account_key();
 view_:=perpetual_margin(at_cut);
 exposure:=EXISTS(SELECT FROM linear_lot WHERE tenant_id=pw.tenant_id AND account_id=pw.account_id AND remaining>0);
 breached:=coalesce((exposure AND (view_->>'equityUSD')::numeric<=(view_->>'maintenanceUSD')::numeric)
    OR view_->>'flatDeficitUSD' IS NOT NULL,false);
 SELECT * INTO o FROM linear_order WHERE tenant_id=pw.tenant_id AND account_id=pw.account_id
 AND state IN ('reserved','submitting','unknown');
 IF o.state='reserved' AND o.reducing AND at_cut>=o.expires THEN
  PERFORM linear_apply_v1('cancel',gen_random_uuid(),at_cut,jsonb_build_object('orderId',o.order_id,'epoch',o.epoch::text));
  o:=NULL;
 END IF;
 IF o.order_id IS NOT NULL AND NOT o.reducing
  AND (breached OR pw.phase<>'clear' OR at_cut>=pw.next_cut OR at_cut>=o.expires) THEN
  IF o.state='reserved' THEN
   PERFORM linear_apply_v1('cancel',gen_random_uuid(),at_cut,jsonb_build_object('orderId',o.order_id,'epoch',o.epoch::text));
   o:=NULL;
  ELSE
   cancel_id:=o.order_id;
  END IF;
 END IF;
 IF cancel_id IS DISTINCT FROM pw.cancel_order THEN
  UPDATE perpetual_wallet SET cancel_order=cancel_id WHERE tenant_id=pw.tenant_id AND account_id=pw.account_id;
  IF cancel_id IS NOT NULL THEN
   PERFORM perpetual_event('perpetual.opening.cancel_requested',jsonb_build_object('cut',at_cut,'orderId',cancel_id,'origin','synthetic'));
  END IF;
 END IF;
 IF pw.phase='clear' AND NOT breached THEN RETURN; END IF;
 next_phase:=CASE WHEN o.order_id IS NOT NULL THEN CASE WHEN o.reducing THEN 'reconcile' ELSE 'cancel_opening' END
  WHEN exposure THEN 'reduce' WHEN view_->>'flatDeficitUSD' IS NOT NULL THEN 'deficit'
  WHEN (view_->>'nextFundingCut')::bigint<=at_cut THEN 'reconcile' ELSE 'resolved' END;
 IF next_phase IS DISTINCT FROM pw.phase THEN
  UPDATE perpetual_wallet SET phase=next_phase,breach_cut=coalesce(breach_cut,at_cut),
   mandatory_order=CASE WHEN o.order_id IS NOT NULL AND o.order_id=mandatory_order THEN mandatory_order END
  WHERE tenant_id=pw.tenant_id AND account_id=pw.account_id;
  PERFORM perpetual_event('perpetual.liquidation.'||next_phase,jsonb_build_object('cut',at_cut,
   'orderId',o.order_id,'origin','synthetic'));
 END IF;
END $$;

CREATE FUNCTION linear_apply(op text, id uuid, at_cut bigint, p jsonb) RETURNS jsonb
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
  cash_delta:=b08b_money(-n*s.lot*s.multiplier*f.index_price*f.rate);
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

CREATE FUNCTION linear_read(now_cut bigint) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=linear_lock(); base jsonb; w linear_wallet; risk_ jsonb;
BEGIN
 SELECT * INTO STRICT w FROM linear_wallet WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 base:=linear_read_v1(now_cut);
 IF EXISTS(SELECT FROM perpetual_spec WHERE revision=w.revision) THEN
  risk_:=perpetual_margin(now_cut);
  RETURN base||jsonb_build_object('expiry',NULL::bigint,'maintenanceUSD',risk_->'maintenanceUSD','perpetualRisk',risk_);
 END IF;
 RETURN base;
END $$;

DO $$ DECLARE writer text:=current_database()||'_linear_writer'; service text:=current_database()||'_linear'; f regprocedure;
BEGIN
 EXECUTE format('GRANT SELECT ON perpetual_spec,perpetual_wallet,perpetual_fixing,perpetual_funding TO %I',writer);
 EXECUTE format('GRANT UPDATE ON perpetual_wallet TO %I',writer);
 EXECUTE format('GRANT INSERT ON perpetual_fixing,perpetual_funding TO %I',writer);
 EXECUTE format('GRANT EXECUTE ON FUNCTION b08b_money(numeric) TO %I',writer);
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',writer);
 EXECUTE format('REVOKE EXECUTE ON FUNCTION linear_apply_v1(text,uuid,bigint,jsonb),linear_read_v1(bigint) FROM %I',service);
 FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='ta' AND p.proname IN ('perpetual_margin','perpetual_event','perpetual_supervise','linear_apply','linear_read')
 LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  EXECUTE format('ALTER FUNCTION %s OWNER TO %I',f,writer);
 END LOOP;
 EXECUTE format('GRANT EXECUTE ON FUNCTION linear_apply(text,uuid,bigint,jsonb),linear_read(bigint) TO %I',service);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',writer);
END $$;
