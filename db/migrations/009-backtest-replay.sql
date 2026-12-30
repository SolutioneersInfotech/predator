SET LOCAL search_path=ta,pg_catalog;

CREATE TABLE b09_dataset (
 tenant_id uuid,content_hash digest_hex,document text NOT NULL,
 PRIMARY KEY(tenant_id,content_hash),FOREIGN KEY(tenant_id) REFERENCES tenant,
 CHECK(encode(sha256(convert_to(document,'UTF8')),'hex')=content_hash)
);
CREATE TABLE b09_run (
 tenant_id uuid,account_id uuid,run_id uuid,bot_id uuid NOT NULL,manifest text NOT NULL,input_hash digest_hex NOT NULL,
 cursor integer NOT NULL DEFAULT 0 CHECK(cursor>=0),checkpoint jsonb NOT NULL DEFAULT '{}',holder uuid,epoch bigint NOT NULL DEFAULT 0,
 lease_until timestamptz,checked_tx xid8,finance_version bigint NOT NULL DEFAULT 0,cancel_requested boolean NOT NULL DEFAULT false,
 PRIMARY KEY(tenant_id,account_id,run_id),
 FOREIGN KEY(tenant_id,account_id,run_id) REFERENCES backtest,
 FOREIGN KEY(tenant_id,account_id,bot_id) REFERENCES bot,
 CHECK(encode(sha256(convert_to(manifest,'UTF8')),'hex')=input_hash)
);
CREATE TABLE b09_cut (
 tenant_id uuid,account_id uuid,run_id uuid,cursor integer,event_hash digest_hex NOT NULL,economic jsonb NOT NULL,checkpoint_hash digest_hex NOT NULL,
 PRIMARY KEY(tenant_id,account_id,run_id,cursor),FOREIGN KEY(tenant_id,account_id,run_id) REFERENCES b09_run
);
DO $$ DECLARE rel text; BEGIN
 FOREACH rel IN ARRAY ARRAY['b09_dataset','b09_run','b09_cut'] LOOP
   EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',rel);
   EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',rel);
   EXECUTE format('CREATE POLICY scoped ON %I USING(tenant_id=ta.tenant_key()%s)',rel,
     CASE WHEN rel='b09_dataset' THEN '' ELSE ' AND account_id=ta.account_key() AND ta.authorized()' END);
 END LOOP;
