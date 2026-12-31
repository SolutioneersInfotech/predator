-- Additive read-only spot observations. No quality policy, source or candidate seeded.
SET LOCAL search_path=ta,pg_catalog;
CREATE TABLE onchain_spot_quality (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),scan_id uuid NOT NULL REFERENCES onchain_spot_scan(id),
 policy jsonb NOT NULL CHECK(coalesce(jsonb_typeof(policy)='object' AND pg_column_size(policy)<=2048
   AND policy-ARRAY['qualityEvidenceHash','reviewedAt','minTradesPerHour','minQuoteVolume','maxHourlyRangeRatio']='{}'::jsonb
   AND jsonb_typeof(policy->'qualityEvidenceHash')='string' AND policy->>'qualityEvidenceHash'~'^[0-9a-f]{64}$'
   AND jsonb_typeof(policy->'reviewedAt')='number' AND policy->>'reviewedAt'~'^[0-9]{1,15}$'
   AND jsonb_typeof(policy->'minTradesPerHour')='number' AND policy->>'minTradesPerHour'~'^[1-9][0-9]{0,7}$'
   AND (policy->>'minTradesPerHour')::bigint<=10000000
   AND jsonb_typeof(policy->'minQuoteVolume')='string' AND policy->>'minQuoteVolume'~'^(0|[1-9][0-9]{0,19})(\.[0-9]{1,18})?$'
   AND (policy->>'minQuoteVolume')::numeric>0 AND jsonb_typeof(policy->'maxHourlyRangeRatio')='string'
   AND policy->>'maxHourlyRangeRatio'~'^(0|[1-9][0-9]{0,19})(\.[0-9]{1,18})?$'
   AND (policy->>'maxHourlyRangeRatio')::numeric>0,false)),
 valid_from timestamptz NOT NULL,valid_until timestamptz NOT NULL CHECK(valid_until>valid_from),
 CHECK(valid_until<=to_timestamp(((policy->>'reviewedAt')::bigint+86400000)/1000.0)),
 enabled boolean NOT NULL DEFAULT false,revoked boolean NOT NULL DEFAULT false,
 lease uuid,lease_until timestamptz,pending_cut bigint,pending_proof text,
 evaluated_cut bigint,evaluated_proof text CHECK(evaluated_proof IS NULL OR evaluated_proof~'^[0-9a-f]{64}$'), evaluated_at timestamptz, failed boolean NOT NULL DEFAULT false,
 observation jsonb CHECK(observation IS NULL OR jsonb_typeof(observation)='object' AND pg_column_size(observation)<=4096),
 CHECK((lease IS NULL)=(lease_until IS NULL) AND (lease IS NULL)=(pending_cut IS NULL) AND (lease IS NULL)=(pending_proof IS NULL)),
 CHECK((evaluated_cut IS NULL)=(evaluated_at IS NULL) AND (evaluated_cut IS NULL)=(evaluated_proof IS NULL)),CHECK(observation IS NULL OR (evaluated_cut IS NOT NULL AND NOT failed))
);
CREATE UNIQUE INDEX onchain_spot_one_quality ON onchain_spot_quality(scan_id) WHERE NOT revoked;
CREATE FUNCTION onchain_spot_quality_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF OLD.revoked OR (OLD.id,OLD.scan_id,OLD.policy,OLD.valid_from,OLD.valid_until) IS DISTINCT FROM
    (NEW.id,NEW.scan_id,NEW.policy,NEW.valid_from,NEW.valid_until) THEN RAISE insufficient_privilege;END IF;
 IF NEW.revoked OR NEW.enabled IS DISTINCT FROM OLD.enabled THEN
  NEW.lease=NULL;NEW.lease_until=NULL;NEW.pending_cut=NULL;NEW.pending_proof=NULL;
  NEW.observation=NULL;NEW.evaluated_cut=NULL;NEW.evaluated_proof=NULL;NEW.evaluated_at=NULL;NEW.failed=false;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER onchain_spot_immutable_quality BEFORE UPDATE ON onchain_spot_quality FOR EACH ROW EXECUTE FUNCTION onchain_spot_quality_guard();
CREATE FUNCTION onchain_spot_clear_quality() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
BEGIN
 IF NEW.revoked OR NEW.enabled IS DISTINCT FROM OLD.enabled THEN
  UPDATE onchain_spot_quality SET lease=NULL,lease_until=NULL,pending_cut=NULL,pending_proof=NULL,
   observation=NULL,evaluated_cut=NULL,evaluated_proof=NULL,evaluated_at=NULL,failed=false WHERE scan_id=NEW.id AND NOT revoked;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER onchain_spot_source_projection_revoke AFTER UPDATE OF revoked,enabled ON onchain_spot_scan
 FOR EACH ROW EXECUTE FUNCTION onchain_spot_clear_quality();
