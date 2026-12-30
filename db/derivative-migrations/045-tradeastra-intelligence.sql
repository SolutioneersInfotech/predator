-- Shared real-source research only. No data or rights are installed by migration.
SET LOCAL search_path=ta,pg_catalog;
CREATE TABLE intelligence_scan (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 terms jsonb NOT NULL CHECK(coalesce(jsonb_typeof(terms)='object' AND pg_column_size(terms)<=8192
   AND terms @> '{"strategyUse":true,"derivedDisplay":true,"permanentRetention":true,"allAuthenticated":true,"metadataUse":true,"linearPayoff":true}'
   AND coalesce(length(trim(terms->>'reference')),0) BETWEEN 1 AND 128
   AND coalesce(length(trim(terms->>'costEvidence')),0) BETWEEN 1 AND 128
   AND terms->>'linearTermsHash' ~ '^[a-f0-9]{64}$'
   AND terms->>'instrumentKey' ~ '^[a-f0-9]{64}$' AND terms->>'revision' ~ '^[a-f0-9]{64}$'
   AND terms->>'provider' ~ '^[a-z0-9-]{1,40}$' AND terms->>'provider'<>'fixture'
   AND terms->>'environment' ~ '^[a-z0-9-]{1,40}$' AND terms->>'environment'<>'simulation'
   AND terms->>'resolution' IN ('5m','15m','30m','1h','1d'),false)),
 valid_from timestamptz NOT NULL, valid_until timestamptz NOT NULL CHECK(valid_until>valid_from),
 enabled boolean NOT NULL DEFAULT false, revoked boolean NOT NULL DEFAULT false,
 due timestamptz NOT NULL DEFAULT '-infinity', lease uuid, lease_until timestamptz, pending_cut bigint,
 attempt_cut bigint, attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 2),
 cut bigint, last_success timestamptz, health text NOT NULL DEFAULT 'warming' CHECK(health IN ('warming','ready','degraded')),
 state jsonb CHECK(state IS NULL OR jsonb_typeof(state)='object' AND pg_column_size(state)<=4096),
 item jsonb CHECK(item IS NULL OR jsonb_typeof(item)='object' AND pg_column_size(item)<=8192),
 CHECK((lease IS NULL)=(lease_until IS NULL)), CHECK((lease IS NULL)=(pending_cut IS NULL)),
 CHECK((cut IS NULL)=(last_success IS NULL)), CHECK((cut IS NULL)=(state IS NULL))
);
CREATE UNIQUE INDEX intelligence_active_key ON intelligence_scan((terms->>'provider'),(terms->>'environment'),
 (terms->>'instrumentKey'),(terms->>'revision'),(terms->>'resolution')) WHERE NOT revoked;
-- Retain only the minimal prospective outcome evidence; no public raw feed.
CREATE TABLE intelligence_outcome (
 scan_id uuid NOT NULL REFERENCES intelligence_scan(id),manifest text NOT NULL CHECK(manifest~'^[a-f0-9]{64}$'),
 direction text NOT NULL CHECK(direction IN ('BUY','SELL')), entry_open bigint NOT NULL,exit_cut bigint NOT NULL,
 observed_at bigint NOT NULL,kind text NOT NULL CHECK(kind IN ('success','failure','missing')),
 entry_price text,exit_price text,cost text NOT NULL,observation_hash text,
 PRIMARY KEY(scan_id,manifest),
 CHECK(entry_open<exit_cut AND exit_cut<=observed_at),
 CHECK((kind='missing')=(entry_price IS NULL) AND (kind='missing')=(exit_price IS NULL) AND (kind='missing')=(observation_hash IS NULL))
);
CREATE FUNCTION intelligence_step(r text) RETURNS bigint LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT CASE r WHEN '5m' THEN 300000 WHEN '15m' THEN 900000 WHEN '30m' THEN 1800000 WHEN '1h' THEN 3600000 WHEN '1d' THEN 86400000 END::bigint
$$;
CREATE FUNCTION intelligence_grant_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF OLD.revoked OR (OLD.id,OLD.terms,OLD.valid_from,OLD.valid_until) IS DISTINCT FROM (NEW.id,NEW.terms,NEW.valid_from,NEW.valid_until)
 THEN RAISE insufficient_privilege; END IF;
 IF NEW.revoked OR NEW.enabled IS DISTINCT FROM OLD.enabled THEN
  NEW.lease=NULL;NEW.lease_until=NULL;NEW.pending_cut=NULL;NEW.health='warming';NEW.item=NULL;
  NEW.due='-infinity';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER intelligence_immutable_grant BEFORE UPDATE ON intelligence_scan FOR EACH ROW EXECUTE FUNCTION intelligence_grant_guard();
