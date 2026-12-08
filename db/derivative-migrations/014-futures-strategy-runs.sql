SET LOCAL search_path=ta,pg_catalog;

CREATE TABLE linear_run (
 tenant_id uuid, account_id uuid, run_id uuid NOT NULL, attribution uuid NOT NULL,
 manifest jsonb NOT NULL CHECK(jsonb_typeof(manifest)='object'), cursor integer NOT NULL DEFAULT 0 CHECK(cursor>=0),
 checkpoint jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(checkpoint)='object'),
 PRIMARY KEY(tenant_id,account_id), FOREIGN KEY(tenant_id,account_id) REFERENCES linear_wallet
);

CREATE TABLE linear_run_event (
 tenant_id uuid, account_id uuid, event_id uuid, cursor integer NOT NULL, cut bigint NOT NULL,
 document jsonb NOT NULL, decision jsonb, result jsonb, matched boolean NOT NULL DEFAULT false,
 PRIMARY KEY(tenant_id,account_id,event_id), UNIQUE(tenant_id,account_id,cursor),
 FOREIGN KEY(tenant_id,account_id) REFERENCES linear_run
);

-- Historical orders retain dated identity if the wallet rolls while flat.
ALTER TABLE linear_order ADD COLUMN strategy_revision text REFERENCES linear_spec;

DO $$ DECLARE rel text; BEGIN
 FOREACH rel IN ARRAY ARRAY['linear_run','linear_run_event'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',rel);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',rel);
  EXECUTE format('CREATE POLICY scoped ON %I USING(tenant_id=ta.tenant_key() AND account_id=ta.account_key() AND ta.authorized())',rel);
 END LOOP;
END $$;

