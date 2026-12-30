-- Bounded aggregate directional outcome history. No raw price/receipt access,
-- provider request, new grant, or historical forecast reconstruction.
SET LOCAL search_path=ta,pg_catalog;
CREATE INDEX intelligence_outcome_history ON intelligence_outcome(scan_id,exit_cut);
CREATE FUNCTION intelligence_history(p jsonb) RETURNS jsonb
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE stamp timestamptz:=statement_timestamp(); ms bigint:=floor(extract(epoch FROM stamp)*1000);
 pin bigint; day constant bigint:=86400000; anchor bigint; from_ms bigint; to_ms bigint;
 days int; page_no int; n int; scoped_ids uuid[]; scope_token text; f jsonb;
 job intelligence_scan; receipt_count int; bins jsonb; selected_bins jsonb; series jsonb:='[]'; base jsonb;
 part int; part_from bigint; part_to bigint; fingerprint jsonb:='[]';
BEGIN
 IF current_database()<>'ta_paper' THEN RAISE insufficient_privilege; END IF;
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(p))<>5
   OR NOT p ?& ARRAY['period','page','asOf','scopeToken','filter']
   OR jsonb_typeof(p->'period') IS DISTINCT FROM 'string' OR p->>'period' NOT IN ('7d','30d','90d')
   OR jsonb_typeof(p->'page') IS DISTINCT FROM 'number' OR coalesce(p->>'page','') !~ '^[0-2]$'
 THEN RAISE invalid_parameter_value; END IF;
 days:=CASE p->>'period' WHEN '7d' THEN 7 WHEN '30d' THEN 30 ELSE 90 END;
 page_no:=(p->>'page')::int;
 IF page_no*30>=days THEN RAISE invalid_parameter_value; END IF;
 IF page_no=0 THEN
  IF p->'asOf' IS DISTINCT FROM 'null'::jsonb OR p->'scopeToken' IS DISTINCT FROM 'null'::jsonb THEN RAISE invalid_parameter_value; END IF;
  pin:=ms;
 ELSE
  IF jsonb_typeof(p->'asOf') IS DISTINCT FROM 'number' OR coalesce(p->>'asOf','') !~ '^[0-9]{1,15}$'
    OR jsonb_typeof(p->'scopeToken') IS DISTINCT FROM 'string' OR coalesce(p->>'scopeToken','') !~ '^[a-f0-9]{64}$'
  THEN RAISE invalid_parameter_value; END IF;
  pin:=(p->>'asOf')::bigint;
  IF pin<ms-300000 OR pin>ms THEN RAISE invalid_parameter_value; END IF;
 END IF;
 f:=p->'filter';
 IF f IS DISTINCT FROM 'null'::jsonb THEN
  IF jsonb_typeof(f) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(f))<>5
   OR NOT f ?& ARRAY['provider','environment','instrumentKey','productRevision','timeframe']
   OR EXISTS(SELECT FROM jsonb_each(f) e WHERE jsonb_typeof(e.value)<>'string')
   OR coalesce(f->>'provider','') !~ '^[a-z0-9-]{1,40}$'
   OR coalesce(f->>'environment','') !~ '^[a-z0-9-]{1,40}$'
   OR coalesce(f->>'instrumentKey','') !~ '^[a-f0-9]{64}$'
   OR coalesce(f->>'productRevision','') !~ '^[a-f0-9]{64}$'
   OR f->>'timeframe' NOT IN ('5m','15m','30m','1h','1d')
  THEN RAISE invalid_parameter_value; END IF;
 END IF;
 anchor:=pin/day*day;
 from_ms:=anchor-(least(days,(page_no+1)*30)-1)*day;
 to_ms:=CASE WHEN page_no=0 THEN pin+1 ELSE anchor-(page_no*30-1)*day END;
 base:=jsonb_build_object('source','tradeastra','period',p->>'period','page',page_no,
  'asOf',pin,'windowStart',from_ms,'windowEnd',to_ms,'nextPage',NULL,'scopeToken',NULL,'sourceCount',0,'series','[]'::jsonb);
 -- Count globally before applying an optional exact series selector. An
 -- over-capacity configuration cannot be made valid by filtering around it.
 SELECT count(*) INTO n FROM intelligence_scan WHERE enabled AND NOT revoked AND valid_from<=stamp AND valid_until>stamp;
 IF n>4 THEN RETURN base||jsonb_build_object('status','unavailable','reason','capacity_configuration_invalid'); END IF;
 SELECT array_agg(id ORDER BY id) INTO scoped_ids FROM intelligence_scan
  WHERE enabled AND NOT revoked AND valid_from<=stamp AND valid_until>stamp
   AND terms @> '{"strategyUse":true,"derivedDisplay":true,"permanentRetention":true,"allAuthenticated":true,"metadataUse":true,"linearPayoff":true}'
   AND (f='null'::jsonb OR (terms->>'provider',terms->>'environment',terms->>'instrumentKey',terms->>'revision',terms->>'resolution')=
    (f->>'provider',f->>'environment',f->>'instrumentKey',f->>'productRevision',f->>'timeframe'));
 n:=coalesce(cardinality(scoped_ids),0);
 IF n=0 THEN RETURN base||jsonb_build_object('status','unavailable','reason',CASE WHEN page_no>0 THEN 'history_scope_changed' ELSE 'licensed_source_required' END); END IF;
 -- Cap each 30-day slice per series. Overflow is unavailable, never truncated
 -- results. Fingerprint all requested aggregate bins (max 3 slices/group) so
 -- a late-committed observation with observed_at<=pin still invalidates paging. A qualified nonoverlapping five-bar horizon cannot reach 2001
 -- observations in a 30-day 5m window. No price or manifest columns selected.
 FOR job IN SELECT * FROM intelligence_scan WHERE id=ANY(scoped_ids) ORDER BY id LOOP
  FOR part IN 0..(days-1)/30 LOOP
   part_from:=anchor-(least(days,(part+1)*30)-1)*day;
   part_to:=CASE WHEN part=0 THEN pin+1 ELSE anchor-(part*30-1)*day END;
  WITH bounded AS MATERIALIZED (
   SELECT exit_cut,direction,kind FROM intelligence_outcome
    WHERE scan_id=job.id AND exit_cut>=greatest(part_from,ceil(extract(epoch FROM job.valid_from)*1000)::bigint)
     AND exit_cut<part_to AND observed_at<=pin AND observed_at<ceil(extract(epoch FROM job.valid_until)*1000)::bigint
    ORDER BY exit_cut LIMIT 2001
  ), daily AS (
   SELECT exit_cut/day*day AS day_start,
    count(*) FILTER(WHERE direction='BUY' AND kind='success') bs,
    count(*) FILTER(WHERE direction='BUY' AND kind='failure') bf,
    count(*) FILTER(WHERE direction='BUY' AND kind='missing') bm,
    count(*) FILTER(WHERE direction='SELL' AND kind='success') ss,
    count(*) FILTER(WHERE direction='SELL' AND kind='failure') sf,
    count(*) FILTER(WHERE direction='SELL' AND kind='missing') sm
   FROM bounded GROUP BY exit_cut/day*day
  )
  SELECT (SELECT count(*) FROM bounded),
   jsonb_agg(jsonb_build_object('dateUtc',to_char(to_timestamp(g/1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD'),
    'partial',g+day>part_to,
    'buy',jsonb_build_object('success',coalesce(bs,0),'failure',coalesce(bf,0),'missing',coalesce(bm,0)),
    'sell',jsonb_build_object('success',coalesce(ss,0),'failure',coalesce(sf,0),'missing',coalesce(sm,0))) ORDER BY g)
   INTO receipt_count,bins FROM generate_series(part_from,(part_to-1)/day*day,day) g
   LEFT JOIN daily ON day_start=g;
  IF receipt_count>2000 THEN RETURN base||jsonb_build_object('status','unavailable','reason','history_capacity_exceeded'); END IF;
   fingerprint:=fingerprint||jsonb_build_array(bins);
   IF part=page_no THEN selected_bins:=bins; END IF;
  END LOOP;
  series:=series||jsonb_build_array(jsonb_build_object('provider',job.terms->>'provider','environment',job.terms->>'environment',
   'instrumentKey',job.terms->>'instrumentKey','productRevision',job.terms->>'revision','timeframe',job.terms->>'resolution',
   'model','tradeastra-consensus.1','horizonBars',5,'days',selected_bins));
 END LOOP;
 scope_token:=encode(sha256(convert_to(jsonb_build_array(scoped_ids,p->>'period',pin,f,fingerprint)::text,'UTF8')),'hex');
 IF page_no>0 AND scope_token IS DISTINCT FROM p->>'scopeToken' THEN
  RETURN base||jsonb_build_object('status','unavailable','reason','history_scope_changed');
 END IF;
 -- The statement snapshot is consistent across grants and receipts; current
 -- grant validity, never the pinned historical timestamp, is the authority.
 RETURN base||jsonb_build_object('status','ready','reason',NULL,'sourceCount',n,'scopeToken',scope_token,
  'nextPage',CASE WHEN (page_no+1)*30<days THEN page_no+1 ELSE NULL END,'series',series);
END $$;
REVOKE ALL ON FUNCTION intelligence_history(jsonb) FROM PUBLIC;
DO $$ DECLARE w text:=current_database()||'_linear_writer';BEGIN
 EXECUTE format('GRANT SELECT(scan_id,exit_cut,observed_at,direction,kind) ON intelligence_outcome TO %I',w);
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',w);
 EXECUTE format('ALTER FUNCTION intelligence_history(jsonb) OWNER TO %I',w);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',w);
 IF current_database()='ta_paper' THEN GRANT EXECUTE ON FUNCTION intelligence_history(jsonb) TO ta_paper_linear; END IF;
END $$;