CREATE FUNCTION onchain_spot_qualifies(b jsonb,p jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT coalesce(b IS NOT NULL AND (b->>'trades')::bigint>=(p->>'minTradesPerHour')::bigint
  AND (b->>'quoteVolume')::numeric>=(p->>'minQuoteVolume')::numeric
  AND (b->>'high')::numeric-(b->>'low')::numeric<=(b->>'low')::numeric*(p->>'maxHourlyRangeRatio')::numeric,false)
$$;
CREATE FUNCTION onchain_spot_eval_job(op text,p jsonb) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE stamp timestamptz:=clock_timestamp();ms bigint:=floor(extract(epoch FROM stamp)*1000);
 target bigint:=floor(extract(epoch FROM stamp)/3600)::bigint*3600000;
 g onchain_spot_scan;q onchain_spot_quality;lastcut bigint;complete int;missing int;qualified int;win jsonb;window_proof text;
 base jsonb;cov jsonb;inst jsonb;pub jsonb;v jsonb;votes jsonb;bull int;bear int;direction text;reason text;state text;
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
 SELECT * INTO q FROM onchain_spot_quality WHERE scan_id=g.id AND enabled AND NOT revoked AND valid_from<=stamp AND valid_until>stamp
   AND (policy->>'reviewedAt')::bigint<=ms AND (policy->>'reviewedAt')::bigint>ms-86400000 FOR SHARE;
 SELECT max(opens_at+3600000) INTO lastcut FROM onchain_spot_bar WHERE scan_id=g.id;
 SELECT count(*) FILTER(WHERE candle IS NOT NULL),count(*) FILTER(WHERE candle IS NULL),
    CASE WHEN q.id IS NULL THEN NULL ELSE count(*) FILTER(WHERE onchain_spot_qualifies(candle,q.policy)) END
  INTO complete,missing,qualified FROM onchain_spot_bar WHERE scan_id=g.id AND opens_at>=lastcut-192*3600000::bigint AND opens_at<lastcut;
 IF complete=192 AND qualified=192 AND lastcut=target THEN
  SELECT jsonb_agg(candle ORDER BY opens_at),
    encode(sha256(convert_to(jsonb_agg(jsonb_build_array(opens_at,proof,candle) ORDER BY opens_at)::text,'UTF8')),'hex')
    INTO win,window_proof FROM onchain_spot_bar WHERE scan_id=g.id AND opens_at>=target-192*3600000::bigint AND opens_at<target;
 END IF;
 IF op='read' THEN
  cov:=jsonb_build_object('completeHours',complete,'missingHours',missing,'unscannedHours',192-complete-missing,
   'qualifiedHours',qualified,'requiredHours',192,'lastSealedCut',lastcut,'lastIngestionAt',
   CASE WHEN g.last_success IS NULL THEN NULL ELSE floor(extract(epoch FROM g.last_success)*1000) END);
  inst:=jsonb_build_object('chainId',8453,'pool',g.terms->>'pool','identity',g.terms->>'identity','base','WETH','quote','USDC',
    'basis','finalized_pool_swap_average','timeframe','1h','evidence',
    CASE WHEN g.terms->>'wireMode'='base-finalized-hour-slice.1' THEN 'finalized-hour-range-sampled-hashes' ELSE 'finalized-per-swap-block-headers' END);
  pub:=NULL;state:='warming';reason:='waiting_for_complete_hours';
  IF g.health='degraded' THEN state:='degraded';reason:=coalesce(g.reason,'source_degraded');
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
REVOKE ALL ON TABLE onchain_spot_quality FROM PUBLIC;
REVOKE ALL ON FUNCTION onchain_spot_qualifies(jsonb,jsonb),onchain_spot_eval_job(text,jsonb),onchain_spot_clear_quality() FROM PUBLIC;
DO $$ DECLARE w text:=current_database()||'_linear_writer';BEGIN
 EXECUTE format('GRANT SELECT,UPDATE(lease,lease_until,pending_cut,pending_proof,evaluated_cut,evaluated_proof,evaluated_at,failed,observation) ON onchain_spot_quality TO %I',w);
 EXECUTE format('GRANT EXECUTE ON FUNCTION onchain_spot_qualifies(jsonb,jsonb) TO %I',w);
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',w);
 EXECUTE format('ALTER FUNCTION onchain_spot_eval_job(text,jsonb) OWNER TO %I',w);
 EXECUTE format('ALTER FUNCTION onchain_spot_clear_quality() OWNER TO %I',w);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',w);
 IF current_database()='ta_paper' THEN GRANT EXECUTE ON FUNCTION onchain_spot_eval_job(text,jsonb) TO ta_paper_linear;END IF;
END $$;
