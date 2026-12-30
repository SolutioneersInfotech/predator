SET LOCAL search_path=ta,pg_catalog;
-- Return revoked tombstones to the identity service so legacy environment bindings cannot revive them.
-- Pending mappings remain invisible, and ready mappings still require active membership.
CREATE OR REPLACE FUNCTION runtime_bindings(iss text DEFAULT NULL,sub text DEFAULT NULL,t uuid DEFAULT NULL,u uuid DEFAULT NULL) RETURNS SETOF runtime_binding
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
 SELECT b.* FROM runtime_binding b
 WHERE (b.state='revoked' OR (b.state='ready' AND EXISTS(
   SELECT 1 FROM member m JOIN tenant tenant_row ON tenant_row.tenant_id=m.tenant_id
   WHERE (m.tenant_id,m.user_id)=(b.tenant_id,b.member_id)
     AND m.state='active' AND tenant_row.state='active' AND m.issuer=b.issuer AND m.subject=b.subject)))
 AND (iss IS NULL OR b.issuer=iss) AND (sub IS NULL OR b.subject=sub)
 AND (t IS NULL OR b.tenant_id=t) AND (u IS NULL OR b.member_id=u)
$$;

-- Replace in place: existing PL/pgSQL callers retain the function OID and grants.
-- The mapping guard shares the transaction lock with revocation; absence preserves
-- explicitly configured legacy users until their mapping is imported.
CREATE OR REPLACE FUNCTION b11_fence() RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE mapped runtime_binding;
BEGIN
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
