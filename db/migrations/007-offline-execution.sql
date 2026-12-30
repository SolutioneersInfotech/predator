SET LOCAL search_path=ta,pg_catalog;

ALTER TABLE account ADD COLUMN entry_epoch bigint NOT NULL DEFAULT 0;
CREATE FUNCTION b08_pause_fence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.state IS DISTINCT FROM NEW.state THEN
   NEW.entry_epoch:=OLD.entry_epoch+1; NEW.version:=OLD.version+1;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER b08_pause BEFORE UPDATE OF state ON account FOR EACH ROW EXECUTE FUNCTION b08_pause_fence();

-- A bot control/config change invalidates approved and already queued entry work,
-- including pause followed by resume between claims.
CREATE FUNCTION b08_bot_fence() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,ta,pg_temp AS $$
BEGIN
 IF (OLD.desired,OLD.runtime,OLD.config_id,OLD.spec_id,OLD.revision) IS DISTINCT FROM
    (NEW.desired,NEW.runtime,NEW.config_id,NEW.spec_id,NEW.revision) THEN
   UPDATE account SET entry_epoch=entry_epoch+1,version=version+1
     WHERE tenant_id=NEW.tenant_id AND account_id=NEW.account_id;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER b08_bot_change AFTER UPDATE ON bot FOR EACH ROW EXECUTE FUNCTION b08_bot_fence();

ALTER TABLE strategy_decision ADD COLUMN document jsonb;
ALTER TABLE risk_stream ADD COLUMN bound_run uuid;
CREATE TABLE b08_work (
 tenant_id uuid, account_id uuid, order_id uuid, holder uuid, epoch bigint NOT NULL DEFAULT 0,
 lease_until timestamptz, lane text NOT NULL CHECK(lane IN ('submit','reconcile','done')),
 last_cut bigint NOT NULL, submit_cut bigint, discrepancy boolean NOT NULL DEFAULT false,
 PRIMARY KEY(tenant_id,account_id,order_id),
 FOREIGN KEY(tenant_id,account_id,order_id) REFERENCES venue_order
);
CREATE INDEX b08_recovery ON b08_work(tenant_id,account_id,lease_until,last_cut,order_id) WHERE lane<>'done';
CREATE TABLE b08_observation (
 tenant_id uuid,account_id uuid,order_id uuid,event jsonb NOT NULL, observed_at timestamptz DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,account_id,order_id,event),
 FOREIGN KEY(tenant_id,account_id,order_id) REFERENCES venue_order
);
CREATE TABLE b08_execution_fact (
 tenant_id uuid,account_id uuid,execution_id text,order_id uuid NOT NULL,lots bigint NOT NULL CHECK(lots>0),
 price pos_amount NOT NULL,occurred_at bigint NOT NULL,
 PRIMARY KEY(tenant_id,account_id,execution_id),
 FOREIGN KEY(tenant_id,account_id,order_id) REFERENCES venue_order
);
CREATE TABLE b08_cut_conflict (
 tenant_id uuid,account_id uuid,decision_id uuid,PRIMARY KEY(tenant_id,account_id,decision_id),
 FOREIGN KEY(tenant_id,account_id,decision_id) REFERENCES strategy_decision
);
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON b08_execution_fact FOR EACH ROW EXECUTE FUNCTION refuse_change();
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON b08_observation FOR EACH ROW EXECUTE FUNCTION refuse_change();
DO $$ DECLARE rel text; BEGIN
 FOREACH rel IN ARRAY ARRAY['b08_work','b08_observation','b08_execution_fact','b08_cut_conflict'] LOOP
   EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',rel);
   EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',rel);
   EXECUTE format('CREATE POLICY scoped ON %I USING (tenant_id=ta.tenant_key() AND account_id=ta.account_key() AND ta.authorized())',rel);
 END LOOP;
END $$;

