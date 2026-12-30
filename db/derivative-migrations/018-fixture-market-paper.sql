SET LOCAL search_path=ta,pg_catalog;
-- Dedicated offline profile. Neither legacy API enrollment nor a browser
-- can override these terms or select the execution environment.
INSERT INTO linear_spec VALUES('fixture.btc.paper.1','crypto',0.5,1,0.001,'USD','positive',
 10000,100000,9007199254740991,500,250,1,0.059,4,'usd-18.1');
INSERT INTO perpetual_spec VALUES('fixture.btc.paper.1','synthetic-perpetual.1',28800000,0.25);

ALTER FUNCTION continuous_control(text,uuid,uuid,jsonb) RENAME TO continuous_control_v1;
CREATE FUNCTION continuous_control(op text,rid uuid,worker_ uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE anchor uuid:=account_key(); opening numeric; m jsonb:=p->'manifest'; jobs jsonb; report jsonb;
BEGIN
 IF op='compare' THEN
  report:=continuous_control_v1('status',rid,NULL,'{}');
  IF report#>>'{manifest,version}' IS DISTINCT FROM 'fixture-market.1' THEN RAISE EXCEPTION 'fixture wallet required'; END IF;
  RETURN report||jsonb_build_object('metrics',continuous_control_v1('metrics',rid,NULL,'{}'),
    'signals',(SELECT count(*) FROM linear_run_event WHERE tenant_id=tenant_key() AND account_id=rid AND decision->>'kind'='target'),
    'orders',(SELECT count(*) FROM linear_order WHERE tenant_id=tenant_key() AND account_id=rid),
    'simulatedFills',(SELECT count(*) FROM linear_fill WHERE tenant_id=tenant_key() AND account_id=rid),
    'feed',(SELECT CASE WHEN checkpoint#>>'{quote,effectiveAt}' IS NULL THEN 'unavailable'
       WHEN report#>>'{projection,valuation}'='fresh' THEN 'mock_fresh' ELSE 'stale' END
       FROM linear_run WHERE tenant_id=tenant_key() AND account_id=rid),
    'protection',(SELECT checkpoint->'stop' FROM linear_run WHERE tenant_id=tenant_key() AND account_id=rid));
 END IF;
 IF op IS DISTINCT FROM 'enrollFixture' THEN RETURN continuous_control_v1(op,rid,worker_,p); END IF;
 -- Locks and verifies the PAPER anchor, membership and controller.
 jobs:=continuous_control_v1('list',NULL,NULL,'{}');
 opening:=linear_cents(p->'capital');
 IF jsonb_array_length(jobs)>=8 OR opening NOT BETWEEN 3200 AND 100000 OR
   m->>'mode' IS DISTINCT FROM 'PAPER' OR m->>'initialRevision' IS DISTINCT FROM 'fixture.btc.paper.1'
   OR m->>'version' IS DISTINCT FROM 'fixture-market.1'
   OR NOT coalesce(m->>'variant' ~ '^TA-00[1-4][.]futures@1$',false)
   OR NOT coalesce(m#>>'{cadence,resolution}' IN ('1m','5m','15m','30m','1h','1d'),false)
   OR octet_length(m::text)>4096 THEN RAISE EXCEPTION 'fixture enrollment denied'; END IF;
 PERFORM set_config('ta.account_id',rid::text,true);
 INSERT INTO account(tenant_id,account_id,mode,provider_id,identity_fingerprint,position_mode,base_ccy,state)
 VALUES(tenant_key(),rid,'PAPER','fixture-linear-v1',encode(sha256(convert_to(rid::text,'UTF8')),'hex'),'netted','USD','ready');
 INSERT INTO account_grant VALUES(tenant_key(),rid,member_key());
 INSERT INTO linear_wallet(tenant_id,account_id,controller,revision) VALUES(tenant_key(),rid,member_key(),'fixture.btc.paper.1');
 INSERT INTO perpetual_wallet(tenant_id,account_id,next_cut) VALUES(tenant_key(),rid,1728000000100);
 PERFORM linear_apply_v2('deposit',gen_random_uuid(),1,jsonb_build_object('amount',opening::text));
 INSERT INTO linear_run(tenant_id,account_id,run_id,attribution,manifest) VALUES(tenant_key(),rid,rid,rid,m);
 INSERT INTO futures_api_state(tenant_id,account_id,anchor_id,desired,dataset,opening)
 VALUES(tenant_key(),rid,anchor,'stopped','["fixture-market.1"]',opening);
 INSERT INTO continuous_paper(tenant_id,account_id,anchor_id,controller,capital)
 VALUES(tenant_key(),rid,anchor,member_key(),opening);
 RETURN jsonb_build_object('id',rid,'state','stopped');
END $$;

DO $$ DECLARE w text:=current_database()||'_linear_writer'; s text:=current_database()||'_linear';
BEGIN
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',w);
 EXECUTE format('ALTER FUNCTION continuous_control(text,uuid,uuid,jsonb) OWNER TO %I',w);
 REVOKE ALL ON FUNCTION continuous_control(text,uuid,uuid,jsonb) FROM PUBLIC;
 EXECUTE format('REVOKE EXECUTE ON FUNCTION continuous_control_v1(text,uuid,uuid,jsonb) FROM %I',s);
 EXECUTE format('GRANT EXECUTE ON FUNCTION continuous_control(text,uuid,uuid,jsonb) TO %I',s);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',w);
END $$;

-- Retain 015 admission/cancellation checks. Only this isolated revision uses
-- the new fee and liquidity proof instead of the legacy constant fill charge.
CREATE OR REPLACE FUNCTION linear_run_action(eid uuid,op text,cid uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE job continuous_paper; e linear_run_event; o linear_order; px numeric; qty integer; doc jsonb;
BEGIN
 SELECT * INTO job FROM continuous_paper WHERE tenant_id=tenant_key() AND account_id=account_key();
 IF FOUND AND EXISTS(SELECT FROM linear_wallet WHERE tenant_id=job.tenant_id AND account_id=job.account_id
      AND revision='fixture.btc.paper.1') THEN
  e:=linear_run_pending(eid); doc:=e.document;
  IF doc->>'source' IS DISTINCT FROM 'fixture-market.1' OR job.expires IS NULL OR job.expires<=clock_timestamp()
    THEN RAISE EXCEPTION 'fixture source or lease unavailable'; END IF;
  IF op='fill' THEN
   SELECT * INTO STRICT o FROM linear_order WHERE tenant_id=job.tenant_id AND account_id=job.account_id AND order_id=(p->>'orderId')::uuid;
   qty:=(p->>'lots')::integer;
   px:=(CASE WHEN o.side=1 THEN doc->>'ask' ELSE doc->>'bid' END)::numeric+o.side*0.5;
   IF e.cut>=o.expires OR NOT EXISTS(
       SELECT FROM perpetual_wallet pw JOIN linear_wallet w USING(tenant_id,account_id)
       WHERE pw.tenant_id=job.tenant_id AND pw.account_id=job.account_id
        AND pw.source_cut=(doc->>'effectiveAt')::bigint AND w.mark_cut=pw.source_cut
        AND pw.index_price=(doc->>'index')::numeric AND w.mark=(doc->>'mark')::numeric
        AND (o.reducing OR (pw.phase='clear' AND pw.cancel_order IS NULL AND pw.next_cut>e.cut)))
      OR e.matched OR doc->>'kind' IS DISTINCT FROM 'quote' OR px IS NULL OR
      (p->>'price')::numeric IS DISTINCT FROM px OR (p->>'fee')::numeric IS DISTINCT FROM px*qty*0.00000059
      OR (p->>'effectiveCut')::bigint IS DISTINCT FROM (doc->>'effectiveAt')::bigint
      OR NOT coalesce((doc->>'bookAt')::bigint>o.prepare_cut AND (doc->>'bookAt')::bigint<=(doc->>'effectiveAt')::bigint
        AND e.cut-(doc->>'bookAt')::bigint<5000 AND qty BETWEEN 1 AND
          (CASE WHEN o.side=1 THEN doc->>'askLots' ELSE doc->>'bidLots' END)::integer,false)
      OR (NOT o.reducing AND (job.desired<>'running' OR EXISTS(SELECT FROM futures_api_state
          WHERE tenant_id=job.tenant_id AND account_id=job.account_id AND cancel_opening)))
   THEN RAISE EXCEPTION 'invalid fixture match'; END IF;
   UPDATE linear_run_event SET matched=true WHERE tenant_id=job.tenant_id AND account_id=job.account_id AND event_id=eid;
   RETURN linear_apply_v2(op,cid,e.cut,p);
  END IF;
  IF op IN ('perpFund','perpFixing') AND doc->>'proof' IS DISTINCT FROM 'mock-final.1'
   THEN RAISE EXCEPTION 'unconfirmed fixing'; END IF;
  IF op='reserve' AND p->'reduceOnly' IS DISTINCT FROM 'true'::jsonb AND
    (job.desired<>'running' OR NOT EXISTS(SELECT FROM linear_run r WHERE r.account_id=job.account_id AND r.tenant_id=job.tenant_id
       AND (p->>'side'='long' OR r.manifest->>'variant'<>'TA-003.futures@1')
       AND jsonb_array_length(r.checkpoint->'bars')=192 AND r.checkpoint#>>'{desired,decisionId}'=p->>'decisionId'))
   THEN RAISE EXCEPTION 'fixture entry fenced'; END IF;
 ELSIF job.account_id IS NOT NULL AND op='reserve' AND p->>'side'='short' AND p->'reduceOnly' IS DISTINCT FROM 'true'::jsonb
 THEN RAISE EXCEPTION 'continuous short opening denied' USING ERRCODE='42501'; END IF;
 RETURN linear_run_action_api(eid,op,cid,p);
END $$;
