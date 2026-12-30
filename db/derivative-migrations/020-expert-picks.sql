SET LOCAL search_path=ta,pg_catalog;
CREATE TABLE pick_fact(
 tenant_id uuid NOT NULL,account_id uuid NOT NULL,event_key text NOT NULL,
 document jsonb NOT NULL,committed_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
 PRIMARY KEY(tenant_id,account_id,event_key),
 FOREIGN KEY(tenant_id,account_id) REFERENCES account(tenant_id,account_id));
CREATE TABLE pick_preference(
 tenant_id uuid NOT NULL,account_id uuid NOT NULL,member_id uuid NOT NULL,
 enabled boolean NOT NULL DEFAULT false,
 events jsonb NOT NULL DEFAULT '["PICK_NEW","PICK_UPDATED","CONFIDENCE_CHANGED","ENTRY_ZONE","TARGET_OBSERVED","STOP_OBSERVED","INVALIDATED","EXPIRED","RISK_WARNING","BOT_LIFECYCLE"]',
 filters jsonb NOT NULL DEFAULT '{}',
 PRIMARY KEY(tenant_id,account_id,member_id),
 FOREIGN KEY(tenant_id,member_id) REFERENCES member(tenant_id,user_id),
 FOREIGN KEY(tenant_id,account_id) REFERENCES account(tenant_id,account_id));
CREATE TABLE pick_notice(
 tenant_id uuid NOT NULL,account_id uuid NOT NULL,member_id uuid NOT NULL,event_key text NOT NULL,
 read boolean NOT NULL DEFAULT false,
 PRIMARY KEY(tenant_id,account_id,member_id,event_key),
 FOREIGN KEY(tenant_id,member_id) REFERENCES member(tenant_id,user_id),
 FOREIGN KEY(tenant_id,account_id) REFERENCES account(tenant_id,account_id),
 FOREIGN KEY(tenant_id,account_id,event_key) REFERENCES pick_fact(tenant_id,account_id,event_key));
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON pick_fact FOR EACH ROW EXECUTE FUNCTION refuse_change();
ALTER TABLE pick_fact ENABLE ROW LEVEL SECURITY;
ALTER TABLE pick_preference ENABLE ROW LEVEL SECURITY;
ALTER TABLE pick_notice ENABLE ROW LEVEL SECURITY;
CREATE POLICY scoped ON pick_fact USING(tenant_id=tenant_key() AND account_id=account_key() AND authorized());
CREATE POLICY scoped ON pick_preference USING(tenant_id=tenant_key()
 AND (account_id=account_key() OR EXISTS(SELECT FROM continuous_paper c WHERE c.tenant_id=tenant_key() AND c.account_id=account_key() AND c.anchor_id=pick_preference.account_id AND c.controller=member_key()))
 AND (member_id=member_key() OR current_user=current_database()||'_linear_writer') AND authorized());
CREATE POLICY scoped ON pick_notice USING(tenant_id=tenant_key() AND account_id=account_key() AND (member_id=member_key() OR current_user=current_database()||'_linear_writer') AND authorized());
-- Private boolean authorization seam. Exposes no membership rows to the writer role.
CREATE FUNCTION pick_recipient(recipient_ uuid,source_ uuid) RETURNS boolean LANGUAGE sql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
 SELECT authorized() AND
  (source_=account_key() OR EXISTS(SELECT FROM continuous_paper c WHERE c.tenant_id=tenant_key()
   AND c.account_id=source_ AND c.anchor_id=account_key() AND c.controller=member_key())) AND
  EXISTS(SELECT FROM account_grant g JOIN member m ON m.tenant_id=g.tenant_id AND m.user_id=g.user_id
   WHERE g.tenant_id=tenant_key() AND g.account_id=source_ AND g.user_id=recipient_ AND m.state='active')