-- Authorized recovery remains available after entry pause.
CREATE FUNCTION b08_lock() RETURNS account LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account;
BEGIN
 SELECT * INTO STRICT a FROM account WHERE tenant_id=tenant_key() AND account_id=account_key()
 AND mode=(SELECT mode FROM environment) AND provider_id='fixture' AND base_ccy='USD' AND position_mode='netted' FOR UPDATE;
 RETURN a;
END $$;

CREATE FUNCTION b08_event(kind text, body jsonb) RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE seq bigint; eid uuid:=gen_random_uuid();
BEGIN
 UPDATE account SET next_event=next_event+1 WHERE tenant_id=tenant_key() AND account_id=account_key() RETURNING next_event-1 INTO seq;
 INSERT INTO outbox VALUES(tenant_key(),account_key(),seq,eid,kind,1,transaction_timestamp(),body);
 INSERT INTO audit VALUES(tenant_key(),account_key(),gen_random_uuid(),member_key()::text,kind,eid,transaction_timestamp(),'synthetic execution');
END $$;

CREATE FUNCTION b08_strategy(op text,b uuid,r uuid,h uuid,e bigint,cut bigint,expected text,d jsonb,c jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=b08_lock(); botrow bot; resource text:='strategy:'||b; lease risk_stream;
 cp checkpoint; stored jsonb; new_id uuid:=gen_random_uuid();
BEGIN
 SELECT * INTO STRICT botrow FROM bot WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND bot_id=b
 AND desired='running' AND runtime='running' AND spec_id='a0500000-0000-4000-8000-000000000002';
 IF a.state<>'ready' OR r IS NULL OR h IS NULL THEN RAISE EXCEPTION 'inactive strategy scope'; END IF;
 SELECT * INTO cp FROM checkpoint WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND bot_id=b AND run_id=r;
 IF EXISTS(SELECT FROM checkpoint WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND bot_id=b AND run_id<>r)
 THEN RAISE EXCEPTION 'run rollover requires supervision'; END IF;
 SELECT * INTO lease FROM risk_stream WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND stream_key=resource FOR UPDATE;
 IF op='claim' THEN
   IF lease.expires_at>clock_timestamp() AND lease.holder<>h THEN RETURN NULL; END IF;
   INSERT INTO risk_stream VALUES(a.tenant_id,a.account_id,resource,h,1,clock_timestamp()+interval '30 seconds',r)
   ON CONFLICT(tenant_id,account_id,stream_key) DO UPDATE SET holder=h,bound_run=r,
     epoch=risk_stream.epoch+1,expires_at=clock_timestamp()+interval '30 seconds' RETURNING epoch INTO e;
   RETURN to_jsonb(e::text);
 END IF;
 IF lease.bound_run IS DISTINCT FROM r OR lease.holder IS DISTINCT FROM h OR e IS NULL OR lease.epoch IS DISTINCT FROM e OR lease.expires_at<=clock_timestamp()
 THEN RAISE EXCEPTION 'STALE_EPOCH'; END IF;
 SELECT document INTO stored FROM strategy_decision WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND bot_id=b AND run_id=r AND bar_seq=cut;
 IF op='conflict' THEN
   IF stored IS NULL OR (stored->>'inputHash'=d->>'inputHash' AND stored->>'configHash'=d->>'configHash') THEN
     RAISE EXCEPTION 'missing decision conflict'; END IF;
   INSERT INTO b08_cut_conflict SELECT tenant_id,account_id,decision_id FROM strategy_decision
   WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND bot_id=b AND run_id=r AND bar_seq=cut ON CONFLICT DO NOTHING;
   IF FOUND THEN PERFORM b08_event('b08.strategy.conflict',jsonb_build_object('botId',b,'runId',r,'cut',cut)); END IF;
   RETURN 'true';
 END IF;
 IF op='read' THEN RETURN jsonb_build_object('prior',cp.state,'committed',stored); END IF;
 IF op<>'append' THEN RAISE EXCEPTION 'unknown strategy operation'; END IF;
 IF stored IS NOT NULL OR cp.bar_seq>=cut OR cp.state->>'digest' IS DISTINCT FROM expected THEN RETURN '"conflict"'; END IF;
 IF NOT EXISTS(SELECT FROM strategy_config sc WHERE sc.tenant_id=a.tenant_id AND sc.config_id=botrow.config_id
   AND sc.config_hash=d->>'configHash') THEN RAISE EXCEPTION 'strategy config mismatch'; END IF;
 IF cut IS NULL OR d->>'closesAt' IS DISTINCT FROM cut::text OR (c->>'lastDecisionId') IS DISTINCT FROM (d->>'id')
 OR (c->>'digest') IS NULL OR c->>'schema' IS DISTINCT FROM 'cr01-state.1'
 OR (cp.state IS NOT NULL AND cp.state->>'runKey' IS DISTINCT FROM c->>'runKey') THEN RAISE EXCEPTION 'invalid checkpoint'; END IF;
 INSERT INTO checkpoint VALUES(a.tenant_id,a.account_id,b,r,cut,c,e) ON CONFLICT(tenant_id,account_id,bot_id,run_id)
 DO UPDATE SET bar_seq=cut,state=c,epoch=e;
 INSERT INTO strategy_decision(tenant_id,account_id,decision_id,bot_id,run_id,bar_seq,config_id,target_lots,reason,input_hash,decided_at,document)
 VALUES(a.tenant_id,a.account_id,new_id,b,r,cut,botrow.config_id,(d#>>'{outcome,signedLots}')::bigint,
 d#>>'{outcome,reason}',d->>'inputHash',to_timestamp((d->>'asOf')::bigint/1000.0),d);
 PERFORM b08_event('b08.strategy.committed',jsonb_build_object('decisionId',new_id,'botId',b,'runId',r));
 RETURN '"committed"';
END $$;

CREATE FUNCTION b08_bind(rid uuid,cut bigint) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=b08_lock(); s b07_decision; hold b07_hold; x jsonb; terms jsonb; strat strategy_decision;
 oid uuid:=gen_random_uuid(); pid uuid; policy risk_policy; existing uuid; child uuid:=gen_random_uuid(); approved_version bigint;
BEGIN
 SELECT order_id INTO existing FROM venue_order JOIN intent USING(tenant_id,account_id,intent_id)
 WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND risk_id=rid;
 IF FOUND THEN RETURN existing; END IF;
 SELECT * INTO STRICT s FROM b07_decision WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND risk_id=rid;
 SELECT * INTO STRICT hold FROM b07_hold WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND risk_id=rid;
 x:=s.result->'execution'; pid:=(s.result->>'policyId')::uuid; approved_version:=(s.result->>'accountVersion')::bigint+1;
 SELECT * INTO STRICT policy FROM risk_policy WHERE tenant_id=a.tenant_id AND account_id=a.account_id ORDER BY revision DESC LIMIT 1;
 IF a.state<>'ready' OR a.version<>approved_version OR s.result->>'status' NOT IN ('approved','reduced')
 OR x->>'profile' IS DISTINCT FROM 'b08.synthetic-buy.1' OR x->>'mode' IS DISTINCT FROM a.mode::text OR x->>'memberId' IS DISTINCT FROM member_key()::text
 OR cut IS NULL OR cut<(s.result->>'at')::bigint OR cut>=(x->>'until')::bigint
 OR NOT coalesce((x->>'until')::bigint <= least((x#>>'{decision,outcome,expiresAt}')::bigint,
    (x#>>'{decision,closesAt}')::bigint+(policy.limits->>'maxSignalAgeMs')::bigint,(policy.limits#>>'{stamp,validUntil}')::bigint),false)
 OR NOT coalesce((x->>'entryCeiling')::numeric>0 AND mod((x->>'entryCeiling')::numeric,0.01)=0
    AND (x->>'buyCostPerLot')::numeric>=0 AND hold.cash_usd=hold.signed_lots*ceil(100*((x->>'entryCeiling')::numeric*0.001+(x->>'buyCostPerLot')::numeric))/100,false)
 OR hold.signed_lots<=0 OR x->>'specRevision' IS DISTINCT FROM '1' OR x->>'specId' IS DISTINCT FROM 'a0500000-0000-4000-8000-000000000002'
 OR policy.policy_id<>pid OR policy.revision::text IS DISTINCT FROM s.result->>'policyRevision' OR policy.limits IS DISTINCT FROM x->'policy'
 OR policy.effective_at>to_timestamp(cut/1000.0) OR (b07_ledger()->>'entryLatched')::boolean
 OR EXISTS(SELECT FROM b08_work WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND (lane<>'done' OR discrepancy))
 THEN RAISE EXCEPTION 'risk approval not dispatchable'; END IF;
 SELECT d.* INTO STRICT strat FROM strategy_decision d JOIN bot b USING(tenant_id,account_id,bot_id,config_id)
 JOIN checkpoint c USING(tenant_id,account_id,bot_id,run_id,bar_seq)
 WHERE d.tenant_id=a.tenant_id AND d.account_id=a.account_id AND d.bot_id=hold.bot_id AND d.run_id=(x->>'runId')::uuid
 AND NOT EXISTS(SELECT FROM b08_cut_conflict z WHERE (z.tenant_id,z.account_id,z.decision_id)=(d.tenant_id,d.account_id,d.decision_id))
 AND d.document=x->'decision' AND d.document->>'id'=hold.target_id AND d.target_lots>=hold.signed_lots
 AND b.spec_id=(x->>'specId')::uuid AND b.desired='running' AND b.runtime='running';
 terms:=jsonb_build_object('profile',x->>'profile','mode',a.mode,'entryCeiling',x->>'entryCeiling','buyCostPerLot',x->>'buyCostPerLot',
 'memberId',member_key()::text,'cashUSD',trim_scale(hold.cash_usd)::text,'until',x->'until','pauseEpoch',a.entry_epoch::text,
 'accountVersion',(a.version+1)::text,'clientId','sim-'||oid,'specId',x->>'specId','specRevision',1,'side','buy','lots',hold.signed_lots::text);
 INSERT INTO risk_decision VALUES(a.tenant_id,a.account_id,rid,s.request_key,s.request_hash,pid,approved_version-1,true,
 s.result->>'reason',s.result->>'snapshotHash',to_timestamp((s.result->>'at')::bigint/1000.0));
 INSERT INTO intent VALUES(a.tenant_id,a.account_id,oid,rid,true,(x->>'specId')::uuid,1,hold.signed_lots,'net',false,terms,to_timestamp(cut/1000.0));
 INSERT INTO child_plan VALUES(a.tenant_id,a.account_id,oid,child,hold.bot_id,strat.decision_id,hold.signed_lots);
 INSERT INTO reservation VALUES(a.tenant_id,a.account_id,oid,oid,'cash','USD',hold.cash_usd,hold.cash_usd,child);
 INSERT INTO venue_order VALUES(a.tenant_id,a.account_id,oid,oid,(x->>'specId')::uuid,terms->>'clientId',NULL,'ready',0,transaction_timestamp());
 INSERT INTO b08_work(tenant_id,account_id,order_id,lane,last_cut) VALUES(a.tenant_id,a.account_id,oid,'submit',cut);
 UPDATE account SET version=version+1 WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 PERFORM b08_event('b08.order.ready',jsonb_build_object('orderId',oid,'riskDecisionId',rid));
 RETURN oid;
END $$;

CREATE FUNCTION b08_release(o venue_order, terminal text) RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE qty amount; jid uuid:=gen_random_uuid();
BEGIN
 IF NOT ((o.state='ready' AND terminal IN ('expired','canceled')) OR
         (o.state IN ('unknown','submitting') AND terminal='rejected'))
 THEN RAISE EXCEPTION 'unused hold not proved'; END IF;
 SELECT remaining INTO STRICT qty FROM reservation WHERE tenant_id=o.tenant_id AND account_id=o.account_id AND reserve_id=o.order_id
 AND kind='cash' AND remaining=initial AND remaining>0 FOR UPDATE;
 INSERT INTO journal(tenant_id,account_id,journal_id,source_key,kind,effective_at,recorded_at,request_hash)
 VALUES(o.tenant_id,o.account_id,jid,'b08:release:'||o.order_id,'release',transaction_timestamp(),transaction_timestamp(),
 encode(sha256(convert_to(o.client_id||terminal,'UTF8')),'hex'));
 INSERT INTO posting(tenant_id,account_id,journal_id,line_no,book,ccy,delta)
 VALUES(o.tenant_id,o.account_id,jid,1,'reserved','USD',-qty),(o.tenant_id,o.account_id,jid,2,'available','USD',qty);
 UPDATE reservation SET remaining=0 WHERE tenant_id=o.tenant_id AND account_id=o.account_id AND reserve_id=o.order_id;
END $$;

CREATE FUNCTION b08_claim(oid uuid,h uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=b08_lock(); w b08_work;
BEGIN
 IF h IS NULL THEN RAISE EXCEPTION 'missing worker'; END IF;
 IF oid IS NULL THEN
   SELECT order_id INTO oid FROM b08_work WHERE tenant_id=a.tenant_id AND account_id=a.account_id
   AND lane<>'done' AND (holder IS NULL OR lease_until<=clock_timestamp())
   ORDER BY (lane='reconcile') DESC,last_cut,order_id LIMIT 1;
 END IF;
 UPDATE b08_work SET holder=h,epoch=epoch+1,lease_until=clock_timestamp()+interval '30 seconds'
 WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid AND lane<>'done'
 AND (holder IS NULL OR lease_until<=clock_timestamp()) RETURNING * INTO w;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('orderId',oid,'holder',h,'epoch',w.epoch::text);
END $$;

CREATE FUNCTION b08_prepare(oid uuid,h uuid,e bigint,cut bigint) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=b08_lock(); w b08_work; o venue_order; i intent; next_state text; action text:='none'; valid boolean;
BEGIN
 SELECT * INTO STRICT w FROM b08_work WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid FOR UPDATE;
 IF w.holder IS NULL OR w.holder IS DISTINCT FROM h OR w.epoch IS DISTINCT FROM e OR w.lease_until<=clock_timestamp()
 OR cut IS NULL OR cut<w.last_cut THEN RAISE EXCEPTION 'STALE_EPOCH or clock'; END IF;
 SELECT * INTO STRICT o FROM venue_order WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
 SELECT * INTO STRICT i FROM intent WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND intent_id=o.intent_id;
 IF o.state='ready' AND member_key()::text<>i.order_terms->>'memberId' THEN RAISE EXCEPTION 'entry authority changed'; END IF;
 IF o.state='ready' AND w.lane='submit' THEN
   SELECT EXISTS(SELECT FROM reservation r JOIN child_plan cp USING(tenant_id,account_id,intent_id)
     JOIN bot b USING(tenant_id,account_id,bot_id)
     JOIN strategy_decision d USING(tenant_id,account_id,decision_id,bot_id,config_id)
     JOIN checkpoint c USING(tenant_id,account_id,bot_id,run_id,bar_seq)
     JOIN risk_decision rd ON (rd.tenant_id,rd.account_id,rd.risk_id)=(r.tenant_id,r.account_id,i.risk_id)
     JOIN b07_hold bh ON (bh.tenant_id,bh.account_id,bh.bot_id,bh.risk_id)=(r.tenant_id,r.account_id,b.bot_id,i.risk_id)
     WHERE r.tenant_id=a.tenant_id AND r.account_id=a.account_id AND r.intent_id=i.intent_id
     AND r.remaining=r.initial AND r.initial=bh.cash_usd AND bh.signed_lots=i.lots AND r.kind='cash' AND r.ccy='USD'
     AND NOT EXISTS(SELECT FROM b08_cut_conflict z WHERE (z.tenant_id,z.account_id,z.decision_id)=(d.tenant_id,d.account_id,d.decision_id))
     AND b.runtime='running' AND b.desired='running' AND b.spec_id=i.spec_id AND rd.allowed
     AND rd.policy_id=(SELECT policy_id FROM risk_policy WHERE tenant_id=a.tenant_id AND account_id=a.account_id ORDER BY revision DESC LIMIT 1))
   INTO valid;
   IF cut>=(i.order_terms->>'until')::bigint THEN next_state:='expired';
   ELSIF NOT valid OR a.state<>'ready' OR a.entry_epoch::text<>i.order_terms->>'pauseEpoch'
     OR a.version::text<>i.order_terms->>'accountVersion' OR w.discrepancy THEN next_state:='canceled';
   ELSE next_state:='submitting'; action:='send'; END IF;
   IF action='none' THEN PERFORM b08_release(o,next_state); END IF;
 ELSIF o.state IN ('submitting','unknown','open') AND w.lane='reconcile' THEN
   action:='lookup'; next_state:=CASE WHEN o.state='submitting' THEN 'unknown' ELSE o.state END;
 ELSE RAISE EXCEPTION 'invalid dispatch transition'; END IF;
 UPDATE venue_order SET state=next_state,epoch=e,updated_at=clock_timestamp() WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
 UPDATE b08_work SET lane=CASE WHEN action='none' THEN 'done' ELSE 'reconcile' END,last_cut=cut,submit_cut=CASE WHEN action='send' THEN cut ELSE submit_cut END
 WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
 IF next_state<>o.state THEN
   UPDATE account SET version=version+1 WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
   PERFORM b08_event('b08.order.'||next_state,jsonb_build_object('orderId',oid,'epoch',e::text,'cut',cut));
 END IF;
 RETURN jsonb_build_object('action',action,'state',next_state,'terms',i.order_terms);
END $$;

-- Facts may arrive after a worker loses its lease. Correlate to the immutable
-- submission; facts never grant another send ticket.
CREATE FUNCTION b08_observe(oid uuid, fact jsonb) RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE a account:=b08_lock(); o venue_order; kind text:=fact->>'kind'; w b08_work; conflict boolean; next_state text; i intent;
BEGIN
 SELECT * INTO STRICT o FROM venue_order WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
 SELECT * INTO STRICT i FROM intent WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND intent_id=o.intent_id;
 SELECT * INTO STRICT w FROM b08_work WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
 IF o.epoch=0 OR o.state IN ('ready','expired','canceled') OR jsonb_typeof(fact) IS DISTINCT FROM 'object'
 OR octet_length(fact::text)>1500 OR fact->>'clientId' IS DISTINCT FROM o.client_id
 OR fact->>'mode' IS DISTINCT FROM a.mode::text OR fact->>'specId' IS DISTINCT FROM o.spec_id::text
 OR jsonb_typeof(fact->'eventId') IS DISTINCT FROM 'string' OR NOT coalesce(fact->>'eventId' ~ '^[A-Za-z0-9_.:-]{1,120}$',false)
 OR kind IS NULL OR kind NOT IN ('ack','definitive_rejection','inconclusive','execution')
 THEN RAISE EXCEPTION 'uncorrelated simulator evidence'; END IF;
 IF fact - ARRAY['eventId','clientId','specId','mode','kind'] -
     (CASE WHEN kind='execution' THEN ARRAY['lots','price','executionId','occurredAt'] ELSE ARRAY[]::text[] END) <> '{}'::jsonb
 THEN RAISE EXCEPTION 'unexpected observation fields'; END IF;
 IF kind='execution' AND NOT coalesce((fact->>'lots' ~ '^[1-9][0-9]{0,18}$') AND (fact->>'price' ~ '^[0-9]{1,18}([.][0-9]{1,2})?$')
 AND jsonb_typeof(fact->'executionId')='string' AND jsonb_typeof(fact->'lots')='string' AND jsonb_typeof(fact->'price')='string'
 AND jsonb_typeof(fact->'occurredAt')='number' AND fact->>'occurredAt' ~ '^[0-9]{1,15}$'
 AND (fact->>'price')::numeric>0 AND fact->>'executionId' ~ '^[A-Za-z0-9_.:-]{1,120}$',false)
 THEN RAISE EXCEPTION 'invalid execution observation'; END IF;
 IF kind='execution' THEN
   fact:=jsonb_set(fact,'{price}',to_jsonb(trim_scale((fact->>'price')::numeric)::text));
 END IF;
 IF EXISTS(SELECT FROM b08_observation WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid AND event=fact)
 THEN RETURN o.state; END IF;
 conflict:=w.discrepancy OR EXISTS(SELECT FROM b08_observation WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid
 AND (event->>'eventId'=fact->>'eventId' OR (kind='execution' AND event->>'executionId'=fact->>'executionId'
 AND (event->>'lots',event->>'price') IS DISTINCT FROM (fact->>'lots',fact->>'price'))));
 INSERT INTO b08_observation(tenant_id,account_id,order_id,event) VALUES(a.tenant_id,a.account_id,oid,fact);
 IF kind='definitive_rejection' AND (o.state='open' OR EXISTS(SELECT FROM b08_observation WHERE tenant_id=a.tenant_id
 AND account_id=a.account_id AND order_id=oid AND event->>'kind' IN ('execution','ack'))) THEN conflict:=true; END IF;
 IF o.state='rejected' AND kind IN ('ack','execution') THEN conflict:=true; END IF;
 IF kind='execution' THEN
   IF EXISTS(SELECT FROM b08_execution_fact f WHERE f.tenant_id=a.tenant_id AND f.account_id=a.account_id AND f.execution_id=fact->>'executionId'
     AND (f.order_id,f.lots,f.price,f.occurred_at) IS DISTINCT FROM (oid,(fact->>'lots')::bigint,(fact->>'price')::numeric,(fact->>'occurredAt')::bigint))
     OR (fact->>'price')::numeric>(i.order_terms->>'entryCeiling')::numeric
     OR (fact->>'occurredAt')::bigint < w.submit_cut
     OR (fact->>'lots')::numeric + (SELECT coalesce(sum(lots),0) FROM b08_execution_fact f WHERE f.tenant_id=a.tenant_id
        AND f.account_id=a.account_id AND f.order_id=oid AND f.execution_id<>fact->>'executionId')>i.lots
   THEN conflict:=true; END IF;
   IF NOT conflict THEN
     INSERT INTO b08_execution_fact VALUES(a.tenant_id,a.account_id,fact->>'executionId',oid,(fact->>'lots')::bigint,
       (fact->>'price')::numeric,(fact->>'occurredAt')::bigint) ON CONFLICT DO NOTHING;
   END IF;
 END IF;
 IF conflict THEN next_state:='unknown';
 ELSIF kind='definitive_rejection' THEN
   next_state:='rejected';
   IF o.state<>'rejected' THEN PERFORM b08_release(o,next_state); END IF;
 ELSIF kind='ack' THEN next_state:='open';
 ELSIF o.state IN ('open','rejected') THEN next_state:=o.state;
 ELSE next_state:='unknown'; END IF;
 UPDATE b08_work SET discrepancy=conflict,lane=CASE WHEN next_state='rejected' THEN 'done' ELSE 'reconcile' END
 WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
 UPDATE venue_order SET state=next_state,updated_at=clock_timestamp() WHERE tenant_id=a.tenant_id AND account_id=a.account_id AND order_id=oid;
 UPDATE account SET version=version+1 WHERE tenant_id=a.tenant_id AND account_id=a.account_id;
 PERFORM b08_event('b08.observation.recorded',jsonb_build_object('orderId',oid,'state',next_state,'discrepancy',conflict,'eventId',fact->>'eventId'));
 RETURN next_state;
END $$;

CREATE OR REPLACE FUNCTION b07_ledger() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE locked account := b07_lock(); free_cash numeric; staged jsonb;
BEGIN
    SELECT coalesce(sum(delta),0) INTO free_cash FROM posting
    WHERE tenant_id=locked.tenant_id AND account_id=locked.account_id AND ccy='USD' AND book='available';
    SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t."botId"),'[]'::jsonb) INTO staged FROM (
        SELECT bot_id AS "botId",
            coalesce(sum(signed_lots) FILTER (WHERE signed_lots>0),0)::text AS "increaseLots",
            coalesce(-sum(signed_lots) FILTER (WHERE signed_lots<0),0)::text AS "exitLots",
            trim_scale(sum(loss_usd))::text AS "lossUSD"
        FROM b07_hold bh WHERE NOT EXISTS (SELECT FROM intent i JOIN reservation r USING(tenant_id,account_id,intent_id) WHERE (i.tenant_id,i.account_id,i.risk_id)=(bh.tenant_id,bh.account_id,bh.risk_id) AND r.remaining=0) AND tenant_id=locked.tenant_id AND account_id=locked.account_id GROUP BY bot_id
    ) t;
    RETURN jsonb_build_object('version',locked.version::text,'memberId',member_key()::text,'cashUSD',trim_scale(free_cash)::text,
        'entryLatched',EXISTS(SELECT FROM b08_work w WHERE w.tenant_id=locked.tenant_id AND w.account_id=locked.account_id AND (w.discrepancy OR w.lane='reconcile')) OR EXISTS(SELECT FROM b07_decision d WHERE d.tenant_id=locked.tenant_id
            AND d.account_id=locked.account_id AND d.result->>'latch' IN ('DAILY_LOSS_LIMIT','DRAWDOWN_LIMIT')),
        'staged',staged);
END $$;

DO $$
DECLARE worker text:=current_database()||'_execution'; writer text:=current_database()||'_writer'; f regprocedure;
BEGIN
 EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS',worker);
 EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I',current_database(),worker);
 EXECUTE format('GRANT USAGE ON SCHEMA ta TO %I',worker);
 EXECUTE format('GRANT SELECT ON environment TO %I',worker);

 EXECUTE format('GRANT SELECT(tenant_id,account_id,journal_id,ccy,delta) ON posting TO %I',worker);
 EXECUTE format('GRANT EXECUTE ON FUNCTION tenant_key(),account_key(),authorized() TO %I',worker);
 EXECUTE format('GRANT SELECT,INSERT,UPDATE ON checkpoint,risk_stream,b08_work,venue_order,reservation TO %I',writer);
 EXECUTE format('GRANT SELECT,INSERT ON strategy_decision,risk_decision,intent,child_plan,b08_observation,b08_execution_fact,b08_cut_conflict TO %I',writer);
 EXECUTE format('GRANT SELECT ON risk_policy,strategy_config TO %I',writer);
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',writer);
 FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE n.nspname='ta' AND left(p.proname,4)='b08_' LOOP
   EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
   EXECUTE format('ALTER FUNCTION %s OWNER TO %I',f,writer);
   IF split_part(f::text,'(',1) IN ('b08_strategy','b08_claim','b08_prepare','b08_observe','b08_lock') THEN
     EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I',f,worker);
   END IF;
 END LOOP;
 EXECUTE format('GRANT EXECUTE ON FUNCTION b08_bind(uuid,bigint) TO %I',current_database()||'_risk');
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',writer);
END $$;