-- Operator-only INSERT/enable/revoke outside this API. Current read projection
-- contains no raw bars, grant evidence, private member data, or past rows.
CREATE FUNCTION intelligence_job(op text,p jsonb) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE stamp timestamptz:=clock_timestamp(); ms bigint:=floor(extract(epoch FROM stamp)*1000);
 job intelligence_scan; target bigint; step bigint; n int; healthy int; bad int; items jsonb; as_of bigint; bucket text; c jsonb; prior jsonb; added bigint:=0; o jsonb; old_pending jsonb; new_pending jsonb; ds bigint; dw bigint; dm bigint;
BEGIN
 IF current_database()<>'ta_paper' THEN RAISE insufficient_privilege; END IF;
 IF op='read' THEN
  WITH scoped AS (
   SELECT *, (health='ready' AND cut IS NOT NULL AND cut<=ms AND cut+intelligence_step(terms->>'resolution')>ms) AS fresh
   FROM intelligence_scan WHERE enabled AND NOT revoked AND valid_from<=stamp AND valid_until>stamp
  ) SELECT count(*),count(*) FILTER(WHERE fresh),count(*) FILTER(WHERE health='degraded' OR cut IS NOT NULL AND NOT fresh OR attempts=2 AND lease_until<=stamp),
      max(cut) FILTER(WHERE fresh),coalesce(jsonb_agg(item ORDER BY id) FILTER(WHERE fresh AND item IS NOT NULL),'[]')
     INTO n,healthy,bad,as_of,items FROM scoped;
  IF n>4 THEN RETURN jsonb_build_object('status','unavailable','reason','capacity_configuration_invalid','sourceCount',0,'healthyCount',0,'asOf',NULL,'items','[]'::jsonb); END IF;
  RETURN jsonb_build_object('status',CASE WHEN n=0 THEN 'unavailable' WHEN healthy=n THEN 'ready' WHEN bad>0 OR healthy>0 THEN 'degraded' ELSE 'warming' END,
    'reason',CASE WHEN n=0 THEN 'licensed_source_required' WHEN healthy=n THEN NULL WHEN bad>0 OR healthy>0 THEN 'source_degraded' ELSE 'source_warming' END,
    'sourceCount',n,'healthyCount',healthy,'asOf',as_of,'items',items);
 END IF;
 IF op='claim' THEN
  IF NOT pg_try_advisory_xact_lock(42104758) THEN RETURN '{}'::jsonb; END IF;
  IF (SELECT count(*) FROM intelligence_scan WHERE enabled AND NOT revoked AND valid_from<=stamp AND valid_until>stamp)>4
    OR EXISTS(SELECT FROM intelligence_scan WHERE lease_until>stamp) THEN RETURN '{}'::jsonb; END IF;
  SELECT * INTO job FROM intelligence_scan WHERE enabled AND NOT revoked AND valid_from<=stamp AND valid_until>stamp AND due<=stamp
    AND (lease_until IS NULL OR lease_until<=stamp)
    AND coalesce(cut,0)<(ms-2000)/intelligence_step(terms->>'resolution')*intelligence_step(terms->>'resolution')
    AND (attempt_cut IS DISTINCT FROM (ms-2000)/intelligence_step(terms->>'resolution')*intelligence_step(terms->>'resolution') OR attempts<2)
    AND ms-(ms-2000)/intelligence_step(terms->>'resolution')*intelligence_step(terms->>'resolution')<intelligence_step(terms->>'resolution')-30000
    ORDER BY due,id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN '{}'::jsonb; END IF;
  step:=intelligence_step(job.terms->>'resolution'); target:=(ms-2000)/step*step;
  UPDATE intelligence_scan SET lease=gen_random_uuid(),lease_until=stamp+interval '45 seconds',pending_cut=target,
   attempts=CASE WHEN attempt_cut=target THEN attempts+1 ELSE 1 END,attempt_cut=target
   WHERE id=job.id RETURNING * INTO job;
  RETURN jsonb_build_object('id',job.id,'lease',job.lease,'until',floor(extract(epoch FROM job.valid_until)*1000),
    'cut',target,'terms',job.terms,'state',job.state);
 END IF;
 IF op NOT IN ('valid','commit','fail') OR op IS NULL THEN RAISE invalid_parameter_value; END IF;
 SELECT * INTO job FROM intelligence_scan WHERE id=(p->>'id')::uuid AND lease=(p->>'lease')::uuid
   AND lease_until>stamp AND enabled AND NOT revoked AND valid_from<=stamp AND valid_until>stamp FOR UPDATE;
 IF NOT FOUND THEN IF op='valid' THEN RETURN 'false'; ELSE RAISE insufficient_privilege; END IF; END IF;
 IF op='valid' THEN RETURN 'true'; END IF;
 step:=intelligence_step(job.terms->>'resolution'); target:=job.pending_cut;
 IF op='fail' THEN
  UPDATE intelligence_scan SET lease=NULL,lease_until=NULL,pending_cut=NULL,health='degraded',item=NULL,
    due=to_timestamp((target+step+2000)::double precision/1000) WHERE id=job.id;
  RETURN 'true';
 END IF;
 IF coalesce((p->>'cut')::bigint,-1)<>target OR ms-target>=step-5000 OR target>=ms
     OR jsonb_typeof(p->'state') IS DISTINCT FROM 'object' OR pg_column_size(p->'state')>4096
     OR (SELECT count(*) FROM jsonb_object_keys(p->'state'))<>5
     OR NOT (p->'state' ?& ARRAY['policy','cut','buy','sell','pending'])
     OR p->'state'->>'policy' IS DISTINCT FROM 'tradeastra-consensus.1'
     OR (p->'state'->>'cut')::bigint IS DISTINCT FROM target OR p->>'health' IS DISTINCT FROM 'ready'
 THEN RAISE invalid_parameter_value; END IF;
 FOREACH bucket IN ARRAY ARRAY['buy','sell'] LOOP
  c:=p->'state'->bucket;prior:=coalesce(job.state->bucket,'{"sample":0,"success":0,"missing":0}'::jsonb);
  IF jsonb_typeof(c) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(c))<>3
     OR jsonb_typeof(c->'sample') IS DISTINCT FROM 'number' OR jsonb_typeof(c->'success') IS DISTINCT FROM 'number'
     OR jsonb_typeof(c->'missing') IS DISTINCT FROM 'number'
     OR (c->>'sample')::bigint < (prior->>'sample')::bigint
     OR (c->>'success')::bigint < (prior->>'success')::bigint
     OR (c->>'success')::bigint > (c->>'sample')::bigint
     OR (c->>'missing')::bigint < (prior->>'missing')::bigint
     OR (c->>'success')::bigint-(prior->>'success')::bigint > (c->>'sample')::bigint-(prior->>'sample')::bigint
   THEN RAISE invalid_parameter_value; END IF;
  added:=added+(c->>'sample')::bigint-(prior->>'sample')::bigint+(c->>'missing')::bigint-(prior->>'missing')::bigint;
  IF added>0 AND (c->>'sample')::bigint+(c->>'missing')::bigint>(prior->>'sample')::bigint+(prior->>'missing')::bigint
      AND (job.state->'pending'->>'direction' IS DISTINCT FROM upper(bucket)
           OR (job.state->'pending'->>'exitCut')::bigint>target) THEN RAISE invalid_parameter_value; END IF;
 END LOOP;
 IF added>1 THEN RAISE invalid_parameter_value; END IF;
 o:=p->'outcome';
 IF added=0 THEN
  IF o IS DISTINCT FROM 'null'::jsonb THEN RAISE invalid_parameter_value; END IF;
 ELSE
  IF jsonb_typeof(o) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(o))<>10
    OR jsonb_typeof(o->'manifest') IS DISTINCT FROM 'string'
    OR jsonb_typeof(o->'direction') IS DISTINCT FROM 'string'
    OR jsonb_typeof(o->'costPerUnit') IS DISTINCT FROM 'string'
    OR o->>'manifest' IS DISTINCT FROM job.state->'pending'->>'manifest'
    OR o->>'direction' IS DISTINCT FROM job.state->'pending'->>'direction'
    OR o->>'entryOpenAt' IS DISTINCT FROM job.state->'pending'->>'entryOpenAt'
    OR o->>'exitCut' IS DISTINCT FROM job.state->'pending'->>'exitCut'
    OR o->>'costPerUnit' IS DISTINCT FROM job.state->'pending'->>'costPerUnit'
    OR (o->>'observedAt')::bigint NOT BETWEEN (o->>'exitCut')::bigint AND ms
    OR coalesce(o->>'kind','') NOT IN ('success','failure','missing') THEN RAISE invalid_parameter_value; END IF;
  bucket:=lower(o->>'direction');c:=p->'state'->bucket;prior:=job.state->bucket;
  ds:=(c->>'sample')::bigint-(prior->>'sample')::bigint;
  dw:=(c->>'success')::bigint-(prior->>'success')::bigint;
  dm:=(c->>'missing')::bigint-(prior->>'missing')::bigint;
  IF o->>'kind'='missing' THEN
   IF ds<>0 OR dw<>0 OR dm<>1 OR o->'entry' IS DISTINCT FROM 'null'::jsonb OR o->'exit' IS DISTINCT FROM 'null'::jsonb
     OR o->'observationHash' IS DISTINCT FROM 'null'::jsonb THEN RAISE invalid_parameter_value; END IF;
  ELSE
   IF ds<>1 OR dm<>0 OR dw<>(CASE WHEN o->>'kind'='success' THEN 1 ELSE 0 END)
       OR jsonb_typeof(o->'entry') IS DISTINCT FROM 'string' OR jsonb_typeof(o->'exit') IS DISTINCT FROM 'string'
       OR jsonb_typeof(o->'observationHash') IS DISTINCT FROM 'string'
       OR coalesce(o->>'entry','') !~ '^[0-9]{1,20}(\.[0-9]{1,18})?$' OR coalesce(o->>'exit','') !~ '^[0-9]{1,20}(\.[0-9]{1,18})?$'
       OR coalesce(o->>'costPerUnit','') !~ '^[0-9]{1,20}(\.[0-9]{1,18})?$'
       OR coalesce(o->>'observationHash','') !~ '^[a-f0-9]{64}$'
       OR (o->>'entry')::numeric<=0 OR (o->>'exit')::numeric<=0
       OR (o->>'entry')::numeric NOT BETWEEN (job.terms->>'minPrice')::numeric AND (job.terms->>'maxPrice')::numeric
       OR (o->>'exit')::numeric NOT BETWEEN (job.terms->>'minPrice')::numeric AND (job.terms->>'maxPrice')::numeric
       OR ((CASE WHEN o->>'direction'='BUY' THEN 1 ELSE -1 END)*((o->>'exit')::numeric-(o->>'entry')::numeric)-(o->>'costPerUnit')::numeric>0)
           IS DISTINCT FROM (o->>'kind'='success') THEN RAISE invalid_parameter_value; END IF;
  END IF;
  INSERT INTO intelligence_outcome(scan_id,manifest,direction,entry_open,exit_cut,observed_at,kind,entry_price,exit_price,cost,observation_hash)
   VALUES(job.id,o->>'manifest',o->>'direction',(o->>'entryOpenAt')::bigint,(o->>'exitCut')::bigint,(o->>'observedAt')::bigint,
    o->>'kind',o->>'entry',o->>'exit',o->>'costPerUnit',o->>'observationHash');
 END IF;

 -- Frozen prospective forecasts may only be cleared/replaced after the
 -- matching matured outcome receipt has been inserted in this transaction.
 old_pending:=coalesce(job.state->'pending','null'::jsonb);new_pending:=p->'state'->'pending';
 IF old_pending<>'null'::jsonb AND (old_pending->>'exitCut')::bigint>target THEN
  IF added<>0 OR new_pending IS DISTINCT FROM old_pending THEN RAISE invalid_parameter_value; END IF;
 ELSE
  IF old_pending<>'null'::jsonb AND (added<>1 OR new_pending IS NOT DISTINCT FROM old_pending) THEN RAISE invalid_parameter_value; END IF;
  IF old_pending='null'::jsonb AND added<>0 THEN RAISE invalid_parameter_value; END IF;
  IF p->'item'='null'::jsonb THEN
   IF new_pending IS DISTINCT FROM 'null'::jsonb THEN RAISE invalid_parameter_value; END IF;
  ELSE
   IF jsonb_typeof(new_pending) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(new_pending))<>5
     OR NOT (new_pending ?& ARRAY['manifest','direction','entryOpenAt','exitCut','costPerUnit'])
     OR jsonb_typeof(new_pending->'entryOpenAt') IS DISTINCT FROM 'number'
     OR jsonb_typeof(new_pending->'exitCut') IS DISTINCT FROM 'number'
     OR jsonb_typeof(new_pending->'manifest') IS DISTINCT FROM 'string'
     OR jsonb_typeof(new_pending->'direction') IS DISTINCT FROM 'string'
     OR jsonb_typeof(new_pending->'costPerUnit') IS DISTINCT FROM 'string'
     OR coalesce(new_pending->>'manifest','') !~ '^[a-f0-9]{64}$'
     OR coalesce(new_pending->>'direction','') NOT IN ('BUY','SELL')
     OR coalesce(new_pending->>'costPerUnit','') !~ '^[0-9]{1,20}(\.[0-9]{1,18})?$'
     OR (new_pending->>'entryOpenAt')::bigint IS DISTINCT FROM (ms/step+1)*step
     OR (new_pending->>'exitCut')::bigint IS DISTINCT FROM (new_pending->>'entryOpenAt')::bigint+5*step
     OR new_pending->>'manifest' IS DISTINCT FROM p->'item'->>'id'
     OR new_pending->>'direction' IS DISTINCT FROM p->'item'->>'direction'
     OR new_pending->>'costPerUnit' IS DISTINCT FROM p->'item'->>'costPerUnit'
   THEN RAISE invalid_parameter_value; END IF;
  END IF;
 END IF;
 IF p->'item' IS DISTINCT FROM 'null'::jsonb AND (
   jsonb_typeof(p->'item') IS DISTINCT FROM 'object' OR pg_column_size(p->'item')>8192
   OR p->'item'->>'model' IS DISTINCT FROM 'tradeastra-consensus.1'
   OR p->'item'->>'provider' IS DISTINCT FROM job.terms->>'provider'
   OR p->'item'->>'environment' IS DISTINCT FROM job.terms->>'environment'
   OR p->'item'->>'instrumentKey' IS DISTINCT FROM job.terms->>'instrumentKey'
   OR p->'item'->>'productRevision' IS DISTINCT FROM job.terms->>'revision'
   OR p->'item'->>'timeframe' IS DISTINCT FROM job.terms->>'resolution'
   OR (p->'item'->>'cut')::bigint IS DISTINCT FROM target
   OR (p->'item'->>'expiresAt')::bigint IS DISTINCT FROM target+step
   OR (p->'item'->>'publishedAt')::bigint NOT BETWEEN target+2000 AND ms
   OR NOT p->'item' @> '{"hypothetical":true,"executionAuthority":"NONE","leverageSuggestion":null,"llmValidation":"disabled"}')
 THEN RAISE invalid_parameter_value; END IF;
 IF p->'item' IS DISTINCT FROM 'null'::jsonb THEN
  IF coalesce(p->'item'->>'direction','') NOT IN ('BUY','SELL') THEN RAISE invalid_parameter_value; END IF;
  c:=p->'state'->lower(p->'item'->>'direction');
  IF jsonb_typeof(p->'item'->'confidence') IS DISTINCT FROM 'object'
    OR jsonb_typeof(p->'item'->'confidence'->'samples') IS DISTINCT FROM 'number'
    OR jsonb_typeof(p->'item'->'confidence'->'successes') IS DISTINCT FROM 'number'
    OR jsonb_typeof(p->'item'->'confidence'->'missing') IS DISTINCT FROM 'number'
    OR p->'item'->'confidence'->>'samples' IS DISTINCT FROM c->>'sample'
    OR p->'item'->'confidence'->>'successes' IS DISTINCT FROM c->>'success'
    OR p->'item'->'confidence'->>'missing' IS DISTINCT FROM c->>'missing'
  THEN RAISE invalid_parameter_value; END IF;
 END IF;
 UPDATE intelligence_scan SET cut=target,last_success=stamp,health='ready',state=p->'state',
    item=CASE WHEN p->'item'='null'::jsonb THEN NULL ELSE jsonb_set(p->'item','{publishedAt}',to_jsonb(ms)) END,
    lease=NULL,lease_until=NULL,pending_cut=NULL,due=to_timestamp((target+step+2000)::double precision/1000)
 WHERE id=job.id AND lease_until>clock_timestamp() AND valid_until>clock_timestamp();
 IF NOT FOUND THEN RAISE insufficient_privilege; END IF; RETURN 'true';
END $$;
REVOKE ALL ON TABLE intelligence_scan,intelligence_outcome FROM PUBLIC;
REVOKE ALL ON FUNCTION intelligence_job(text,jsonb) FROM PUBLIC;
DO $$ DECLARE w text:=current_database()||'_linear_writer';BEGIN
 EXECUTE format('GRANT SELECT,UPDATE(due,lease,lease_until,pending_cut,attempt_cut,attempts,cut,last_success,health,state,item) ON intelligence_scan TO %I',w);
 EXECUTE format('GRANT INSERT ON intelligence_outcome TO %I',w);
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',w);
 EXECUTE format('ALTER FUNCTION intelligence_job(text,jsonb) OWNER TO %I',w);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',w);
 IF current_database()='ta_paper' THEN GRANT EXECUTE ON FUNCTION intelligence_job(text,jsonb) TO ta_paper_linear; END IF;
END $$;
