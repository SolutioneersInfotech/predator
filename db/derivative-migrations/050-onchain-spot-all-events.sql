-- Explicit independent version-2 all-event research, no grants or data seeded.
-- Existing 048/049 history and .1 receipt/candle/policy semantics are immutable.
SET LOCAL search_path=ta,pg_catalog;

-- Drop exactly the three original wire-mode checks, regardless of generated names.
DO $$ DECLARE c record; n int:=0; BEGIN
 FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='ta.onchain_spot_scan'::regclass
  AND contype='c' AND pg_get_constraintdef(oid) LIKE '%base-finalized-hour-slice.1%'
 LOOP EXECUTE format('ALTER TABLE ta.onchain_spot_scan DROP CONSTRAINT %I',c.conname);n:=n+1;END LOOP;
 IF n<>3 THEN RAISE EXCEPTION 'Unexpected pre-v2 spot wire constraints';END IF;
END $$;
ALTER TABLE onchain_spot_scan ADD CONSTRAINT onchain_spot_scan_terms_v2_check CHECK(coalesce(jsonb_typeof(terms)='object' AND pg_column_size(terms)<=8192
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
     (terms->>'wireMode' IN ('base-finalized-hour-slice.1','base-finalized-hour-slice.2')
      AND terms->>'hourSlicePolicyHash'~'^[0-9a-f]{64}$' AND terms->>'capacityEvidenceHash'~'^[0-9a-f]{64}$'
      AND jsonb_typeof(terms->'hourSlicePolicy')='object'
      AND terms->'hourSlicePolicy' @> '{"maxBlocks":4096,"maxLogs":1000,"metadataAgeMs":900000}'
      AND terms->'hourSlicePolicy'->>'version'=terms->>'wireMode'
      AND terms->'hourSlicePolicy'->>'qualificationEvidenceHash'~'^[0-9a-f]{64}$'
      AND (terms->>'wireMode'='base-finalized-hour-slice.1' OR (
        terms->'hourSlicePolicy' @> '{"nonpriceSemantics":"pool-positive-input-or-zero-deltas.1"}'
        AND (terms->'hourSlicePolicy')-ARRAY['version','qualificationEvidenceHash','maxBlocks','maxLogs','metadataAgeMs','nonpriceSemantics']='{}'::jsonb
        AND jsonb_typeof(terms->'hourSlicePolicy'->'qualificationEvidenceHash')='string'))))
   AND terms->>'reviewedAt'~'^[0-9]{1,15}$'
   AND terms->>'maxRequestsPer5m'~'^[1-9][0-9]{0,2}$' AND (terms->>'maxRequestsPer5m')::integer BETWEEN 16 AND 142
   AND terms->>'maxRequestsPerDay'~'^[1-9][0-9]{0,3}$' AND (terms->>'maxRequestsPerDay')::integer BETWEEN 16 AND 3000 AND (terms->>'maxRequestsPerDay')::integer>=(terms->>'maxRequestsPer5m')::integer,false));
ALTER TABLE onchain_spot_scan ADD CONSTRAINT onchain_spot_scan_mode_state_v2_check
 CHECK(coalesce(terms->>'wireMode','strict') IN ('base-finalized-hour-slice.1','base-finalized-hour-slice.2') OR
   (chunk_blocks<=1024 AND last_header IS NULL AND next_boundary IS NULL AND cached_metadata IS NULL AND phase IS NULL));
ALTER TABLE onchain_spot_scan ADD CONSTRAINT onchain_spot_scan_mode_range_v2_check
 CHECK(coalesce(terms->>'wireMode','strict') NOT IN ('base-finalized-hour-slice.1','base-finalized-hour-slice.2') OR chunk_blocks=4096);

