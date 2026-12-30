SET LOCAL search_path=ta,pg_catalog;
-- A self-chosen, TradeAstra-only label, never an identity or permission grant.
-- The primary verified issuer+subject survives authorized workspace switches.
CREATE TABLE personal_display_name (
 issuer text NOT NULL, subject text NOT NULL,
 display_name text NOT NULL CHECK(char_length(display_name) BETWEEN 1 AND 80
   AND display_name=btrim(display_name) AND display_name !~ '[[:cntrl:]]'),
 PRIMARY KEY(issuer,subject), FOREIGN KEY(issuer,subject) REFERENCES runtime_binding(issuer,subject)
);

CREATE FUNCTION self_display_name(t uuid,u uuid,replace_name boolean,new_name text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE principal record; result text;
BEGIN
 IF current_database()<>'ta_paper' OR t IS NULL OR u IS NULL OR replace_name IS NULL THEN RAISE insufficient_privilege; END IF;
 -- The caller holds session and identity fences; this projection checks the
 -- same active member, tenant and enrolled/guest identity independently.
 SELECT m.issuer,m.subject INTO principal FROM member m JOIN tenant x USING(tenant_id)
 WHERE m.tenant_id=t AND m.user_id=u AND m.state='active' AND x.state='active'
 AND EXISTS(SELECT FROM runtime_bindings(m.issuer,m.subject,NULL,NULL))
 AND (EXISTS(SELECT FROM runtime_bindings(m.issuer,m.subject,t,u))
   OR EXISTS(SELECT FROM workspace_memberships(m.issuer,m.subject,t,u)));
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 IF replace_name THEN
   IF new_name IS NULL THEN
     DELETE FROM personal_display_name p WHERE p.issuer=principal.issuer AND p.subject=principal.subject;
   ELSE
     IF char_length(new_name) NOT BETWEEN 1 AND 80 OR new_name<>btrim(new_name) OR new_name ~ '[[:cntrl:]]'
       THEN RAISE EXCEPTION 'invalid display label' USING ERRCODE='22023'; END IF;
     INSERT INTO personal_display_name AS p(issuer,subject,display_name) VALUES(principal.issuer,principal.subject,new_name)
       ON CONFLICT(issuer,subject) DO UPDATE SET display_name=EXCLUDED.display_name
       WHERE p.display_name IS DISTINCT FROM EXCLUDED.display_name;
   END IF;
 ELSIF new_name IS NOT NULL THEN RAISE insufficient_privilege;
 END IF;
 SELECT p.display_name INTO result FROM personal_display_name p WHERE p.issuer=principal.issuer AND p.subject=principal.subject;
 RETURN result;
END $$;
REVOKE ALL ON TABLE personal_display_name FROM PUBLIC;
REVOKE ALL ON FUNCTION self_display_name(uuid,uuid,boolean,text) FROM PUBLIC;
DO $$ DECLARE w text:=current_database()||'_onboard_writer';
BEGIN
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',w);
 EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON personal_display_name TO %I',w);
 EXECUTE format('ALTER FUNCTION self_display_name(uuid,uuid,boolean,text) OWNER TO %I',w);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',w);
 IF current_database()='ta_paper' THEN
   GRANT EXECUTE ON FUNCTION self_display_name(uuid,uuid,boolean,text) TO ta_paper_onboarding;
 END IF;
END $$;
