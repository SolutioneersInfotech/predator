-- Derived research only. Immutable price archives stay outside PostgreSQL.
SET LOCAL search_path=ta,pg_catalog;
CREATE TABLE strategy_history (
 scope_hash text NOT NULL CHECK(scope_hash ~ '^[0-9a-f]{64}$'),
 tenant_hash text NOT NULL CHECK(tenant_hash ~ '^[0-9a-f]{64}$'),
 starts date NOT NULL, ends date NOT NULL, CHECK(ends-starts BETWEEN 7 AND 366),
 PRIMARY KEY(scope_hash,starts,ends), created timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires timestamptz NOT NULL, due timestamptz NOT NULL DEFAULT '-infinity',
 lease uuid, attempts int NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3),
 provenance jsonb NOT NULL CHECK(jsonb_typeof(provenance)='object' AND pg_column_size(provenance)<=32768),
 result jsonb CHECK(jsonb_typeof(result)='object' AND pg_column_size(result)<=262144)
);
CREATE INDEX strategy_history_tenant_retained ON strategy_history(tenant_hash);
CREATE FUNCTION strategy_history_job(op text,k text,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE j strategy_history; stamp timestamptz:=clock_timestamp(); tenant_key text:=p->>'tenantHash';
BEGIN
 IF current_database()<>'ta_paper' OR k IS NULL OR k !~ '^[0-9a-f]{64}$' OR tenant_key IS NULL OR tenant_key !~ '^[0-9a-f]{64}$' THEN RAISE insufficient_privilege; END IF;
 IF op='claim' THEN
  DELETE FROM strategy_history WHERE expires<=stamp;
  SELECT * INTO j FROM strategy_history WHERE scope_hash=k AND tenant_hash=tenant_key AND result IS NULL AND due<=stamp AND attempts<3
   ORDER BY created LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE strategy_history SET lease=gen_random_uuid(),attempts=attempts+1,due=stamp+interval '60 seconds'
   WHERE scope_hash=k AND tenant_hash=tenant_key AND starts=j.starts AND ends=j.ends RETURNING * INTO j;
  RETURN jsonb_build_object('start',j.starts,'end',j.ends,'lease',j.lease,'provenance',j.provenance);
 ELSIF op='commit' THEN
  UPDATE strategy_history SET result=p->'report',lease=NULL
   WHERE scope_hash=k AND tenant_hash=tenant_key AND lease=(p->>'lease')::uuid AND expires>stamp AND due>stamp
    AND starts=(p->'report'->>'start')::date AND ends=(p->'report'->>'end')::date
    AND p->'report'->'provenance'=provenance AND p->'report'->>'id'=provenance->>'datasetId'
    AND p->'report'->>'sha256'=provenance#>>'{archive,sha256}';
  RETURN to_jsonb(FOUND);
 ELSIF op='request' THEN
  IF jsonb_typeof(p->'provenance') IS DISTINCT FROM 'object' OR pg_column_size(p->'provenance')>32768
    OR p->>'id' IS DISTINCT FROM p->'provenance'->>'datasetId' OR p->>'sha256' IS DISTINCT FROM p->'provenance'#>>'{archive,sha256}'
    THEN RAISE insufficient_privilege; END IF;
  SELECT * INTO j FROM strategy_history WHERE scope_hash=k AND starts=(p->>'start')::date AND ends=(p->>'end')::date AND expires>stamp;
  IF NOT FOUND THEN
   PERFORM pg_advisory_xact_lock(510051);
   DELETE FROM strategy_history WHERE expires<=stamp;
   -- Keep room for other tenants even when one tenant has many archive scopes.
   IF (SELECT count(*) FROM strategy_history WHERE tenant_hash=tenant_key)>=256 OR
      (SELECT count(*) FROM strategy_history)>=1024 OR
      (SELECT count(*) FROM strategy_history WHERE scope_hash=k AND created>stamp-interval '1 day')>=32
      THEN RETURN '{"status":"busy"}'; END IF;
   INSERT INTO strategy_history(scope_hash,tenant_hash,starts,ends,expires,provenance)
    VALUES(k,tenant_key,(p->>'start')::date,(p->>'end')::date,least((p->>'expiresAt')::timestamptz,stamp+interval '30 days'),p->'provenance')
    ON CONFLICT DO NOTHING;
   RETURN '{"status":"pending"}';
  END IF;
  IF j.tenant_hash IS DISTINCT FROM tenant_key OR j.provenance IS DISTINCT FROM p->'provenance' THEN RAISE insufficient_privilege; END IF;
  IF j.result IS NOT NULL THEN RETURN jsonb_build_object('status','ready','report',j.result); END IF;
  IF j.attempts>=3 AND j.due<=stamp THEN RETURN '{"status":"failed"}'; END IF;
  RETURN '{"status":"pending"}';
 END IF;
 RAISE insufficient_privilege;
END $$;
REVOKE ALL ON strategy_history FROM PUBLIC;
REVOKE ALL ON FUNCTION strategy_history_job(text,text,jsonb) FROM PUBLIC;
DO $$ DECLARE w text:=current_database()||'_linear_writer';BEGIN
 EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON strategy_history TO %I',w);
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',w);
 EXECUTE format('ALTER FUNCTION strategy_history_job(text,text,jsonb) OWNER TO %I',w);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',w);
 IF current_database()='ta_paper' THEN GRANT EXECUTE ON FUNCTION strategy_history_job(text,text,jsonb) TO ta_paper_linear; END IF;
END $$;