$$;
REVOKE ALL ON FUNCTION pick_recipient(uuid,uuid) FROM PUBLIC;
CREATE TABLE operational_notice(
 tenant_id uuid NOT NULL,account_id uuid NOT NULL,member_id uuid NOT NULL,source_id uuid NOT NULL,
 event_key text NOT NULL,kind text NOT NULL CHECK(kind IN ('BOT_LIFECYCLE','RISK_WARNING')),
 document jsonb NOT NULL,read boolean NOT NULL DEFAULT false,
 PRIMARY KEY(tenant_id,account_id,member_id,event_key),
 FOREIGN KEY(tenant_id,member_id) REFERENCES member(tenant_id,user_id),
 FOREIGN KEY(tenant_id,account_id) REFERENCES account(tenant_id,account_id),
 FOREIGN KEY(tenant_id,source_id) REFERENCES account(tenant_id,account_id));
ALTER TABLE operational_notice ENABLE ROW LEVEL SECURITY;
CREATE POLICY scoped ON operational_notice USING(tenant_id=tenant_key() AND (account_id=account_key() OR source_id=account_key()) AND member_id=member_key() AND authorized());
CREATE FUNCTION expert_operational_notice() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE kind_ text; key_ text; seq_ bigint; body_ jsonb;
BEGIN
 IF NEW.desired IS DISTINCT FROM OLD.desired THEN kind_:='BOT_LIFECYCLE';
 ELSIF NEW.pass_failed=true AND OLD.pass_failed IS DISTINCT FROM true THEN kind_:='RISK_WARNING';
 ELSE RETURN NEW; END IF;
 IF NEW.tenant_id IS DISTINCT FROM tenant_key() OR NEW.controller IS DISTINCT FROM member_key() THEN RAISE EXCEPTION 'notice actor mismatch'; END IF;
 key_:=NEW.account_id::text||':'||NEW.control_revision::text||':'||NEW.epoch::text||':'||kind_;
 body_:=jsonb_build_object('kind',kind_,'botId',NEW.account_id,'state',NEW.desired,'source','committed_continuous_state',
  'reason',CASE WHEN kind_='RISK_WARNING' THEN 'worker_pass_failed_protection_status_requires_review' ELSE 'authorized_lifecycle_transition' END,
  'origin','SIMULATED','basis','committed_state','occurredAt',transaction_timestamp());
 -- A worker-pass warning cannot itself assert a loss, fill, or protection execution.
 INSERT INTO operational_notice SELECT NEW.tenant_id,NEW.anchor_id,NEW.controller,NEW.account_id,key_,kind_,body_,false
 WHERE EXISTS(SELECT FROM pick_preference p WHERE p.tenant_id=NEW.tenant_id AND p.account_id=NEW.anchor_id AND p.member_id=NEW.controller AND p.enabled AND p.events ? kind_)
 ON CONFLICT DO NOTHING;
 UPDATE account SET next_event=next_event+1 WHERE tenant_id=tenant_key() AND account_id=account_key() RETURNING next_event-1 INTO seq_;
 INSERT INTO outbox VALUES(tenant_key(),account_key(),seq_,gen_random_uuid(),'notification.'||kind_,1,transaction_timestamp(),body_);
 RETURN NEW;
