SET LOCAL search_path=ta,pg_catalog;
-- Independent deterministic LAB checkpoint. Never stores or emits market grants,
-- execution facts, live signals, outbox events or opted-in notification changes.
CREATE TABLE lab_pick_replay (
 tenant_id uuid NOT NULL, member_id uuid NOT NULL, account_id uuid NOT NULL,
 cut integer NOT NULL DEFAULT 0 CHECK(cut IN (0,61,91,110,151,191,218,219,220,230)),
 plans jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(plans)='array' AND jsonb_array_length(plans)<=500 AND pg_column_size(plans)<=4000000),
 health text NOT NULL DEFAULT 'warming' CHECK(health IN ('warming','running','ready','degraded','complete')),
 lease uuid,lease_until timestamptz,due timestamptz NOT NULL DEFAULT clock_timestamp(),
 last_attempt timestamptz,last_success timestamptz,
 PRIMARY KEY(tenant_id,member_id,account_id), FOREIGN KEY(tenant_id,member_id) REFERENCES member(tenant_id,user_id),
 FOREIGN KEY(tenant_id,account_id) REFERENCES account(tenant_id,account_id),
 CHECK((lease IS NULL)=(lease_until IS NULL)),CHECK((cut=0)=(last_success IS NULL))
);
ALTER TABLE lab_pick_replay ENABLE ROW LEVEL SECURITY;
CREATE POLICY scoped ON lab_pick_replay USING(tenant_id=tenant_key() AND member_id=member_key() AND account_id=account_key() AND authorized());
-- This first slice deliberately supports primary database-backed PAPER anchors
-- only. It cannot use static legacy mappings, a guest account or a bot wallet.
CREATE FUNCTION lab_replay_permission(t uuid,u uuid,a uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
 SELECT EXISTS(SELECT FROM runtime_bindings(NULL,NULL,t,u) b
   WHERE b.state='ready' AND b.paper_id=a AND ('picks.read'=ANY(b.permissions)
    OR EXISTS(SELECT FROM workspace_profile_grants(t,u) g WHERE 'picks.read'=ANY(g.permissions))))
$$;
REVOKE ALL ON FUNCTION lab_replay_permission(uuid,uuid,uuid) FROM PUBLIC;
DO $$ DECLARE w text:=current_database()||'_onboard_writer';l text:=current_database()||'_linear_writer';BEGIN
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',w);
 EXECUTE format('ALTER FUNCTION lab_replay_permission(uuid,uuid,uuid) OWNER TO %I',w);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',w);
 EXECUTE format('GRANT EXECUTE ON FUNCTION lab_replay_permission(uuid,uuid,uuid) TO %I',l);
END $$;
CREATE FUNCTION lab_pick_scan(op text,p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE job lab_pick_replay; stamp timestamptz:=clock_timestamp();next_cut int;limit_at timestamptz;doc jsonb;v jsonb;
BEGIN
 IF current_database()<>'ta_paper' THEN RAISE insufficient_privilege; END IF;
 -- Existing owner fence obtains exact primary mapping/member/grant share locks.
 -- Profile revocation takes the same binding lock. Recheck grant after the fence.
 PERFORM b11_fence();
 IF NOT lab_replay_permission(tenant_key(),member_key(),account_key()) THEN RAISE insufficient_privilege; END IF;
 IF op='read' THEN
   SELECT * INTO job FROM lab_pick_replay WHERE tenant_id=tenant_key() AND member_id=member_key() AND account_id=account_key();
   IF NOT FOUND THEN RETURN jsonb_build_object('cut',0,'plans','[]'::jsonb,'health','warming','lastAttempt',NULL,'lastSuccess',NULL); END IF;
   RETURN jsonb_build_object('cut',job.cut,'plans',job.plans,'health',CASE WHEN job.health='running' AND job.lease_until<=stamp THEN 'degraded' ELSE job.health END,
     'lastAttempt',job.last_attempt,'lastSuccess',job.last_success);
 END IF;
 IF op='claim' THEN
   INSERT INTO lab_pick_replay(tenant_id,member_id,account_id) VALUES(tenant_key(),member_key(),account_key()) ON CONFLICT DO NOTHING;
   SELECT * INTO job FROM lab_pick_replay WHERE tenant_id=tenant_key() AND member_id=member_key() AND account_id=account_key()
    AND cut<230 AND due<=stamp AND (lease_until IS NULL OR lease_until<=stamp) FOR UPDATE SKIP LOCKED;
   IF NOT FOUND THEN
     IF EXISTS(SELECT FROM lab_pick_replay WHERE tenant_id=tenant_key() AND member_id=member_key() AND account_id=account_key() AND cut=230) THEN RETURN '{"complete":true}'::jsonb; END IF;
     RETURN '{}'::jsonb;
   END IF;
   UPDATE lab_pick_replay SET lease=gen_random_uuid(),lease_until=stamp+interval '30 seconds',last_attempt=stamp,health='running'
    WHERE tenant_id=job.tenant_id AND member_id=job.member_id AND account_id=job.account_id RETURNING * INTO job;
   next_cut:=CASE job.cut WHEN 0 THEN 61 WHEN 61 THEN 91 WHEN 91 THEN 110 WHEN 110 THEN 151 WHEN 151 THEN 191 WHEN 191 THEN 218 WHEN 218 THEN 219 WHEN 219 THEN 220 WHEN 220 THEN 230 END;
   RETURN jsonb_build_object('lease',job.lease,'nextCut',next_cut);
 END IF;
 IF op IS NULL OR op NOT IN ('commit','fail') THEN RAISE invalid_parameter_value; END IF;
 SELECT * INTO job FROM lab_pick_replay WHERE tenant_id=tenant_key() AND member_id=member_key() AND account_id=account_key()
   AND lease=(p->>'lease')::uuid AND lease_until>clock_timestamp() FOR UPDATE;
 IF NOT FOUND OR job.cut=230 THEN RAISE insufficient_privilege; END IF;
 IF op='fail' THEN
   UPDATE lab_pick_replay SET health='degraded',lease=NULL,lease_until=NULL,due=clock_timestamp()+interval '30 seconds'
    WHERE tenant_id=job.tenant_id AND member_id=job.member_id AND account_id=job.account_id AND lease_until>clock_timestamp();
   IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
   RETURN 'true';
 END IF;
 next_cut:=CASE job.cut WHEN 0 THEN 61 WHEN 61 THEN 91 WHEN 91 THEN 110 WHEN 110 THEN 151 WHEN 151 THEN 191 WHEN 191 THEN 218 WHEN 218 THEN 219 WHEN 219 THEN 220 WHEN 220 THEN 230 END;
 IF (p->>'cut')::int IS DISTINCT FROM next_cut OR jsonb_typeof(p->'plans') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'plans')>500
   OR pg_column_size(p->'plans')>4000000 THEN RAISE invalid_parameter_value; END IF;
 limit_at:=to_timestamp((1000+next_cut)*86400);
 FOR doc IN SELECT value FROM jsonb_array_elements(p->'plans') LOOP
   IF doc->>'origin' IS DISTINCT FROM 'SIMULATED' OR doc->>'previewAuthority' IS DISTINCT FROM 'NONE'
    OR doc#>>'{score,kind}' IS DISTINCT FROM 'HEURISTIC'
    OR doc->'probability' IS DISTINCT FROM 'null'::jsonb OR doc->'expectedRoePct' IS DISTINCT FROM 'null'::jsonb OR doc->'leverageSuggestion' IS DISTINCT FROM 'null'::jsonb
    OR doc->>'basis' IS DISTINCT FROM 'finalized-synthetic-close' OR doc->>'timeframe' IS DISTINCT FROM '1d'
    OR coalesce(doc->>'pickId','') !~ '^[a-f0-9]{8}-[a-f0-9]{4}-5[a-f0-9]{3}-8[a-f0-9]{3}-[a-f0-9]{12}$'
    OR (doc->>'asOf')::timestamptz IS NULL OR (doc->>'asOf')::timestamptz>limit_at
    OR (doc->>'effectiveAt')::timestamptz IS NULL OR (doc->>'effectiveAt')::timestamptz>limit_at
    OR (doc->>'availableAt')::timestamptz IS NULL OR (doc->>'availableAt')::timestamptz>limit_at
    OR jsonb_typeof(doc->'historicalOutcomes') IS DISTINCT FROM 'array' OR jsonb_typeof(doc->'revisions') IS DISTINCT FROM 'array'
    OR jsonb_array_length(doc->'revisions')>64 OR jsonb_array_length(doc->'historicalOutcomes')>64 THEN RAISE invalid_parameter_value; END IF;
   FOR v IN SELECT value FROM jsonb_array_elements(doc->'historicalOutcomes') LOOP
    IF (v->>'observedAt')::timestamptz IS NULL OR (v->>'observedAt')::timestamptz>limit_at THEN RAISE invalid_parameter_value; END IF;
   END LOOP;
   FOR v IN SELECT value FROM jsonb_array_elements(doc->'revisions') LOOP
    IF (v->>'at')::timestamptz IS NULL OR (v->>'at')::timestamptz>limit_at THEN RAISE invalid_parameter_value; END IF;
   END LOOP;
 END LOOP;
 -- Keep previously committed plan identities, causal terms and observations.
 -- A replay implementation update cannot silently remove or reinterpret history.
 IF (SELECT count(DISTINCT value->>'pickId') FROM jsonb_array_elements(p->'plans'))<>jsonb_array_length(p->'plans')
   OR EXISTS(SELECT FROM jsonb_array_elements(job.plans) old_doc WHERE NOT EXISTS(
      SELECT FROM jsonb_array_elements(p->'plans') new_doc
      WHERE new_doc->>'pickId'=old_doc->>'pickId' AND new_doc->'manifestHash'=old_doc->'manifestHash'
        AND new_doc->'entryRange'=old_doc->'entryRange' AND new_doc->'stop'=old_doc->'stop' AND new_doc->'targets'=old_doc->'targets'
        AND (new_doc->'revisions') @> (old_doc->'revisions') AND (new_doc->'historicalOutcomes') @> (old_doc->'historicalOutcomes')))
 THEN RAISE invalid_parameter_value; END IF;
 UPDATE lab_pick_replay SET cut=next_cut,plans=p->'plans',health=CASE WHEN next_cut=230 THEN 'complete' ELSE 'ready' END,
    last_success=clock_timestamp(),lease=NULL,lease_until=NULL,due=clock_timestamp()+interval '15 seconds'
    WHERE tenant_id=job.tenant_id AND member_id=job.member_id AND account_id=job.account_id AND lease_until>clock_timestamp();
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 RETURN 'true';
END $$;
REVOKE ALL ON TABLE lab_pick_replay FROM PUBLIC;
REVOKE ALL ON FUNCTION lab_pick_scan(text,jsonb) FROM PUBLIC;
DO $$ DECLARE w text:=current_database()||'_linear_writer';BEGIN
 EXECUTE format('GRANT SELECT,INSERT,UPDATE ON lab_pick_replay TO %I',w);
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',w);
 EXECUTE format('ALTER FUNCTION lab_pick_scan(text,jsonb) OWNER TO %I',w);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',w);
 IF current_database()='ta_paper' THEN GRANT EXECUTE ON FUNCTION lab_pick_scan(text,jsonb) TO ta_paper_linear; END IF;
END $$;
