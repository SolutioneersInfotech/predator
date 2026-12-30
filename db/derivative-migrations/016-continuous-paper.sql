SET LOCAL search_path=ta,pg_catalog;

CREATE TABLE continuous_paper (
 tenant_id uuid, account_id uuid, anchor_id uuid NOT NULL,
 controller uuid NOT NULL, desired text NOT NULL DEFAULT 'stopped' CHECK(desired IN ('stopped','running','paused')),
 started boolean NOT NULL DEFAULT false, capital pos_amount NOT NULL, worker uuid, epoch bigint NOT NULL DEFAULT 0,
 expires timestamptz, next_due timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,account_id), FOREIGN KEY(tenant_id,account_id) REFERENCES linear_run,
 FOREIGN KEY(tenant_id,anchor_id) REFERENCES b11_anchor(tenant_id,account_id)
);
ALTER TABLE continuous_paper ENABLE ROW LEVEL SECURITY;
ALTER TABLE continuous_paper FORCE ROW LEVEL SECURITY;
CREATE POLICY scoped ON continuous_paper USING(
 tenant_id=ta.tenant_key() AND (account_id=ta.account_key() OR anchor_id=ta.account_key())
 AND controller=ta.member_key() AND ta.authorized()
);

-- Continuous wallets are visible only through their worker/control contract.
CREATE POLICY continuous_legacy_visibility ON futures_api_resource AS RESTRICTIVE FOR SELECT
 USING(selection->>'runtime' IS DISTINCT FROM 'continuous-futures.1');

