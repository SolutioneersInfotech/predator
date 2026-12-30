SET LOCAL search_path=ta,pg_catalog;

CREATE TABLE b11_anchor (
 tenant_id uuid, account_id uuid,controller uuid NOT NULL,
 PRIMARY KEY(tenant_id,account_id), FOREIGN KEY(tenant_id,account_id) REFERENCES account,
 FOREIGN KEY(tenant_id,controller) REFERENCES member(tenant_id,user_id)
);
CREATE TABLE b11_command (
 tenant_id uuid,account_id uuid,command_id uuid,member_id uuid NOT NULL,digest digest_hex NOT NULL,
 kind text NOT NULL,resource_id uuid NOT NULL,document jsonb NOT NULL, version bigint,expires_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
 PRIMARY KEY(tenant_id,account_id,command_id),FOREIGN KEY(tenant_id,account_id) REFERENCES account
);
DO $$ DECLARE rel text; BEGIN
 FOREACH rel IN ARRAY ARRAY['b11_anchor','b11_command'] LOOP
 EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',rel);
 EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',rel);
 EXECUTE format('CREATE POLICY scoped ON %I USING(tenant_id=ta.tenant_key() AND account_id=ta.account_key() AND ta.authorized())',rel);
 END LOOP;
END $$;
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON b11_command FOR EACH ROW EXECUTE FUNCTION refuse_change();

-- Lock the scoped grant and active member until each financial worker or
-- controller transaction finishes. Revocation serializes against this cut.
CREATE FUNCTION b11_fence() RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
BEGIN
 PERFORM 1 FROM tenant WHERE tenant_id=tenant_key() AND state='active' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'inactive scope' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM member WHERE tenant_id=tenant_key() AND user_id=member_key() AND state='active' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'inactive membership' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM account_grant WHERE tenant_id=tenant_key() AND account_id=account_key() AND user_id=member_key() FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'scope revoked' USING ERRCODE='42501'; END IF;
 RETURN true;
END $$;

