SET LOCAL search_path=ta,pg_catalog;

CREATE TABLE b10_wallet (
 tenant_id uuid,account_id uuid,bot_id uuid NOT NULL,controller uuid NOT NULL,config_hash digest_hex NOT NULL,
 cursor integer NOT NULL DEFAULT 0, clock_ms bigint NOT NULL DEFAULT 0, gap boolean NOT NULL DEFAULT false,
 cancel_entries boolean NOT NULL DEFAULT false, holder uuid,epoch bigint NOT NULL DEFAULT 0,lease_until timestamptz,
 finance_version bigint NOT NULL,checkpoint jsonb NOT NULL DEFAULT '{}', checked_tx xid8,
 PRIMARY KEY(tenant_id,account_id),FOREIGN KEY(tenant_id,account_id,bot_id) REFERENCES bot
);
CREATE TABLE b10_receipt (
 tenant_id uuid,account_id uuid,seq integer CHECK(seq>0),source_id text NOT NULL,payload jsonb NOT NULL,
 observed_at bigint NOT NULL,gap boolean NOT NULL,checkpoint_hash digest_hex NOT NULL,
 PRIMARY KEY(tenant_id,account_id,seq), UNIQUE(tenant_id,account_id,source_id),
 FOREIGN KEY(tenant_id,account_id) REFERENCES b10_wallet
);
CREATE INDEX b10_liquidity ON b10_receipt(tenant_id,account_id,(payload->>'replenishment')) WHERE payload->>'kind'='quote';
DO $$ DECLARE rel text; BEGIN
 FOREACH rel IN ARRAY ARRAY['b10_wallet','b10_receipt'] LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',rel);
 EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',rel);
 EXECUTE format('CREATE POLICY scoped ON %I USING(tenant_id=ta.tenant_key() AND account_id=ta.account_key() AND ta.authorized())',rel);
 END LOOP;
