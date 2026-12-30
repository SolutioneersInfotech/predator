SET LOCAL search_path=ta,pg_catalog;

CREATE TABLE futures_api_resource (
 tenant_id uuid, account_id uuid, resource_id uuid, selection jsonb NOT NULL,
 PRIMARY KEY(tenant_id,account_id,resource_id), FOREIGN KEY(tenant_id,account_id) REFERENCES b11_anchor,
 FOREIGN KEY(tenant_id,resource_id) REFERENCES linear_wallet(tenant_id,account_id)
);
CREATE TABLE futures_api_receipt (
 tenant_id uuid, account_id uuid, command_id uuid, operation text NOT NULL, request jsonb NOT NULL,
 result jsonb NOT NULL, expires timestamptz,
 PRIMARY KEY(tenant_id,account_id,command_id), FOREIGN KEY(tenant_id,account_id) REFERENCES b11_anchor
);
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON futures_api_receipt FOR EACH ROW EXECUTE FUNCTION refuse_change();
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON futures_api_resource FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TABLE futures_api_state (
 tenant_id uuid, account_id uuid, anchor_id uuid NOT NULL, desired text NOT NULL CHECK(desired IN ('queued','running','paused','stopped','canceling','canceled','complete')),
 revision integer NOT NULL DEFAULT 1, started boolean NOT NULL DEFAULT false, cancel_opening boolean NOT NULL DEFAULT false,
 dataset jsonb NOT NULL CHECK(jsonb_typeof(dataset)='array' AND jsonb_array_length(dataset) BETWEEN 1 AND 256),
 opening pos_amount NOT NULL, PRIMARY KEY(tenant_id,account_id), FOREIGN KEY(tenant_id,account_id) REFERENCES linear_run,
 FOREIGN KEY(tenant_id,anchor_id) REFERENCES b11_anchor(tenant_id,account_id)
);
CREATE TABLE futures_api_metadata_grant (
 tenant_id uuid, account_id uuid, valid_until timestamptz NOT NULL,
 PRIMARY KEY(tenant_id,account_id), FOREIGN KEY(tenant_id,account_id) REFERENCES b11_anchor
);
DO $$ DECLARE rel text; BEGIN
 FOREACH rel IN ARRAY ARRAY['futures_api_resource','futures_api_receipt','futures_api_state','futures_api_metadata_grant'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',rel);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',rel);
  EXECUTE format('CREATE POLICY scoped ON %I USING(tenant_id=ta.tenant_key() AND account_id=ta.account_key() AND ta.authorized())',rel);
 END LOOP;
END $$;
INSERT INTO provider VALUES('fixture-linear-v1','1') ON CONFLICT DO NOTHING;