ALTER FUNCTION linear_apply(text,uuid,bigint,jsonb) RENAME TO linear_apply_v2;
CREATE FUNCTION linear_apply(op text,id uuid,at_cut bigint,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=linear_lock();
BEGIN
 IF EXISTS(SELECT FROM linear_run WHERE tenant_id=a.tenant_id AND account_id=a.account_id)
 THEN RAISE EXCEPTION 'strategy wallet requires scoped event transaction' USING ERRCODE='42501'; END IF;
 RETURN linear_apply_v2(op,id,at_cut,p);
END $$;

CREATE FUNCTION linear_run_start(eid uuid, event jsonb, expected integer) RETURNS jsonb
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
  OR t IS NULL OR t<=w.cut OR t>9007199168340991 OR expected IS DISTINCT FROM r.cursor OR r.cursor>=4096
  OR (event->>'kind'='quote' AND coalesce((event->>'effectiveAt')::bigint<=w.cut,true))
  OR event->>'revision' IS DISTINCT FROM w.revision
  OR r.manifest->>'mode' IS DISTINCT FROM a.mode::text
 THEN RAISE EXCEPTION 'strategy cursor, clock or instrument conflict' USING ERRCODE='P0412'; END IF;
 -- The current PostgreSQL transaction owns the one mutable event row.
 INSERT INTO linear_run_event VALUES(a.tenant_id,a.account_id,eid,r.cursor,t,event,NULL,NULL,false);
 RETURN jsonb_build_object('duplicate',false,'manifest',r.manifest,'runId',r.run_id,'attribution',r.attribution,
  'checkpoint',r.checkpoint,'projection',linear_read(t));
END $$;

CREATE FUNCTION linear_run_pending(eid uuid) RETURNS linear_run_event
LANGUAGE plpgsql SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE e linear_run_event;
BEGIN
 SELECT x.* INTO STRICT e FROM linear_run_event x JOIN linear_run r USING(tenant_id,account_id,cursor)
 WHERE x.tenant_id=tenant_key() AND x.account_id=account_key() AND x.event_id=eid AND x.result IS NULL;
 RETURN e;
END $$;

CREATE FUNCTION linear_run_action(eid uuid, op text, cid uuid, payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=linear_lock(); e linear_run_event:=linear_run_pending(eid); w linear_wallet; r linear_run;
 s linear_spec; next_spec linear_spec; output jsonb; successor text; oid uuid;
 pinned jsonb; available_ bigint; signed_ integer; wanted integer; dir integer; o linear_order;
BEGIN
 SELECT * INTO STRICT w FROM linear_wallet WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 SELECT * INTO STRICT r FROM linear_run WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 IF op='read' THEN RETURN linear_read(e.cut); END IF;
 IF op='roll' THEN
  SELECT * INTO STRICT s FROM linear_spec WHERE revision=w.revision;
  successor:=r.manifest->'successors'->>s.revision;
  SELECT * INTO STRICT next_spec FROM linear_spec WHERE revision=successor;
  IF e.document->>'kind' IS DISTINCT FROM 'roll' OR e.document->>'successor' IS DISTINCT FROM successor
   OR s.expiry>e.cut OR next_spec.expiry<=e.cut OR next_spec.market<>s.market
   OR (s.currency,s.tick,s.lot,s.multiplier,s.domain) IS DISTINCT FROM
      (next_spec.currency,next_spec.tick,next_spec.lot,next_spec.multiplier,next_spec.domain)
   OR EXISTS(SELECT FROM perpetual_spec WHERE revision IN (s.revision,next_spec.revision))
   OR EXISTS(SELECT FROM linear_lot WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND remaining>0)
   OR EXISTS(SELECT FROM linear_order WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND state IN ('reserved','submitting','unknown'))
  THEN RAISE EXCEPTION 'roll requires confirmed flat dated wallet'; END IF;
  UPDATE linear_wallet SET revision=successor,mark=NULL,mark_cut=NULL WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
  PERFORM perpetual_event('linear.roll',jsonb_build_object('oldRevision',s.revision,'newRevision',successor,'eventId',eid));
  RETURN jsonb_build_object('recorded',true);
 END IF;
 IF op NOT IN ('reserve','prepare','fill','terminal','cancel','mark','perpObserve','perpMonitor','perpFixing','perpFund','perpLiquidate','expire')
 THEN RAISE EXCEPTION 'unsupported strategy lane operation'; END IF;
 IF op='reserve' AND (payload->>'attribution')::uuid IS DISTINCT FROM r.attribution
 THEN RAISE EXCEPTION 'strategy attribution mismatch' USING ERRCODE='42501'; END IF;
 IF (op IN ('reserve','prepare','fill','mark','perpObserve','perpLiquidate') AND e.document->>'kind' IS DISTINCT FROM 'quote')
 OR (op IN ('perpFund','perpFixing') AND e.document->>'kind' IS DISTINCT FROM 'funding')
 OR (op='expire' AND e.document->>'kind' IS DISTINCT FROM 'expiry')
 THEN RAISE EXCEPTION 'wrong synthetic event lane'; END IF;
 IF op='reserve' AND payload->'reduceOnly' IS DISTINCT FROM 'true'::jsonb THEN
  SELECT decision,cut INTO pinned,available_ FROM linear_run_event
  WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND cursor<e.cursor
  AND decision->>'id'=payload->>'decisionId';
  SELECT coalesce(sum(remaining*side),0) INTO signed_ FROM linear_lot
  WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND remaining>0;
  wanted:=(pinned->>'lots')::integer;
  dir:=CASE payload->>'side' WHEN 'long' THEN 1 WHEN 'short' THEN -1 END;
  IF pinned->>'kind' IS DISTINCT FROM 'target' OR pinned->>'revision' IS DISTINCT FROM w.revision
   OR coalesce((pinned->>'expires')::bigint<=e.cut,true) OR coalesce(available_>=(e.document->>'effectiveAt')::bigint,true)
   OR sign(wanted-signed_) IS DISTINCT FROM dir::numeric
   OR abs(wanted-signed_) IS DISTINCT FROM (payload->>'lots')::integer
   OR (CASE WHEN dir=1 THEN e.document->>'ask' ELSE e.document->>'bid' END) IS DISTINCT FROM payload->>'limit'
  THEN RAISE EXCEPTION 'opening intent does not match committed strategy target' USING ERRCODE='42501'; END IF;
 END IF;
 IF (op='mark' AND payload->>'price' IS DISTINCT FROM e.document->>'mark')
 OR (op='perpObserve' AND (payload->>'mark',payload->>'index',payload->>'effectiveCut') IS DISTINCT FROM
    (e.document->>'mark',e.document->>'index',e.document->>'effectiveAt'))
 OR (op='perpFixing' AND (payload->>'index',payload->>'rate',payload->>'cutoff') IS DISTINCT FROM
    (e.document->>'index',e.document->>'rate',e.document->>'cutoff'))
 OR (op='perpFund' AND payload->>'cutoff' IS DISTINCT FROM e.document->>'cutoff')
 OR (op='expire' AND payload->>'price' IS DISTINCT FROM e.document->>'settle')
 THEN RAISE EXCEPTION 'financial observation does not match source event'; END IF;
 IF op='fill' THEN
  SELECT * INTO STRICT o FROM linear_order WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=(payload->>'orderId')::uuid;
  IF e.matched OR (payload->>'fee')::numeric IS DISTINCT FROM (r.manifest->>'feePerLot')::numeric*(payload->>'lots')::integer
   OR (payload->>'effectiveCut')::bigint IS DISTINCT FROM (e.document->>'effectiveAt')::bigint
   OR payload->>'price' IS DISTINCT FROM (CASE WHEN o.side=1 THEN e.document->>'ask' ELSE e.document->>'bid' END)
   OR coalesce((payload->>'lots')::integer> (CASE WHEN o.side=1 THEN e.document->>'askLots' ELSE e.document->>'bidLots' END)::integer,true)
  THEN RAISE EXCEPTION 'fill outside declared raw event liquidity'; END IF;
  UPDATE linear_run_event SET matched=true WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND event_id=eid;
 END IF;
 BEGIN
  output:=linear_apply_v2(op,cid,e.cut,payload);
 EXCEPTION WHEN raise_exception THEN
  IF op<>'reserve' OR SQLERRM NOT IN ('insufficient futures margin','perpetual opening admission fenced',
    'flat or capacity gate','futures admission precondition','perpetual prices unavailable')
  THEN RAISE; END IF;
  RETURN jsonb_build_object('state','denied','reason',SQLERRM);
 END;
 IF op='mark' THEN
  UPDATE linear_wallet SET mark_cut=(e.document->>'effectiveAt')::bigint WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 END IF;
 IF op IN ('reserve','perpLiquidate') THEN
  oid:=(output->>'orderId')::uuid;
  UPDATE linear_order SET strategy_revision=w.revision
  WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
 END IF;
 RETURN output;
END $$;

CREATE FUNCTION linear_run_finish(eid uuid, next_state jsonb, decision_ jsonb, result_ jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=linear_lock(); e linear_run_event:=linear_run_pending(eid);
BEGIN
 IF jsonb_typeof(next_state) IS DISTINCT FROM 'object' OR octet_length(next_state::text)>262144
 OR jsonb_typeof(result_) IS DISTINCT FROM 'object'
 OR (decision_ IS NOT NULL AND e.document->>'kind' IS DISTINCT FROM 'bar') THEN RAISE EXCEPTION 'invalid strategy checkpoint'; END IF;
 UPDATE linear_wallet SET cut=e.cut WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 UPDATE linear_run SET cursor=cursor+1,checkpoint=next_state WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 UPDATE linear_run_event SET decision=decision_,result=result_ WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND event_id=eid;
 RETURN result_;
END $$;

CREATE FUNCTION linear_run_sealed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM linear_run_event WHERE tenant_id=NEW.tenant_id AND account_id=NEW.account_id
  AND event_id=NEW.event_id AND result IS NOT NULL) THEN RAISE EXCEPTION 'unsealed strategy event'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER strategy_event_sealed AFTER INSERT ON linear_run_event
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION linear_run_sealed();

DO $$ DECLARE writer text:=current_database()||'_linear_writer'; service text:=current_database()||'_linear'; f regprocedure;
BEGIN
 EXECUTE format('GRANT SELECT ON linear_run,linear_run_event TO %I',writer);
 EXECUTE format('GRANT UPDATE(cursor,checkpoint) ON linear_run TO %I',writer);
 EXECUTE format('GRANT INSERT,UPDATE ON linear_run_event TO %I',writer);
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',writer);
 EXECUTE format('REVOKE EXECUTE ON FUNCTION linear_apply_v2(text,uuid,bigint,jsonb) FROM %I',service);
 FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='ta' AND p.proname IN ('linear_apply','linear_run_start','linear_run_pending','linear_run_action','linear_run_finish','linear_run_sealed')
 LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  EXECUTE format('ALTER FUNCTION %s OWNER TO %I',f,writer);
 END LOOP;
 EXECUTE format('GRANT EXECUTE ON FUNCTION linear_apply(text,uuid,bigint,jsonb),linear_run_start(uuid,jsonb,integer),linear_run_action(uuid,text,uuid,jsonb),linear_run_finish(uuid,jsonb,jsonb,jsonb) TO %I',service);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',writer);
END $$;