END $$;
CREATE TRIGGER expert_operational_notice AFTER UPDATE ON continuous_paper FOR EACH ROW EXECUTE FUNCTION expert_operational_notice();
CREATE FUNCTION expert_picks(op text,p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE seq bigint; doc jsonb; revision_ jsonb; snapshot_ jsonb; key_ text; original_ jsonb; changed integer; rows_ jsonb;
BEGIN
 PERFORM b11_fence();
 PERFORM 1 FROM account WHERE tenant_id=tenant_key() AND account_id=account_key() AND mode='PAPER' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'account unavailable' USING ERRCODE='42501'; END IF;
 IF op='detail' THEN
  SELECT document INTO doc FROM pick_fact WHERE tenant_id=tenant_key() AND account_id=account_key()
   AND event_key=(p->>'id')||':'||(p->>'revision');
  IF NOT FOUND THEN RAISE EXCEPTION 'pick unavailable' USING ERRCODE='42501'; END IF;
  RETURN doc;
 ELSIF op='publish' THEN
  IF jsonb_array_length(p)>500 THEN RAISE EXCEPTION 'batch too large'; END IF;
  FOR doc IN SELECT value FROM jsonb_array_elements(p) LOOP
   IF doc->>'origin' IS DISTINCT FROM 'SIMULATED' OR doc->>'previewAuthority' IS DISTINCT FROM 'NONE'
    OR jsonb_typeof(doc->'revisions')<>'array' OR jsonb_array_length(doc->'revisions')>64
    OR doc->>'pickId' !~ '^[a-f0-9]{8}-[a-f0-9]{4}-5[a-f0-9]{3}-8[a-f0-9]{3}-[a-f0-9]{12}$'
    THEN RAISE EXCEPTION 'invalid pick fact'; END IF;
   FOR revision_ IN SELECT value FROM jsonb_array_elements(doc->'revisions') ORDER BY (value->>'revision')::int LOOP
    key_:=(doc->>'pickId')||':'||(revision_->>'revision');
    snapshot_:=doc||jsonb_build_object('revision',revision_->>'revision','status',revision_->>'status',
      'reason',revision_->>'reason','asOf',revision_->>'at',
      'score',(doc->'score')||jsonb_build_object('points',revision_->'score'),
      'historicalOutcomes',(SELECT coalesce(jsonb_agg(value ORDER BY value->>'observedAt'),'[]') FROM jsonb_array_elements(doc->'historicalOutcomes') WHERE (value->>'governingRevision')::int<=(revision_->>'revision')::int),
      'revisions',(SELECT jsonb_agg(value ORDER BY (value->>'revision')::int) FROM jsonb_array_elements(doc->'revisions') WHERE (value->>'revision')::int<=(revision_->>'revision')::int));
    SELECT document INTO original_ FROM pick_fact WHERE tenant_id=tenant_key() AND account_id=account_key() AND event_key=key_;
    IF FOUND THEN
     IF original_ IS DISTINCT FROM snapshot_ THEN RAISE EXCEPTION 'immutable revision conflict' USING ERRCODE='P0409'; END IF;
     CONTINUE;
    END IF;
    IF (revision_->>'revision')::int>1 AND NOT EXISTS(SELECT FROM pick_fact WHERE tenant_id=tenant_key() AND account_id=account_key()
     AND event_key=(doc->>'pickId')||':'||((revision_->>'revision')::int-1)::text) THEN RAISE EXCEPTION 'revision predecessor missing'; END IF;
    INSERT INTO pick_fact VALUES(tenant_key(),account_key(),key_,snapshot_);
    UPDATE account SET next_event=next_event+1 WHERE tenant_id=tenant_key() AND account_id=account_key() RETURNING next_event-1 INTO seq;
    INSERT INTO outbox VALUES(tenant_key(),account_key(),seq,gen_random_uuid(),'pick.'||(revision_->>'event'),1,transaction_timestamp(),
      jsonb_build_object('pickId',doc->>'pickId','revision',revision_->>'revision','event',revision_->>'event','origin','SIMULATED'));
    INSERT INTO pick_notice SELECT tenant_key(),account_key(),member_id,key_,false FROM pick_preference
     WHERE tenant_id=tenant_key() AND account_id=account_key() AND enabled AND events ? (revision_->>'event')
     AND (NOT filters ? 'category' OR filters->>'category'=doc->>'category')
     AND (NOT filters ? 'strategyId' OR filters->>'strategyId'=doc->>'strategyId')
     AND (NOT filters ? 'direction' OR filters->>'direction'=doc->>'direction')
     AND (NOT filters ? 'timeframe' OR filters->>'timeframe'=doc->>'timeframe')
     AND (NOT filters ? 'pickId' OR filters->>'pickId'=doc->>'pickId')
     AND pick_recipient(member_id,account_key())
     ON CONFLICT DO NOTHING;
   END LOOP;
  END LOOP;
  RETURN 'true';
 ELSIF op='subscribe' THEN
  IF jsonb_typeof(p->'enabled')<>'boolean' OR (p ? 'events' AND (jsonb_typeof(p->'events')<>'array' OR jsonb_array_length(p->'events')<1 OR jsonb_array_length(p->'events')>10))
   OR EXISTS(SELECT FROM jsonb_array_elements_text(coalesce(p->'events','[]')) v WHERE v NOT IN
    ('PICK_NEW','PICK_UPDATED','CONFIDENCE_CHANGED','ENTRY_ZONE','TARGET_OBSERVED','STOP_OBSERVED','INVALIDATED','EXPIRED','RISK_WARNING','BOT_LIFECYCLE'))
   OR (p ? 'filters' AND (jsonb_typeof(p->'filters')<>'object' OR EXISTS(SELECT FROM jsonb_object_keys(p->'filters') k WHERE k NOT IN ('category','strategyId','direction','timeframe','pickId'))))
   THEN RAISE EXCEPTION 'invalid preferences'; END IF;
  INSERT INTO pick_preference(tenant_id,account_id,member_id,enabled,events,filters)
   VALUES(tenant_key(),account_key(),member_key(),(p->>'enabled')::boolean,
    coalesce(p->'events','["PICK_NEW","PICK_UPDATED","CONFIDENCE_CHANGED","ENTRY_ZONE","TARGET_OBSERVED","STOP_OBSERVED","INVALIDATED","EXPIRED","RISK_WARNING","BOT_LIFECYCLE"]'),coalesce(p->'filters','{}'))
   ON CONFLICT(tenant_id,account_id,member_id) DO UPDATE SET enabled=excluded.enabled,events=excluded.events,filters=excluded.filters;
 ELSIF op='read' THEN
  UPDATE pick_notice SET read=true WHERE tenant_id=tenant_key() AND account_id=account_key() AND member_id=member_key() AND event_key=p->>'id';
  IF NOT FOUND THEN
   UPDATE operational_notice SET read=true WHERE tenant_id=tenant_key() AND account_id=account_key() AND member_id=member_key() AND event_key=p->>'id'
    AND pick_recipient(member_key(),source_id);
   IF NOT FOUND THEN RAISE EXCEPTION 'notice unavailable' USING ERRCODE='42501'; END IF;
  END IF;
 ELSIF op<>'list' THEN RAISE EXCEPTION 'unsupported operation'; END IF;
 SELECT coalesce(jsonb_agg(document ORDER BY document->>'pickId'),'[]') INTO rows_ FROM
 (SELECT DISTINCT ON(document->>'pickId') document FROM pick_fact WHERE tenant_id=tenant_key() AND account_id=account_key()
  ORDER BY document->>'pickId',(document->>'revision')::int DESC) current_;
 RETURN jsonb_build_object('items',rows_,'notifications',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',event_key,'read',read,'revision',split_part(event_key,':',2),'pickId',split_part(event_key,':',1),'reasons',jsonb_build_array((SELECT document->'revisions'->-1->>'event' FROM pick_fact f WHERE f.tenant_id=pick_notice.tenant_id AND f.account_id=pick_notice.account_id AND f.event_key=pick_notice.event_key)))),'[]')
  FROM pick_notice WHERE tenant_id=tenant_key() AND account_id=account_key() AND member_id=member_key()) ||
  (SELECT coalesce(jsonb_agg(document||jsonb_build_object('id',event_key,'read',read,'reasons',jsonb_build_array(kind))),'[]')
   FROM operational_notice WHERE tenant_id=tenant_key() AND account_id=account_key() AND member_id=member_key()
   AND pick_recipient(member_key(),source_id)),
  'subscription',coalesce((SELECT jsonb_build_object('enabled',enabled,'filters',filters,'events',events) FROM pick_preference WHERE tenant_id=tenant_key() AND account_id=account_key() AND member_id=member_key()),jsonb_build_object('enabled',false,'filters','{}'::jsonb,'events','[]'::jsonb)),
  'subscribed',coalesce((SELECT enabled FROM pick_preference WHERE tenant_id=tenant_key() AND account_id=account_key() AND member_id=member_key()),false));
