-- Shared synthetic-only catalogue research. This table carries no tenant,
-- account, instrument rights, market observations, execution or private facts.
SET LOCAL search_path=ta,pg_catalog;
CREATE TABLE strategy_lab_daily (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 last_cut date, last_success timestamptz, model_hash text,
 periods jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(periods)='array' AND jsonb_array_length(periods) IN (0,7) AND pg_column_size(periods)<=65536),
 pending_cut date, lease uuid, lease_until timestamptz,
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 4),
 due timestamptz NOT NULL DEFAULT '-infinity', failed boolean NOT NULL DEFAULT false,
 CHECK((lease IS NULL)=(lease_until IS NULL)),CHECK(lease IS NULL OR pending_cut IS NOT NULL),
 CHECK((last_cut IS NULL)=(last_success IS NULL)),CHECK((last_cut IS NULL)=(model_hash IS NULL)),
 CHECK((last_cut IS NULL)=(jsonb_array_length(periods)=0)),
 CHECK(model_hash IS NULL OR model_hash ~ '^[0-9a-f]{64}$')
);
INSERT INTO strategy_lab_daily(singleton) VALUES(true);
CREATE FUNCTION strategy_lab_daily_job(op text,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE job strategy_lab_daily; stamp timestamptz:=clock_timestamp(); today date:=(stamp AT TIME ZONE 'UTC')::date;
 cut_text text:=to_char(today,'YYYY-MM-DD')||'T00:00:00.000Z'; item jsonb; r jsonb; idx int; mode_id text;
 ids text[]:=ARRAY['15d','1m','3m','6m','1y','3y','5y']; strategies text[]:=ARRAY['TA-001.futures@1','TA-002.futures@1','TA-003.futures@1','TA-004.futures@1','grid.futures@1','donchian.futures@1','bands.futures@1'];
 row_index int;
BEGIN
 IF current_database()<>'ta_paper' THEN RAISE insufficient_privilege; END IF;
 IF op='read' THEN
  SELECT * INTO STRICT job FROM strategy_lab_daily WHERE singleton;
  RETURN jsonb_build_object('cut',CASE WHEN job.last_cut IS NOT NULL THEN to_char(job.last_cut,'YYYY-MM-DD')||'T00:00:00.000Z' END,
   'modelHash',job.model_hash,'periods',job.periods,'lastSuccess',job.last_success,
   'nextRefresh',((today+1)::timestamp AT TIME ZONE 'UTC'),
   'status',CASE WHEN job.last_cut=today THEN 'ready'
      WHEN job.pending_cut=today AND (job.failed OR job.attempts>=4 AND job.lease_until<=stamp) THEN 'degraded'
      WHEN job.last_cut IS NOT NULL THEN 'stale' ELSE 'warming' END);
 END IF;
 IF op='claim' THEN
  SELECT * INTO job FROM strategy_lab_daily WHERE singleton FOR UPDATE SKIP LOCKED;
  IF NOT FOUND OR job.last_cut>=today OR job.pending_cut>today OR (job.lease_until IS NOT NULL AND job.lease_until>stamp)
     OR (job.pending_cut=today AND (job.attempts>=4 OR job.due>stamp)) THEN RETURN '{}'::jsonb; END IF;
  UPDATE strategy_lab_daily SET pending_cut=today,lease=gen_random_uuid(),lease_until=stamp+interval '45 seconds',
    attempts=CASE WHEN pending_cut=today THEN attempts+1 ELSE 1 END,due=stamp+interval '1 minute',
    failed=CASE WHEN pending_cut=today THEN failed ELSE false END WHERE singleton RETURNING * INTO job;
  RETURN jsonb_build_object('lease',job.lease,'cut',cut_text);
 END IF;
 IF op IS NULL OR op NOT IN ('commit','fail') THEN RAISE invalid_parameter_value; END IF;
 -- Only a current unexpired owner of today's cut may change the snapshot.
 SELECT * INTO job FROM strategy_lab_daily WHERE singleton AND pending_cut=today
   AND lease=(p->>'lease')::uuid AND lease_until>clock_timestamp() FOR UPDATE;
 IF NOT FOUND OR job.last_cut>=today THEN RAISE insufficient_privilege; END IF;
 IF op='fail' THEN
  UPDATE strategy_lab_daily SET failed=true,lease=NULL,lease_until=NULL,due=clock_timestamp()+interval '2 minutes'
    WHERE singleton AND lease_until>clock_timestamp();
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  RETURN 'true'::jsonb;
 END IF;
 IF p->>'cut' IS DISTINCT FROM cut_text OR coalesce(p->>'modelHash','') !~ '^[0-9a-f]{64}$'
    OR jsonb_typeof(p->'periods') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'periods')<>7
    OR pg_column_size(p->'periods')>65536 THEN RAISE invalid_parameter_value; END IF;
 idx:=0;
 FOR item IN SELECT value FROM jsonb_array_elements(p->'periods') LOOP
  idx:=idx+1;
  IF item->>'id' IS DISTINCT FROM ids[idx] OR item->>'end' IS DISTINCT FROM cut_text
    OR jsonb_typeof(item->'results') IS DISTINCT FROM 'array' OR jsonb_array_length(item->'results')<>11
    OR (SELECT count(*) FROM jsonb_object_keys(item))<>7 THEN RAISE invalid_parameter_value; END IF;
  row_index:=0;
  FOR r IN SELECT value FROM jsonb_array_elements(item->'results') LOOP
   row_index:=row_index+1;
   mode_id:=CASE WHEN row_index<=7 THEN 'TESTNET' ELSE 'PAPER' END;
   IF r->>'mode' IS DISTINCT FROM mode_id OR r->>'strategyId' IS DISTINCT FROM strategies[CASE WHEN row_index<=7 THEN row_index ELSE row_index-7 END]
      OR (SELECT count(*) FROM jsonb_object_keys(r))<>7 THEN RAISE invalid_parameter_value; END IF;
   IF r->>'status'='ready' THEN
    IF mode_id<>'TESTNET' OR r->'reason' IS DISTINCT FROM 'null'::jsonb OR jsonb_typeof(r->'netPct') IS DISTINCT FROM 'string'
      OR jsonb_typeof(r->'drawdownPct') IS DISTINCT FROM 'string' OR jsonb_typeof(r->'fills') IS DISTINCT FROM 'number' THEN RAISE invalid_parameter_value; END IF;
   ELSIF r->>'status'='unavailable' THEN
    IF r->'netPct' IS DISTINCT FROM 'null'::jsonb OR r->'drawdownPct' IS DISTINCT FROM 'null'::jsonb OR r->'fills' IS DISTINCT FROM 'null'::jsonb
       OR (mode_id='PAPER' AND r->>'reason' IS DISTINCT FROM 'unsupported_strategy_mode') OR
       (mode_id='TESTNET' AND coalesce(r->>'reason','') NOT IN ('insufficient_history','invalid_simulation')) THEN RAISE invalid_parameter_value; END IF;
   ELSE RAISE invalid_parameter_value; END IF;
  END LOOP;
 END LOOP;
 UPDATE strategy_lab_daily SET last_cut=today,last_success=clock_timestamp(),model_hash=p->>'modelHash',periods=p->'periods',
   lease=NULL,lease_until=NULL,failed=false WHERE singleton AND lease_until>clock_timestamp();
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
 RETURN 'true'::jsonb;
END $$;
REVOKE ALL ON TABLE strategy_lab_daily FROM PUBLIC;
REVOKE ALL ON FUNCTION strategy_lab_daily_job(text,jsonb) FROM PUBLIC;
DO $$ DECLARE w text:=current_database()||'_linear_writer';BEGIN
 EXECUTE format('GRANT SELECT,UPDATE ON strategy_lab_daily TO %I',w);
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',w);
 EXECUTE format('ALTER FUNCTION strategy_lab_daily_job(text,jsonb) OWNER TO %I',w);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',w);
 IF current_database()='ta_paper' THEN GRANT EXECUTE ON FUNCTION strategy_lab_daily_job(text,jsonb) TO ta_paper_linear; END IF;
END $$;
