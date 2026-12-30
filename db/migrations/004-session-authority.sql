SET LOCAL search_path=ta,pg_catalog;
-- Owned by a dedicated non-login projection role; neither financial app login can call these functions.
CREATE FUNCTION identity_memberships(iss text, sub text)
RETURNS TABLE(tenant_id uuid,user_id uuid) LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
 SELECT m.tenant_id,m.user_id FROM ta.member m JOIN ta.tenant t USING(tenant_id)
 WHERE m.issuer=iss AND m.subject=sub AND m.state='active' AND t.state='active'
$$;
CREATE FUNCTION identity_accounts(iss text, sub text, org uuid)
RETURNS TABLE(account_id uuid,provider_id text,base_ccy text,position_mode text,state text,version bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
 SELECT a.account_id,a.provider_id,a.base_ccy,a.position_mode,a.state,a.version
 FROM identity_memberships(iss,sub) m JOIN account_grant g USING(tenant_id,user_id)
 JOIN account a USING(tenant_id,account_id) JOIN environment e ON e.mode=a.mode
 WHERE a.tenant_id=org AND a.state IN ('ready','paused','draining')
$$;
-- Admission is explicit and empty on installation; use scope FK and current capability evidence on every read.
CREATE TABLE capability_grant (
 tenant_id uuid NOT NULL, account_id uuid NOT NULL, cap_id uuid NOT NULL REFERENCES capability,
 PRIMARY KEY(tenant_id,account_id,cap_id), FOREIGN KEY(tenant_id,account_id) REFERENCES account
);
ALTER TABLE capability_grant ENABLE ROW LEVEL SECURITY;
ALTER TABLE capability_grant FORCE ROW LEVEL SECURITY;
CREATE FUNCTION identity_capabilities(iss text, sub text, org uuid, wallet uuid)
RETURNS TABLE("capabilityId" uuid,"providerId" text,"instrumentId" uuid,"specId" uuid,mode text,revision text,
 "dataEligible" boolean,"executionEligible" boolean,evidence text,"orderTypes" text[],"positionModes" text[],timeframes jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
 SELECT DISTINCT c.cap_id,c.provider_id,s.instrument_id,s.spec_id,c.mode::text,c.revision::text,true,false,
 'simulated'::text,ARRAY[]::text[],ARRAY[]::text[],c.features->'timeframes'
 FROM identity_accounts(iss,sub,org) a JOIN capability_grant g ON (g.tenant_id,g.account_id)=(org,a.account_id)
 JOIN capability c ON c.cap_id=g.cap_id AND c.provider_id=a.provider_id JOIN contract_spec s USING(spec_id)
 JOIN environment e ON e.mode=c.mode
 WHERE (wallet IS NULL OR wallet=a.account_id) AND c.state='verified' AND c.features->>'origin'='SIMULATED'
 AND c.features->'dataEligible'='true'::jsonb AND jsonb_typeof(c.features->'timeframes')='array'
$$;
REVOKE ALL ON FUNCTION identity_memberships(text,text),identity_accounts(text,text,uuid),identity_capabilities(text,text,uuid,uuid) FROM PUBLIC;
DO $$
DECLARE svc text:=current_database()||'_identity'; reader text:=current_database()||'_directory'; tab text; f regprocedure;
BEGIN
 EXECUTE format('CREATE ROLE %I NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS',svc);
 EXECUTE format('CREATE ROLE %I NOLOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS',reader);
 EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I',current_database(),svc);
 EXECUTE format('GRANT USAGE ON SCHEMA ta TO %I,%I',svc,reader);
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',reader);
 EXECUTE format('GRANT SELECT ON tenant,member,account_grant,account,capability_grant,capability,contract_spec,environment TO %I',reader);
 FOREACH tab IN ARRAY ARRAY['tenant','member','account','account_grant','capability_grant'] LOOP
   EXECUTE format('CREATE POLICY identity_projection ON %I FOR SELECT TO %I USING(true)',tab,reader);
 END LOOP;
 FOREACH f IN ARRAY ARRAY['identity_memberships(text,text)','identity_accounts(text,text,uuid)','identity_capabilities(text,text,uuid,uuid)']::regprocedure[] LOOP
   EXECUTE format('ALTER FUNCTION %s OWNER TO %I',f,reader);
   EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I',f,svc);
 END LOOP;
 -- Existing account policy calls contextual helpers; read-only projection role can evaluate them.
 EXECUTE format('GRANT EXECUTE ON FUNCTION tenant_key(),member_key(),account_key(),authorized() TO %I',reader);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',reader);
 IF current_database()='ta_paper' THEN
   CREATE TABLE web_session (
     token_hash bytea PRIMARY KEY CHECK(octet_length(token_hash)=32),
     tenant_id uuid NOT NULL,user_id uuid NOT NULL,issuer text NOT NULL,subject text NOT NULL,
     revision bigint NOT NULL CHECK(revision>=1), expires_at timestamptz NOT NULL,idle_until timestamptz NOT NULL,
     FOREIGN KEY(tenant_id,user_id) REFERENCES member
   );
   CREATE INDEX session_expiration ON web_session(expires_at);
   EXECUTE format('GRANT SELECT,INSERT,DELETE,UPDATE ON web_session TO %I',svc);
 END IF;
END $$;