END $$;
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON b10_receipt FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE FUNCTION b10_create(b uuid, cfg text,params jsonb,policy jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE sid uuid;cid uuid;
BEGIN
 IF current_database()<>'ta_paper' OR (SELECT mode FROM environment)<>'PAPER'
 OR NOT EXISTS(SELECT FROM tenant t JOIN member m USING(tenant_id) WHERE m.tenant_id=tenant_key() AND m.user_id=member_key() AND t.state='active' AND m.state='active')
 THEN RAISE EXCEPTION 'PAPER authority required'; END IF;
 IF EXISTS(SELECT FROM b10_wallet WHERE tenant_id=tenant_key() AND account_id=account_key() AND bot_id=b AND controller=member_key() AND config_hash=cfg) THEN RETURN; END IF;
 INSERT INTO account(tenant_id,account_id,mode,provider_id,identity_fingerprint,position_mode,base_ccy,state)
 VALUES(tenant_key(),account_key(),'PAPER','fixture',encode(sha256(convert_to(account_key()::text,'UTF8')),'hex'),'netted','USD','ready');
 INSERT INTO account_grant VALUES(tenant_key(),account_key(),member_key());
 INSERT INTO family VALUES('CR-01-paper','Synthetic forward CR-01') ON CONFLICT DO NOTHING;
 INSERT INTO strategy_version VALUES(gen_random_uuid(),'CR-01-paper','1',cfg,'{}') ON CONFLICT DO NOTHING;
 SELECT strategy_id INTO STRICT sid FROM strategy_version WHERE family_id='CR-01-paper' AND version='1' AND code_hash=cfg;
 INSERT INTO strategy_config VALUES(tenant_key(),gen_random_uuid(),sid,params,cfg) ON CONFLICT DO NOTHING;
 SELECT config_id INTO STRICT cid FROM strategy_config WHERE tenant_id=tenant_key() AND strategy_id=sid AND config_hash=cfg;
 INSERT INTO bot(tenant_id,account_id,bot_id,config_id,spec_id,desired,runtime,revision) VALUES(tenant_key(),account_key(),b,cid,'a0500000-0000-4000-8000-000000000002','stopped','stopped',1);
 INSERT INTO risk_policy VALUES(tenant_key(),account_key(),(policy->>'id')::uuid,1,policy,to_timestamp(0),500,100,1);
 PERFORM post_journal('b10:virtual-deposit','[{"book":"available","ccy":"USD","delta":"1000"},{"book":"external","ccy":"USD","delta":"-1000"}]');
 INSERT INTO b10_wallet(tenant_id,account_id,bot_id,controller,config_hash,finance_version)
 SELECT tenant_id,account_id,b,member_key(),cfg,version FROM account WHERE tenant_id=tenant_key() AND account_id=account_key();
END $$;

CREATE FUNCTION b10_control(cmd text,expected bigint,at_ms bigint) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=b08_lock(); w b10_wallet; b bot; target text; q jsonb;
BEGIN
 SELECT * INTO STRICT w FROM b10_wallet WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND controller=member_key();
 SELECT * INTO STRICT b FROM bot WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND bot_id=w.bot_id;
 IF a.mode<>'PAPER' OR b.revision IS DISTINCT FROM expected OR a.version<>w.finance_version OR at_ms IS NULL OR at_ms NOT BETWEEN 1 AND 99999999999998 OR at_ms<w.clock_ms THEN RAISE EXCEPTION 'invalid PAPER command version or clock'; END IF;
 target:=CASE WHEN cmd='start' AND b.desired='stopped' THEN 'running'
 WHEN cmd='resume' AND (b.desired='paused' OR (b.desired='running' AND w.gap)) THEN 'running'
 WHEN cmd='pause' AND b.desired='running' THEN 'paused' WHEN cmd='stop' AND b.desired<>'stopped' THEN 'stopped' END;
 IF target IS NULL THEN RAISE EXCEPTION 'invalid PAPER transition'; END IF;
 q:=w.checkpoint->'quote';
 IF target='running' AND w.gap AND (q->>'effectiveAt' IS NULL OR at_ms-(q->>'effectiveAt')::bigint NOT BETWEEN 0 AND 9999
 OR w.checkpoint->>'freshAfterGap' IS DISTINCT FROM 'true') THEN RAISE EXCEPTION 'fresh feed required'; END IF;
 UPDATE bot SET desired=target,runtime=target,revision=revision+1 WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND bot_id=w.bot_id;
 UPDATE b10_wallet SET cancel_entries=cancel_entries OR target<>'running',gap=gap AND target<>'running',clock_ms=at_ms,
 finance_version=(SELECT version FROM account WHERE tenant_id=a.tenant_id AND account_id=a.account_id)
 WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 PERFORM b08_event('paper.bot.'||cmd,jsonb_build_object('botId',b.bot_id,'clock',at_ms,'revision',expected+1));
END $$;

CREATE FUNCTION b10_claim(h uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=b08_lock();w b10_wallet;
BEGIN
 UPDATE b10_wallet SET holder=h,epoch=epoch+1,lease_until=clock_timestamp()+interval '30 seconds'
 WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND a.mode='PAPER' AND h IS NOT NULL AND
 (holder IS NULL OR holder=h OR lease_until<=clock_timestamp()) RETURNING * INTO w;
 IF NOT FOUND THEN RETURN NULL; END IF;
 UPDATE risk_stream SET expires_at=clock_timestamp() WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND stream_key='strategy:'||w.bot_id AND holder<>h;
 RETURN w.epoch::text;
END $$;

CREATE FUNCTION b10_call(h uuid,e bigint,op text,p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=b08_lock();r b10_wallet; value jsonb;resource_epoch bigint;rid uuid; prior b10_receipt;
BEGIN
 SELECT * INTO STRICT r FROM b10_wallet WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 rid:=r.bot_id;
 IF a.mode<>'PAPER' OR current_database()<>'ta_paper' OR h IS NULL OR r.holder IS DISTINCT FROM h OR r.epoch IS DISTINCT FROM e OR r.lease_until<=clock_timestamp()
 THEN RAISE EXCEPTION 'STALE_PAPER_FENCE'; END IF;
 IF r.checked_tx IS DISTINCT FROM pg_current_xact_id() THEN
   IF op<>'read' OR b08b_projection(NULL,r.clock_ms)->>'valuation'='incomplete' OR a.version<>r.finance_version OR (r.cursor>0 AND NOT EXISTS(
    SELECT FROM b10_receipt WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND seq=r.cursor
    AND checkpoint_hash=encode(sha256(convert_to(r.checkpoint::text,'UTF8')),'hex')))
   THEN RAISE EXCEPTION 'PAPER checkpoint reconciliation required'; END IF;
   IF (
      (SELECT count(*) FROM b08_work WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND lane<>'done')<>coalesce(jsonb_array_length(r.checkpoint->'orders'),0)
      OR EXISTS(SELECT FROM jsonb_array_elements(r.checkpoint->'orders') q WHERE NOT EXISTS(
        SELECT FROM venue_order o JOIN b08_work w USING(tenant_id,account_id,order_id) JOIN intent i USING(tenant_id,account_id,intent_id)
        WHERE o.tenant_id=a.tenant_id AND o.account_id=a.account_id AND o.order_id=(q->>'id')::uuid AND w.lane<>'done' AND NOT w.discrepancy AND o.state IN ('open','partial')
        AND i.lots::text=q->>'lots' AND (CASE WHEN i.side=1 THEN 'buy' ELSE 'sell' END)=q->>'side'
        AND (q->>'filled')::numeric=(SELECT coalesce(sum(lots),0) FROM fill f WHERE f.tenant_id=a.tenant_id AND f.account_id=a.account_id AND f.order_id=o.order_id))))
   THEN RAISE EXCEPTION 'replay order reconciliation required'; END IF;
   UPDATE b10_wallet SET checked_tx=pg_current_xact_id() WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 END IF;
 IF op='read' THEN
   SELECT jsonb_build_object('run',to_jsonb(r),'state',b.desired,'revision',b.revision,'policy',rp.limits,
     'opening',(SELECT jsonb_build_object('id',f.fill_id,'filledAt',(extract(epoch FROM f.occurred_at)*1000)::bigint)
        FROM fill f JOIN open_lot l USING(tenant_id,account_id,fill_id)
        WHERE f.tenant_id=a.tenant_id AND f.account_id=a.account_id AND f.side=1 AND l.remaining_lots>0 ORDER BY f.occurred_at,f.source_key LIMIT 1),
     'lastExit',(SELECT jsonb_build_object('id',f.fill_id,'occurredAt',(extract(epoch FROM f.occurred_at)*1000)::bigint)
        FROM fill f WHERE f.tenant_id=a.tenant_id AND f.account_id=a.account_id AND f.side=-1 ORDER BY f.occurred_at DESC,f.source_key DESC LIMIT 1),
     'ledger',b07_ledger(),'strategy',(SELECT state FROM checkpoint WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND bot_id=r.bot_id AND run_id=rid))
   INTO value FROM bot b JOIN risk_policy rp USING(tenant_id,account_id)
   WHERE b.tenant_id=a.tenant_id AND b.account_id=a.account_id AND b.bot_id=rid;
   RETURN value;
 END IF;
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
 WHEN 'receipt' THEN
   SELECT * INTO prior FROM b10_receipt WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND
    (seq=(p->>'seq')::int OR source_id=p#>>'{event,id}') ORDER BY seq LIMIT 1;
   IF FOUND THEN
    IF prior.seq<>(p->>'seq')::int OR prior.payload IS DISTINCT FROM p->'event' THEN RAISE EXCEPTION 'conflicting PAPER receipt'; END IF;
    RETURN '"duplicate"';
   END IF;
   IF p#>>'{event,kind}'='quote' AND EXISTS(SELECT FROM b10_receipt WHERE tenant_id=a.tenant_id AND account_id=a.account_id
     AND payload->>'kind'='quote' AND payload->>'replenishment'=p#>>'{event,replenishment}'
     AND payload-ARRAY['availableAt','id'] IS DISTINCT FROM (p->'event')-ARRAY['availableAt','id']) THEN RAISE EXCEPTION 'conflicting PAPER liquidity'; END IF;
   RETURN '"new"';
 WHEN 'commit' THEN
   IF (p->>'seq')::int<=r.cursor OR (p->>'clock')::bigint<r.clock_ms THEN RAISE EXCEPTION 'PAPER rewind forbidden'; END IF;
   INSERT INTO b10_receipt VALUES(a.tenant_id,a.account_id,(p->>'seq')::int,p#>>'{event,id}',p->'event',(p->>'clock')::bigint,
    (p->>'gap')::boolean,encode(sha256(convert_to((p->'checkpoint')::text,'UTF8')),'hex'));
   UPDATE b10_wallet SET cursor=(p->>'seq')::int,clock_ms=(p->>'clock')::bigint,gap=(p->>'gap')::boolean,cancel_entries=false,
    checkpoint=p->'checkpoint',finance_version=(SELECT version FROM account WHERE tenant_id=a.tenant_id AND account_id=a.account_id),
    lease_until=clock_timestamp()+interval '30 seconds' WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
   RETURN 'true';
 ELSE RAISE EXCEPTION 'unsupported PAPER operation';
 END CASE;
END $$;

CREATE FUNCTION b10_status(at_ms bigint) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=b08_lock(); r b10_wallet; q jsonb; mark jsonb; econ jsonb; healthy boolean;pending numeric; unresolved boolean;
BEGIN
 SELECT * INTO STRICT r FROM b10_wallet WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND a.mode='PAPER';
 IF at_ms IS NULL OR at_ms<r.clock_ms THEN RAISE EXCEPTION 'PAPER status clock behind cursor'; END IF;
 q:=r.checkpoint->'quote';
 IF q->>'bid' IS NOT NULL THEN mark:=jsonb_build_object('specId','a0500000-0000-4000-8000-000000000002','price',q->>'bid',
 'availableAt',q->'availableAt','validUntil',(q->>'effectiveAt')::bigint+10000,'provenance','synthetic'); END IF;
 econ:=b08b_projection(mark,at_ms);
 SELECT EXISTS(SELECT FROM b08_work w JOIN venue_order o USING(tenant_id,account_id,order_id)
 WHERE w.tenant_id=a.tenant_id AND w.account_id=a.account_id AND (w.discrepancy OR o.state='unknown')) OR a.version<>r.finance_version INTO unresolved;
 unresolved:=unresolved OR econ->>'valuation'='incomplete';
 healthy:=NOT unresolved AND NOT r.gap AND coalesce(at_ms-(q->>'effectiveAt')::bigint BETWEEN 0 AND 9999,false);
 SELECT coalesce(sum(remaining),0) INTO pending FROM reservation WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND kind='exit_lots';
 RETURN (SELECT jsonb_build_object('mode','PAPER','origin','synthetic','execution','simulated','botId',r.bot_id,
 'lifecycle',desired,'revision',revision,'cursor',r.cursor,'asOf',at_ms,'gap',r.gap,'unresolved',unresolved,
 'coverage',CASE WHEN unresolved THEN 'reconciliation_required' WHEN NOT healthy THEN 'degraded' WHEN (econ->>'lots')::numeric=0 THEN 'flat'
 WHEN pending>0 THEN 'exit_pending' WHEN r.checkpoint#>>'{protection,stop}' IS NULL THEN 'uncovered' ELSE 'conditional_local' END,
 'stop',CASE WHEN (econ->>'lots')::numeric>0 THEN r.checkpoint#>'{protection,stop}' END,'pendingExitLots',pending::text,'portfolio',econ)
 FROM bot WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND bot_id=r.bot_id);
END $$;

DO $$ DECLARE writer text:=current_database()||'_writer';f regprocedure; role_name text; BEGIN
 EXECUTE format('GRANT SELECT,INSERT,UPDATE ON b10_wallet TO %I',writer);
 EXECUTE format('GRANT SELECT,INSERT ON b10_receipt TO %I',writer);
 EXECUTE format('GRANT UPDATE(desired,runtime,revision) ON bot TO %I',writer);
 EXECUTE format('GRANT UPDATE(entry_epoch) ON account TO %I',writer);
 EXECUTE format('CREATE POLICY b10_enroll ON account FOR INSERT TO %I WITH CHECK(current_database()=''ta_paper'' AND tenant_id=ta.tenant_key() AND account_id=ta.account_key() AND mode=''PAPER'' AND provider_id=''fixture'' AND EXISTS(SELECT FROM member m JOIN tenant t USING(tenant_id) WHERE m.tenant_id=ta.tenant_key() AND m.user_id=ta.member_key() AND m.state=''active'' AND t.state=''active''))',writer);
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',writer);
 FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='ta' AND p.proname LIKE 'b10_%' LOOP
 EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
 EXECUTE format('ALTER FUNCTION %s OWNER TO %I',f,writer);
 END LOOP;
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',writer);
 IF current_database()='ta_paper' THEN
 FOREACH role_name IN ARRAY ARRAY['ta_paper_operator','ta_paper_forward'] LOOP
 EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS',role_name);
 EXECUTE format('GRANT CONNECT ON DATABASE ta_paper TO %I',role_name);
 EXECUTE format('GRANT USAGE ON SCHEMA ta TO %I',role_name);
 EXECUTE format('GRANT SELECT ON environment TO %I',role_name);
 EXECUTE format('GRANT EXECUTE ON FUNCTION tenant_key(),account_key(),authorized() TO %I',role_name);
 EXECUTE format('GRANT SELECT(tenant_id,account_id,journal_id,ccy,delta) ON posting TO %I',role_name);
 END LOOP;
 GRANT EXECUTE ON FUNCTION b10_create(uuid,text,jsonb,jsonb),b10_control(text,bigint,bigint),b10_status(bigint) TO ta_paper_operator;
 GRANT SELECT ON fill,fill_alloc,fill_fee,fee_alloc,venue_order TO ta_paper_forward;
 GRANT EXECUTE ON FUNCTION b10_claim(uuid),b10_call(uuid,bigint,text,jsonb) TO ta_paper_forward;
 END IF;
END $$;
