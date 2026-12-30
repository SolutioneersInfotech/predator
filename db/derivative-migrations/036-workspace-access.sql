SET LOCAL search_path=ta,pg_catalog;
-- The unique primary OIDC mapping stays intact. Invited users have distinct
-- accounts in the destination workspace and never inherit the inviter's grants.
CREATE TABLE workspace_owner (
 tenant_id uuid PRIMARY KEY, member_id uuid NOT NULL,
 FOREIGN KEY(tenant_id,member_id) REFERENCES runtime_binding(tenant_id,member_id)
);
CREATE TABLE workspace_invite (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES workspace_owner,
 created_by uuid NOT NULL, digest text NOT NULL UNIQUE CHECK(length(digest)=64),
 access_role text NOT NULL CHECK(access_role IN ('viewer','analyst')),
 expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '24 hours',
 used_by uuid, revoked boolean NOT NULL DEFAULT false
);
CREATE TABLE workspace_guest (
 tenant_id uuid NOT NULL REFERENCES workspace_owner, member_id uuid NOT NULL,
 issuer text NOT NULL, subject text NOT NULL, paper_id uuid NOT NULL, backtest_id uuid NOT NULL,
 access_role text NOT NULL CHECK(access_role IN ('viewer','analyst','admin')),
 state text NOT NULL CHECK(state IN ('pending','ready','revoked')),
 PRIMARY KEY(tenant_id,member_id), UNIQUE(tenant_id,issuer,subject),
 FOREIGN KEY(issuer,subject) REFERENCES runtime_binding(issuer,subject)
);
CREATE TABLE workspace_audit (
 tenant_id uuid NOT NULL, actor uuid NOT NULL, action text NOT NULL, target uuid,
 detail text, occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE workspace_broker (
 tenant_id uuid NOT NULL, member_id uuid NOT NULL, environment text NOT NULL,
 revision uuid NOT NULL, sealed text NOT NULL CHECK(length(sealed) BETWEEN 32 AND 22000),
 fingerprint text NOT NULL UNIQUE, secondary text UNIQUE, verified_account text,
 PRIMARY KEY(tenant_id,member_id,environment), UNIQUE(environment,verified_account),
 FOREIGN KEY(tenant_id,member_id) REFERENCES member(tenant_id,user_id)
);
-- Only unambiguous, original owners qualify. Never promote the next active user after revocation.
CREATE FUNCTION workspace_founder() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
BEGIN
 IF NEW.state='ready' AND NOT EXISTS(SELECT FROM member WHERE tenant_id=NEW.tenant_id AND user_id<>NEW.member_id) THEN
   INSERT INTO workspace_owner VALUES(NEW.tenant_id,NEW.member_id) ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER workspace_founder AFTER INSERT OR UPDATE OF state ON runtime_binding FOR EACH ROW EXECUTE FUNCTION workspace_founder();

CREATE FUNCTION workspace_role(t uuid,u uuid) RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
 SELECT CASE WHEN o.member_id=u THEN 'owner' ELSE g.access_role END
 FROM workspace_owner o JOIN runtime_bindings(NULL,NULL,t,NULL) b ON b.member_id=o.member_id AND b.state='ready'
 LEFT JOIN workspace_guest g ON g.tenant_id=t AND g.member_id=u AND g.state='ready'
 WHERE o.tenant_id=t AND (o.member_id=u OR EXISTS(
   SELECT FROM runtime_bindings(g.issuer,g.subject,NULL,NULL) home JOIN member m ON m.tenant_id=t AND m.user_id=u
   WHERE home.state='ready' AND m.state='active' AND m.issuer=g.issuer AND m.subject=g.subject))
$$;
CREATE FUNCTION workspace_memberships(iss text,sub text,t uuid,u uuid) RETURNS SETOF runtime_binding
 LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
 SELECT g.issuer,g.subject,g.tenant_id,g.member_id,g.paper_id,g.backtest_id,
   CASE WHEN g.access_role='viewer' THEN ARRAY[]::text[] ELSE ARRAY['strategy.read','research.read'] END,
   g.state,b.created_at
 FROM workspace_guest g JOIN runtime_binding b USING(issuer,subject)
 WHERE (iss IS NULL OR g.issuer=iss) AND (sub IS NULL OR g.subject=sub)
 AND (t IS NULL OR g.tenant_id=t) AND (u IS NULL OR g.member_id=u)
 AND g.state='ready' AND workspace_role(g.tenant_id,g.member_id) IS NOT NULL
$$;

CREATE FUNCTION workspace_control(t uuid,u uuid,op text,p jsonb) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE actor text; target uuid; access text:=p->>'role'; inv workspace_invite; g workspace_guest; home runtime_binding; env text:=p->>'environment'; old workspace_broker;
BEGIN
 IF current_database()<>'ta_paper' OR t IS NULL OR u IS NULL THEN RAISE insufficient_privilege; END IF;
 -- A guest's session fence already holds a shared guest row lock on
 -- another connection. Read freshness must not wait on the tenant-wide lock.
 IF op='load' THEN
   RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('environment',environment,'sealed',sealed,'revision',revision)),'[]')
       FROM workspace_broker WHERE tenant_id=t AND member_id=u AND workspace_role(t,u)<>'viewer');
 END IF;
 IF op IN ('save','confirm','forget') THEN
   -- Serialize protected credential writes against membership revocation
   -- without taking a second guest row lock on the directory connection.
   PERFORM pg_advisory_xact_lock(hashtextextended(t::text||':'||u::text,3622));
 ELSIF op IN ('role','remove') THEN
   -- Acquire the target's session fence *before* taking the tenant lock.
   -- Never hold a directory pool slot waiting for it: the session callback
   -- may itself need the directory. The caller retries lock contention
   -- outside the checked-out connection. Admins cannot target other admins.
   actor:=workspace_role(t,u);
   target:=(p->>'id')::uuid;
   SELECT * INTO g FROM workspace_guest WHERE tenant_id=t AND member_id=target AND state='ready'
     AND (actor='owner' OR (actor='admin' AND access_role<>'admin' AND access IS DISTINCT FROM 'admin')) FOR UPDATE NOWAIT;
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended(t::text,3620));
   PERFORM pg_advisory_xact_lock(hashtextextended(t::text||':'||target::text,3622));
 ELSE
   PERFORM pg_advisory_xact_lock(hashtextextended(t::text,3620));
 END IF;
 actor:=workspace_role(t,u);
 IF actor IS NULL THEN RAISE insufficient_privilege; END IF;
 IF op='status' THEN
   RETURN jsonb_build_object('role',actor,'members',CASE WHEN actor IN ('owner','admin') THEN
     (SELECT coalesce(jsonb_agg(jsonb_build_object('id',member_id,'role',access_role) ORDER BY member_id),'[]') FROM workspace_guest WHERE tenant_id=t AND state='ready')
     ELSE '[]'::jsonb END,'invitations',CASE WHEN actor IN ('owner','admin') THEN
     (SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'role',access_role,'expires',expires_at)),'[]') FROM workspace_invite
       WHERE tenant_id=t AND used_by IS NULL AND NOT revoked AND expires_at>now()) ELSE '[]'::jsonb END);
 ELSIF op='join' THEN
   IF actor<>'owner' THEN RAISE insufficient_privilege; END IF;
   SELECT * INTO home FROM runtime_binding WHERE tenant_id=t AND member_id=u AND state='ready' FOR SHARE;
   SELECT * INTO inv FROM workspace_invite WHERE digest=p->>'digest' AND NOT revoked AND expires_at>clock_timestamp() FOR UPDATE;
   IF NOT FOUND OR inv.tenant_id=t OR inv.used_by IS DISTINCT FROM u AND inv.used_by IS NOT NULL OR
     workspace_role(inv.tenant_id,inv.created_by) NOT IN ('admin','owner') OR workspace_role(inv.tenant_id,inv.created_by) IS NULL OR
     NOT EXISTS(SELECT FROM runtime_binding WHERE tenant_id=inv.tenant_id AND issuer=home.issuer AND state='ready')
     THEN RAISE insufficient_privilege; END IF;
   IF inv.used_by IS NULL THEN
     PERFORM pg_advisory_xact_lock(hashtextextended(inv.tenant_id::text,3621));
     IF (SELECT count(*) FROM workspace_guest WHERE tenant_id=inv.tenant_id AND state<>'revoked')>=100 THEN RAISE insufficient_privilege; END IF;
     IF (SELECT count(*) FROM workspace_guest WHERE issuer=home.issuer AND subject=home.subject)>=32 THEN RAISE insufficient_privilege; END IF;
     INSERT INTO workspace_guest VALUES(inv.tenant_id,gen_random_uuid(),home.issuer,home.subject,gen_random_uuid(),gen_random_uuid(),inv.access_role,'pending') RETURNING * INTO g;
     UPDATE workspace_invite SET used_by=u WHERE id=inv.id;
   ELSE
     SELECT * INTO STRICT g FROM workspace_guest WHERE tenant_id=inv.tenant_id AND issuer=home.issuer AND subject=home.subject AND state='pending';
   END IF;
   RETURN to_jsonb(g);
 ELSIF op IN ('save','confirm','forget') THEN
   IF actor='viewer' AND op<>'forget' THEN RAISE insufficient_privilege; END IF;
   SELECT * INTO old FROM workspace_broker WHERE tenant_id=t AND member_id=u AND environment=env FOR UPDATE;
   IF old.revision IS DISTINCT FROM (p->>'previous')::uuid THEN RAISE serialization_failure; END IF;
   IF op='forget' THEN DELETE FROM workspace_broker WHERE tenant_id=t AND member_id=u AND environment=env;
   ELSIF op='confirm' THEN
     IF old.revision IS NULL OR (old.verified_account IS NOT NULL AND old.verified_account<>p->>'account') THEN RAISE insufficient_privilege; END IF;
     UPDATE workspace_broker SET verified_account=p->>'account' WHERE tenant_id=t AND member_id=u AND environment=env;
     RETURN '{}'::jsonb;
   ELSE
     PERFORM pg_advisory_xact_lock(3620,3620);
     IF (p->>'fingerprint')=(p->>'secondary') OR EXISTS(SELECT FROM workspace_broker WHERE revision IS DISTINCT FROM old.revision AND
       (fingerprint IN (p->>'fingerprint',p->>'secondary') OR secondary IN (p->>'fingerprint',p->>'secondary'))) THEN RAISE unique_violation; END IF;
     INSERT INTO workspace_broker VALUES(t,u,env,(p->>'revision')::uuid,p->>'sealed',p->>'fingerprint',p->>'secondary',NULL)
      ON CONFLICT(tenant_id,member_id,environment) DO UPDATE SET revision=excluded.revision,sealed=excluded.sealed,
      fingerprint=excluded.fingerprint,secondary=excluded.secondary,verified_account=NULL;
   END IF;
 ELSIF actor IN ('admin','owner') THEN
   target:=(p->>'id')::uuid;
   IF op='invite' THEN
     IF (SELECT count(*) FROM workspace_invite WHERE tenant_id=t AND NOT revoked AND used_by IS NULL AND expires_at>now())>=20 OR
        (SELECT count(*) FROM workspace_guest WHERE tenant_id=t AND state<>'revoked')>=100 THEN RAISE insufficient_privilege; END IF;
     INSERT INTO workspace_invite(tenant_id,created_by,digest,access_role) VALUES(t,u,p->>'digest',access) RETURNING id INTO target;
   ELSIF op='cancel' THEN
     UPDATE workspace_invite SET revoked=true WHERE tenant_id=t AND id=target AND used_by IS NULL;
     IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
   ELSIF op IN ('role','remove') THEN
     SELECT * INTO g FROM workspace_guest WHERE tenant_id=t AND member_id=target AND state='ready' FOR UPDATE;
     IF NOT FOUND OR actor<>'owner' AND (g.access_role='admin' OR access='admin') THEN RAISE insufficient_privilege; END IF;
     UPDATE workspace_guest SET state=CASE WHEN op='remove' THEN 'revoked' ELSE state END,
       access_role=CASE WHEN op='role' THEN access ELSE access_role END WHERE tenant_id=t AND member_id=target;
     UPDATE workspace_invite SET revoked=true WHERE tenant_id=t AND created_by=target AND used_by IS NULL;
     IF op='remove' THEN UPDATE member SET state='revoked' WHERE tenant_id=t AND user_id=target; END IF;
     IF op='remove' OR access='viewer' THEN DELETE FROM workspace_broker WHERE tenant_id=t AND member_id=target; END IF;
   ELSE RAISE insufficient_privilege; END IF;
 ELSE RAISE insufficient_privilege; END IF;
 INSERT INTO workspace_audit(tenant_id,actor,action,target,detail) VALUES(t,u,op,target,coalesce(access,env));
 RETURN '{}'::jsonb;
