SET LOCAL search_path=ta,pg_catalog;
-- Workspace display metadata is separate from identity and execution authority.
-- Existing tenant rows and memberships are unchanged; absence means default label.
CREATE TABLE workspace_label (
 tenant_id uuid PRIMARY KEY REFERENCES tenant,
 display_name text NOT NULL CHECK(char_length(display_name) BETWEEN 1 AND 80
   AND display_name=btrim(display_name) AND display_name !~ '[[:cntrl:]]')
);

CREATE FUNCTION identity_workspace_labels(iss text,sub text)
RETURNS TABLE(tenant_id uuid,display_name text) LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
 SELECT m.tenant_id,l.display_name FROM identity_memberships(iss,sub) m
 LEFT JOIN workspace_label l ON l.tenant_id=m.tenant_id
$$;
CREATE FUNCTION workspace_rename(t uuid,u uuid,label text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
BEGIN
 IF current_database()<>'ta_paper' OR t IS NULL OR u IS NULL THEN RAISE insufficient_privilege; END IF;
 -- Serialize with other workspace administration; the HTTP session fence holds
 -- the authenticated membership and current binding while this executes.
 PERFORM pg_advisory_xact_lock(hashtextextended(t::text,3620));
 IF workspace_role(t,u) IS DISTINCT FROM 'owner' OR NOT EXISTS(
   SELECT FROM tenant x JOIN member m USING(tenant_id)
   WHERE x.tenant_id=t AND x.state='active' AND m.user_id=u AND m.state='active')
 THEN RAISE insufficient_privilege; END IF;
 IF label IS NULL OR char_length(label) NOT BETWEEN 1 AND 80 OR label<>btrim(label) OR label ~ '[[:cntrl:]]'
 THEN RAISE EXCEPTION 'invalid display label' USING ERRCODE='22023'; END IF;
 INSERT INTO workspace_label AS l(tenant_id,display_name) VALUES(t,label)
 ON CONFLICT(tenant_id) DO UPDATE SET display_name=EXCLUDED.display_name
 WHERE l.display_name IS DISTINCT FROM EXCLUDED.display_name;
 IF FOUND THEN INSERT INTO workspace_audit(tenant_id,actor,action) VALUES(t,u,'renamed'); END IF;
END $$;
REVOKE ALL ON TABLE workspace_label FROM PUBLIC;
REVOKE ALL ON FUNCTION identity_workspace_labels(text,text),workspace_rename(uuid,uuid,text) FROM PUBLIC;
DO $$ DECLARE r text:=current_database()||'_directory'; w text:=current_database()||'_onboard_writer';
BEGIN
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I,%I',r,w);
 EXECUTE format('GRANT SELECT ON workspace_label TO %I',r);
 EXECUTE format('GRANT SELECT,INSERT,UPDATE ON workspace_label TO %I',w);
 EXECUTE format('ALTER FUNCTION identity_workspace_labels(text,text) OWNER TO %I',r);
 EXECUTE format('ALTER FUNCTION workspace_rename(uuid,uuid,text) OWNER TO %I',w);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I,%I',r,w);
 IF current_database()='ta_paper' THEN
   GRANT EXECUTE ON FUNCTION identity_workspace_labels(text,text) TO ta_paper_identity;
   GRANT EXECUTE ON FUNCTION workspace_rename(uuid,uuid,text) TO ta_paper_onboarding;
 END IF;
END $$;