ALTER FUNCTION linear_run_start(uuid,jsonb,integer) RENAME TO linear_run_start_v1;
CREATE FUNCTION linear_run_start(eid uuid,e jsonb,expected integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account; s futures_api_state; r jsonb; w linear_wallet; child uuid:=account_key();
BEGIN
 SELECT * INTO s FROM futures_api_state WHERE tenant_id=tenant_key() AND account_id=child;
 IF NOT FOUND THEN
  IF e->>'kind'='halt' THEN RAISE EXCEPTION 'unapproved halt'; END IF;
  RETURN linear_run_start_v1(eid,e,expected);
 END IF;
 PERFORM set_config('ta.account_id',s.anchor_id::text,true);
 PERFORM b11_fence();
 IF NOT EXISTS(SELECT FROM b11_anchor WHERE tenant_id=tenant_key() AND account_id=account_key() AND controller=member_key())
 THEN RAISE EXCEPTION 'parent futures grant revoked' USING ERRCODE='42501'; END IF;
 PERFORM set_config('ta.account_id',child::text,true);
 a:=linear_lock();
 SELECT * INTO STRICT s FROM futures_api_state WHERE tenant_id=a.tenant_id AND account_id=child;
 r:=linear_run_start_v1(eid,e,expected);
 IF (r->>'duplicate')::boolean THEN RETURN r; END IF;
 IF e->>'kind'='halt' THEN
  SELECT * INTO STRICT w FROM linear_wallet WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
  IF a.mode<>'BACKTEST' OR s.desired<>'canceling' OR e->>'id' IS DISTINCT FROM 'api-cancel'
   OR (e->>'at')::bigint IS DISTINCT FROM w.cut+1 THEN RAISE EXCEPTION 'unapproved halt'; END IF;
  RETURN r||'{"entriesEnabled":false,"cancelAuthorized":true}'::jsonb;
 END IF;
 IF (a.mode='PAPER' AND NOT s.started) OR s.desired IN ('canceling','canceled','complete')
  OR (s.dataset->expected) IS DISTINCT FROM e THEN RAISE EXCEPTION 'invalid synthetic advancement' USING ERRCODE='P0412'; END IF;
 RETURN r||jsonb_build_object('entriesEnabled',a.mode='BACKTEST' OR s.desired='running','cancelOpening',s.cancel_opening,'syntheticFinal',expected+1=jsonb_array_length(s.dataset));
END $$;

ALTER FUNCTION linear_run_finish(uuid,jsonb,jsonb,jsonb) RENAME TO linear_run_finish_v1;
CREATE FUNCTION linear_run_finish(eid uuid,next_state jsonb,decision_ jsonb,result_ jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=linear_lock(); e linear_run_event:=linear_run_pending(eid);
BEGIN
 PERFORM linear_run_finish_v1(eid,next_state,decision_,result_);
 IF a.mode='BACKTEST' THEN
  UPDATE futures_api_state SET desired=CASE WHEN e.document->>'kind'='halt' THEN 'canceled'
   WHEN e.cursor+1>=jsonb_array_length(dataset) THEN 'complete' ELSE 'running' END
  WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
  IF e.document->>'kind'='halt' THEN
   PERFORM perpetual_event('futures.backtest.canceled',jsonb_build_object('cut',e.cut));
  END IF;
 ELSE
  IF EXISTS(SELECT FROM futures_api_state WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND cancel_opening)
   AND EXISTS(SELECT FROM linear_order WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND NOT reducing
       AND state IN ('reserved','submitting','unknown'))
  THEN RAISE EXCEPTION 'opening cancellation not reconciled' USING ERRCODE='P0412'; END IF;
  UPDATE futures_api_state SET cancel_opening=false WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND cancel_opening;
 END IF;
 RETURN result_;
END $$;

ALTER FUNCTION linear_run_action(uuid,text,uuid,jsonb) RENAME TO linear_run_action_v1;
CREATE FUNCTION linear_run_action(eid uuid,op text,cid uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=linear_lock(); s futures_api_state; opening boolean;
BEGIN
 SELECT * INTO s FROM futures_api_state WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 IF FOUND AND op IN ('reserve','prepare','fill') THEN
  IF op='reserve' THEN opening:=p->'reduceOnly' IS DISTINCT FROM 'true'::jsonb;
  ELSE
   SELECT NOT reducing INTO STRICT opening FROM linear_order WHERE tenant_id=a.tenant_id AND account_id=a.account_id
    AND order_id=(p->>'orderId')::uuid;
  END IF;
  IF opening AND (s.desired IN ('paused','stopped','canceling','canceled','complete') OR s.cancel_opening) THEN
   RAISE EXCEPTION 'opening orders fenced' USING ERRCODE='P0412';
  END IF;
 END IF;
 RETURN linear_run_action_v1(eid,op,cid,p);
END $$;

CREATE FUNCTION futures_api_enroll(rid uuid,p jsonb) RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a uuid:=account_key(); terms jsonb:=p->'terms'; m jsonb:=p->'manifest'; s linear_spec; sr text:=terms->>'revision';
 mode_ mode_code; opening_ numeric;
BEGIN
 SELECT mode INTO STRICT mode_ FROM environment;
 opening_:=linear_cents(p->'openingUSD');
 IF m->>'mode' IS DISTINCT FROM mode_::text OR m->>'initialRevision' IS DISTINCT FROM sr OR opening_<>3200
 OR m->>'catalogue' IS DISTINCT FROM 'synthetic-futures-catalogue.1'
 OR terms->>'settlement' IS DISTINCT FROM 'synthetic-usd-cash.1'
 OR terms->>'qualification' IS DISTINCT FROM 'synthetic-futures-catalogue.1'
 OR terms->>'kind' NOT IN ('future','perpetual') OR sr!~'^synthetic\.[a-z0-9]+\.1$'
 OR terms->>'settlementCurrency' IS DISTINCT FROM 'USD' THEN RAISE EXCEPTION 'invalid synthetic enrolment'; END IF;
 INSERT INTO linear_spec VALUES(sr,terms->>'market',(terms->>'tick')::numeric,(terms->>'lot')::numeric,(terms->>'multiplier')::numeric,
  'USD',terms->>'priceDomain',(terms->>'minPrice')::numeric,(terms->>'maxPrice')::numeric,coalesce((terms->>'expiry')::bigint,9007199254740991),
  (terms#>>'{margin,initialBps}')::int,(terms#>>'{margin,maintenanceBps}')::int,(terms#>>'{margin,maxLeverage}')::int,
  (terms#>>'{margin,feeCeilingPerLot}')::numeric,(terms#>>'{margin,maxLots}')::int) ON CONFLICT DO NOTHING;
 SELECT * INTO STRICT s FROM linear_spec WHERE revision=sr;
 IF (s.market,s.tick,s.lot,s.multiplier,s.domain,s.low,s.high,s.expiry,s.initial_bps,s.maintenance_bps,s.max_leverage,s.fee_per_lot,s.max_lots)
 IS DISTINCT FROM (terms->>'market',(terms->>'tick')::numeric,(terms->>'lot')::numeric,(terms->>'multiplier')::numeric,
  terms->>'priceDomain',(terms->>'minPrice')::numeric,(terms->>'maxPrice')::numeric,coalesce((terms->>'expiry')::bigint,9007199254740991),
  (terms#>>'{margin,initialBps}')::int,(terms#>>'{margin,maintenanceBps}')::int,(terms#>>'{margin,maxLeverage}')::int,
  (terms#>>'{margin,feeCeilingPerLot}')::numeric,(terms#>>'{margin,maxLots}')::int)
 THEN RAISE EXCEPTION 'contract revision mismatch'; END IF;
 PERFORM set_config('ta.account_id',rid::text,true);
 INSERT INTO account(tenant_id,account_id,mode,provider_id,identity_fingerprint,position_mode,base_ccy,state)
  VALUES(tenant_key(),rid,mode_,'fixture-linear-v1',encode(sha256(convert_to(rid::text,'UTF8')),'hex'),'netted','USD','ready');
 INSERT INTO account_grant VALUES(tenant_key(),rid,member_key());
 INSERT INTO linear_wallet(tenant_id,account_id,controller,revision) VALUES(tenant_key(),rid,member_key(),sr);
 IF terms->>'kind'='perpetual' THEN
  INSERT INTO perpetual_spec VALUES(sr,'synthetic-perpetual.1',(terms#>>'{funding,intervalMs}')::bigint,
   (terms#>>'{funding,maxRate}')::numeric) ON CONFLICT DO NOTHING;
  IF NOT EXISTS(SELECT FROM perpetual_spec WHERE revision=sr AND interval_ms=(terms#>>'{funding,intervalMs}')::bigint
      AND max_rate=(terms#>>'{funding,maxRate}')::numeric)
  THEN RAISE EXCEPTION 'perpetual revision mismatch'; END IF;
  INSERT INTO perpetual_wallet(tenant_id,account_id,next_cut) VALUES(tenant_key(),rid,(p->>'fundingStart')::bigint);
 ELSIF EXISTS(SELECT FROM perpetual_spec WHERE revision=sr) THEN RAISE EXCEPTION 'incompatible future revision';
 END IF;
 PERFORM linear_apply_v2('deposit',gen_random_uuid(),1,jsonb_build_object('amount',opening_::text));
 INSERT INTO linear_run(tenant_id,account_id,run_id,attribution,manifest) VALUES(tenant_key(),rid,rid,rid,m);
 INSERT INTO futures_api_state(tenant_id,account_id,anchor_id,desired,dataset,opening)
 VALUES(tenant_key(),rid,a,CASE WHEN mode_='BACKTEST' THEN 'queued' ELSE 'stopped' END,p->'events',opening_);
 PERFORM set_config('ta.account_id',a::text,true);
 INSERT INTO futures_api_resource VALUES(tenant_key(),a,rid,p->'selection');
END $$;

CREATE FUNCTION futures_api(op text,cid uuid,p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account; rid uuid; enrolled futures_api_resource; prior futures_api_receipt; preview futures_api_receipt;
 s futures_api_state; r linear_run; w linear_wallet; result jsonb; lim integer; off integer; next_state text;
BEGIN
 SELECT * INTO STRICT a FROM account WHERE tenant_id=tenant_key() AND account_id=account_key() AND provider_id='fixture' FOR UPDATE;
 PERFORM b11_fence();
 IF NOT EXISTS(SELECT FROM b11_anchor WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND controller=member_key())
 THEN RAISE EXCEPTION 'invalid anchor' USING ERRCODE='42501'; END IF;
 IF cid IS NOT NULL THEN
  SELECT * INTO prior FROM futures_api_receipt WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND command_id=cid;
  IF FOUND THEN
   IF prior.operation IS DISTINCT FROM op OR prior.request IS DISTINCT FROM p THEN
    RAISE EXCEPTION 'command identity conflict' USING ERRCODE='23505'; END IF;
   RETURN prior.result;
  END IF;
 END IF;
 IF op='entitlement' THEN
  RETURN to_jsonb(EXISTS(SELECT FROM futures_api_metadata_grant WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND valid_until>clock_timestamp()));
 ELSIF op='previewRead' THEN
  RETURN (SELECT receipt.result FROM futures_api_receipt receipt WHERE tenant_id=a.tenant_id AND account_id=a.account_id
    AND operation='preview' AND command_id=(p->>'previewId')::uuid);
 ELSIF op='preview' AND cid IS NOT NULL AND a.mode='PAPER' THEN
  result:=jsonb_build_object('previewId',cid,'revision',a.version::text,'expiresAt',to_char(
   (transaction_timestamp()+interval '5 minutes') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'selection',p->'selection','eligible',NOT EXISTS(SELECT FROM futures_api_resource WHERE tenant_id=a.tenant_id AND account_id=a.account_id));
  INSERT INTO futures_api_receipt VALUES(a.tenant_id,a.account_id,cid,op,p,result,transaction_timestamp()+interval '5 minutes');
  RETURN result;
 ELSIF op IN ('submit','confirm') AND cid IS NOT NULL THEN
  IF (op='submit')<>(a.mode='BACKTEST') THEN RAISE EXCEPTION 'mode mismatch' USING ERRCODE='42501'; END IF;
  IF op='confirm' THEN
   SELECT * INTO preview FROM futures_api_receipt WHERE tenant_id=a.tenant_id AND account_id=a.account_id
    AND command_id=(p->>'previewId')::uuid AND operation='preview';
   IF NOT FOUND THEN RAISE EXCEPTION 'unknown preview' USING ERRCODE='P0404'; END IF;
   IF preview.expires<=clock_timestamp() OR preview.result->>'revision' IS DISTINCT FROM p->>'revision'
    OR a.version::text IS DISTINCT FROM p->>'revision' OR preview.request->'selection' IS DISTINCT FROM p->'selection'
    OR EXISTS(SELECT FROM futures_api_resource WHERE tenant_id=a.tenant_id AND account_id=a.account_id)
   THEN RAISE EXCEPTION 'stale preview' USING ERRCODE='P0412'; END IF;
  END IF;
  IF (SELECT count(*) FROM futures_api_resource WHERE tenant_id=a.tenant_id AND account_id=a.account_id)>=16
  THEN RAISE EXCEPTION 'fixture wallet limit' USING ERRCODE='P0429'; END IF;
  PERFORM futures_api_enroll(cid,p);
  UPDATE account SET version=version+1 WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
  result:=jsonb_build_object('id',cid,'mode',a.mode,'state',CASE WHEN a.mode='PAPER' THEN 'stopped' ELSE 'queued' END);
 ELSIF op='list' OR (op='portfolio' AND p->>'id' IS NULL AND a.mode='PAPER') THEN
  IF op='list' THEN
   RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id',resource_id,'selection',selection) ORDER BY resource_id)
    FROM futures_api_resource WHERE tenant_id=a.tenant_id AND account_id=a.account_id),'[]');
  END IF;
  SELECT resource_id INTO rid FROM futures_api_resource WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
  IF rid IS NULL THEN RETURN '{"state":"empty","projection":null,"protection":null}'::jsonb; END IF;
 ELSE
  rid:=(p->>'id')::uuid;
 END IF;
 IF result IS NULL THEN
  SELECT * INTO enrolled FROM futures_api_resource WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND resource_id=rid;
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown futures resource' USING ERRCODE='P0404'; END IF;
  PERFORM set_config('ta.account_id',rid::text,true);
  PERFORM linear_lock();
  SELECT * INTO STRICT s FROM futures_api_state WHERE tenant_id=a.tenant_id AND account_id=rid;
  SELECT * INTO STRICT r FROM linear_run WHERE tenant_id=a.tenant_id AND account_id=rid;
  SELECT * INTO STRICT w FROM linear_wallet WHERE tenant_id=a.tenant_id AND account_id=rid;
  lim:=least(greatest(coalesce((p->>'limit')::int,50),1),100);
  off:=greatest(coalesce((p->>'offset')::int,0),0);
  CASE op
  WHEN 'status','plan','portfolio' THEN
   result:=jsonb_build_object('id',rid,'mode',a.mode,'state',s.desired,'revision',s.revision::text,
    'cursor',r.cursor,'total',jsonb_array_length(s.dataset),'selection',enrolled.selection,'cut',w.cut,'contractId',w.revision);
   IF op='plan' THEN result:=result||jsonb_build_object('events',s.dataset); END IF;
   IF op='portfolio' THEN RETURN jsonb_build_object('state','ready','projection',linear_read(w.cut),
    'protection',r.checkpoint->'stop','id',rid,'mark',trim_scale(w.mark)::text); END IF;
  WHEN 'lifecycle' THEN
   IF cid IS NULL OR a.mode<>'PAPER' OR s.revision::text IS DISTINCT FROM p->>'revision' THEN
    RAISE EXCEPTION 'invalid lifecycle revision' USING ERRCODE='P0412'; END IF;
   next_state:=CASE WHEN p->>'action'='start' AND s.desired='stopped' AND r.cursor<jsonb_array_length(s.dataset) THEN 'running'
    WHEN p->>'action'='resume' AND s.desired='paused' AND r.cursor<jsonb_array_length(s.dataset) THEN 'running'
    WHEN p->>'action'='pause' AND s.desired='running' THEN 'paused'
    WHEN p->>'action'='stop' AND s.desired IN ('paused','running') THEN 'stopped' END;
   IF next_state IS NULL THEN RAISE EXCEPTION 'invalid lifecycle transition' USING ERRCODE='P0409'; END IF;
   UPDATE futures_api_state SET desired=next_state,started=true,revision=revision+1,cancel_opening=cancel_opening OR next_state IN ('paused','stopped') WHERE tenant_id=a.tenant_id AND account_id=rid;
   PERFORM perpetual_event('futures.lifecycle.'||next_state,jsonb_build_object('mode',a.mode,'state',next_state));
   result:=jsonb_build_object('id',rid,'mode',a.mode,'state',next_state);
  WHEN 'cancel' THEN
   IF a.mode<>'BACKTEST' OR cid IS NULL OR s.desired='complete' THEN RAISE EXCEPTION 'invalid cancellation' USING ERRCODE='P0409'; END IF;
   IF s.desired NOT IN ('canceled','canceling') THEN
    UPDATE futures_api_state SET desired='canceling' WHERE tenant_id=a.tenant_id AND account_id=rid;
    PERFORM perpetual_event('futures.backtest.cancel_requested',jsonb_build_object('cut',w.cut));
   END IF;
   result:=jsonb_build_object('id',rid,'mode',a.mode,'state',CASE WHEN s.desired='canceled' THEN 'canceled' ELSE 'canceling' END);
  WHEN 'advance' THEN
   IF cid IS NULL OR (a.mode='PAPER' AND NOT s.started) OR s.desired IN ('canceled','canceling') THEN
    RAISE EXCEPTION 'advancement disabled' USING ERRCODE='P0409'; END IF;
   IF r.cursor IS DISTINCT FROM (p->>'from')::int OR (p->>'count')::int NOT BETWEEN 1 AND 16 THEN
    RAISE EXCEPTION 'advance cursor conflict' USING ERRCODE='P0412'; END IF;
   result:=jsonb_build_object('from',r.cursor,'through',least(r.cursor+(p->>'count')::int,jsonb_array_length(s.dataset)));
  WHEN 'equity' THEN
   IF a.mode<>'BACKTEST' OR s.desired NOT IN ('complete','canceled') THEN RAISE EXCEPTION 'result pending' USING ERRCODE='P0409'; END IF;
   SELECT coalesce(jsonb_agg(jsonb_build_object('cut',cut,'equityUSD',eq::text,'drawdown',
     CASE WHEN eq IS NOT NULL THEN trim_scale(round((peak-eq)/peak,8))::text END) ORDER BY cursor),'[]')
   INTO result FROM (
    SELECT *,greatest(s.opening,max(eq) OVER(ORDER BY cursor)) peak FROM (
       SELECT cut,cursor,(e.result#>>'{projection,equityUSD}')::numeric eq
       FROM linear_run_event e WHERE tenant_id=a.tenant_id AND account_id=rid ORDER BY cursor
    ) vals
   ) marked WHERE cursor>=off AND cursor<off+lim;
  WHEN 'fills' THEN
   SELECT coalesce(jsonb_agg(item ORDER BY seq),'[]') INTO result FROM (
    SELECT row_number() OVER(ORDER BY f.cut,f.fill_id) seq,jsonb_build_object('id',f.fill_id,'orderId',f.order_id,'cut',f.cut,
     'contractId',o.strategy_revision,'side',CASE WHEN o.side=1 THEN 'buy' ELSE 'sell' END,'lots',f.lots,
     'price',trim_scale(f.price)::text,'feeUSD',trim_scale(f.fee)::text) item FROM linear_fill f JOIN linear_order o USING(tenant_id,account_id,order_id)
    WHERE f.tenant_id=a.tenant_id AND f.account_id=rid ORDER BY f.cut,f.fill_id OFFSET off LIMIT lim
   ) pg;
  WHEN 'audit' THEN
   SELECT coalesce(jsonb_agg(jsonb_build_object('id',event_id,'sequence',seq::text,'type',event_type,'recordedAt',
    to_char(recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ORDER BY seq),'[]') INTO result
   FROM (SELECT * FROM outbox WHERE tenant_id=a.tenant_id AND account_id=rid ORDER BY seq OFFSET off LIMIT lim) pg;
  ELSE RAISE EXCEPTION 'invalid futures operation';
  END CASE;
  PERFORM set_config('ta.account_id',a.account_id::text,true);
 END IF;
 IF cid IS NOT NULL THEN INSERT INTO futures_api_receipt VALUES(a.tenant_id,a.account_id,cid,op,p,result,NULL); END IF;
 RETURN result;
END $$;

DO $$ DECLARE writer text:=current_database()||'_linear_writer'; service text:=current_database()||'_linear'; f regprocedure;
BEGIN
 EXECUTE format('GRANT SELECT ON b11_anchor,futures_api_resource,futures_api_receipt,futures_api_state,futures_api_metadata_grant,outbox TO %I',writer);
 EXECUTE format('GRANT INSERT ON account,account_grant,linear_spec,linear_wallet,perpetual_spec,perpetual_wallet,linear_run,futures_api_resource,futures_api_receipt,futures_api_state TO %I',writer);
 EXECUTE format('GRANT UPDATE(desired,revision,started,cancel_opening) ON futures_api_state TO %I',writer);
 EXECUTE format('CREATE POLICY api_enroll ON account FOR INSERT TO %I WITH CHECK(tenant_id=ta.tenant_key() AND account_id=ta.account_key() AND mode=(SELECT mode FROM ta.environment) AND provider_id=''fixture-linear-v1'')',writer);
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',writer);
 EXECUTE format('REVOKE EXECUTE ON FUNCTION linear_run_action_v1(uuid,text,uuid,jsonb),linear_run_start_v1(uuid,jsonb,integer),linear_run_finish_v1(uuid,jsonb,jsonb,jsonb) FROM %I',service);
 FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='ta' AND p.proname IN ('futures_api','futures_api_enroll','linear_run_action','linear_run_start','linear_run_finish')
 LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  EXECUTE format('ALTER FUNCTION %s OWNER TO %I',f,writer);
 END LOOP;
 EXECUTE format('GRANT EXECUTE ON FUNCTION futures_api(text,uuid,jsonb),linear_run_action(uuid,text,uuid,jsonb),linear_run_start(uuid,jsonb,integer),linear_run_finish(uuid,jsonb,jsonb,jsonb) TO %I',service);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',writer);
END $$;