ALTER TABLE onchain_spot_quality DROP CONSTRAINT onchain_spot_quality_policy_check;
ALTER TABLE onchain_spot_quality ADD CONSTRAINT onchain_spot_quality_policy_v2_check CHECK(coalesce(jsonb_typeof(policy)='object' AND pg_column_size(policy)<=2048
   AND policy-ARRAY['qualityEvidenceHash','reviewedAt','minTradesPerHour','minQuoteVolume','maxHourlyRangeRatio','maxNonpriceBps']='{}'::jsonb
   AND (NOT(policy ? 'maxNonpriceBps') OR (jsonb_typeof(policy->'maxNonpriceBps')='number' AND policy->>'maxNonpriceBps'~'^(0|[1-9][0-9]{0,4})$' AND (policy->>'maxNonpriceBps')::int BETWEEN 0 AND 10000))
   AND jsonb_typeof(policy->'qualityEvidenceHash')='string' AND policy->>'qualityEvidenceHash'~'^[0-9a-f]{64}$'
   AND jsonb_typeof(policy->'reviewedAt')='number' AND policy->>'reviewedAt'~'^[0-9]{1,15}$'
   AND jsonb_typeof(policy->'minTradesPerHour')='number' AND policy->>'minTradesPerHour'~'^[1-9][0-9]{0,7}$'
   AND (policy->>'minTradesPerHour')::bigint<=10000000
   AND jsonb_typeof(policy->'minQuoteVolume')='string' AND policy->>'minQuoteVolume'~'^(0|[1-9][0-9]{0,19})(\.[0-9]{1,18})?$'
   AND (policy->>'minQuoteVolume')::numeric>0 AND jsonb_typeof(policy->'maxHourlyRangeRatio')='string'
   AND policy->>'maxHourlyRangeRatio'~'^(0|[1-9][0-9]{0,19})(\.[0-9]{1,18})?$'
   AND (policy->>'maxHourlyRangeRatio')::numeric>0,false));