CREATE FUNCTION continuous_metrics(opening numeric) RETURNS jsonb
LANGUAGE sql SET search_path=pg_catalog,ta,pg_temp AS $$
 WITH samples AS (
   SELECT cursor,(result#>>'{projection,equityUSD}')::numeric eq
   FROM linear_run_event WHERE tenant_id=tenant_key() AND account_id=account_key()
 ), peak AS (
   SELECT eq,greatest(opening,max(eq) OVER (ORDER BY cursor)) high FROM samples
 ), latest AS (
   SELECT result->'projection' p FROM linear_run_event
   WHERE tenant_id=tenant_key() AND account_id=account_key() ORDER BY cursor DESC LIMIT 1
 ), executions AS (
   SELECT f.fill_id, f.fee, f.lots, f.price, o.order_id, o.reducing, o.side, o.accepted_mark, o.state
   FROM linear_fill f JOIN linear_order o USING(tenant_id,account_id,order_id)
   WHERE f.tenant_id=tenant_key() AND f.account_id=account_key()
 ), gross_by_fill AS (
   SELECT m.close_id,sum(m.gross) gross,sum(o.fee*m.lots/o.lots) opening_fees
   FROM linear_match m JOIN executions o ON o.fill_id=m.open_id
   WHERE m.tenant_id=tenant_key() AND m.account_id=account_key() GROUP BY m.close_id
 ), trades AS (
   SELECT sum(m.gross-m.opening_fees-e.fee) net
   FROM executions e JOIN gross_by_fill m ON m.close_id=e.fill_id WHERE e.reducing AND e.state IN ('complete','canceled') GROUP BY order_id
 )
 SELECT jsonb_build_object(
   'netPnlUSD',(SELECT trim_scale((p->>'equityUSD')::numeric-opening)::text FROM latest),
   'feesUSD',(SELECT trim_scale(coalesce(sum(fee),0))::text FROM executions),
   'fundingUSD',coalesce((SELECT p#>>'{perpetualRisk,fundingUSD}' FROM latest),'0'),
   'drawdown',(SELECT trim_scale(round(max((high-eq)/nullif(high,0)),8))::text FROM peak),
   'closedOrderCount',(SELECT count(*) FROM trades),
   'winRate',(SELECT trim_scale(round(count(*) FILTER(WHERE net>0)::numeric/nullif(count(*),0),8))::text FROM trades),
   'profitFactor',(SELECT trim_scale(round(coalesce(sum(net) FILTER(WHERE net>0),0)/nullif(-sum(net) FILTER(WHERE net<0),0),8))::text FROM trades),
   'averageAdverseSlippage',(SELECT trim_scale(round(sum(side*(price-accepted_mark)*lots)/nullif(sum(lots),0),8))::text FROM executions)
 );
$$;

CREATE OR REPLACE FUNCTION futures_api_enroll(rid uuid,p jsonb) RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a uuid:=account_key(); terms jsonb:=p->'terms'; m jsonb:=p->'manifest'; s linear_spec; sr text:=terms->>'revision';
 mode_ mode_code; opening_ numeric;
BEGIN
 SELECT mode INTO STRICT mode_ FROM environment;
 opening_:=linear_cents(p->'openingUSD');
 IF m->>'mode' IS DISTINCT FROM mode_::text OR m->>'initialRevision' IS DISTINCT FROM sr OR (opening_<>3200 AND NOT coalesce(
   mode_='PAPER' AND p#>>'{selection,runtime}'='continuous-futures.1' AND m ? 'cadence' AND opening_ BETWEEN 3200 AND 100000,false))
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

CREATE FUNCTION continuous_control(op text,rid uuid,worker_ uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account; job continuous_paper; run linear_run; stamp timestamptz:=clock_timestamp(); opening numeric;
BEGIN
 IF (SELECT mode FROM environment)<>'PAPER' THEN RAISE EXCEPTION 'offline paper required' USING ERRCODE='42501'; END IF;
 IF op IN ('enroll','start','pause','resume','stop','list') THEN
  PERFORM b11_fence();
  SELECT * INTO STRICT a FROM account WHERE tenant_id=tenant_key() AND account_id=account_key() AND provider_id='fixture' FOR UPDATE;
  IF NOT EXISTS(SELECT FROM b11_anchor WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND controller=member_key())
   THEN RAISE EXCEPTION 'continuous anchor denied' USING ERRCODE='42501'; END IF;
  IF op='list' THEN
   RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',account_id,'state',desired,'started',started)
    ORDER BY account_id),'[]') FROM continuous_paper WHERE tenant_id=a.tenant_id AND anchor_id=a.account_id);
  END IF;
  IF op='enroll' THEN
   IF (SELECT count(*) FROM continuous_paper WHERE tenant_id=a.tenant_id AND anchor_id=a.account_id)>=8
    OR p#>>'{manifest,initialRevision}' IS DISTINCT FROM 'synthetic.crypto.1' OR p#>>'{manifest,cadence,step}' IS NULL
    THEN RAISE EXCEPTION 'continuous enrollment denied'; END IF;
   opening:=linear_cents(p->'capital');
   IF opening<3200 OR opening>100000 THEN RAISE EXCEPTION 'continuous capital outside local bounds'; END IF;
   PERFORM futures_api_enroll(rid,jsonb_set(jsonb_set(p,'{selection}','{"runtime":"continuous-futures.1"}'),
     '{openingUSD}',to_jsonb(trim_scale(opening)::text)));
  PERFORM set_config('ta.account_id',rid::text,true);
   INSERT INTO continuous_paper(tenant_id,account_id,anchor_id,controller,capital) VALUES(a.tenant_id,rid,a.account_id,member_key(),opening);
   RETURN jsonb_build_object('id',rid,'state','stopped');
  END IF;
  SELECT * INTO STRICT job FROM continuous_paper WHERE tenant_id=a.tenant_id AND anchor_id=a.account_id AND account_id=rid FOR UPDATE;
  IF NOT ((op='start' AND job.desired='stopped') OR (op='pause' AND job.desired='running') OR
          (op='resume' AND job.desired='paused') OR op='stop') THEN RAISE EXCEPTION 'continuous lifecycle conflict'; END IF;
  UPDATE continuous_paper SET desired=CASE op WHEN 'pause' THEN 'paused' WHEN 'stop' THEN 'stopped' ELSE 'running' END,
   started=started OR op='start',worker=NULL,epoch=epoch+1,expires=NULL,next_due=stamp
   WHERE tenant_id=a.tenant_id AND account_id=rid RETURNING * INTO job;
  IF op IN ('pause','stop') THEN
   PERFORM set_config('ta.account_id',rid::text,true);
   UPDATE futures_api_state SET cancel_opening=true WHERE tenant_id=a.tenant_id AND account_id=rid;
  END IF;
  RETURN jsonb_build_object('id',rid,'state',job.desired);
 END IF;
 IF op NOT IN ('claim','done','status','metrics','heartbeat') OR rid IS DISTINCT FROM account_key()
 THEN RAISE EXCEPTION 'continuous command denied' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT job FROM continuous_paper WHERE tenant_id=tenant_key() AND account_id=rid;
 PERFORM set_config('ta.account_id',job.anchor_id::text,true);
 PERFORM b11_fence();
 PERFORM set_config('ta.account_id',rid::text,true);
 SELECT * INTO STRICT job FROM continuous_paper WHERE tenant_id=tenant_key() AND account_id=rid FOR UPDATE;
 SELECT * INTO STRICT run FROM linear_run WHERE tenant_id=job.tenant_id AND account_id=rid;
 IF op='status' THEN
  RETURN jsonb_build_object('cursor',run.cursor,'manifest',run.manifest,'state',job.desired,'projection',
    linear_read((SELECT cut FROM linear_wallet WHERE tenant_id=job.tenant_id AND account_id=rid)));
 END IF;
 IF op='metrics' THEN
  RETURN continuous_metrics(job.capital);
 END IF;
 IF op='heartbeat' THEN
  UPDATE continuous_paper SET expires=stamp+interval '15 seconds'
   WHERE tenant_id=job.tenant_id AND account_id=rid AND worker=worker_ AND epoch=(p->>'epoch')::bigint AND expires>stamp;
  IF NOT FOUND THEN RAISE EXCEPTION 'continuous lease expired' USING ERRCODE='42501'; END IF;
  RETURN '{}'::jsonb;
 END IF;
 IF op='done' THEN
  UPDATE continuous_paper SET worker=NULL, expires=NULL,next_due=stamp+CASE WHEN p->>'failed'='true' THEN interval '2 seconds' ELSE interval '100 milliseconds' END
   WHERE tenant_id=job.tenant_id AND account_id=rid AND worker=worker_ AND epoch=(p->>'epoch')::bigint;
  RETURN '{}'::jsonb;
 END IF;
 IF NOT job.started OR job.next_due>stamp OR job.expires>stamp OR worker_ IS NULL THEN RETURN NULL; END IF;
 UPDATE continuous_paper SET worker=worker_,epoch=epoch+1,expires=stamp+interval '15 seconds'
  WHERE tenant_id=job.tenant_id AND account_id=rid RETURNING * INTO job;
 RETURN jsonb_build_object('cursor',run.cursor,'manifest',run.manifest,'epoch',job.epoch::text);
END $$;

CREATE FUNCTION continuous_fence(worker_ uuid,epoch_ bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE job continuous_paper;
BEGIN
 SELECT * INTO STRICT job FROM continuous_paper WHERE tenant_id=tenant_key() AND account_id=account_key();
 PERFORM set_config('ta.account_id',job.anchor_id::text,true);
 PERFORM b11_fence();
 PERFORM set_config('ta.account_id',job.account_id::text,true);
 SELECT * INTO STRICT job FROM continuous_paper WHERE tenant_id=tenant_key() AND account_id=account_key() FOR UPDATE;
 IF NOT job.started OR job.worker IS DISTINCT FROM worker_ OR job.epoch IS DISTINCT FROM epoch_
  OR job.expires IS NULL OR job.expires<=clock_timestamp()
 THEN RAISE EXCEPTION 'continuous lease expired' USING ERRCODE='42501'; END IF;
 -- Transaction-local values are checked against the locked database lease again at entry.
 PERFORM set_config('ta.continuous_worker',worker_::text,true);
 PERFORM set_config('ta.continuous_epoch',epoch_::text,true);
END $$;

CREATE OR REPLACE FUNCTION linear_run_start_v1(eid uuid, event jsonb, expected integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=linear_lock(); r linear_run; prior linear_run_event; w linear_wallet; t bigint;
BEGIN
 SELECT * INTO STRICT r FROM linear_run WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 SELECT * INTO prior FROM linear_run_event WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND event_id=eid;
 IF FOUND THEN
  IF prior.document IS DISTINCT FROM event OR prior.result IS NULL
  THEN RAISE EXCEPTION 'strategy event identity conflict' USING ERRCODE='23505'; END IF;
  RETURN jsonb_build_object('duplicate',true,'result',prior.result);
 END IF;
 SELECT * INTO STRICT w FROM linear_wallet WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 t:=(event->>'at')::bigint;
 IF eid IS NULL OR jsonb_typeof(event) IS DISTINCT FROM 'object' OR octet_length(event::text)>16384
  OR t IS NULL OR t<=w.cut OR t>9007199168340991 OR expected IS DISTINCT FROM r.cursor OR (r.cursor>=4096 AND NOT (r.manifest ? 'cadence'))
  OR (event->>'kind'='quote' AND coalesce((event->>'effectiveAt')::bigint<=w.cut,true))
  OR event->>'revision' IS DISTINCT FROM w.revision
  OR r.manifest->>'mode' IS DISTINCT FROM a.mode::text
 THEN RAISE EXCEPTION 'strategy cursor, clock or instrument conflict' USING ERRCODE='P0412'; END IF;
 -- The current PostgreSQL transaction owns the one mutable event row.
 INSERT INTO linear_run_event VALUES(a.tenant_id,a.account_id,eid,r.cursor,t,event,NULL,NULL,false);
 RETURN jsonb_build_object('duplicate',false,'manifest',r.manifest,'runId',r.run_id,'attribution',r.attribution,
  'checkpoint',r.checkpoint,'projection',linear_read(t));
END $$;

ALTER FUNCTION linear_run_start(uuid,jsonb,integer) RENAME TO linear_run_start_api;
CREATE FUNCTION linear_run_start(eid uuid,e jsonb,expected integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE job continuous_paper; child uuid:=account_key(); r jsonb; cancel_opening_ boolean;
BEGIN
 SELECT * INTO job FROM continuous_paper WHERE tenant_id=tenant_key() AND account_id=child;
 IF NOT FOUND THEN RETURN linear_run_start_api(eid,e,expected); END IF;
 PERFORM set_config('ta.account_id',job.anchor_id::text,true);
 PERFORM b11_fence();
 PERFORM set_config('ta.account_id',child::text,true);
 PERFORM continuous_fence(nullif(current_setting('ta.continuous_worker',true),'')::uuid,
                         nullif(current_setting('ta.continuous_epoch',true),'')::bigint);
 IF job.desired<>'running' THEN
  -- The existing linear gate considers this flag for administrative cancellations.
  UPDATE futures_api_state SET desired='paused' WHERE tenant_id=tenant_key() AND account_id=child;
 ELSE
  UPDATE futures_api_state SET desired='running' WHERE tenant_id=tenant_key() AND account_id=child;
 END IF;
 IF e->>'id' IS DISTINCT FROM ('continuous:'||expected) OR NOT coalesce(e->>'kind' IN ('quote','bar','funding'),false) THEN RAISE EXCEPTION 'continuous source rejected'; END IF;
 r:=linear_run_start_v1(eid,e,expected);
 SELECT cancel_opening INTO STRICT cancel_opening_ FROM futures_api_state WHERE tenant_id=tenant_key() AND account_id=child;
 RETURN r||jsonb_build_object('entriesEnabled',job.desired='running','cancelOpening',cancel_opening_);
END $$;

ALTER FUNCTION linear_run_action(uuid,text,uuid,jsonb) RENAME TO linear_run_action_api;
CREATE FUNCTION linear_run_action(eid uuid,op text,cid uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
BEGIN
 IF op='reserve' AND p->>'side'='short' AND p->'reduceOnly' IS DISTINCT FROM 'true'::jsonb
    AND EXISTS(SELECT FROM continuous_paper WHERE tenant_id=tenant_key() AND account_id=account_key())
 THEN RAISE EXCEPTION 'continuous short opening denied' USING ERRCODE='42501'; END IF;
 RETURN linear_run_action_api(eid,op,cid,p);
END $$;

DO $$ DECLARE w text:=current_database()||'_linear_writer'; s text:=current_database()||'_linear'; f regprocedure;
BEGIN
 EXECUTE format('GRANT SELECT,INSERT,UPDATE ON continuous_paper TO %I',w);
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',w);
 EXECUTE format('REVOKE EXECUTE ON FUNCTION linear_run_start_api(uuid,jsonb,integer),linear_run_action_api(uuid,text,uuid,jsonb) FROM %I',s);
 FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='ta' AND p.proname IN ('continuous_metrics','continuous_control','continuous_fence','linear_run_start','linear_run_action')
 LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  EXECUTE format('ALTER FUNCTION %s OWNER TO %I',f,w);
  IF f::text NOT LIKE 'continuous_metrics%' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I',f,s); END IF;
 END LOOP;
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',w);
END $$;