END $$;
DO $$ DECLARE w text:=current_database()||'_linear_writer'; r text:=current_database()||'_linear';
BEGIN
 REVOKE ALL ON FUNCTION expert_picks(text,jsonb),expert_operational_notice() FROM PUBLIC;
 EXECUTE format('GRANT SELECT,INSERT,UPDATE ON pick_fact,pick_notice,pick_preference,operational_notice TO %I',w);
 EXECUTE format('GRANT EXECUTE ON FUNCTION pick_recipient(uuid,uuid) TO %I',w);
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',w);
 EXECUTE format('ALTER FUNCTION expert_picks(text,jsonb) OWNER TO %I',w);
 EXECUTE format('ALTER FUNCTION expert_operational_notice() OWNER TO %I',w);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',w);
 EXECUTE format('GRANT EXECUTE ON FUNCTION expert_picks(text,jsonb) TO %I',r);
END $$;

CREATE TABLE ta.pick_command(
 tenant_id uuid NOT NULL,account_id uuid NOT NULL,member_id uuid NOT NULL,command_id uuid NOT NULL,
 request jsonb NOT NULL,result jsonb NOT NULL,
 PRIMARY KEY(tenant_id,account_id,member_id,command_id));
ALTER TABLE ta.pick_command ENABLE ROW LEVEL SECURITY;
CREATE POLICY scoped ON ta.pick_command USING(tenant_id=ta.tenant_key() AND account_id=ta.account_key() AND member_id=ta.member_key() AND ta.authorized());
CREATE FUNCTION ta.expert_pick_command(cid uuid,op text,p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE old pick_command; result_ jsonb;
BEGIN
 PERFORM b11_fence();
 PERFORM 1 FROM account WHERE tenant_id=tenant_key() AND account_id=account_key() FOR UPDATE;
 SELECT * INTO old FROM pick_command WHERE tenant_id=tenant_key() AND account_id=account_key() AND member_id=member_key() AND command_id=cid;
 IF FOUND THEN
  IF old.request IS DISTINCT FROM jsonb_build_object('op',op,'payload',p) THEN RAISE EXCEPTION 'command conflict' USING ERRCODE='P0409'; END IF;
  RETURN old.result;
 END IF;
 IF op NOT IN ('publish','subscribe','read','preview') THEN RAISE EXCEPTION 'unsupported command'; END IF;
 IF op='preview' THEN result_:=p; ELSE result_:=expert_picks(op,p); END IF;
 INSERT INTO pick_command VALUES(tenant_key(),account_key(),member_key(),cid,jsonb_build_object('op',op,'payload',p),result_);
 RETURN result_;
END $$;
DO $$ DECLARE w text:=current_database()||'_linear_writer';r text:=current_database()||'_linear';
BEGIN
 REVOKE ALL ON FUNCTION ta.expert_pick_command(uuid,text,jsonb) FROM PUBLIC;
 EXECUTE format('GRANT SELECT,INSERT ON ta.pick_command TO %I',w);
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',w);
 EXECUTE format('ALTER FUNCTION ta.expert_pick_command(uuid,text,jsonb) OWNER TO %I',w);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',w);
 EXECUTE format('GRANT EXECUTE ON FUNCTION ta.expert_pick_command(uuid,text,jsonb) TO %I',r);
END $$;