-- Bounded canonical integer counts; no daily raw swap log archive.
CREATE FUNCTION onchain_spot_event_counts_valid(total jsonb,priced jsonb,zero_output jsonb,zero_deltas jsonb)
 RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN jsonb_typeof(total)='number' AND jsonb_typeof(priced)='number'
     AND jsonb_typeof(zero_output)='number' AND jsonb_typeof(zero_deltas)='number'
     AND (total#>>'{}')~'^(0|[1-9][0-9]{0,7})$' AND (priced#>>'{}')~'^(0|[1-9][0-9]{0,7})$'
     AND (zero_output#>>'{}')~'^(0|[1-9][0-9]{0,7})$' AND (zero_deltas#>>'{}')~'^(0|[1-9][0-9]{0,7})$'
   THEN (total#>>'{}')::bigint<=10000000 AND
    (total#>>'{}')::bigint=(priced#>>'{}')::bigint+(zero_output#>>'{}')::bigint+(zero_deltas#>>'{}')::bigint
   ELSE false END
$$;
CREATE FUNCTION onchain_spot_event_audit_valid(a jsonb,c jsonb,receipt text)
 RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,ta AS $$
 SELECT coalesce(jsonb_typeof(a)='object' AND pg_column_size(a)<=512
   AND a ?& ARRAY['version','eventCount','pricedCount','positiveInputZeroOutputCount','zeroDeltasCount','receipt']
   AND a-ARRAY['version','eventCount','pricedCount','positiveInputZeroOutputCount','zeroDeltasCount','receipt']='{}'::jsonb
   AND a->>'version'='spot-hour-event-audit.1' AND jsonb_typeof(a->'receipt')='string'
   AND a->>'receipt'~'^[0-9a-f]{64}$' AND a->>'receipt'=receipt
   AND onchain_spot_event_counts_valid(a->'eventCount',a->'pricedCount',a->'positiveInputZeroOutputCount',a->'zeroDeltasCount')
   AND (CASE WHEN coalesce(c,'null'::jsonb)='null'::jsonb THEN a->'pricedCount'='0'::jsonb
        ELSE jsonb_typeof(c)='object' AND jsonb_typeof(c->'trades')='number' AND c->'trades'=a->'pricedCount' AND a->'pricedCount'<>'0'::jsonb END),false)
$$;
CREATE FUNCTION onchain_spot_v2_qualifies_event_audit(a jsonb,c jsonb,receipt text,p jsonb)
 RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,ta AS $$
 SELECT CASE WHEN onchain_spot_event_audit_valid(a,c,receipt)
   AND c IS NOT NULL AND c<>'null'::jsonb AND jsonb_typeof(p->'maxNonpriceBps')='number'
   AND p->>'maxNonpriceBps'~'^(0|[1-9][0-9]{0,4})$'
   THEN (p->>'maxNonpriceBps')::bigint BETWEEN 0 AND 10000
    AND ((a->>'positiveInputZeroOutputCount')::bigint+(a->>'zeroDeltasCount')::bigint)*10000
      <= (a->>'eventCount')::bigint*(p->>'maxNonpriceBps')::bigint
   ELSE false END
$$;
ALTER TABLE onchain_spot_bar ADD COLUMN event_audit jsonb,
 ADD CONSTRAINT onchain_spot_bar_event_audit_check CHECK(event_audit IS NULL OR onchain_spot_event_audit_valid(event_audit,candle,proof));

CREATE OR REPLACE FUNCTION onchain_spot_job(op text,p jsonb) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE stamp timestamptz:=clock_timestamp();ms bigint:=floor(extract(epoch FROM stamp)*1000);
 job onchain_spot_scan; n bigint; n5 bigint; finalblock bigint; finalat bigint; metablock bigint; metaat bigint; metaobserved bigint; lastblock bigint; lastat bigint; nextopen bigint;
 b jsonb; v jsonb; slice jsonb; boundary jsonb; firstheader jsonb; lastheader jsonb; meta jsonb; phasebounds jsonb; slice_mode boolean; v2_mode boolean; audit jsonb; event_delta bigint:=0; cursor_hour bigint; scope jsonb; countbars int; bars jsonb; target text; delay_ms bigint;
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
   IF job.terms->>'wireMode' IN ('base-finalized-hour-slice.1','base-finalized-hour-slice.2') AND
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
    IF (job.terms->>'wireMode' IN ('base-finalized-hour-slice.1','base-finalized-hour-slice.2') AND (job.terms->>'maxRequestsPerDay')::int>=2700 AND (job.terms->>'maxRequestsPer5m')::int=142 AND job.chunk_blocks=4096)
       OR (coalesce(job.terms->>'wireMode','strict') NOT IN ('base-finalized-hour-slice.1','base-finalized-hour-slice.2') AND (job.terms->>'maxRequestsPerDay')::integer>=ceil(432000.0/1024)::integer*13) THEN RAISE invalid_parameter_value;END IF;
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
   UPDATE onchain_spot_scan SET lease=NULL,lease_until=NULL,health='degraded',chunk_blocks=CASE WHEN p->'shrink'='true'::jsonb AND coalesce(job.terms->>'wireMode','strict') NOT IN ('base-finalized-hour-slice.1','base-finalized-hour-slice.2') THEN greatest(16,chunk_blocks/2) ELSE chunk_blocks END,
     reason=CASE WHEN p->'terminal'='true'::jsonb THEN 'minimum_chunk_budget_insufficient' ELSE NULL END,
     due=CASE WHEN p->'terminal'='true'::jsonb THEN 'infinity'::timestamptz ELSE stamp+delay_ms*interval '1 millisecond' END WHERE id=job.id;
   RETURN 'true';
 END IF;
 IF op='window' THEN
   SELECT coalesce(jsonb_agg(jsonb_build_object('opensAt',opens_at,'candle',candle,'proof',proof)
     ||CASE WHEN job.terms->>'wireMode'='base-finalized-hour-slice.2' THEN jsonb_build_object('eventAudit',event_audit) ELSE '{}'::jsonb END ORDER BY opens_at),'[]') INTO bars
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
 slice_mode:=coalesce(job.terms->>'wireMode','strict') IN ('base-finalized-hour-slice.1','base-finalized-hour-slice.2');
 v2_mode:=coalesce(job.terms->>'wireMode','strict')='base-finalized-hour-slice.2';
 slice:=p->'slice';
 IF slice_mode THEN
   firstheader:=slice->'firstHeader';lastheader:=slice->'lastHeader';boundary:=slice->'nextBoundary';meta:=slice->'cachedMetadata';phasebounds:=slice->'phase';
   IF jsonb_typeof(slice) IS DISTINCT FROM 'object' OR slice->>'policyHash' IS DISTINCT FROM job.terms->>'hourSlicePolicyHash'
      OR (v2_mode AND (slice->>'version' IS DISTINCT FROM 'base-finalized-hour-slice.2'
       OR jsonb_typeof(slice->'version') IS DISTINCT FROM 'string'))
      OR (NOT v2_mode AND slice ? 'version')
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
   IF jsonb_typeof(b) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(b))<>(CASE WHEN v2_mode THEN 4 ELSE 3 END)
      OR NOT(b ?& ARRAY['opensAt','proof','candle']) OR (NOT v2_mode AND b ? 'eventAudit')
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
   audit:=b->'eventAudit';
   IF v2_mode THEN
    IF NOT onchain_spot_event_audit_valid(audit,v,b->>'proof') THEN RAISE invalid_parameter_value;END IF;
    event_delta:=event_delta+(audit->>'eventCount')::bigint;
   END IF;
   -- A previously accumulated qualified .2 hour cannot lose event dispositions.
   IF v2_mode AND job.partial IS NOT NULL AND cursor_hour=job.open_hour AND
      ((audit->>'eventCount')::bigint<(job.partial->>'eventCount')::bigint
       OR (audit->>'pricedCount')::bigint<(job.partial->>'trades')::bigint
       OR (audit->>'positiveInputZeroOutputCount')::bigint<(job.partial->>'positiveInputZeroOutputCount')::bigint
       OR (audit->>'zeroDeltasCount')::bigint<(job.partial->>'zeroDeltasCount')::bigint)
   THEN RAISE invalid_parameter_value; END IF;
   INSERT INTO onchain_spot_bar(scan_id,opens_at,candle,proof,event_audit) VALUES(job.id,cursor_hour,CASE WHEN v='null'::jsonb THEN NULL ELSE v END,b->>'proof',CASE WHEN v2_mode THEN audit ELSE NULL END);
   cursor_hour:=cursor_hour+3600000;
 END LOOP;
 v:=p->'partial';
 IF v IS NULL OR (lastat<nextopen AND v<>'null'::jsonb) OR (lastat>=nextopen AND v='null'::jsonb)
 THEN RAISE invalid_parameter_value;END IF;
 IF v<>'null'::jsonb AND (
   jsonb_typeof(v) IS DISTINCT FROM 'object' OR pg_column_size(v)>2048
   OR (SELECT count(*) FROM jsonb_object_keys(v))<>(CASE WHEN v2_mode THEN 13 ELSE 10 END)
   OR NOT(v ?& ARRAY['opensAt','receivedAt','receipt','trades','open','high','low','close','baseAtoms','quoteAtoms'])
   OR (v2_mode AND (
        NOT(v ?& ARRAY['eventCount','positiveInputZeroOutputCount','zeroDeltasCount'])
        OR NOT onchain_spot_event_counts_valid(v->'eventCount',v->'trades',v->'positiveInputZeroOutputCount',v->'zeroDeltasCount')
        OR (job.partial IS NOT NULL AND nextopen=job.open_hour AND
           ((v->>'eventCount')::bigint<(job.partial->>'eventCount')::bigint
            OR (v->>'trades')::bigint<(job.partial->>'trades')::bigint
            OR (v->>'positiveInputZeroOutputCount')::bigint<(job.partial->>'positiveInputZeroOutputCount')::bigint
            OR (v->>'zeroDeltasCount')::bigint<(job.partial->>'zeroDeltasCount')::bigint))))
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
 -- A .2 claim cannot add more events than the strict successful log bound.
 -- Ignore any pre-warmup logs in the count rather than asserting unseen facts.
 IF v2_mode THEN
   event_delta:=event_delta+coalesce((v->>'eventCount')::bigint,0)-coalesce((job.partial->>'eventCount')::bigint,0);
   IF event_delta<0 OR event_delta>=(job.terms->'hourSlicePolicy'->>'maxLogs')::bigint THEN RAISE invalid_parameter_value;END IF;
 END IF;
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

CREATE OR REPLACE FUNCTION onchain_spot_eval_job(op text,p jsonb) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE stamp timestamptz:=clock_timestamp();ms bigint:=floor(extract(epoch FROM stamp)*1000);
 target bigint:=floor(extract(epoch FROM stamp)/3600)::bigint*3600000;
 g onchain_spot_scan;q onchain_spot_quality;lastcut bigint;complete int;missing int;invalid_audit int;qualified int;win jsonb;window_proof text;
 base jsonb;cov jsonb;inst jsonb;pub jsonb;v jsonb;votes jsonb;bull int;bear int;direction text;reason text;state text;v2_mode boolean;
BEGIN
 IF current_database()<>'ta_paper' THEN RAISE insufficient_privilege;END IF;
 IF op NOT IN ('read','claim','valid','commit','fail') OR op IS NULL THEN RAISE invalid_parameter_value;END IF;
 IF op='claim' THEN
  IF NOT pg_try_advisory_xact_lock(42104951) THEN RETURN '{}'::jsonb;END IF;
 END IF;
 SELECT * INTO g FROM onchain_spot_scan WHERE enabled AND NOT revoked AND valid_from<=stamp AND valid_until>stamp
   AND (terms->>'reviewedAt')::bigint<=ms AND (terms->>'reviewedAt')::bigint>ms-2592000000 FOR SHARE;
 base:='{"source":"tradeastra-spot","status":"unconfigured","reason":"source_unconfigured","sourceCount":0,"instrument":null,
   "observation":null,"historyAvailable":false,"validUntil":null,"sourceValidUntil":null,"qualityValidUntil":null,"coverage":{"completeHours":0,"missingHours":0,"unscannedHours":192,"qualifiedHours":null,
   "requiredHours":192,"lastSealedCut":null,"lastIngestionAt":null}}'::jsonb;
 IF NOT FOUND THEN
  IF op='claim' THEN
   UPDATE onchain_spot_quality x SET observation=NULL,lease=NULL,lease_until=NULL,pending_cut=NULL,pending_proof=NULL
    WHERE NOT revoked AND observation IS NOT NULL AND EXISTS(SELECT FROM onchain_spot_scan s WHERE s.id=x.scan_id AND s.valid_until<=stamp);
  END IF;
  IF op='read' THEN RETURN base;ELSIF op='claim' THEN RETURN '{}'::jsonb;ELSIF op='valid' THEN RETURN 'false';ELSE RAISE insufficient_privilege;END IF;
 END IF;
 IF op='claim' THEN
  UPDATE onchain_spot_quality SET observation=NULL,lease=NULL,lease_until=NULL,pending_cut=NULL,pending_proof=NULL
   WHERE scan_id=g.id AND NOT revoked AND observation IS NOT NULL AND valid_until<=stamp;
 END IF;
 v2_mode:=coalesce(g.terms->>'wireMode','strict')='base-finalized-hour-slice.2';
 SELECT * INTO q FROM onchain_spot_quality WHERE scan_id=g.id AND enabled AND NOT revoked AND valid_from<=stamp AND valid_until>stamp
   AND (policy->>'reviewedAt')::bigint<=ms AND (policy->>'reviewedAt')::bigint>ms-86400000 AND (policy ? 'maxNonpriceBps')=v2_mode FOR SHARE;
 SELECT max(opens_at+3600000) INTO lastcut FROM onchain_spot_bar WHERE scan_id=g.id;
 SELECT count(*) FILTER(WHERE candle IS NOT NULL AND (NOT v2_mode OR onchain_spot_event_audit_valid(event_audit,candle,proof))),count(*) FILTER(WHERE candle IS NULL AND (NOT v2_mode OR onchain_spot_event_audit_valid(event_audit,candle,proof))),
    count(*) FILTER(WHERE v2_mode AND NOT onchain_spot_event_audit_valid(event_audit,candle,proof)),
    CASE WHEN q.id IS NULL THEN NULL ELSE count(*) FILTER(WHERE onchain_spot_qualifies(candle,q.policy) AND (NOT v2_mode OR onchain_spot_v2_qualifies_event_audit(event_audit,candle,proof,q.policy))) END
  INTO complete,missing,invalid_audit,qualified FROM onchain_spot_bar WHERE scan_id=g.id AND opens_at>=lastcut-192*3600000::bigint AND opens_at<lastcut;
 IF complete=192 AND qualified=192 AND lastcut=target THEN
  SELECT jsonb_agg(candle ORDER BY opens_at),
    encode(sha256(convert_to(jsonb_agg(CASE WHEN v2_mode THEN jsonb_build_array(opens_at,proof,candle,event_audit) ELSE jsonb_build_array(opens_at,proof,candle) END ORDER BY opens_at)::text,'UTF8')),'hex')
    INTO win,window_proof FROM onchain_spot_bar WHERE scan_id=g.id AND opens_at>=target-192*3600000::bigint AND opens_at<target;
 END IF;
 IF op='read' THEN
  cov:=jsonb_build_object('completeHours',complete,'missingHours',missing,'unscannedHours',192-complete-missing,
   'qualifiedHours',qualified,'requiredHours',192,'lastSealedCut',lastcut,'lastIngestionAt',
   CASE WHEN g.last_success IS NULL THEN NULL ELSE floor(extract(epoch FROM g.last_success)*1000) END);
  inst:=jsonb_build_object('chainId',8453,'pool',g.terms->>'pool','identity',g.terms->>'identity','base','WETH','quote','USDC',
    'basis','finalized_pool_swap_average','timeframe','1h','evidence',
    CASE WHEN v2_mode THEN 'finalized-hour-range-all-events' WHEN g.terms->>'wireMode'='base-finalized-hour-slice.1' THEN 'finalized-hour-range-sampled-hashes' ELSE 'finalized-per-swap-block-headers' END);
  pub:=NULL;state:='warming';reason:='waiting_for_complete_hours';
  IF g.health='degraded' OR invalid_audit>0 THEN state:='degraded';reason:=coalesce(g.reason,'source_degraded');
  ELSIF complete=192 AND lastcut<target THEN state:='stale';reason:='finalized_data_stale';
  ELSIF complete=192 AND lastcut=target AND g.health='ready' THEN
   IF q.id IS NULL THEN reason:='quality_policy_required';
   ELSIF qualified<>192 THEN state:='degraded';reason:='insufficient_quality';
   ELSIF q.evaluated_cut IS DISTINCT FROM target OR q.evaluated_proof IS DISTINCT FROM window_proof THEN reason:='awaiting_evaluation';
   ELSIF q.failed THEN state:='degraded';reason:='evaluation_failed';
   ELSIF q.observation IS NOT NULL THEN
    pub:=q.observation-'identity'-'termsEvidenceHash'-'poolEvidenceHash'-'qualityEvidenceHash'-'receipt';
    state:=CASE WHEN pub->>'direction'='neutral' THEN 'healthy-empty' ELSE 'ready' END;reason:=NULL;
   END IF;
  END IF;
  RETURN base||jsonb_build_object('status',state,'reason',reason,'sourceCount',1,'instrument',inst,'coverage',cov,'observation',pub,
   'sourceValidUntil',floor(extract(epoch FROM g.valid_until)*1000),
   'qualityValidUntil',CASE WHEN q.id IS NULL THEN NULL ELSE floor(extract(epoch FROM least(g.valid_until,q.valid_until))*1000) END,
   'validUntil',CASE WHEN pub IS NULL THEN NULL ELSE least(target+3600000,floor(extract(epoch FROM least(g.valid_until,q.valid_until))*1000)::bigint) END);
 END IF;
 IF q.id IS NULL OR complete<>192 OR qualified<>192 OR lastcut IS DISTINCT FROM target OR g.health<>'ready' THEN
  IF op='claim' THEN RETURN '{}'::jsonb;ELSIF op='valid' THEN RETURN 'false';ELSE RAISE insufficient_privilege;END IF;
 END IF;
 -- An atomic statement verifies exact current retained receipts, never a reconstructed forecast.
 IF op='claim' THEN
  IF (q.evaluated_cut=target AND q.evaluated_proof=window_proof) OR q.lease_until>stamp THEN RETURN '{}'::jsonb;END IF;
  UPDATE onchain_spot_quality SET lease=gen_random_uuid(),lease_until=stamp+interval '45 seconds',pending_cut=target,pending_proof=window_proof
    WHERE id=q.id AND enabled AND NOT revoked AND valid_until>stamp AND (lease_until IS NULL OR lease_until<=stamp)
    RETURNING * INTO q;
  IF NOT FOUND THEN RETURN '{}'::jsonb;END IF;
  RETURN jsonb_build_object('id',q.id,'lease',q.lease,'cut',target,'bars',win,
   'policy',q.policy||jsonb_build_object('identity',g.terms->>'identity','termsEvidenceHash',g.terms->>'termsEvidenceHash',
    'poolEvidenceHash',g.terms->>'poolEvidenceHash','validUntil',floor(extract(epoch FROM least(g.valid_until,q.valid_until))*1000)));
 END IF;
 SELECT * INTO q FROM onchain_spot_quality WHERE id=q.id AND id=(p->>'id')::uuid AND lease=(p->>'lease')::uuid
   AND lease_until>stamp AND enabled AND NOT revoked AND valid_until>stamp AND pending_cut=target AND pending_proof=window_proof FOR UPDATE;
 IF NOT FOUND THEN IF op='valid' THEN RETURN 'false';ELSE RAISE insufficient_privilege;END IF;END IF;
 IF op='valid' THEN RETURN 'true';END IF;
 IF op='fail' THEN
  UPDATE onchain_spot_quality SET observation=NULL,lease=NULL,lease_until=NULL,pending_cut=NULL,pending_proof=NULL,
   evaluated_at=stamp,evaluated_cut=target,evaluated_proof=window_proof,failed=true WHERE id=q.id;
  RETURN 'true';
 END IF;
 v:=p->'observation';votes:=v->'votes';direction:=v->>'direction';
 IF jsonb_typeof(v) IS DISTINCT FROM 'object' OR pg_column_size(v)>4096
    OR (SELECT count(*) FROM jsonb_object_keys(v))<>22
    OR NOT(v @> '{"model":"tradeastra-spot-consensus.1","market":"on-chain-spot","base":"WETH","quote":"USDC",
      "confidencePct":null,"confidenceReason":"prospective_calibration_required","takeProfit":null,"stopLoss":null,
      "levelsReason":"reviewed_spot_cost_and_liquidity_model_required","leverageSuggestion":null,"executionAuthority":"NONE","hypothetical":true}')
    OR v->>'identity' IS DISTINCT FROM g.terms->>'identity'
    OR v->>'termsEvidenceHash' IS DISTINCT FROM g.terms->>'termsEvidenceHash'
    OR v->>'poolEvidenceHash' IS DISTINCT FROM g.terms->>'poolEvidenceHash'
    OR v->>'qualityEvidenceHash' IS DISTINCT FROM q.policy->>'qualityEvidenceHash'
    OR jsonb_typeof(v->'cut') IS DISTINCT FROM 'number' OR (v->>'cut')::bigint IS DISTINCT FROM target
    OR jsonb_typeof(v->'asOf') IS DISTINCT FROM 'number' OR coalesce((v->>'asOf')::bigint,-1) NOT BETWEEN target AND ms
    OR jsonb_typeof(v->'referencePrice') IS DISTINCT FROM 'string' OR v->>'referencePrice' IS DISTINCT FROM win->191->>'close'
    OR jsonb_typeof(v->'receipt') IS DISTINCT FROM 'string' OR coalesce(v->>'receipt','') !~ '^[0-9a-f]{64}$'
    OR coalesce(direction,'') NOT IN ('bullish','bearish','neutral')
    OR jsonb_typeof(votes) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(votes))<>3
    OR NOT(votes ?& ARRAY['trend','momentum','channel'])
    OR EXISTS(SELECT FROM jsonb_each(votes) e WHERE jsonb_typeof(e.value)<>'number' OR e.value#>>'{}' NOT IN ('-1','0','1'))
 THEN RAISE invalid_parameter_value;END IF;
 SELECT count(*) FILTER(WHERE value='1'),count(*) FILTER(WHERE value='-1') INTO bull,bear FROM jsonb_each_text(votes);
 IF direction IS DISTINCT FROM (CASE WHEN bull>=2 AND bear=0 THEN 'bullish' WHEN bear>=2 AND bull=0 THEN 'bearish' ELSE 'neutral' END)
 THEN RAISE invalid_parameter_value;END IF;
 -- Source revocation/update and a newer finalized cut must fence this publication too.
 PERFORM FROM onchain_spot_scan WHERE id=g.id AND enabled AND NOT revoked AND valid_until>clock_timestamp()
  AND open_hour=target AND health='ready' FOR SHARE;
 IF NOT FOUND THEN RAISE insufficient_privilege;END IF;
 UPDATE onchain_spot_quality SET observation=v,lease=NULL,lease_until=NULL,pending_cut=NULL,pending_proof=NULL,
   evaluated_at=stamp,evaluated_cut=target,evaluated_proof=window_proof,failed=false
  WHERE id=q.id AND lease_until>clock_timestamp() AND valid_until>clock_timestamp();
 IF NOT FOUND THEN RAISE insufficient_privilege;END IF;RETURN 'true';
END $$;

-- Replacing the two definer bodies retains their original owners and ACLs.
REVOKE ALL ON FUNCTION onchain_spot_event_counts_valid(jsonb,jsonb,jsonb,jsonb),onchain_spot_event_audit_valid(jsonb,jsonb,text),onchain_spot_v2_qualifies_event_audit(jsonb,jsonb,text,jsonb) FROM PUBLIC;
DO $$ DECLARE w text:=current_database()||'_linear_writer';BEGIN
 EXECUTE format('GRANT EXECUTE ON FUNCTION onchain_spot_event_counts_valid(jsonb,jsonb,jsonb,jsonb),onchain_spot_event_audit_valid(jsonb,jsonb,text),onchain_spot_v2_qualifies_event_audit(jsonb,jsonb,text,jsonb) TO %I',w);
END $$;
