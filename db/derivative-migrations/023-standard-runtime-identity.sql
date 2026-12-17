SET LOCAL search_path=ta,pg_catalog;
-- Normal runtime uses exact issuer AND subject, retaining the legacy fixture fence unchanged.
CREATE FUNCTION runtime_identity_fence(t uuid,u uuid,iss text,sub text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
BEGIN
 IF current_database()<>'ta_paper' OR t IS NULL OR u IS NULL OR iss IS NULL OR iss='fixture' THEN RETURN false; END IF;
 PERFORM set_config('ta.tenant_id',t::text,true),set_config('ta.member_id',u::text,true);
 PERFORM 1 FROM tenant WHERE tenant_id=t AND state='active' FOR SHARE;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM 1 FROM member WHERE tenant_id=t AND user_id=u AND state='active' AND issuer=iss AND subject=sub FOR SHARE;
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION runtime_identity_fence(uuid,uuid,text,text) FROM PUBLIC;
DO $$ DECLARE w text:=current_database()||'_writer'; BEGIN
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',w);
 EXECUTE format('ALTER FUNCTION runtime_identity_fence(uuid,uuid,text,text) OWNER TO %I',w);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',w);
 IF current_database()='ta_paper' THEN GRANT EXECUTE ON FUNCTION runtime_identity_fence(uuid,uuid,text,text) TO ta_paper_identity; END IF;
END $$;