END $$;
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON b09_dataset FOR EACH ROW EXECUTE FUNCTION refuse_change();
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON b09_cut FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE FUNCTION b09_create(rid uuid,bid uuid,manifest_text text,dataset_text text,config_digest text,code_digest text,limits jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE m jsonb:=manifest_text::jsonb; ds jsonb:=dataset_text::jsonb;
 mh text:=encode(sha256(convert_to(manifest_text,'UTF8')),'hex');
 dh text:=encode(sha256(convert_to(dataset_text,'UTF8')),'hex');
 sid uuid; cid uuid; mid uuid; pid uuid;
BEGIN
 IF current_database()<>'ta_backtest' OR (SELECT mode FROM environment)<>'BACKTEST'
 OR NOT EXISTS(SELECT FROM member u JOIN tenant t USING(tenant_id) WHERE u.tenant_id=tenant_key() AND u.user_id=member_key() AND u.state='active' AND t.state='active')
 THEN RAISE EXCEPTION 'BACKTEST fixture authority required' USING ERRCODE='42501'; END IF;
 IF octet_length(dataset_text)>2000000 OR octet_length(manifest_text)>20000 OR jsonb_typeof(ds)<>'array'
 OR jsonb_array_length(ds) NOT BETWEEN 1 AND 2000 OR m->>'mode' IS DISTINCT FROM 'BACKTEST' OR m->>'origin' IS DISTINCT FROM 'synthetic'
 OR m->>'version' IS DISTINCT FROM 'b09.1' OR m->>'datasetHash' IS DISTINCT FROM dh OR m->>'codeHash' IS DISTINCT FROM code_digest
 OR m->>'strategy' IS DISTINCT FROM 'CR-01@1' OR config_digest !~ '^[0-9a-f]{64}$' OR code_digest !~ '^[0-9a-f]{64}$'
 OR (m->>'openingUSD')::numeric NOT BETWEEN 100 AND 1000000 THEN RAISE EXCEPTION 'invalid synthetic manifest'; END IF;
 IF EXISTS(SELECT FROM b09_run WHERE tenant_id=tenant_key() AND account_id=account_key() AND run_id=rid AND input_hash=mh) THEN RETURN; END IF;
 INSERT INTO account(tenant_id,account_id,mode,provider_id,identity_fingerprint,position_mode,base_ccy,state)
 VALUES(tenant_key(),account_key(),'BACKTEST','fixture',encode(sha256(convert_to(account_key()::text,'UTF8')),'hex'),'netted','USD','ready');
 INSERT INTO account_grant VALUES(tenant_key(),account_key(),member_key());
 INSERT INTO b09_dataset VALUES(tenant_key(),dh,dataset_text) ON CONFLICT DO NOTHING;
 INSERT INTO family VALUES('CR-01-backtest','CR-01 synthetic replay') ON CONFLICT DO NOTHING;
 SELECT strategy_id INTO sid FROM strategy_version WHERE family_id='CR-01-backtest' AND version=code_digest;
 IF NOT FOUND THEN
   sid:=gen_random_uuid();
   INSERT INTO strategy_version VALUES(sid,'CR-01-backtest',code_digest,code_digest,'{}');
 END IF;
 SELECT config_id INTO cid FROM strategy_config WHERE tenant_id=tenant_key() AND strategy_id=sid AND config_hash=config_digest;
 IF NOT FOUND THEN
   cid:=gen_random_uuid();
   INSERT INTO strategy_config VALUES(tenant_key(),cid,sid,m->'params',config_digest);
 END IF;
 INSERT INTO manifest VALUES(tenant_key(),gen_random_uuid(),dh,'inline:b09_dataset',transaction_timestamp(),'synthetic-private',
   jsonb_build_object('origin','synthetic','clock','historical-replay')) ON CONFLICT(tenant_id,content_hash) DO NOTHING;
 SELECT manifest_id INTO mid FROM manifest WHERE tenant_id=tenant_key() AND content_hash=dh;
 INSERT INTO bot(tenant_id,account_id,bot_id,config_id,spec_id,desired,runtime,revision)
 VALUES(tenant_key(),account_key(),bid,cid,'a0500000-0000-4000-8000-000000000002','running','running',1);
 pid:=(limits->>'id')::uuid;
 INSERT INTO risk_policy VALUES(tenant_key(),account_key(),pid,1,limits,to_timestamp((limits#>>'{stamp,availableAt}')::bigint/1000.0),500,100,1);
 INSERT INTO experiment VALUES(tenant_key(),account_key(),rid,mid,cid,mh,m);
 INSERT INTO backtest VALUES(tenant_key(),account_key(),rid,rid,'BACKTEST','queued');
 INSERT INTO b09_run(tenant_id,account_id,run_id,bot_id,manifest,input_hash) VALUES(tenant_key(),account_key(),rid,bid,manifest_text,mh);
 PERFORM post_journal('b09:opening',jsonb_build_array(
   jsonb_build_object('book','available','ccy','USD','delta',m->>'openingUSD'),
   jsonb_build_object('book','external','ccy','USD','delta','-'||(m->>'openingUSD'))));
 UPDATE b09_run SET finance_version=(SELECT version FROM account WHERE tenant_id=tenant_key() AND account_id=account_key())
 WHERE tenant_id=tenant_key() AND account_id=account_key() AND run_id=rid;
END $$;

CREATE FUNCTION b09_claim(rid uuid,h uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=b08_lock(); r b09_run;
BEGIN
 IF a.mode<>'BACKTEST' OR h IS NULL THEN RAISE EXCEPTION 'replay mode required'; END IF;
 SELECT * INTO STRICT r FROM b09_run WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND run_id=rid FOR UPDATE;
 IF EXISTS(SELECT FROM backtest WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND run_id=rid AND state IN ('complete','failed','canceled'))
 THEN RETURN NULL; END IF;
 IF r.lease_until>clock_timestamp() AND r.holder<>h THEN RETURN NULL; END IF;
 UPDATE risk_stream SET expires_at=clock_timestamp() WHERE tenant_id=a.tenant_id AND account_id=a.account_id
 AND stream_key='strategy:'||r.bot_id AND holder IS DISTINCT FROM h;
 UPDATE b09_run SET holder=h,epoch=epoch+1,lease_until=clock_timestamp()+interval '30 seconds'
 WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND run_id=rid RETURNING * INTO r;
 RETURN r.epoch::text;
END $$;

CREATE FUNCTION b09_cancel(rid uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
BEGIN
 PERFORM b08_lock();
 IF NOT EXISTS(SELECT FROM b09_run WHERE tenant_id=tenant_key() AND account_id=account_key() AND run_id=rid)
 THEN RAISE EXCEPTION 'unknown replay'; END IF;
 UPDATE b09_run SET cancel_requested=true WHERE tenant_id=tenant_key() AND account_id=account_key() AND run_id=rid AND NOT cancel_requested
 AND EXISTS(SELECT FROM backtest WHERE tenant_id=tenant_key() AND account_id=account_key() AND run_id=rid AND state IN ('queued','running'));
 IF NOT FOUND THEN RETURN; END IF;
 PERFORM b08_event('b09.cancel.requested',jsonb_build_object('runId',rid));
END $$;

-- Trusted replay composition uses this fenced allowlist. The new role gets no
-- direct admission/dispatch/financial table privileges. Every call checks the
-- same immutable BACKTEST run and account before invoking existing boundaries.
CREATE FUNCTION b09_call(rid uuid,h uuid,e bigint,op text,p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=b08_lock(); r b09_run; value jsonb; resource_epoch bigint; event jsonb;
BEGIN
 SELECT * INTO STRICT r FROM b09_run WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND run_id=rid FOR UPDATE;
 IF a.mode<>'BACKTEST' OR current_database()<>'ta_backtest' OR h IS NULL OR e IS NULL OR r.holder IS DISTINCT FROM h OR r.epoch<>e
 OR r.lease_until<=clock_timestamp() THEN RAISE EXCEPTION 'STALE_REPLAY_FENCE' USING ERRCODE='42501'; END IF;
 IF op='fail' THEN
   UPDATE backtest SET state='failed' WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND run_id=rid AND state IN ('queued','running');
   IF NOT FOUND THEN RAISE EXCEPTION 'terminal replay'; END IF;
   UPDATE b09_run SET holder=NULL,lease_until=NULL,finance_version=(SELECT version FROM account WHERE tenant_id=a.tenant_id AND account_id=a.account_id) WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND run_id=rid;
   PERFORM b08_event('b09.failed',jsonb_build_object('runId',rid,'code','REPLAY_DISCREPANCY'));
   RETURN 'true';
 END IF;
 IF r.checked_tx IS DISTINCT FROM pg_current_xact_id() THEN
   IF op<>'read' THEN RAISE EXCEPTION 'replay must start with verified read'; END IF;
   IF a.version<>r.finance_version OR (r.cursor=0 AND r.checkpoint<>'{}'::jsonb) OR (r.cursor>0 AND
     NOT EXISTS(SELECT FROM b09_cut c WHERE c.tenant_id=a.tenant_id AND c.account_id=a.account_id AND c.run_id=rid
       AND c.cursor=r.cursor-1 AND c.checkpoint_hash=encode(sha256(convert_to(r.checkpoint::text,'UTF8')),'hex')))
   THEN RAISE EXCEPTION 'replay financial checkpoint mismatch'; END IF;
   IF r.cursor>0 AND (
      (SELECT count(*) FROM b08_work WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND lane<>'done')<>jsonb_array_length(r.checkpoint->'orders')
      OR EXISTS(SELECT FROM jsonb_array_elements(r.checkpoint->'orders') q WHERE NOT EXISTS(
        SELECT FROM venue_order o JOIN b08_work w USING(tenant_id,account_id,order_id) JOIN intent i USING(tenant_id,account_id,intent_id)
        WHERE o.tenant_id=a.tenant_id AND o.account_id=a.account_id AND o.order_id=(q->>'id')::uuid AND w.lane<>'done'
        AND i.lots::text=q->>'lots' AND (CASE WHEN i.side=1 THEN 'buy' ELSE 'sell' END)=q->>'side'
        AND (q->>'filled')::numeric=(SELECT coalesce(sum(lots),0) FROM fill f WHERE f.tenant_id=a.tenant_id AND f.account_id=a.account_id AND f.order_id=o.order_id))))
   THEN RAISE EXCEPTION 'replay order reconciliation required'; END IF;
   UPDATE b09_run SET checked_tx=pg_current_xact_id() WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND run_id=rid;
 END IF;
 IF op='read' THEN
   SELECT jsonb_build_object('run',to_jsonb(r),'state',b.state,'policy',rp.limits,
     'opening',(SELECT jsonb_build_object('id',f.source_key,'filledAt',(extract(epoch FROM f.occurred_at)*1000)::bigint)
        FROM fill f JOIN open_lot l USING(tenant_id,account_id,fill_id)
        WHERE f.tenant_id=a.tenant_id AND f.account_id=a.account_id AND f.side=1 AND l.remaining_lots>0 ORDER BY f.occurred_at,f.source_key LIMIT 1),
     'lastExit',(SELECT jsonb_build_object('id',f.source_key,'occurredAt',(extract(epoch FROM f.occurred_at)*1000)::bigint)
        FROM fill f WHERE f.tenant_id=a.tenant_id AND f.account_id=a.account_id AND f.side=-1 ORDER BY f.occurred_at DESC,f.source_key DESC LIMIT 1),
     'ledger',b07_ledger(),'strategy',(SELECT state FROM checkpoint WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND bot_id=r.bot_id AND run_id=rid))
   INTO value FROM backtest b JOIN risk_policy rp USING(tenant_id,account_id)
   WHERE b.tenant_id=a.tenant_id AND b.account_id=a.account_id AND b.run_id=rid;
   RETURN value;
 END IF;
 IF EXISTS(SELECT FROM backtest WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND run_id=rid AND state IN ('complete','canceled','failed'))
 THEN RAISE EXCEPTION 'terminal replay'; END IF;
 CASE op
 WHEN 'projection' THEN RETURN b08b_projection(nullif(p->'mark','null'::jsonb),(p->>'cut')::bigint);
 WHEN 'risk.find' THEN RETURN b07_find(p->>'key',p->>'hash');
 WHEN 'risk.record' THEN RETURN b07_record(p->>'key',p->>'hash',p->'result');
 WHEN 'bind' THEN RETURN to_jsonb(b08_bind((p->>'riskId')::uuid,(p->>'cut')::bigint));
 WHEN 'observe' THEN RETURN to_jsonb(b08_observe((p->>'orderId')::uuid,p->'fact'));
 WHEN 'strategy' THEN
   resource_epoch:=(b08_strategy('claim',r.bot_id,rid,h,NULL,NULL,NULL,NULL,NULL)#>>'{}')::bigint;
   value:=b08_strategy('append',r.bot_id,rid,h,resource_epoch,(p#>>'{decision,closesAt}')::bigint,
     p->>'expected',p->'decision',p->'checkpoint');
   IF value IS DISTINCT FROM '"committed"'::jsonb THEN RAISE EXCEPTION 'strategy checkpoint conflict'; END IF;
   RETURN value;
 WHEN 'submit' THEN
   value:=b08_claim((p->>'orderId')::uuid,h);
   IF value IS NULL THEN RAISE EXCEPTION 'submission claim unavailable'; END IF;
   RETURN b08_prepare((p->>'orderId')::uuid,h,(value->>'epoch')::bigint,(p->>'cut')::bigint);
 WHEN 'bar' THEN
   INSERT INTO synthetic_closed_bar(tenant_id,account_id,spec_id,source_id,opens_at,closes_at,revision,observed_at,received_at,available_at,open,high,low,close,volume)
   VALUES(a.tenant_id,a.account_id,'a0500000-0000-4000-8000-000000000002','synthetic-spot.1',
     (p->>'opensAt')::bigint,(p->>'closesAt')::bigint,1,(p->>'closesAt')::bigint,(p->>'availableAt')::bigint,(p->>'availableAt')::bigint,
     (p->>'open')::numeric,(p->>'high')::numeric,(p->>'low')::numeric,(p->>'close')::numeric,NULL);
   RETURN 'true';
 WHEN 'commit' THEN
   IF r.cursor<>(p->>'expectedCursor')::integer THEN RAISE EXCEPTION 'replay cursor conflict'; END IF;
   event:=(SELECT document::jsonb->r.cursor FROM b09_dataset WHERE tenant_id=a.tenant_id
     AND content_hash=r.manifest::jsonb->>'datasetHash');
   IF event IS NULL OR encode(sha256(convert_to(p->>'eventCanonical','UTF8')),'hex') IS DISTINCT FROM p->>'eventHash'
   OR event IS DISTINCT FROM (p->>'eventCanonical')::jsonb THEN RAISE EXCEPTION 'replay event mismatch'; END IF;
   INSERT INTO b09_cut VALUES(a.tenant_id,a.account_id,rid,r.cursor,p->>'eventHash',p->'economic',encode(sha256(convert_to((p->'checkpoint')::text,'UTF8')),'hex'));
   UPDATE b09_run SET cursor=cursor+1,checkpoint=p->'checkpoint',finance_version=(SELECT version FROM account WHERE tenant_id=a.tenant_id AND account_id=a.account_id),lease_until=clock_timestamp()+interval '30 seconds'
     WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND run_id=rid;
   UPDATE backtest SET state='running' WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND run_id=rid;
   PERFORM b08_event('b09.cut.committed',jsonb_build_object('runId',rid,'cursor',r.cursor));
   RETURN 'true';
 WHEN 'finish' THEN
   IF NOT r.cancel_requested AND r.cursor<>(SELECT jsonb_array_length(document::jsonb) FROM b09_dataset
       WHERE tenant_id=a.tenant_id AND content_hash=r.manifest::jsonb->>'datasetHash') THEN RAISE EXCEPTION 'incomplete replay'; END IF;
   IF EXISTS(SELECT FROM b08_work WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND lane<>'done')
   THEN RAISE EXCEPTION 'unreconciled replay'; END IF;
   IF p#>>'{result,runHash}' IS DISTINCT FROM r.input_hash
   OR p#>>'{result,datasetHash}' IS DISTINCT FROM r.manifest::jsonb->>'datasetHash'
   OR p#>>'{result,status}' IS DISTINCT FROM (CASE WHEN r.cancel_requested THEN 'canceled' ELSE 'complete' END)
   OR p#>'{result,history}' IS DISTINCT FROM coalesce(r.checkpoint->'fills','[]'::jsonb)
   OR p#>'{result,decisions}' IS DISTINCT FROM coalesce(r.checkpoint->'decisions','[]'::jsonb)
   THEN RAISE EXCEPTION 'result checkpoint mismatch'; END IF;
   IF encode(sha256(convert_to(p->>'canonical','UTF8')),'hex') IS DISTINCT FROM p->>'resultHash'
   OR (p->>'canonical')::jsonb IS DISTINCT FROM p->'result' THEN RAISE EXCEPTION 'result hash mismatch'; END IF;
   INSERT INTO run_result VALUES(a.tenant_id,a.account_id,rid,p->>'resultHash','inline:run_result',p->'result');
   UPDATE backtest SET state=CASE WHEN r.cancel_requested THEN 'canceled' ELSE 'complete' END
     WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND run_id=rid;
   UPDATE b09_run SET holder=NULL,lease_until=NULL,finance_version=(SELECT version FROM account WHERE tenant_id=a.tenant_id AND account_id=a.account_id) WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND run_id=rid;
   PERFORM b08_event('b09.result.committed',jsonb_build_object('runId',rid,'resultHash',p->>'resultHash'));
   RETURN 'true';
 ELSE RAISE EXCEPTION 'unsupported replay operation';
 END CASE;
END $$;

CREATE FUNCTION b09_result(rid uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
BEGIN
 PERFORM b08_lock();
 RETURN (SELECT jsonb_build_object('state',b.state,'cursor',r.cursor,'result',rr.metrics,'resultHash',rr.result_hash)
 FROM backtest b JOIN b09_run r USING(tenant_id,account_id,run_id) LEFT JOIN run_result rr USING(tenant_id,account_id,run_id)
 WHERE b.tenant_id=tenant_key() AND b.account_id=account_key() AND b.run_id=rid);
END $$;

DO $$ DECLARE writer text:=current_database()||'_writer'; replay text:='ta_backtest_replay'; f regprocedure; BEGIN
 EXECUTE format('GRANT SELECT,INSERT ON b09_dataset,b09_cut,experiment,run_result,manifest,strategy_version,strategy_config,family,risk_policy,bot,account_grant TO %I',writer);
 EXECUTE format('GRANT SELECT,INSERT,UPDATE ON b09_run,backtest TO %I',writer);
 EXECUTE format('GRANT INSERT ON account TO %I',writer);
 EXECUTE format('CREATE POLICY b09_enroll ON account FOR INSERT TO %I WITH CHECK(current_database()=''ta_backtest'' AND tenant_id=ta.tenant_key() AND account_id=ta.account_key() AND mode=''BACKTEST'' AND provider_id=''fixture'' AND EXISTS(SELECT FROM member m JOIN tenant t USING(tenant_id) WHERE m.tenant_id=ta.tenant_key() AND m.user_id=ta.member_key() AND m.state=''active'' AND t.state=''active''))',writer);
 EXECUTE format('GRANT SELECT,INSERT ON synthetic_closed_bar TO %I',writer);
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',writer);
 FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='ta' AND p.proname LIKE 'b09_%' LOOP
   EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
   EXECUTE format('ALTER FUNCTION %s OWNER TO %I',f,writer);
 END LOOP;
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',writer);
 IF current_database()='ta_backtest' THEN
   EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS',replay);
   EXECUTE format('GRANT CONNECT ON DATABASE ta_backtest TO %I',replay);
   EXECUTE format('GRANT USAGE ON SCHEMA ta TO %I',replay);
   EXECUTE format('GRANT SELECT ON environment,fill,fill_alloc,fill_fee,fee_alloc,venue_order TO %I',replay);
   EXECUTE format('GRANT SELECT(tenant_id,account_id,journal_id,ccy,delta) ON posting TO %I',replay);
   EXECUTE format('GRANT EXECUTE ON FUNCTION tenant_key(),account_key(),authorized(),b09_create(uuid,uuid,text,text,text,text,jsonb),b09_claim(uuid,uuid),b09_call(uuid,uuid,bigint,text,jsonb),b09_cancel(uuid),b09_result(uuid) TO %I',replay);
 END IF;
END $$;
