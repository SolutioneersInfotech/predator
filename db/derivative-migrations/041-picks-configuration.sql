SET LOCAL search_path=ta,pg_catalog;
-- B23-C: profile definitions are operator-approved; neither a login nor a
-- workspace founder is permission-administrator authority. No grant seeded.
CREATE TABLE workspace_permission_profile (
 id text PRIMARY KEY CHECK(id ~ '^[a-z0-9-]{1,40}$'),
 permissions text[] NOT NULL CHECK(cardinality(permissions) BETWEEN 1 AND 5 AND permissions <@
 ARRAY['picks.read','research.read','research.run','strategy.read','notifications.manageOwn']::text[]),
 enabled boolean NOT NULL DEFAULT false
);
CREATE TABLE workspace_permission_admin (
 tenant_id uuid NOT NULL, member_id uuid NOT NULL, profile_id text REFERENCES workspace_permission_profile,
 expires_at timestamptz NOT NULL, PRIMARY KEY(tenant_id,member_id,profile_id),
 FOREIGN KEY(tenant_id,member_id) REFERENCES member(tenant_id,user_id)
);
CREATE TABLE workspace_permission_assignment (
 tenant_id uuid NOT NULL, member_id uuid NOT NULL, profile_id text NOT NULL REFERENCES workspace_permission_profile,
 PRIMARY KEY(tenant_id,member_id,profile_id), FOREIGN KEY(tenant_id,member_id) REFERENCES member(tenant_id,user_id)
);
CREATE TABLE workspace_permission_onboarding (
 issuer text PRIMARY KEY REFERENCES onboarding_policy, profile_id text NOT NULL REFERENCES workspace_permission_profile,
 valid_from timestamptz NOT NULL DEFAULT clock_timestamp(), expires_at timestamptz NOT NULL,
 CHECK(valid_from<expires_at)
);
CREATE TABLE workspace_permission_audit (
 tenant_id uuid NOT NULL, actor uuid, target uuid NOT NULL, profile_id text NOT NULL,
 action text NOT NULL CHECK(action IN ('assigned','revoked','onboarded')), at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE workspace_permission_operator_audit (
 operator_role text NOT NULL DEFAULT session_user, profile_id text NOT NULL,
 action text NOT NULL CHECK(action IN ('defined','appointed-admin','approved-onboarding')),
 tenant_id uuid,member_id uuid,issuer text,expires_at timestamptz,at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON TABLE workspace_permission_operator_audit FROM PUBLIC;
CREATE FUNCTION workspace_profile_grants(t uuid DEFAULT NULL,u uuid DEFAULT NULL)
RETURNS TABLE(tenant_id uuid,member_id uuid,permissions text[]) LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
 SELECT a.tenant_id,a.member_id,array_agg(DISTINCT p ORDER BY p)
 FROM workspace_permission_assignment a JOIN workspace_permission_profile d ON d.id=a.profile_id AND d.enabled
 CROSS JOIN LATERAL unnest(d.permissions) p
 JOIN member m ON m.tenant_id=a.tenant_id AND m.user_id=a.member_id AND m.state='active'
 JOIN tenant x ON x.tenant_id=a.tenant_id AND x.state='active'
 WHERE (t IS NULL OR a.tenant_id=t) AND (u IS NULL OR a.member_id=u)
 AND (EXISTS(SELECT FROM runtime_bindings(m.issuer,m.subject,a.tenant_id,a.member_id) b WHERE b.state='ready')
 OR (workspace_role(a.tenant_id,a.member_id) IN ('analyst','admin') AND EXISTS(SELECT FROM workspace_memberships(m.issuer,m.subject,a.tenant_id,a.member_id) b WHERE b.state='ready')))
 GROUP BY a.tenant_id,a.member_id
$$;

-- Operator-only entry point; never granted to HTTP runtime roles. Preview has
-- no mutations or audit side-effects. The target member fence is acquired
-- NOWAIT to avoid blocking session pools across connections.
CREATE FUNCTION workspace_profile_apply(t uuid,actor uuid,target uuid,profile text,action text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE def workspace_permission_profile; present boolean; changed boolean:=false; primary_ boolean;
BEGIN
 IF current_database()<>'ta_paper' OR t IS NULL OR target IS NULL OR profile IS NULL OR
   action IS NULL OR action NOT IN ('preview','assign','revoke') THEN RAISE insufficient_privilege; END IF;
 IF actor IS NOT NULL AND (actor=target OR coalesce(workspace_role(t,actor),'') NOT IN ('owner','admin') OR NOT EXISTS(
   SELECT FROM workspace_permission_admin a WHERE a.tenant_id=t AND a.member_id=actor AND a.profile_id=profile AND a.expires_at>clock_timestamp()))
 THEN RAISE insufficient_privilege; END IF;
 SELECT * INTO def FROM workspace_permission_profile WHERE id=profile AND (enabled OR action='revoke');
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 SELECT EXISTS(SELECT FROM runtime_bindings(NULL,NULL,t,target) b WHERE b.state='ready') INTO primary_;
 IF NOT primary_ AND (coalesce(workspace_role(t,target),'') NOT IN ('analyst','admin') OR NOT EXISTS(SELECT FROM workspace_memberships(NULL,NULL,t,target) b WHERE b.state='ready')) THEN RAISE insufficient_privilege; END IF;
 IF actor IS NOT NULL AND workspace_role(t,actor)='admin' AND workspace_role(t,target) IN ('owner','admin') THEN RAISE insufficient_privilege; END IF;
 IF action<>'preview' THEN
   IF primary_ THEN PERFORM 1 FROM runtime_binding WHERE tenant_id=t AND member_id=target AND state='ready' FOR UPDATE NOWAIT;
   ELSE PERFORM 1 FROM workspace_guest WHERE tenant_id=t AND member_id=target AND state='ready' FOR UPDATE NOWAIT; END IF;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
   PERFORM 1 FROM member WHERE tenant_id=t AND user_id=target AND state='active' FOR UPDATE NOWAIT;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 END IF;
 SELECT EXISTS(SELECT FROM workspace_permission_assignment a WHERE a.tenant_id=t AND a.member_id=target AND a.profile_id=profile) INTO present;
 IF action='assign' THEN
    INSERT INTO workspace_permission_assignment VALUES(t,target,profile) ON CONFLICT DO NOTHING;
    changed:=FOUND;
 ELSIF action='revoke' THEN
    DELETE FROM workspace_permission_assignment a WHERE a.tenant_id=t AND a.member_id=target AND a.profile_id=profile;
    changed:=FOUND;
 END IF;
 IF changed THEN INSERT INTO workspace_permission_audit(tenant_id,actor,target,profile_id,action)
 VALUES(t,actor,target,profile,CASE action WHEN 'assign' THEN 'assigned' ELSE 'revoked' END); END IF;
 RETURN jsonb_build_object('tenantId',t,'memberId',target,'profileId',profile,'permissions',def.permissions,
 'assigned',CASE action WHEN 'assign' THEN true WHEN 'revoke' THEN false ELSE present END,'changed',changed,'dryRun',action='preview');
END $$;
CREATE FUNCTION workspace_profile_control(t uuid,u uuid,action text,p jsonb) RETURNS jsonb LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
BEGIN
 IF current_database()<>'ta_paper' OR t IS NULL OR u IS NULL THEN RAISE insufficient_privilege; END IF;
 IF action='status' THEN RETURN jsonb_build_object('profiles',coalesce((
   SELECT jsonb_agg(jsonb_build_object('id',d.id,'permissions',d.permissions,'enabled',d.enabled) ORDER BY d.id)
   FROM workspace_permission_admin a JOIN workspace_permission_profile d ON d.id=a.profile_id
   WHERE a.tenant_id=t AND a.member_id=u AND a.expires_at>clock_timestamp()
   AND workspace_role(t,u) IN ('owner','admin')),'[]'::jsonb));
 END IF;
 RETURN workspace_profile_apply(t,u,(p->>'memberId')::uuid,p->>'profileId',action);
END $$;
CREATE FUNCTION workspace_profile_onboard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE p text;
BEGIN
 IF current_database()<>'ta_paper' OR NEW.state<>'ready' OR OLD.state='ready' THEN RETURN NEW; END IF;
 SELECT o.profile_id INTO p FROM workspace_permission_onboarding o JOIN workspace_permission_profile d ON d.id=o.profile_id
 WHERE o.issuer=NEW.issuer AND d.enabled AND NEW.created_at>=o.valid_from AND o.expires_at>clock_timestamp();
 IF FOUND THEN
   INSERT INTO workspace_permission_assignment VALUES(NEW.tenant_id,NEW.member_id,p) ON CONFLICT DO NOTHING;
   IF FOUND THEN INSERT INTO workspace_permission_audit(tenant_id,target,profile_id,action)
      VALUES(NEW.tenant_id,NEW.member_id,p,'onboarded'); END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER workspace_profile_onboard AFTER UPDATE OF state ON runtime_binding
FOR EACH ROW EXECUTE FUNCTION workspace_profile_onboard();
REVOKE ALL ON TABLE workspace_permission_profile,workspace_permission_admin,workspace_permission_assignment,workspace_permission_onboarding,workspace_permission_audit FROM PUBLIC;
REVOKE ALL ON FUNCTION workspace_profile_grants(uuid,uuid),workspace_profile_apply(uuid,uuid,uuid,text,text),
 workspace_profile_control(uuid,uuid,text,jsonb),workspace_profile_onboard() FROM PUBLIC;
DO $$ DECLARE w text:=current_database()||'_onboard_writer'; BEGIN
 EXECUTE format('GRANT SELECT ON workspace_permission_profile,workspace_permission_admin,workspace_permission_onboarding TO %I',w);
 EXECUTE format('GRANT SELECT,INSERT,DELETE ON workspace_permission_assignment TO %I',w);
 EXECUTE format('GRANT INSERT ON workspace_permission_audit TO %I',w);
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',w);
 EXECUTE format('ALTER FUNCTION workspace_profile_grants(uuid,uuid) OWNER TO %I',w);
 EXECUTE format('ALTER FUNCTION workspace_profile_apply(uuid,uuid,uuid,text,text) OWNER TO %I',w);
 EXECUTE format('ALTER FUNCTION workspace_profile_control(uuid,uuid,text,jsonb) OWNER TO %I',w);
 EXECUTE format('ALTER FUNCTION workspace_profile_onboard() OWNER TO %I',w);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',w);
 IF current_database()='ta_paper' THEN
  GRANT EXECUTE ON FUNCTION workspace_profile_grants(uuid,uuid) TO ta_paper_identity,ta_paper_onboarding;
  GRANT EXECUTE ON FUNCTION workspace_profile_control(uuid,uuid,text,jsonb) TO ta_paper_onboarding;
 END IF;
END $$;

-- Existing explicitly registered scanner rights continue; newly issued rights
-- must also be explicitly enabled. Control does not mutate immutable terms.
ALTER TABLE market_scan ADD COLUMN scan_state text NOT NULL DEFAULT 'enabled'
 CHECK(scan_state IN ('enabled','paused','disabled'));
ALTER TABLE market_scan ALTER COLUMN scan_state SET DEFAULT 'disabled';
ALTER TABLE market_scan ADD COLUMN last_attempt timestamptz, ADD COLUMN last_success timestamptz;
ALTER TABLE market_scan ADD COLUMN health_reason text NOT NULL DEFAULT 'awaiting_scan'
 CHECK(health_reason IN ('awaiting_scan','data_unavailable','stale_window','none'));
CREATE TABLE market_scan_audit (
 tenant_id uuid NOT NULL,member_id uuid NOT NULL,account_id uuid NOT NULL,scan_id uuid NOT NULL REFERENCES market_scan,
 state text NOT NULL,at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION market_scan_permission(t uuid,u uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
 SELECT CASE WHEN EXISTS(SELECT FROM runtime_binding WHERE tenant_id=t AND member_id=u)
 THEN EXISTS(SELECT FROM runtime_bindings(NULL,NULL,t,u) b WHERE b.state='ready' AND 'picks.read'=ANY(b.permissions))
      OR EXISTS(SELECT FROM workspace_profile_grants(t,u) g WHERE 'picks.read'=ANY(g.permissions))
 WHEN EXISTS(SELECT FROM workspace_guest WHERE tenant_id=t AND member_id=u)
 THEN EXISTS(SELECT FROM workspace_profile_grants(t,u) g WHERE 'picks.read'=ANY(g.permissions))
 ELSE true END
$$;
REVOKE ALL ON FUNCTION market_scan_permission(uuid,uuid) FROM PUBLIC;
DO $$ DECLARE w text:=current_database()||'_onboard_writer'; l text:=current_database()||'_linear_writer'; BEGIN
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',w);
 EXECUTE format('ALTER FUNCTION market_scan_permission(uuid,uuid) OWNER TO %I',w);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',w);
 EXECUTE format('GRANT EXECUTE ON FUNCTION market_scan_permission(uuid,uuid) TO %I',l);
END $$;

CREATE FUNCTION market_scan_settings(action text,p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE selected int; expected int; target_state text; s market_scan; stamp timestamptz:=clock_timestamp();
BEGIN
 IF current_database()<>'ta_paper' THEN RAISE insufficient_privilege; END IF;
 PERFORM b11_fence();
 IF NOT market_scan_permission(tenant_key(),member_key()) THEN RAISE insufficient_privilege; END IF;
 IF action<>'list' THEN
   IF action IS NULL OR action NOT IN ('enable','pause','disable') OR jsonb_typeof(p->'scanIds') IS DISTINCT FROM 'array' OR
     jsonb_array_length(p->'scanIds') NOT BETWEEN 1 AND 16 THEN RAISE invalid_parameter_value; END IF;
   expected:=jsonb_array_length(p->'scanIds');
   IF expected<>(SELECT count(DISTINCT value) FROM jsonb_array_elements_text(p->'scanIds')) THEN RAISE invalid_parameter_value; END IF;
   SELECT count(*) INTO selected FROM market_scan WHERE tenant_id=tenant_key() AND member_id=member_key() AND account_id=account_key()
       AND NOT revoked AND valid_from<=stamp AND valid_until>stamp AND id IN (SELECT value::uuid FROM jsonb_array_elements_text(p->'scanIds'));
   IF selected<>expected THEN RAISE insufficient_privilege; END IF;
   target_state:=CASE action WHEN 'enable' THEN 'enabled' WHEN 'pause' THEN 'paused' ELSE 'disabled' END;
   -- Serialize per-scope configuration so batches cannot exceed the bounded
   -- active scan count concurrently. Operator-revoked rows remain immutable.
   PERFORM pg_advisory_xact_lock(hashtextextended(tenant_key()::text||':'||member_key()::text||':'||account_key()::text,4123));
   IF action='enable' AND (SELECT count(*) FROM market_scan WHERE tenant_id=tenant_key() AND member_id=member_key() AND account_id=account_key()
       AND NOT revoked AND valid_from<=stamp AND valid_until>stamp
       AND (scan_state='enabled' OR id IN (SELECT value::uuid FROM jsonb_array_elements_text(p->'scanIds'))))>16
   THEN RAISE invalid_parameter_value; END IF;
   FOR s IN SELECT * FROM market_scan WHERE tenant_id=tenant_key() AND member_id=member_key() AND account_id=account_key()
       AND NOT revoked AND valid_from<=clock_timestamp() AND valid_until>clock_timestamp()
       AND id IN (SELECT value::uuid FROM jsonb_array_elements_text(p->'scanIds')) ORDER BY id FOR UPDATE
   LOOP
       IF s.scan_state<>target_state THEN
         UPDATE market_scan SET scan_state=target_state,lease=NULL,lease_until=NULL,due=clock_timestamp(),health='warming',health_reason='awaiting_scan' WHERE id=s.id;
         INSERT INTO market_scan_audit(tenant_id,member_id,account_id,scan_id,state) VALUES(tenant_key(),member_key(),account_key(),s.id,target_state);
       END IF;
   END LOOP;
   IF (SELECT count(*) FROM market_scan WHERE tenant_id=tenant_key() AND member_id=member_key() AND account_id=account_key()
       AND NOT revoked AND valid_until>clock_timestamp() AND id IN (SELECT value::uuid FROM jsonb_array_elements_text(p->'scanIds')) AND scan_state=target_state)<>expected
   THEN RAISE insufficient_privilege; END IF;
 END IF;
 RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('scanId',id,'instrumentKey',terms->>'instrumentKey',
 'revision',terms->>'revision','strategy',terms->>'strategy','timeframe',terms->>'resolution','validUntil',valid_until,
 'state',scan_state,'health',health,'lastAttempt',last_attempt,'lastSuccess',last_success,
 'reason',CASE WHEN revoked THEN 'rights_revoked' WHEN valid_from>stamp THEN 'rights_not_yet_valid' WHEN valid_until<=stamp THEN 'rights_expired'
 WHEN scan_state<>'enabled' THEN scan_state ELSE health_reason END) ORDER BY id),'[]'::jsonb)
 FROM (SELECT * FROM market_scan WHERE tenant_id=tenant_key() AND member_id=member_key() AND account_id=account_key() ORDER BY id LIMIT 100) q);
END $$;
REVOKE ALL ON TABLE market_scan_audit FROM PUBLIC;
REVOKE ALL ON FUNCTION market_scan_settings(text,jsonb) FROM PUBLIC;
DO $$ DECLARE w text:=current_database()||'_linear_writer'; BEGIN
 EXECUTE format('GRANT UPDATE(scan_state,last_attempt,last_success,health_reason) ON market_scan TO %I',w);
 EXECUTE format('GRANT INSERT ON market_scan_audit TO %I',w);
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',w);
 EXECUTE format('ALTER FUNCTION market_scan_settings(text,jsonb) OWNER TO %I',w);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',w);
 IF current_database()='ta_paper' THEN GRANT EXECUTE ON FUNCTION market_scan_settings(text,jsonb) TO ta_paper_linear; END IF;
END $$;
CREATE OR REPLACE FUNCTION market_picks(op text,p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE job market_scan; doc jsonb; seq_ bigint; result jsonb; stamp timestamptz:=clock_timestamp();
BEGIN
 IF current_database()<>'ta_paper' THEN RAISE EXCEPTION 'PAPER only'; END IF;
 PERFORM b11_fence();
 IF NOT market_scan_permission(tenant_key(),member_key()) THEN RAISE insufficient_privilege; END IF;
 IF op='read' THEN
   WITH allowed AS (SELECT * FROM market_scan WHERE scan_state='enabled' AND NOT revoked AND valid_from<=stamp AND valid_until>stamp ORDER BY id LIMIT 16),
   page AS (
    SELECT checkpoint->'active' AS document FROM allowed WHERE p->>'view'='current' AND checkpoint ? 'active'
    UNION ALL
    SELECT d.document FROM allowed a CROSS JOIN LATERAL (
      SELECT r.document FROM market_revision r WHERE r.scan=a.id AND r.document->>'status'<>'ACTIVE'
        AND ((r.document->>'at')::bigint,r.pick)<(coalesce((p->>'before')::bigint,9223372036854775807),p->>'key')
      ORDER BY (r.document->>'at')::bigint DESC,r.pick DESC LIMIT 51
    ) d WHERE p->>'view'='history')
   SELECT jsonb_build_object('scans',coalesce((SELECT jsonb_agg(jsonb_build_object('scanId',id,'instrumentKey',terms->>'instrumentKey',
    'strategy',terms->>'strategy','timeframe',terms->>'resolution','health',health,'cut',checkpoint->'cut','until',valid_until)) FROM allowed),'[]'),
    'items',coalesce((SELECT jsonb_agg(document-'bars' ORDER BY (document->>'at')::bigint DESC,document->>'pickId' DESC)
      FROM (SELECT document FROM page ORDER BY (document->>'at')::bigint DESC,document->>'pickId' DESC LIMIT 51) d),'[]'),
    'chart',(SELECT document FROM market_revision r JOIN allowed a ON a.id=r.scan
       WHERE a.chart AND r.pick=p->>'id' AND r.revision=(p->>'revision')::int LIMIT 1)) INTO result;
   RETURN result;
 END IF;
 IF op='claim' THEN
   SELECT * INTO job FROM market_scan WHERE scan_state='enabled' AND NOT revoked AND valid_from<=stamp AND valid_until>stamp AND due<=stamp
    AND (lease_until IS NULL OR lease_until<=stamp) ORDER BY due,id LIMIT 1 FOR UPDATE SKIP LOCKED;
   IF NOT FOUND THEN RETURN '{}'::jsonb; END IF;
   UPDATE market_scan SET lease=gen_random_uuid(),lease_until=stamp+interval '30 seconds',last_attempt=stamp WHERE id=job.id RETURNING * INTO job;
   RETURN jsonb_build_object('id',job.id,'lease',job.lease,'terms',job.terms,'checkpoint',job.checkpoint,
      'until',floor(extract(epoch FROM job.valid_until)*1000));
 END IF;
 SELECT * INTO STRICT job FROM market_scan WHERE id=(p->>'id')::uuid AND lease=(p->>'lease')::uuid FOR UPDATE;
 IF job.scan_state<>'enabled' OR job.revoked OR job.valid_until<=clock_timestamp() OR job.lease_until<=clock_timestamp() OR job.lease_until IS NULL THEN
   RAISE EXCEPTION 'market scan fenced'; END IF;
 IF op='valid' THEN RETURN 'true'; END IF;
 IF op<>'commit' OR p->>'health' NOT IN ('ready','degraded') OR jsonb_array_length(p->'events')>6 THEN RAISE EXCEPTION 'invalid scan'; END IF;
 IF coalesce((p->'checkpoint'->>'cut')::bigint,0)<coalesce((job.checkpoint->>'cut')::bigint,0) THEN RAISE EXCEPTION 'cursor regression'; END IF;
 FOR doc IN SELECT value FROM jsonb_array_elements(p->'events') LOOP
   IF doc->>'origin' IS DISTINCT FROM 'DELTA_INDIA_TESTNET' OR doc->>'scanId' IS DISTINCT FROM job.id::text
     OR doc->>'event' NOT IN ('PICK_NEW','INVALIDATED','EXPIRED','ENTRY_ZONE','TARGET_OBSERVED','STOP_OBSERVED','AMBIGUOUS')
     THEN RAISE EXCEPTION 'invalid market revision'; END IF;
   INSERT INTO market_revision VALUES(job.id,doc->>'pickId',(doc->>'revision')::int,doc);
   UPDATE account SET next_event=next_event+1 WHERE tenant_id=tenant_key() AND account_id=account_key() AND mode='PAPER'
     RETURNING next_event-1 INTO STRICT seq_;
   INSERT INTO outbox VALUES(tenant_key(),account_key(),seq_,gen_random_uuid(),'pick.market.'||(doc->>'event'),1,transaction_timestamp(),
     jsonb_build_object('memberId',member_key(),'scanId',job.id,'pickId',doc->>'pickId','revision',doc->'revision',
       'event',doc->>'event','origin','DELTA_INDIA_TESTNET','hypothetical',true));
 END LOOP;
 UPDATE market_scan SET checkpoint=p->'checkpoint',health=p->>'health',lease=NULL,lease_until=NULL,
    last_success=CASE WHEN p->>'health'='ready' THEN clock_timestamp() ELSE last_success END,
    health_reason=CASE WHEN p->>'health'='ready' THEN 'none' ELSE CASE WHEN p->>'reason'='stale_window' THEN 'stale_window' ELSE 'data_unavailable' END END,
    due=greatest(clock_timestamp()+interval '5 seconds',least(to_timestamp((p->>'next')::bigint/1000.0),job.valid_until))
    WHERE id=job.id AND valid_until>clock_timestamp() AND lease_until>clock_timestamp();
 IF NOT FOUND THEN RAISE EXCEPTION 'market scan expired'; END IF;
 RETURN 'true';
END $$;
