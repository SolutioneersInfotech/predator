-- Staged ABI only. No role creation, provisioning, grants or activation.
-- A separately approved flat-held installation must verify/transfer the
-- wrapper to a dedicated non-login definer, change it to SECURITY DEFINER
-- and grant exactly EXECUTE to a dedicated caller. Existing roles and the
-- shared budget remain unchanged; BACKTEST has no callable wrapper.
DO $migration$
DECLARE wrapper oid;
BEGIN
 IF current_database()<>'ta_paper' THEN RETURN; END IF;
 EXECUTE $ddl$
  CREATE FUNCTION ta_testnet.admit_poll(cooldown integer) RETURNS boolean
  LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS
  $body$select ta_testnet.admit_request('poll',cooldown)$body$
 $ddl$;
 REVOKE ALL ON FUNCTION ta_testnet.admit_poll(integer) FROM PUBLIC;
 wrapper:=to_regprocedure('ta_testnet.admit_poll(integer)');
 -- Unexpected cluster-specific default privileges must abort the migration
 -- rather than leave a caller-capable ABI. No existing ACL is changed.
 IF wrapper IS NULL OR EXISTS(
   SELECT FROM pg_proc p,LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
   WHERE p.oid=wrapper AND a.grantee<>p.proowner
 ) THEN RAISE EXCEPTION 'unexpected poll ABI privileges'; END IF;
END
$migration$;
