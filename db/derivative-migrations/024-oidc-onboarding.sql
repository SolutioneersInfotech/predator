SET LOCAL search_path=ta,pg_catalog;
-- Policy is operator-managed. Application roles cannot grant policy or mutate identities directly.
CREATE TABLE onboarding_policy (
 issuer text PRIMARY KEY CHECK(issuer LIKE 'https://%' AND length(issuer)<=2048),
 enabled boolean NOT NULL DEFAULT false, expires_at timestamptz NOT NULL,
 max_users integer NOT NULL CHECK(max_users BETWEEN 1 AND 10000),
 profile text NOT NULL CHECK(profile='synthetic-paper-v1')
);
CREATE TABLE runtime_binding (
 issuer text NOT NULL, subject text NOT NULL CHECK(length(subject) BETWEEN 1 AND 512),
 tenant_id uuid NOT NULL, member_id uuid NOT NULL, paper_id uuid NOT NULL, backtest_id uuid NOT NULL,
 permissions text[] NOT NULL DEFAULT ARRAY['bot.manage','audit.read'],
 state text NOT NULL CHECK(state IN ('pending','ready','revoked')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(issuer,subject), UNIQUE(tenant_id,member_id),
 CHECK(permissions <@ ARRAY['bot.manage','audit.read','research.read','research.run','strategy.read','picks.read','notifications.manageOwn','operation.read']::text[])
);
CREATE FUNCTION runtime_bindings(iss text DEFAULT NULL,sub text DEFAULT NULL,t uuid DEFAULT NULL,u uuid DEFAULT NULL) RETURNS SETOF runtime_binding
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
 SELECT b.* FROM runtime_binding b JOIN member m ON (m.tenant_id,m.user_id)=(b.tenant_id,b.member_id)
 JOIN tenant tenant_row ON tenant_row.tenant_id=b.tenant_id
 WHERE b.state='ready' AND m.state='active' AND tenant_row.state='active' AND m.issuer=b.issuer AND m.subject=b.subject
 AND (iss IS NULL OR b.issuer=iss) AND (sub IS NULL OR b.subject=sub) AND (t IS NULL OR b.tenant_id=t) AND (u IS NULL OR b.member_id=u)
$$;
CREATE FUNCTION onboard_identity(iss text,sub text,mirror jsonb DEFAULT NULL,activate boolean DEFAULT false) RETURNS runtime_binding
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE b runtime_binding; p onboarding_policy; a uuid; v_mode text;
BEGIN
 IF iss IS NULL OR sub IS NULL OR length(sub) NOT BETWEEN 1 AND 512 OR length(iss)>2048 THEN RAISE EXCEPTION 'identity denied' USING ERRCODE='42501'; END IF;
 -- Serialize same-subject retries and issuer quota admission; no caller supplies tenant/account IDs on PAPER.
 PERFORM pg_advisory_xact_lock(hashtextextended(iss,151503));
 SELECT * INTO b FROM runtime_binding WHERE issuer=iss AND subject=sub FOR UPDATE;
 IF FOUND THEN
  IF b.state='revoked' THEN RAISE EXCEPTION 'identity revoked' USING ERRCODE='42501'; END IF;
 ELSE
  SELECT * INTO p FROM onboarding_policy WHERE issuer=iss AND enabled AND expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND OR (SELECT count(*) FROM runtime_binding WHERE issuer=iss)>=p.max_users THEN RAISE EXCEPTION 'onboarding denied' USING ERRCODE='42501'; END IF;
  IF EXISTS(SELECT FROM member WHERE issuer=iss AND subject=sub) THEN RAISE EXCEPTION 'existing identity requires explicit import' USING ERRCODE='42501'; END IF;
  IF current_database()='ta_paper' THEN
   IF mirror IS NOT NULL THEN RAISE EXCEPTION 'caller scope denied'; END IF;
   INSERT INTO runtime_binding(issuer,subject,tenant_id,member_id,paper_id,backtest_id,state)
   VALUES(iss,sub,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'pending') RETURNING * INTO b;
  ELSIF current_database()='ta_backtest' AND mirror IS NOT NULL THEN
   IF mirror->>'issuer' IS DISTINCT FROM iss OR mirror->>'subject' IS DISTINCT FROM sub OR mirror->>'state' IS DISTINCT FROM 'pending' OR mirror->'permissions' IS DISTINCT FROM '["bot.manage", "audit.read"]'::jsonb THEN RAISE EXCEPTION 'mirror denied'; END IF;
   IF EXISTS(SELECT FROM tenant WHERE tenant_id=(mirror->>'tenant_id')::uuid) THEN RAISE EXCEPTION 'foreign tenant denied' USING ERRCODE='42501'; END IF;
   INSERT INTO runtime_binding(issuer,subject,tenant_id,member_id,paper_id,backtest_id,state)
   VALUES(iss,sub,(mirror->>'tenant_id')::uuid,(mirror->>'member_id')::uuid,(mirror->>'paper_id')::uuid,(mirror->>'backtest_id')::uuid,'pending') RETURNING * INTO b;
  ELSE RAISE EXCEPTION 'mode denied'; END IF;
 END IF;
 IF b.state='pending' THEN
  SELECT * INTO p FROM onboarding_policy WHERE issuer=iss AND enabled AND expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'onboarding denied' USING ERRCODE='42501'; END IF;
 END IF;
 IF mirror IS NOT NULL AND (b.tenant_id::text<>mirror->>'tenant_id' OR b.member_id::text<>mirror->>'member_id' OR b.paper_id::text<>mirror->>'paper_id' OR b.backtest_id::text<>mirror->>'backtest_id') THEN RAISE EXCEPTION 'mirror conflict'; END IF;
 v_mode:=CASE current_database() WHEN 'ta_paper' THEN 'PAPER' WHEN 'ta_backtest' THEN 'BACKTEST' ELSE NULL END;
 IF v_mode IS NULL THEN RAISE EXCEPTION 'mode denied'; END IF;
 a:=CASE v_mode WHEN 'PAPER' THEN b.paper_id ELSE b.backtest_id END;
 INSERT INTO tenant VALUES(b.tenant_id,'active') ON CONFLICT DO NOTHING;
 INSERT INTO member VALUES(b.tenant_id,b.member_id,iss,sub,'active') ON CONFLICT DO NOTHING;
 IF NOT EXISTS(SELECT FROM member m JOIN tenant t USING(tenant_id) WHERE m.tenant_id=b.tenant_id AND m.user_id=b.member_id AND m.issuer=iss AND m.subject=sub AND m.state='active' AND t.state='active') THEN RAISE EXCEPTION 'identity conflict'; END IF;
 INSERT INTO account(tenant_id,account_id,mode,provider_id,identity_fingerprint,position_mode,base_ccy,state)
 VALUES(b.tenant_id,a,v_mode::mode_code,'fixture',encode(sha256(a::text::bytea),'hex'),'netted','USD','ready') ON CONFLICT DO NOTHING;
 IF NOT EXISTS(SELECT FROM account WHERE tenant_id=b.tenant_id AND account_id=a AND account.mode=v_mode::mode_code AND provider_id='fixture' AND position_mode='netted' AND base_ccy='USD' AND state='ready') THEN RAISE EXCEPTION 'account conflict'; END IF;
 INSERT INTO account_grant VALUES(b.tenant_id,a,b.member_id) ON CONFLICT DO NOTHING;
 INSERT INTO b11_anchor VALUES(b.tenant_id,a,b.member_id) ON CONFLICT DO NOTHING;
 IF NOT EXISTS(SELECT FROM b11_anchor WHERE tenant_id=b.tenant_id AND account_id=a AND controller=b.member_id) THEN RAISE EXCEPTION 'owner conflict'; END IF;
 IF activate THEN UPDATE runtime_binding SET state='ready' WHERE issuer=iss AND subject=sub RETURNING * INTO b; END IF;
 RETURN b;
END $$;
REVOKE ALL ON FUNCTION runtime_bindings(text,text,uuid,uuid),onboard_identity(text,text,jsonb,boolean) FROM PUBLIC;
DO $$ DECLARE w text:=current_database()||'_onboard_writer'; s text:=current_database()||'_onboarding'; r text; BEGIN
 EXECUTE format('CREATE ROLE %I NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS',w);
 EXECUTE format('CREATE ROLE %I NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS',s);
 EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I',current_database(),s);
 EXECUTE format('GRANT USAGE ON SCHEMA ta TO %I,%I',w,s);
 EXECUTE format('GRANT SELECT,UPDATE(enabled) ON onboarding_policy TO %I',w);
 EXECUTE format('GRANT SELECT,INSERT,UPDATE ON runtime_binding TO %I',w);
 FOREACH r IN ARRAY ARRAY['tenant','member','account','account_grant','b11_anchor'] LOOP
  EXECUTE format('GRANT SELECT,INSERT ON %I TO %I',r,w);
  EXECUTE format('CREATE POLICY onboarding ON %I TO %I USING(true) WITH CHECK(true)',r,w);
 END LOOP;
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',w);
 EXECUTE format('ALTER FUNCTION runtime_bindings(text,text,uuid,uuid) OWNER TO %I',w);
 EXECUTE format('ALTER FUNCTION onboard_identity(text,text,jsonb,boolean) OWNER TO %I',w);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',w);
 EXECUTE format('GRANT EXECUTE ON FUNCTION runtime_bindings(text,text,uuid,uuid) TO %I,%I',s,current_database()||'_identity');
 EXECUTE format('GRANT EXECUTE ON FUNCTION onboard_identity(text,text,jsonb,boolean) TO %I',s);
END $$;

-- Existing exact-identity fence remains intact; DB-backed mappings add a locked revocation guard.
ALTER FUNCTION runtime_identity_fence(uuid,uuid,text,text) RENAME TO runtime_identity_fence_v23;
CREATE FUNCTION runtime_identity_fence(t uuid,u uuid,iss text,sub text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE b runtime_binding;
BEGIN
 SELECT * INTO b FROM runtime_binding WHERE issuer=iss AND subject=sub FOR SHARE;
 IF FOUND AND (b.state<>'ready' OR b.tenant_id<>t OR b.member_id<>u) THEN RETURN false; END IF;
 RETURN runtime_identity_fence_v23(t,u,iss,sub);
END $$;
REVOKE ALL ON FUNCTION runtime_identity_fence(uuid,uuid,text,text) FROM PUBLIC;
DO $$ DECLARE w text:=current_database()||'_writer'; BEGIN
 EXECUTE format('GRANT SELECT,UPDATE ON runtime_binding TO %I',w);
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',w);
 EXECUTE format('ALTER FUNCTION runtime_identity_fence(uuid,uuid,text,text) OWNER TO %I',w);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',w);
 IF current_database()='ta_paper' THEN GRANT EXECUTE ON FUNCTION runtime_identity_fence(uuid,uuid,text,text) TO ta_paper_identity; END IF;
END $$;
DO $$ BEGIN IF current_database()='ta_paper' THEN REVOKE EXECUTE ON FUNCTION runtime_identity_fence_v23(uuid,uuid,text,text) FROM ta_paper_identity; END IF; END $$;