END $$;

-- Mirror BACKTEST first. Only the final PAPER commit admits a secondary workspace.
CREATE FUNCTION workspace_activate(p jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE g workspace_guest; a uuid; m mode_code;
BEGIN
 g:=jsonb_populate_record(NULL::workspace_guest,p);
 PERFORM pg_advisory_xact_lock(hashtextextended(g.tenant_id::text,3620));
 IF g.state IS DISTINCT FROM 'pending' OR g.access_role NOT IN ('viewer','analyst') OR
    NOT EXISTS(SELECT FROM runtime_bindings(g.issuer,g.subject,NULL,NULL) WHERE state='ready' AND tenant_id<>g.tenant_id) OR
    NOT EXISTS(SELECT FROM workspace_owner o JOIN runtime_bindings(g.issuer,NULL,g.tenant_id,NULL) b ON o.member_id=b.member_id AND o.tenant_id=b.tenant_id WHERE b.state='ready')
 THEN RAISE insufficient_privilege; END IF;
 IF current_database()='ta_backtest' THEN
   m:='BACKTEST'; a:=g.backtest_id;
   INSERT INTO workspace_guest SELECT g.* ON CONFLICT DO NOTHING;
   IF EXISTS(SELECT FROM workspace_guest WHERE member_id=g.member_id AND tenant_id=g.tenant_id AND state='ready' AND issuer=g.issuer AND subject=g.subject AND backtest_id=a) THEN RETURN; END IF;
 ELSIF current_database()='ta_paper' THEN
   m:='PAPER'; a:=g.paper_id;
 ELSE RAISE insufficient_privilege; END IF;
 UPDATE workspace_guest x SET state='ready' WHERE x=g;
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 INSERT INTO member VALUES(g.tenant_id,g.member_id,g.issuer,g.subject,'active');
 INSERT INTO account(tenant_id,account_id,mode,provider_id,identity_fingerprint,position_mode,base_ccy,state)
 VALUES(g.tenant_id,a,m,'fixture',encode(sha256(a::text::bytea),'hex'),'netted','USD','ready');
 INSERT INTO account_grant VALUES(g.tenant_id,a,g.member_id);
 INSERT INTO b11_anchor VALUES(g.tenant_id,a,g.member_id);
 INSERT INTO workspace_audit(tenant_id,actor,action,detail) VALUES(g.tenant_id,g.member_id,'joined',g.access_role);
END $$;

ALTER FUNCTION runtime_identity_fence(uuid,uuid,text,text) RENAME TO runtime_identity_fence_v24;
CREATE FUNCTION runtime_identity_fence(t uuid,u uuid,iss text,sub text) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
BEGIN
 PERFORM 1 FROM workspace_guest WHERE tenant_id=t AND member_id=u AND issuer=iss AND subject=sub AND state='ready' FOR SHARE;
 IF FOUND THEN
   PERFORM 1 FROM runtime_binding WHERE issuer=iss AND subject=sub AND state='ready' FOR SHARE;
   RETURN FOUND AND workspace_role(t,u) IS NOT NULL AND runtime_identity_fence_v23(t,u,iss,sub);
 END IF;
 RETURN runtime_identity_fence_v24(t,u,iss,sub);
END $$;

REVOKE ALL ON FUNCTION workspace_founder(),workspace_role(uuid,uuid),workspace_memberships(text,text,uuid,uuid),workspace_control(uuid,uuid,text,jsonb),workspace_activate(jsonb),runtime_identity_fence(uuid,uuid,text,text) FROM PUBLIC;
DO $$ DECLARE w text:=current_database()||'_onboard_writer'; s text:=current_database()||'_onboarding'; r text:=current_database()||'_writer'; f regprocedure;
BEGIN
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I,%I',w,r);
 EXECUTE format('GRANT UPDATE(state) ON member TO %I',w);
 EXECUTE format('GRANT SELECT,INSERT,UPDATE ON workspace_guest,workspace_invite TO %I',w);
 EXECUTE format('GRANT SELECT,INSERT ON workspace_owner,workspace_audit TO %I',w);
 EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON workspace_broker TO %I',w);
 EXECUTE format('GRANT SELECT,UPDATE(state) ON workspace_guest TO %I',r);
 FOREACH f IN ARRAY ARRAY['workspace_founder()','workspace_role(uuid,uuid)','workspace_memberships(text,text,uuid,uuid)','workspace_control(uuid,uuid,text,jsonb)','workspace_activate(jsonb)']::regprocedure[] LOOP
   EXECUTE format('ALTER FUNCTION %s OWNER TO %I',f,w);
 END LOOP;
 EXECUTE format('ALTER FUNCTION runtime_identity_fence(uuid,uuid,text,text) OWNER TO %I',r);
 EXECUTE format('GRANT EXECUTE ON FUNCTION workspace_role(uuid,uuid) TO %I',r);
 EXECUTE format('GRANT EXECUTE ON FUNCTION workspace_activate(jsonb) TO %I',s);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I,%I',w,r);
 IF current_database()='ta_paper' THEN
   REVOKE EXECUTE ON FUNCTION runtime_identity_fence_v24(uuid,uuid,text,text) FROM ta_paper_identity;
   GRANT EXECUTE ON FUNCTION runtime_identity_fence(uuid,uuid,text,text),workspace_memberships(text,text,uuid,uuid) TO ta_paper_identity;
   GRANT EXECUTE ON FUNCTION workspace_control(uuid,uuid,text,jsonb) TO ta_paper_onboarding;
 END IF;
END $$;
-- Only one unambiguous pre-existing principal can receive ownership.
INSERT INTO workspace_owner
 SELECT b.tenant_id,b.member_id FROM runtime_binding b WHERE b.state='ready'
 AND NOT EXISTS(SELECT FROM member m WHERE m.tenant_id=b.tenant_id AND m.user_id<>b.member_id);

-- Secondary roles can manage invitations or read data, never execute.
CREATE OR REPLACE FUNCTION b11_fence() RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE mapped runtime_binding;
BEGIN
 IF EXISTS(SELECT FROM workspace_guest WHERE tenant_id=tenant_key() AND member_id=member_key()) THEN
   RAISE insufficient_privilege;
 END IF;
 SELECT * INTO mapped FROM runtime_binding WHERE tenant_id=tenant_key() AND member_id=member_key() FOR SHARE;
 IF FOUND AND (mapped.state<>'ready' OR NOT EXISTS(SELECT 1 FROM member m
   WHERE (m.tenant_id,m.user_id)=(mapped.tenant_id,mapped.member_id)
     AND m.issuer=mapped.issuer AND m.subject=mapped.subject))
 THEN RAISE EXCEPTION 'runtime mapping revoked' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM tenant WHERE tenant_id=tenant_key() AND state='active' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'inactive scope' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM member WHERE tenant_id=tenant_key() AND user_id=member_key() AND state='active' FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'inactive membership' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM account_grant WHERE tenant_id=tenant_key() AND account_id=account_key() AND user_id=member_key() FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'scope revoked' USING ERRCODE='42501'; END IF;
 RETURN true;
END $$;