-- Called by the dedicated identity service after it locks a verified session.
CREATE FUNCTION b11_identity_fence(t uuid,u uuid,sub text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
BEGIN
 IF current_database()<>'ta_paper' OR t IS NULL OR u IS NULL THEN RETURN false; END IF;
 PERFORM set_config('ta.tenant_id',t::text,true),set_config('ta.member_id',u::text,true);
 PERFORM 1 FROM tenant WHERE tenant_id=t AND state='active' FOR SHARE;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM 1 FROM member WHERE tenant_id=t AND user_id=u AND state='active' AND issuer='fixture' AND subject=sub FOR SHARE;
 RETURN FOUND;
END $$;

CREATE FUNCTION b11_install(b uuid, cfg text,params jsonb,policy jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE sid uuid;cid uuid;
BEGIN
 IF current_database()<>'ta_paper' OR (SELECT mode FROM environment)<>'PAPER'
 OR NOT EXISTS(SELECT FROM tenant t JOIN member m USING(tenant_id) WHERE m.tenant_id=tenant_key() AND m.user_id=member_key() AND t.state='active' AND m.state='active')
 THEN RAISE EXCEPTION 'PAPER authority required'; END IF;
 IF EXISTS(SELECT FROM b10_wallet WHERE tenant_id=tenant_key() AND account_id=account_key() AND bot_id=b AND controller=member_key() AND config_hash=cfg) THEN RETURN; END IF;
 PERFORM b08_lock();
 IF NOT authorized() OR NOT EXISTS(SELECT FROM b11_anchor WHERE tenant_id=tenant_key() AND account_id=account_key() AND controller=member_key())
 OR EXISTS(SELECT FROM bot WHERE tenant_id=tenant_key() AND account_id=account_key())
 THEN RAISE EXCEPTION 'PAPER enrollment denied'; END IF;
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

CREATE FUNCTION b11_backtest(rid uuid,anchor uuid,manifest_text text,dataset_text text,cfg text,code text,limits jsonb,experiment jsonb,request_hash text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE dest uuid:=account_key();
BEGIN
 IF current_database()<>'ta_backtest' OR dest IS DISTINCT FROM rid THEN RAISE EXCEPTION 'BACKTEST binding required'; END IF;
 PERFORM set_config('ta.account_id',anchor::text,true);
 PERFORM b11_fence();
 IF NOT EXISTS(SELECT FROM b11_anchor WHERE tenant_id=tenant_key() AND account_id=anchor AND controller=member_key())
 THEN RAISE EXCEPTION 'research grant required' USING ERRCODE='42501'; END IF;
 PERFORM set_config('ta.account_id',dest::text,true);
 PERFORM b09_create(rid,rid,manifest_text,dataset_text,cfg,code,limits);
 IF NOT authorized() THEN RAISE EXCEPTION 'research grant revoked' USING ERRCODE='42501'; END IF;
 INSERT INTO b11_command(tenant_id,account_id,command_id,member_id,digest,kind,resource_id,document)
 VALUES(tenant_key(),dest,rid,member_key(),request_hash,'submitBacktest',rid,experiment) ON CONFLICT DO NOTHING;
 IF FOUND THEN PERFORM b08_event('demo.backtest.submitted',jsonb_build_object('operationId',rid)); END IF;
 IF NOT EXISTS(SELECT FROM b11_command WHERE tenant_id=tenant_key() AND account_id=dest AND command_id=rid AND member_id=member_key() AND digest=request_hash)
 THEN RAISE EXCEPTION 'idempotency conflict' USING ERRCODE='23505'; END IF;
END $$;

CREATE FUNCTION b11_paper(op text,cid uuid,request_hash text,p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=b08_lock(); c b11_command; preview b11_command; r b10_wallet; bid uuid; cmd text; at_ms bigint;
BEGIN
 IF a.mode<>'PAPER' OR NOT EXISTS(SELECT FROM b11_anchor WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND controller=member_key())
 THEN RAISE EXCEPTION 'PAPER control denied' USING ERRCODE='42501'; END IF;
 PERFORM b11_fence();
 SELECT * INTO c FROM b11_command WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND command_id=cid;
 IF FOUND THEN
 IF c.digest IS DISTINCT FROM request_hash OR c.kind<>op OR c.member_id<>member_key()
 THEN RAISE EXCEPTION 'idempotency conflict' USING ERRCODE='23505'; END IF;
 RETURN to_jsonb(c);
 END IF;
 SELECT * INTO r FROM b10_wallet WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 CASE op
 WHEN 'previewBot' THEN
  IF r.bot_id IS NOT NULL THEN RAISE EXCEPTION 'wallet already enrolled' USING ERRCODE='23505'; END IF;
  INSERT INTO b11_command VALUES(a.tenant_id,a.account_id,cid,member_key(),request_hash,op,cid,p,a.version,transaction_timestamp()+interval '5 minutes',transaction_timestamp()) RETURNING * INTO c;
 WHEN 'confirmBot' THEN
  SELECT * INTO preview FROM b11_command WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND command_id=(p->>'previewId')::uuid
   AND member_id=member_key() AND kind='previewBot';
  IF NOT FOUND OR preview.digest IS DISTINCT FROM p->>'draftHash' OR preview.expires_at<=clock_timestamp() OR r.bot_id IS NOT NULL
   OR preview.version IS DISTINCT FROM a.version OR a.version IS DISTINCT FROM (p->>'revision')::bigint
  THEN RAISE EXCEPTION 'preview precondition failed' USING ERRCODE='P0412'; END IF;
  PERFORM b11_install(cid,p->>'configHash',p->'params',p->'policy');
  INSERT INTO b11_command VALUES(a.tenant_id,a.account_id,cid,member_key(),request_hash,op,cid,preview.document,NULL,NULL,transaction_timestamp()) RETURNING * INTO c;
 WHEN 'setBotState' THEN
  IF r.bot_id IS DISTINCT FROM (p->>'botId')::uuid THEN RAISE EXCEPTION 'missing bot' USING ERRCODE='P0404'; END IF;
  IF NOT EXISTS(SELECT FROM bot WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND bot_id=r.bot_id AND revision=(p->>'revision')::bigint)
  THEN RAISE EXCEPTION 'stale bot version' USING ERRCODE='P0412'; END IF;
  at_ms:=greatest(r.clock_ms,1);
  SELECT CASE WHEN p->>'desired'='running' AND desired='stopped' THEN 'start'
    WHEN p->>'desired'='running' THEN 'resume' WHEN p->>'desired'='paused' THEN 'pause' ELSE 'stop' END
  INTO cmd FROM bot WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND bot_id=r.bot_id;
  PERFORM b10_control(cmd,(p->>'revision')::bigint,at_ms);
  INSERT INTO b11_command VALUES(a.tenant_id,a.account_id,cid,member_key(),request_hash,op,r.bot_id,p,NULL,NULL,transaction_timestamp()) RETURNING * INTO c;
 ELSE RAISE EXCEPTION 'unsupported command';
 END CASE;
 IF op<>'previewBot' THEN PERFORM b08_event('demo.'||op,jsonb_build_object('operationId',cid)); END IF;
 RETURN to_jsonb(c);
END $$;

CREATE FUNCTION b11_read(op text,rid uuid,after_time timestamptz,after_id uuid,n integer) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=b08_lock(); p b10_wallet; result jsonb;
BEGIN
 IF NOT authorized() OR n NOT BETWEEN 1 AND 201 THEN RAISE EXCEPTION 'scope required' USING ERRCODE='42501'; END IF;
 IF a.mode='PAPER' AND NOT EXISTS(SELECT FROM b11_anchor WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND controller=member_key())
 THEN RAISE EXCEPTION 'scope required' USING ERRCODE='42501'; END IF;
 IF a.mode='BACKTEST' AND NOT EXISTS(SELECT FROM b11_command WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND kind='submitBacktest')
 THEN RAISE EXCEPTION 'scope required' USING ERRCODE='42501'; END IF;
 CASE op
 WHEN 'operation' THEN
  SELECT to_jsonb(c) INTO result FROM b11_command c WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND command_id=rid AND member_id=member_key() AND kind<>'previewBot';
 WHEN 'run' THEN
  IF a.mode<>'BACKTEST' OR rid IS DISTINCT FROM a.account_id THEN RAISE EXCEPTION 'BACKTEST only'; END IF;
  SELECT jsonb_build_object('state',b.state,'cursor',r.cursor,'runHash',r.input_hash,'updatedAt',coalesce((
   SELECT max(recorded_at) FROM outbox WHERE tenant_id=a.tenant_id AND account_id=a.account_id),transaction_timestamp()))
  INTO result FROM b09_run r JOIN backtest b USING(tenant_id,account_id,run_id)
  WHERE r.tenant_id=a.tenant_id AND r.account_id=a.account_id AND r.run_id=rid;
 WHEN 'paper' THEN
  IF a.mode<>'PAPER' THEN RAISE EXCEPTION 'PAPER only'; END IF;
  SELECT * INTO p FROM b10_wallet WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
  SELECT jsonb_build_object('status',b10_status(greatest(p.clock_ms,1)),'quoteAt',p.checkpoint#>'{quote,effectiveAt}',
    'clock',p.clock_ms,'sequence',(a.next_event-1)::text,'draft',c.document)
   INTO result FROM b11_command c WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND c.kind='confirmBot' AND c.resource_id=p.bot_id;
 WHEN 'reservations' THEN
  SELECT coalesce(jsonb_agg(x.item ORDER BY x.id),'[]') INTO result FROM (
  SELECT r.reserve_id id, jsonb_build_object('reserveId',r.reserve_id,'intentId',r.intent_id,'kind',r.kind) ||
   CASE WHEN r.kind='exit_lots' THEN jsonb_build_object('remainingLots',trim_scale(r.remaining)::text,'leg','net')
   ELSE jsonb_build_object('remaining',jsonb_build_object('amount',trim_scale(r.remaining)::text,'currency',r.ccy)) END item
  FROM reservation r WHERE r.tenant_id=a.tenant_id AND r.account_id=a.account_id AND (after_id IS NULL OR r.reserve_id>after_id)
  ORDER BY r.reserve_id LIMIT n) x;
 WHEN 'audit' THEN
  SELECT coalesce(jsonb_agg(x.item ORDER BY x.recorded_at,x.audit_id),'[]') INTO result FROM (
  SELECT au.recorded_at,au.audit_id,jsonb_build_object('auditId',au.audit_id,'at',to_char(au.recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'actorRef',au.actor_ref,'action',au.action,
   'reason',au.reason,'correlationId',au.correlation_id,'links',coalesce((
    SELECT jsonb_agg(jsonb_build_object('kind',l.kind,'id',o.payload->l.key))
    FROM (VALUES ('order','orderId'),('fill','fillId'),('journal','journalId'),('strategy_decision','decisionId'),('operation','operationId')) l(kind,key)
    WHERE jsonb_typeof(o.payload->l.key)='string'), '[]')) item
  FROM audit au LEFT JOIN outbox o ON (o.tenant_id,o.account_id,o.event_id)=(au.tenant_id,au.account_id,au.correlation_id)
  WHERE au.tenant_id=a.tenant_id AND au.account_id=a.account_id AND (after_id IS NULL OR (au.recorded_at,au.audit_id)>(after_time,after_id))
  ORDER BY au.recorded_at,au.audit_id LIMIT n) x;
 WHEN 'fills' THEN
  SELECT coalesce(jsonb_agg(x.item ORDER BY x.recorded_at,x.fill_id),'[]') INTO result FROM (
  SELECT f.recorded_at,f.fill_id,jsonb_build_object('fillId',f.fill_id,'orderId',f.order_id,'specId',f.spec_id,'leg',f.leg,
  'side',CASE WHEN f.side=1 THEN 'buy' ELSE 'sell' END,'lots',f.lots::text,'price',trim_scale(f.price)::text,
  'occurredAt',to_char(f.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'recordedAt',to_char(f.recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'feeStatus','complete',
  'fees',coalesce((SELECT jsonb_agg(jsonb_build_object('amount',trim_scale(ff.charge)::text,'currency',ff.ccy) ORDER BY ff.ccy)
   FROM fill_fee ff WHERE (ff.tenant_id,ff.account_id,ff.fill_id)=(f.tenant_id,f.account_id,f.fill_id)),'[]'),
  'allocations',coalesce((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('bucket',fa.bucket,'childId',fa.child_id,
   'botId',cp.bot_id,'lots',fa.lots::text,'fees',coalesce((SELECT jsonb_agg(jsonb_build_object('amount',trim_scale(fee.charge)::text,'currency',fee.ccy) ORDER BY fee.ccy)
   FROM fee_alloc fee WHERE (fee.tenant_id,fee.account_id,fee.fill_id,fee.slice_id)=(fa.tenant_id,fa.account_id,fa.fill_id,fa.slice_id)),'[]'))) ORDER BY fa.slice_id)
   FROM fill_alloc fa LEFT JOIN child_plan cp USING(tenant_id,account_id,intent_id,child_id)
   WHERE (fa.tenant_id,fa.account_id,fa.fill_id)=(f.tenant_id,f.account_id,f.fill_id)),'[]')) item
  FROM fill f WHERE f.tenant_id=a.tenant_id AND f.account_id=a.account_id AND
  (after_id IS NULL OR (f.recorded_at,f.fill_id)>(after_time,after_id)) ORDER BY f.recorded_at,f.fill_id LIMIT n) x;
 ELSE RAISE EXCEPTION 'unsupported B11 projection';
 END CASE;
 RETURN result;
END $$;

DO $$ DECLARE writer text:=current_database()||'_writer'; f regprocedure; BEGIN
 EXECUTE format('GRANT SELECT ON b11_anchor,b11_command,audit,outbox,b09_run,backtest TO %I',writer);
 EXECUTE format('GRANT INSERT ON b11_command TO %I',writer);
 EXECUTE format('GRANT UPDATE(state) ON tenant,member TO %I',writer);
 EXECUTE format('GRANT UPDATE(user_id) ON account_grant TO %I',writer);
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',writer);
 FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace s ON s.oid=p.pronamespace WHERE s.nspname='ta' AND p.proname LIKE 'b11_%' LOOP
 EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
 EXECUTE format('ALTER FUNCTION %s OWNER TO %I',f,writer);
 END LOOP;
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',writer);
 IF current_database()='ta_paper' THEN
 GRANT EXECUTE ON FUNCTION b11_identity_fence(uuid,uuid,text) TO ta_paper_identity;
 GRANT EXECUTE ON FUNCTION b11_fence() TO ta_paper_forward,ta_paper_operator;
 GRANT EXECUTE ON FUNCTION b11_paper(text,uuid,text,jsonb),b11_read(text,uuid,timestamptz,uuid,integer) TO ta_paper_operator;
 ELSE
 GRANT EXECUTE ON FUNCTION b11_fence() TO ta_backtest_replay;
 GRANT EXECUTE ON FUNCTION b11_backtest(uuid,uuid,text,text,text,text,jsonb,jsonb,text),b11_read(text,uuid,timestamptz,uuid,integer) TO ta_backtest_replay;
 END IF;
END $$;
