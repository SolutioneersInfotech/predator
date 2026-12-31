-- Independent finalized-swap research. No source, credentials, data, or grant seeded.
SET LOCAL search_path=ta,pg_catalog;
CREATE TABLE onchain_spot_scan (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 -- Protected DBA-reviewed source identity, legal scope, RPC completeness and budget.
 terms jsonb NOT NULL CHECK(coalesce(jsonb_typeof(terms)='object' AND pg_column_size(terms)<=8192
   AND terms @> '{"chainId":8453,"pool":"0xd0b53d9277642d899df5c87a3966a349a798f224","endpoint":"base-publicnode-keyless.1","proofMode":"pool-prospective.1",
     "automatedRead":true,"derivedDisplay":true,"internalRetention":true,"authenticatedAudience":true,"completenessReviewed":true}'
   AND terms->>'identity'='917ffcbec0424fe891c81c0430dbf13d0b264bf6ce506256f205ebe6453102f0' AND terms->>'termsEvidenceHash'~'^[0-9a-f]{64}$'
   AND terms->>'poolEvidenceHash'~'^[0-9a-f]{64}$' AND terms->>'budgetEvidenceHash'~'^[0-9a-f]{64}$'
   AND terms->>'anchorEvidenceHash'~'^[0-9a-f]{64}$' AND terms->>'anchorHash'~'^0x[0-9a-f]{64}$'
   AND NOT(terms ? 'poolCreation') AND jsonb_typeof(terms->'poolProspective')='object'
   AND terms->'poolProspective'->>'version'='pool-prospective.1'
   AND terms->'poolProspective'->'observation'->>'version'='pool-prospective.1'
   AND terms->'poolProspective'->'observation'->'block'->>'number'=terms->>'anchorBlock'
   AND terms->'poolProspective'->'observation'->'block'->>'hash'=terms->>'anchorHash'
   AND terms->'poolProspective'->'observation'->'block'->>'timestamp'=terms->>'anchorAt'
   AND terms->'poolProspective'->>'finalityEvidenceHash'=terms->>'anchorEvidenceHash'
   AND terms->'poolProspective'->'observation'->>'evidenceHash'~'^[0-9a-f]{64}$'
   AND terms->'poolProspective'->>'tokenProvenanceHash'~'^[0-9a-f]{64}$'
   AND jsonb_typeof(terms->'poolProspective'->'confirmedAt')='number'
   AND (terms->'poolProspective'->>'confirmedAt')::bigint<=(terms->>'reviewedAt')::bigint
   AND (terms->>'reviewedAt')::bigint<(terms->>'startHour')::bigint
   AND (terms->>'anchorBlock')::bigint>0
   AND terms->>'anchorBlock'~'^[0-9]{1,15}$' AND terms->>'anchorAt'~'^[0-9]{1,15}$' AND terms->>'startHour'~'^[0-9]{1,15}$'
   AND (terms->>'anchorAt')::bigint%1000=0 AND (terms->>'startHour')::bigint%3600000=0 AND (terms->>'anchorAt')::bigint<(terms->>'startHour')::bigint
   AND jsonb_typeof(terms->'anchorBlock')='number' AND jsonb_typeof(terms->'anchorAt')='number'
   AND jsonb_typeof(terms->'startHour')='number' AND jsonb_typeof(terms->'reviewedAt')='number'
   AND jsonb_typeof(terms->'maxRequestsPer5m')='number' AND jsonb_typeof(terms->'maxRequestsPerDay')='number'
   AND (NOT(terms ?| ARRAY['wireMode','hourSlicePolicy','hourSlicePolicyHash','capacityEvidenceHash']) OR
     (terms->>'wireMode'='base-finalized-hour-slice.1'
      AND terms->>'hourSlicePolicyHash'~'^[0-9a-f]{64}$' AND terms->>'capacityEvidenceHash'~'^[0-9a-f]{64}$'
      AND jsonb_typeof(terms->'hourSlicePolicy')='object' AND terms->'hourSlicePolicy' @> '{"version":"base-finalized-hour-slice.1","maxBlocks":4096,"maxLogs":1000,"metadataAgeMs":900000}'
      AND terms->'hourSlicePolicy'->>'qualificationEvidenceHash'~'^[0-9a-f]{64}$'))
   AND terms->>'reviewedAt'~'^[0-9]{1,15}$'
   AND terms->>'maxRequestsPer5m'~'^[1-9][0-9]{0,2}$' AND (terms->>'maxRequestsPer5m')::integer BETWEEN 16 AND 142
   AND terms->>'maxRequestsPerDay'~'^[1-9][0-9]{0,3}$' AND (terms->>'maxRequestsPerDay')::integer BETWEEN 16 AND 3000 AND (terms->>'maxRequestsPerDay')::integer>=(terms->>'maxRequestsPer5m')::integer,false)),
 valid_from timestamptz NOT NULL, valid_until timestamptz NOT NULL CHECK(valid_until>valid_from),
 enabled boolean NOT NULL DEFAULT false, revoked boolean NOT NULL DEFAULT false,
 next_block bigint NOT NULL CHECK(next_block>0 AND next_block<=9007199254740991),
 prior_hash text NOT NULL CHECK(prior_hash~'^0x[0-9a-f]{64}$'),
 prior_at bigint NOT NULL CHECK(prior_at>=0 AND prior_at<=9007199254740991 AND prior_at%1000=0),
 last_finalized jsonb NOT NULL CHECK(coalesce(jsonb_typeof(last_finalized)='object' AND pg_column_size(last_finalized)<=512
   AND last_finalized-ARRAY['number','hash','parentHash','timestamp']='{}'::jsonb
   AND jsonb_typeof(last_finalized->'number')='number' AND (last_finalized->>'number')::bigint BETWEEN 1 AND 9007199254740991
   AND jsonb_typeof(last_finalized->'timestamp')='number' AND (last_finalized->>'timestamp')::bigint BETWEEN 0 AND 9007199254740991 AND (last_finalized->>'timestamp')::bigint%1000=0
   AND last_finalized->>'hash'~'^0x[0-9a-f]{64}$' AND last_finalized->>'parentHash'~'^0x[0-9a-f]{64}$',false)),
 last_metadata_evidence text CHECK(last_metadata_evidence IS NULL OR last_metadata_evidence~'^[0-9a-f]{64}$'),
 open_hour bigint NOT NULL CHECK(open_hour>=0 AND open_hour%3600000=0 AND open_hour<=9007199254740991),
 chunk_blocks int NOT NULL DEFAULT 1024 CHECK(chunk_blocks BETWEEN 16 AND 4096),
 last_header jsonb, next_boundary jsonb, cached_metadata jsonb, phase jsonb,
 CHECK(coalesce(terms->>'wireMode','strict')='base-finalized-hour-slice.1' OR
   (chunk_blocks<=1024 AND last_header IS NULL AND next_boundary IS NULL AND cached_metadata IS NULL AND phase IS NULL)),
 CHECK(coalesce(terms->>'wireMode','strict')<>'base-finalized-hour-slice.1' OR chunk_blocks=4096),
 CHECK(last_header IS NULL OR pg_column_size(last_header)<=512),
 CHECK(next_boundary IS NULL OR pg_column_size(next_boundary)<=512),
 CHECK(cached_metadata IS NULL OR pg_column_size(cached_metadata)<=1024),
 CHECK(phase IS NULL OR pg_column_size(phase)<=64),

 partial jsonb CHECK(partial IS NULL OR jsonb_typeof(partial)='object' AND pg_column_size(partial)<=2048),
 due timestamptz NOT NULL DEFAULT '-infinity',lease uuid,lease_until timestamptz,
 last_success timestamptz, reason text CHECK(reason IS NULL OR reason IN ('minimum_chunk_budget_insufficient','source_capacity_insufficient')), health text NOT NULL DEFAULT 'warming' CHECK(health IN ('warming','ready','degraded')),
 CHECK((lease IS NULL)=(lease_until IS NULL)),
 CHECK(valid_from<=to_timestamp((terms->>'startHour')::bigint/1000.0) AND valid_until>to_timestamp((terms->>'startHour')::bigint/1000.0)),
 CHECK(valid_until<=to_timestamp(((terms->>'reviewedAt')::bigint+2592000000)/1000.0)),
 CHECK(last_success IS NOT NULL OR (prior_at<open_hour AND partial IS NULL
   AND next_block=(terms->>'anchorBlock')::bigint+1 AND prior_hash=terms->>'anchorHash'
   AND prior_at=(terms->>'anchorAt')::bigint AND open_hour=(terms->>'startHour')::bigint
   AND last_finalized=terms->'poolProspective'->'finalized' AND last_metadata_evidence IS NULL)),
 CHECK(last_success IS NULL OR last_metadata_evidence IS NOT NULL)
);
-- A deliberately small one-pool rollout. New approvals must first revoke old grants.
CREATE UNIQUE INDEX onchain_spot_active_source ON onchain_spot_scan ((terms->>'endpoint')) WHERE NOT revoked;
CREATE TABLE onchain_spot_bar (
 scan_id uuid NOT NULL REFERENCES onchain_spot_scan(id),
 opens_at bigint NOT NULL CHECK(opens_at>=0 AND opens_at%3600000=0),
 candle jsonb CHECK(candle IS NULL OR jsonb_typeof(candle)='object' AND pg_column_size(candle)<=2048),
 proof text NOT NULL CHECK(proof~'^[0-9a-f]{64}$'),
 PRIMARY KEY(scan_id,opens_at)
);
-- Shared endpoint quota survives restart, revoked grants and new approvals.
CREATE TABLE onchain_spot_request (
 endpoint text NOT NULL CHECK(endpoint='base-publicnode-keyless.1'),
 requested_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX onchain_spot_requests_at ON onchain_spot_request(endpoint,requested_at);
CREATE FUNCTION onchain_spot_grant_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF OLD.revoked OR (OLD.id,OLD.terms,OLD.valid_from,OLD.valid_until) IS DISTINCT FROM
    (NEW.id,NEW.terms,NEW.valid_from,NEW.valid_until) THEN RAISE insufficient_privilege; END IF;
 IF NEW.revoked OR NEW.enabled IS DISTINCT FROM OLD.enabled THEN
    NEW.lease=NULL; NEW.lease_until=NULL; NEW.health='warming'; NEW.reason=NULL; NEW.due='-infinity';
    IF NEW.revoked THEN NEW.partial=NULL; NEW.cached_metadata=NULL; NEW.next_boundary=NULL; NEW.last_header=NULL; NEW.phase=NULL; DELETE FROM ta.onchain_spot_bar WHERE scan_id=OLD.id; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER onchain_spot_immutable_grant BEFORE UPDATE ON onchain_spot_scan
 FOR EACH ROW EXECUTE FUNCTION onchain_spot_grant_guard();
CREATE FUNCTION onchain_spot_job(op text,p jsonb) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE stamp timestamptz:=clock_timestamp();ms bigint:=floor(extract(epoch FROM stamp)*1000);
 job onchain_spot_scan; n bigint; n5 bigint; finalblock bigint; finalat bigint; metablock bigint; metaat bigint; metaobserved bigint; lastblock bigint; lastat bigint; nextopen bigint;
 b jsonb; v jsonb; slice jsonb; boundary jsonb; firstheader jsonb; lastheader jsonb; meta jsonb; phasebounds jsonb; slice_mode boolean; cursor_hour bigint; scope jsonb; countbars int; bars jsonb; target text; delay_ms bigint;
BEGIN
 IF current_database()<>'ta_paper' THEN RAISE insufficient_privilege; END IF;
 IF op='claim' THEN
   IF NOT pg_try_advisory_xact_lock(42104859) THEN RETURN '{}'::jsonb; END IF;
   -- An expired grant never serves retained bars. Remove expired bounded
   -- research material in normal polling; operator revocation purges immediately.
   DELETE FROM onchain_spot_bar b USING onchain_spot_scan g WHERE b.scan_id=g.id AND g.valid_until<=stamp;
   UPDATE onchain_spot_scan SET partial=NULL,cached_metadata=NULL,next_boundary=NULL,last_header=NULL,phase=NULL WHERE NOT revoked AND valid_until<=stamp AND (partial IS NOT NULL OR cached_metadata IS NOT NULL);
   IF EXISTS(SELECT FROM onchain_spot_scan WHERE lease_until>stamp) THEN RETURN '{}'::jsonb; END IF;
   SELECT * INTO job FROM onchain_spot_scan WHERE enabled AND NOT revoked AND valid_from<=stamp AND valid_until>stamp
     AND (terms->>'reviewedAt')::bigint<=ms
     AND (terms->>'reviewedAt')::bigint>ms-2592000000
     AND due<=stamp AND (lease_until IS NULL OR lease_until<=stamp)
     ORDER BY due,id LIMIT 1 FOR UPDATE SKIP LOCKED;
   IF NOT FOUND THEN RETURN '{}'::jsonb; END IF;
   IF job.terms->>'wireMode'='base-finalized-hour-slice.1' AND
      (job.terms->>'maxRequestsPerDay')::int>=2700 AND (job.terms->>'maxRequestsPer5m')::int=142 THEN
     SELECT count(*),count(*) FILTER(WHERE requested_at>stamp-interval '5 minutes') INTO n,n5
       FROM onchain_spot_request WHERE endpoint=job.terms->>'endpoint' AND requested_at>stamp-interval '24 hours';
     IF n+41>(job.terms->>'maxRequestsPerDay')::int OR n5+41>(job.terms->>'maxRequestsPer5m')::int THEN RETURN '{}'::jsonb; END IF;
   END IF;
   UPDATE onchain_spot_scan SET lease=gen_random_uuid(),lease_until=stamp+interval '90 seconds'
    WHERE id=job.id RETURNING * INTO job;
   RETURN jsonb_build_object('id',job.id,'lease',job.lease,'until',floor(extract(epoch FROM job.valid_until)*1000),
      'leaseUntil',floor(extract(epoch FROM job.lease_until)*1000),'terms',job.terms,'nextBlock',job.next_block,
      'priorHash',job.prior_hash,'priorAt',job.prior_at,'openHour',job.open_hour,'lastFinalized',job.last_finalized,'lastMetadataEvidence',job.last_metadata_evidence,'partial',job.partial,'chunkBlocks',job.chunk_blocks,'lastHeader',job.last_header,'nextBoundary',job.next_boundary,'cachedMetadata',job.cached_metadata,'phase',job.phase);
 END IF;
 IF op='status' THEN
   SELECT * INTO job FROM onchain_spot_scan WHERE enabled AND NOT revoked AND valid_from<=stamp AND valid_until>stamp
    AND (terms->>'reviewedAt')::bigint<=ms AND (terms->>'reviewedAt')::bigint>ms-2592000000;
   IF NOT FOUND THEN RETURN jsonb_build_object('health','unavailable','sourceCount',0,'lastSuccess',NULL,'lastSealedCut',NULL,'reason',NULL);END IF;
   RETURN jsonb_build_object('health',CASE WHEN job.health='ready' AND job.open_hour<ms/3600000*3600000 THEN 'degraded' ELSE job.health END,'sourceCount',1,'reason',job.reason,'lastSuccess',
      CASE WHEN job.last_success IS NULL THEN NULL ELSE floor(extract(epoch FROM job.last_success)*1000) END,
      'lastSealedCut',(SELECT max(opens_at+3600000) FROM onchain_spot_bar WHERE scan_id=job.id));
 END IF;
 IF op NOT IN ('valid','consume','commit','fail','defer','block_capacity','window') OR op IS NULL THEN RAISE invalid_parameter_value;END IF;
 -- Window is private to an actively fenced worker; API projections added separately.
 SELECT * INTO job FROM onchain_spot_scan WHERE id=(p->>'id')::uuid AND lease=(p->>'lease')::uuid
   AND lease_until>stamp AND enabled AND NOT revoked AND valid_from<=stamp AND valid_until>stamp
   AND (terms->>'reviewedAt')::bigint<=ms AND (terms->>'reviewedAt')::bigint>ms-2592000000 FOR UPDATE;
 IF NOT FOUND THEN IF op IN ('valid','consume') THEN RETURN 'false';ELSE RAISE insufficient_privilege;END IF;END IF;
 IF op='valid' THEN RETURN 'true';END IF;
 IF op='consume' THEN
   IF NOT pg_try_advisory_xact_lock(42104860) THEN RETURN 'false';END IF;
   target:=job.terms->>'endpoint';
   DELETE FROM onchain_spot_request WHERE endpoint=target AND requested_at<=stamp-interval '24 hours';
   SELECT count(*),count(*) FILTER(WHERE requested_at>stamp-interval '5 minutes') INTO n,n5
    FROM onchain_spot_request WHERE endpoint=target;
   IF n>=(job.terms->>'maxRequestsPerDay')::int OR n5>=(job.terms->>'maxRequestsPer5m')::int THEN RETURN 'false';END IF;
   INSERT INTO onchain_spot_request(endpoint,requested_at) VALUES(target,stamp);
   RETURN 'true';
 END IF;
 IF op='block_capacity' THEN
    -- 200ms canonical Base blocks: even the cheapest prospective chunk
    -- cannot keep up within the protected current request ceiling.
    IF (job.terms->>'wireMode'='base-finalized-hour-slice.1' AND (job.terms->>'maxRequestsPerDay')::int>=2700 AND (job.terms->>'maxRequestsPer5m')::int=142 AND job.chunk_blocks=4096)
       OR (coalesce(job.terms->>'wireMode','strict')<>'base-finalized-hour-slice.1' AND (job.terms->>'maxRequestsPerDay')::integer>=ceil(432000.0/1024)::integer*13) THEN RAISE invalid_parameter_value;END IF;
    UPDATE onchain_spot_scan SET lease=NULL,lease_until=NULL,health='degraded',reason='source_capacity_insufficient',due='infinity' WHERE id=job.id;
    RETURN 'true';
 END IF;
 IF op='defer' THEN
 UPDATE onchain_spot_scan SET lease=NULL,lease_until=NULL,due=stamp+interval '1 minute' WHERE id=job.id;
 RETURN 'true';
 END IF;
 IF op='fail' THEN
   delay_ms:=coalesce((p->>'delayMs')::bigint,300000);
   IF delay_ms<60000 OR delay_ms>86400000 OR (p->'terminal'='true'::jsonb AND job.chunk_blocks<>16) THEN RAISE invalid_parameter_value;END IF;
   UPDATE onchain_spot_scan SET lease=NULL,lease_until=NULL,health='degraded',chunk_blocks=CASE WHEN p->'shrink'='true'::jsonb AND coalesce(job.terms->>'wireMode','strict')<>'base-finalized-hour-slice.1' THEN greatest(16,chunk_blocks/2) ELSE chunk_blocks END,
     reason=CASE WHEN p->'terminal'='true'::jsonb THEN 'minimum_chunk_budget_insufficient' ELSE NULL END,
     due=CASE WHEN p->'terminal'='true'::jsonb THEN 'infinity'::timestamptz ELSE stamp+delay_ms*interval '1 millisecond' END WHERE id=job.id;
   RETURN 'true';
 END IF;
 IF op='window' THEN
   SELECT coalesce(jsonb_agg(jsonb_build_object('opensAt',opens_at,'candle',candle,'proof',proof) ORDER BY opens_at),'[]') INTO bars
    FROM onchain_spot_bar WHERE scan_id=job.id AND opens_at>=job.open_hour-192*3600000::bigint AND opens_at<job.open_hour;
   RETURN bars;
 END IF;
 -- Only adjacent chunks may advance. Sealed-hour receipts must cover every hour
 -- (including explicit missing bars); partial current hour may not be published.
 IF coalesce((p->>'firstBlock')::bigint,-1)<>job.next_block
    OR p->>'firstParentHash' IS DISTINCT FROM job.prior_hash
    OR jsonb_typeof(p->'firstBlock') IS DISTINCT FROM 'number' OR jsonb_typeof(p->'firstAt') IS DISTINCT FROM 'number'
    OR jsonb_typeof(p->'lastBlock') IS DISTINCT FROM 'number' OR jsonb_typeof(p->'lastAt') IS DISTINCT FROM 'number'
    OR coalesce((p->>'firstAt')::bigint,-1)<job.prior_at OR (p->>'firstAt')::bigint%1000<>0 OR (p->>'lastAt')::bigint%1000<>0
    OR coalesce((p->>'firstAt')::bigint,-1)>coalesce((p->>'lastAt')::bigint,-1)
    OR jsonb_typeof(p->'lastHash') IS DISTINCT FROM 'string' OR p->>'lastHash' !~ '^0x[0-9a-f]{64}$'
    OR p->>'identity' IS DISTINCT FROM job.terms->>'identity'
    OR p->>'termsEvidenceHash' IS DISTINCT FROM job.terms->>'termsEvidenceHash'
    OR p->>'poolEvidenceHash' IS DISTINCT FROM job.terms->>'poolEvidenceHash'
    OR jsonb_typeof(p->'bars') IS DISTINCT FROM 'array'
 THEN RAISE invalid_parameter_value;END IF;
 lastblock:=(p->>'lastBlock')::bigint;lastat:=(p->>'lastAt')::bigint;nextopen:=greatest(job.open_hour,floor(lastat/3600000.0)::bigint*3600000);
 slice_mode:=coalesce(job.terms->>'wireMode','strict')='base-finalized-hour-slice.1';
 slice:=p->'slice';
 IF slice_mode THEN
   firstheader:=slice->'firstHeader';lastheader:=slice->'lastHeader';boundary:=slice->'nextBoundary';meta:=slice->'cachedMetadata';phasebounds:=slice->'phase';
   IF jsonb_typeof(slice) IS DISTINCT FROM 'object' OR slice->>'policyHash' IS DISTINCT FROM job.terms->>'hourSlicePolicyHash'
      OR coalesce(slice->>'receipt','') !~ '^[0-9a-f]{64}$'
      OR jsonb_typeof(firstheader) IS DISTINCT FROM 'object' OR jsonb_typeof(lastheader) IS DISTINCT FROM 'object'
      OR NOT(firstheader ?& ARRAY['number','hash','parentHash','timestamp']) OR NOT(lastheader ?& ARRAY['number','hash','parentHash','timestamp'])
      OR firstheader-ARRAY['number','hash','parentHash','timestamp']<>'{}'::jsonb OR lastheader-ARRAY['number','hash','parentHash','timestamp']<>'{}'::jsonb
      OR jsonb_typeof(firstheader->'hash') IS DISTINCT FROM 'string' OR jsonb_typeof(lastheader->'parentHash') IS DISTINCT FROM 'string'
      OR pg_column_size(firstheader)>512 OR pg_column_size(lastheader)>512
      OR firstheader->>'hash' !~ '^0x[0-9a-f]{64}$' OR lastheader->>'parentHash' !~ '^0x[0-9a-f]{64}$'
      OR firstheader->'number' IS DISTINCT FROM p->'firstBlock' OR firstheader->'timestamp' IS DISTINCT FROM p->'firstAt'
      OR firstheader->>'parentHash' IS DISTINCT FROM p->>'firstParentHash'
      OR lastheader->'number' IS DISTINCT FROM p->'lastBlock' OR lastheader->'timestamp' IS DISTINCT FROM p->'lastAt' OR lastheader->>'hash' IS DISTINCT FROM p->>'lastHash'
      OR (job.next_boundary IS NOT NULL AND job.next_boundary IS DISTINCT FROM firstheader)
      OR floor((p->>'firstAt')::bigint/3600000.0)<>floor(lastat/3600000.0)
      OR jsonb_typeof(phasebounds) IS DISTINCT FROM 'array' OR jsonb_array_length(phasebounds)<>2
      OR jsonb_typeof(phasebounds->0) IS DISTINCT FROM 'number' OR jsonb_typeof(phasebounds->1) IS DISTINCT FROM 'number'
      OR (phasebounds->>0)::int NOT BETWEEN 0 AND 999 OR (phasebounds->>1)::int NOT BETWEEN (phasebounds->>0)::int AND 999
      OR (job.phase IS NOT NULL AND ((phasebounds->>0)::int<(job.phase->>0)::int OR (phasebounds->>1)::int>(job.phase->>1)::int))
      OR jsonb_typeof(meta) IS DISTINCT FROM 'object' OR NOT(meta ?& ARRAY['version','block','observedAt','evidenceHash'])
      OR meta-ARRAY['version','block','observedAt','evidenceHash']<>'{}'::jsonb OR (meta->'block')-ARRAY['number','hash','parentHash','timestamp']<>'{}'::jsonb
      OR pg_column_size(meta)>1024 OR meta->>'version' IS DISTINCT FROM 'pool-prospective.1'
      OR meta->>'evidenceHash' IS DISTINCT FROM p->>'metadataEvidenceHash'
      OR meta->'block'->'number' IS DISTINCT FROM p->'metadataBlock' OR meta->'block'->'timestamp' IS DISTINCT FROM p->'metadataBlockAt'
      OR meta->'block'->>'hash' IS DISTINCT FROM p->>'metadataBlockHash' OR meta->'block'->>'parentHash' IS DISTINCT FROM p->>'metadataParentHash'
      OR meta->'observedAt' IS DISTINCT FROM p->'metadataObservedAt' OR ms-(meta->>'observedAt')::bigint>900000
      OR boundary IS NULL
   THEN RAISE invalid_parameter_value; END IF;
   IF boundary<>'null'::jsonb THEN
     IF jsonb_typeof(boundary) IS DISTINCT FROM 'object' OR NOT(boundary ?& ARRAY['number','hash','parentHash','timestamp'])
        OR boundary-ARRAY['number','hash','parentHash','timestamp']<>'{}'::jsonb OR jsonb_typeof(boundary->'hash') IS DISTINCT FROM 'string' OR boundary->>'hash' !~ '^0x[0-9a-f]{64}$'
        OR jsonb_typeof(boundary->'number') IS DISTINCT FROM 'number' OR (boundary->>'number')::bigint IS DISTINCT FROM lastblock+1
        OR boundary->>'parentHash' IS DISTINCT FROM p->>'lastHash'
        OR jsonb_typeof(boundary->'timestamp') IS DISTINCT FROM 'number' OR (boundary->>'timestamp')::bigint IS DISTINCT FROM floor(lastat/3600000.0)::bigint*3600000+3600000
        OR (boundary->>'number')::bigint>coalesce((p->>'finalizedBlock')::bigint,-1)
     THEN RAISE invalid_parameter_value; END IF;
     nextopen:=greatest(nextopen,(boundary->>'timestamp')::bigint);
   END IF;
   IF EXISTS(SELECT FROM jsonb_array_elements(jsonb_build_array(firstheader,lastheader,meta->'block',job.last_finalized,
         jsonb_build_object('number',p->'finalizedBlock','timestamp',p->'finalizedAt'),boundary)) e
       WHERE e.value<>'null'::jsonb AND
         ((phasebounds->>0)::numeric < (e.value->>'timestamp')::numeric-(job.terms->>'anchorAt')::numeric-((e.value->>'number')::numeric-(job.terms->>'anchorBlock')::numeric)*200
          OR (phasebounds->>1)::numeric > (e.value->>'timestamp')::numeric-(job.terms->>'anchorAt')::numeric-((e.value->>'number')::numeric-(job.terms->>'anchorBlock')::numeric)*200+999))
   THEN RAISE invalid_parameter_value; END IF;
   IF nextopen-job.open_hour>2*3600000::bigint THEN RAISE invalid_parameter_value; END IF;
 ELSE
   IF slice IS NOT NULL THEN RAISE invalid_parameter_value; END IF;
 END IF;
 IF lastblock IS NULL OR lastblock<job.next_block OR lastblock-job.next_block>=job.chunk_blocks
    OR coalesce((p->>'finalizedBlock')::bigint,-1)<lastblock
    OR lastat>ms OR nextopen<job.open_hour OR nextopen-job.open_hour>24*3600000::bigint
    OR jsonb_array_length(p->'bars')<>(nextopen-job.open_hour)/3600000
 THEN RAISE invalid_parameter_value;END IF;
 finalblock:=(p->>'finalizedBlock')::bigint;finalat:=(p->>'finalizedAt')::bigint;
 metablock:=(p->>'metadataBlock')::bigint;metaat:=(p->>'metadataBlockAt')::bigint;metaobserved:=(p->>'metadataObservedAt')::bigint;
 IF finalblock IS NULL OR finalat IS NULL OR metablock IS NULL OR metaat IS NULL OR metaobserved IS NULL
    OR jsonb_typeof(p->'finalizedBlock') IS DISTINCT FROM 'number' OR finalblock>9007199254740991
    OR jsonb_typeof(p->'finalizedAt') IS DISTINCT FROM 'number' OR finalat%1000<>0
    OR jsonb_typeof(p->'metadataBlock') IS DISTINCT FROM 'number' OR metablock>9007199254740991
    OR jsonb_typeof(p->'metadataBlockAt') IS DISTINCT FROM 'number' OR metaat%1000<>0
    OR jsonb_typeof(p->'metadataObservedAt') IS DISTINCT FROM 'number'
    OR finalat<lastat OR finalat>ms OR finalblock<(job.last_finalized->>'number')::bigint OR finalat<(job.last_finalized->>'timestamp')::bigint
    OR jsonb_typeof(p->'finalizedHash') IS DISTINCT FROM 'string' OR coalesce(p->>'finalizedHash','') !~ '^0x[0-9a-f]{64}$'
    OR jsonb_typeof(p->'finalizedParentHash') IS DISTINCT FROM 'string' OR coalesce(p->>'finalizedParentHash','') !~ '^0x[0-9a-f]{64}$'
    OR (finalblock=(job.last_finalized->>'number')::bigint AND
      (p->>'finalizedHash',p->>'finalizedParentHash',finalat) IS DISTINCT FROM
      (job.last_finalized->>'hash',job.last_finalized->>'parentHash',(job.last_finalized->>'timestamp')::bigint))
    OR metablock<finalblock OR metaat<finalat OR metaobserved<metaat OR metaobserved>ms OR metaobserved-metaat>=120000
    OR jsonb_typeof(p->'metadataEvidenceHash') IS DISTINCT FROM 'string' OR coalesce(p->>'metadataEvidenceHash','') !~ '^[0-9a-f]{64}$'
    OR jsonb_typeof(p->'metadataBlockHash') IS DISTINCT FROM 'string' OR coalesce(p->>'metadataBlockHash','') !~ '^0x[0-9a-f]{64}$'
    OR jsonb_typeof(p->'metadataParentHash') IS DISTINCT FROM 'string' OR coalesce(p->>'metadataParentHash','') !~ '^0x[0-9a-f]{64}$'
    OR (metablock=finalblock AND (p->>'metadataBlockHash',p->>'metadataParentHash',metaat) IS DISTINCT FROM
      (p->>'finalizedHash',p->>'finalizedParentHash',finalat))
 THEN RAISE invalid_parameter_value;END IF;
 cursor_hour:=job.open_hour;
 FOR b IN SELECT value FROM jsonb_array_elements(p->'bars') LOOP
   v:=b->'candle';
   IF jsonb_typeof(b) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(b))<>3
      OR (b->>'opensAt')::bigint IS DISTINCT FROM cursor_hour
      OR jsonb_typeof(b->'proof') IS DISTINCT FROM 'string' OR coalesce(b->>'proof','') !~ '^[0-9a-f]{64}$'
      OR v IS NULL THEN RAISE invalid_parameter_value;END IF;
   IF v<>'null'::jsonb AND (
      jsonb_typeof(v) IS DISTINCT FROM 'object' OR pg_column_size(v)>2048
      OR (SELECT count(*) FROM jsonb_object_keys(v))<>20
      OR NOT(v @> '{"chainId":8453,"base":"WETH","quote":"USDC","basis":"finalized_pool_swap_average","executionAuthority":"NONE"}')
      OR v->>'identity' IS DISTINCT FROM job.terms->>'identity'
      OR v->>'termsEvidenceHash' IS DISTINCT FROM job.terms->>'termsEvidenceHash'
      OR v->>'poolEvidenceHash' IS DISTINCT FROM job.terms->>'poolEvidenceHash'
      OR v->>'pool' IS DISTINCT FROM job.terms->>'pool'
      OR jsonb_typeof(v->'opensAt') IS DISTINCT FROM 'number' OR (v->>'opensAt')::bigint IS DISTINCT FROM cursor_hour
      OR jsonb_typeof(v->'closesAt') IS DISTINCT FROM 'number' OR (v->>'closesAt')::bigint IS DISTINCT FROM cursor_hour+3600000
      OR jsonb_typeof(v->'availableAt') IS DISTINCT FROM 'number' OR coalesce((v->>'availableAt')::bigint,-1) NOT BETWEEN cursor_hour+3600000 AND ms
      OR jsonb_typeof(v->'receipt') IS DISTINCT FROM 'string' OR v->>'receipt' IS DISTINCT FROM b->>'proof'
      OR jsonb_typeof(v->'trades') IS DISTINCT FROM 'number' OR coalesce(v->>'trades','') !~ '^[1-9][0-9]{0,7}$' OR (v->>'trades')::bigint>10000000
      OR EXISTS (SELECT FROM jsonb_each(v) e WHERE e.key IN ('open','high','low','close','volume','quoteVolume')
        AND (jsonb_typeof(e.value)<>'string' OR (e.value#>>'{}') !~ '^(0|[1-9][0-9]{0,19})(\.[0-9]{1,18})?$' OR (e.value#>>'{}')::numeric<=0))
      OR NOT(v ?& ARRAY['open','high','low','close','volume','quoteVolume'])
      OR (v->>'low')::numeric>least((v->>'open')::numeric,(v->>'close')::numeric)
      OR (v->>'high')::numeric<greatest((v->>'open')::numeric,(v->>'close')::numeric)
   ) THEN RAISE invalid_parameter_value;END IF;
   INSERT INTO onchain_spot_bar(scan_id,opens_at,candle,proof) VALUES(job.id,cursor_hour,CASE WHEN v='null'::jsonb THEN NULL ELSE v END,b->>'proof');
   cursor_hour:=cursor_hour+3600000;
 END LOOP;
 v:=p->'partial';
 IF v IS NULL OR (lastat<nextopen AND v<>'null'::jsonb) OR (lastat>=nextopen AND v='null'::jsonb)
 THEN RAISE invalid_parameter_value;END IF;
 IF v<>'null'::jsonb AND (
   jsonb_typeof(v) IS DISTINCT FROM 'object' OR pg_column_size(v)>2048
   OR (SELECT count(*) FROM jsonb_object_keys(v))<>10
   OR NOT(v ?& ARRAY['opensAt','receivedAt','receipt','trades','open','high','low','close','baseAtoms','quoteAtoms'])
   OR jsonb_typeof(v->'opensAt') IS DISTINCT FROM 'number' OR (v->>'opensAt')::bigint IS DISTINCT FROM nextopen
   OR jsonb_typeof(v->'receivedAt') IS DISTINCT FROM 'number' OR coalesce((v->>'receivedAt')::bigint,-1) NOT BETWEEN lastat AND ms
   OR jsonb_typeof(v->'receipt') IS DISTINCT FROM 'string' OR coalesce(v->>'receipt','') !~ '^[0-9a-f]{64}$'
   OR jsonb_typeof(v->'trades') IS DISTINCT FROM 'number' OR coalesce(v->>'trades','') !~ '^(0|[1-9][0-9]{0,7})$' OR (v->>'trades')::bigint>10000000
   OR coalesce(v->>'baseAtoms','') !~ '^(0|[1-9][0-9]{0,37})$' OR coalesce(v->>'quoteAtoms','') !~ '^(0|[1-9][0-9]{0,25})$'
   OR jsonb_typeof(v->'baseAtoms') IS DISTINCT FROM 'string' OR jsonb_typeof(v->'quoteAtoms') IS DISTINCT FROM 'string'
   OR ((v->>'trades')::bigint=0 AND (v->>'baseAtoms'<>'0' OR v->>'quoteAtoms'<>'0'
       OR v->'open'<>'null'::jsonb OR v->'high'<>'null'::jsonb OR v->'low'<>'null'::jsonb OR v->'close'<>'null'::jsonb))
   OR ((v->>'trades')::bigint>0 AND (
       (v->>'baseAtoms')::numeric<=0 OR (v->>'quoteAtoms')::numeric<=0
       OR EXISTS(SELECT FROM jsonb_each(v) e WHERE e.key IN ('open','high','low','close')
         AND (jsonb_typeof(e.value)<>'string' OR (e.value#>>'{}') !~ '^(0|[1-9][0-9]{0,19})(\.[0-9]{1,18})?$' OR (e.value#>>'{}')::numeric<=0))
       OR (v->>'low')::numeric>least((v->>'open')::numeric,(v->>'close')::numeric)
       OR (v->>'high')::numeric<greatest((v->>'open')::numeric,(v->>'close')::numeric)))
 ) THEN RAISE invalid_parameter_value;END IF;
 UPDATE onchain_spot_scan SET next_block=lastblock+1,prior_hash=p->>'lastHash',prior_at=lastat,open_hour=nextopen,
   last_finalized=jsonb_build_object('number',finalblock,'hash',p->>'finalizedHash','parentHash',p->>'finalizedParentHash','timestamp',finalat),
   last_metadata_evidence=p->>'metadataEvidenceHash',
   last_header=CASE WHEN slice_mode THEN lastheader ELSE NULL END,
   next_boundary=CASE WHEN slice_mode AND boundary<>'null'::jsonb THEN boundary ELSE NULL END,
   cached_metadata=CASE WHEN slice_mode THEN meta ELSE NULL END,
   phase=CASE WHEN slice_mode THEN phasebounds ELSE NULL END,
   partial=CASE WHEN p->'partial'='null'::jsonb THEN NULL ELSE p->'partial' END,
   last_success=stamp,reason=NULL,health=CASE WHEN nextopen>=ms/3600000*3600000 AND (SELECT count(*) FROM onchain_spot_bar WHERE scan_id=job.id AND opens_at>=nextopen-192*3600000::bigint AND opens_at<nextopen AND candle IS NOT NULL)=192 THEN 'ready' ELSE 'warming' END,
   lease=NULL,lease_until=NULL,due=stamp+interval '1 minute'
 WHERE id=job.id AND lease_until>clock_timestamp() AND valid_until>clock_timestamp();
 IF NOT FOUND THEN RAISE insufficient_privilege;END IF;
 DELETE FROM onchain_spot_bar WHERE scan_id=job.id AND opens_at<nextopen-256*3600000::bigint;
 RETURN 'true';
END $$;
REVOKE ALL ON TABLE onchain_spot_scan,onchain_spot_bar,onchain_spot_request FROM PUBLIC;
REVOKE ALL ON FUNCTION onchain_spot_job(text,jsonb) FROM PUBLIC;
DO $$ DECLARE w text:=current_database()||'_linear_writer';BEGIN
 EXECUTE format('GRANT SELECT,UPDATE(next_block,prior_hash,prior_at,last_finalized,last_metadata_evidence,last_header,next_boundary,cached_metadata,phase,open_hour,chunk_blocks,partial,due,lease,lease_until,last_success,reason,health) ON onchain_spot_scan TO %I',w);
 EXECUTE format('GRANT SELECT,INSERT,DELETE ON onchain_spot_bar,onchain_spot_request TO %I',w);
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',w);
 EXECUTE format('ALTER FUNCTION onchain_spot_job(text,jsonb) OWNER TO %I',w);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',w);
 IF current_database()='ta_paper' THEN GRANT EXECUTE ON FUNCTION onchain_spot_job(text,jsonb) TO ta_paper_linear;END IF;
END $$;
