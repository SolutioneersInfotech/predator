SET LOCAL search_path=ta,pg_catalog;
-- Operator-issued evidence only. No grant is installed by migration.
CREATE TABLE market_scan(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL,account_id uuid NOT NULL,member_id uuid NOT NULL,
 terms jsonb NOT NULL,valid_from timestamptz NOT NULL,valid_until timestamptz NOT NULL,revoked boolean NOT NULL DEFAULT false,
 chart boolean NOT NULL DEFAULT false,lease uuid,lease_until timestamptz,due timestamptz NOT NULL DEFAULT '-infinity',
 checkpoint jsonb NOT NULL DEFAULT '{}',health text NOT NULL DEFAULT 'warming',
 FOREIGN KEY(tenant_id,account_id) REFERENCES account, FOREIGN KEY(tenant_id,member_id) REFERENCES member(tenant_id,user_id),
 CHECK(valid_from<valid_until AND terms @> '{"environment":"india-testnet","strategyUse":true,"permanentRetention":true,"publication":true}' AND
   coalesce(length(trim(terms->>'reference')),0) BETWEEN 1 AND 128));
CREATE UNIQUE INDEX market_scan_active ON market_scan(tenant_id,account_id,member_id,(terms->>'instrumentKey'),
 (terms->>'resolution'),(terms->>'strategy')) WHERE NOT revoked;
CREATE TABLE market_revision(
 scan uuid REFERENCES market_scan, pick text, revision int CHECK(revision>0),document jsonb NOT NULL,
 PRIMARY KEY(scan,pick,revision));
-- A terminal revision cannot be followed by another observation.
CREATE UNIQUE INDEX market_terminal ON market_revision(scan,pick) WHERE document->>'status'<>'ACTIVE';
CREATE INDEX market_history ON market_revision(scan,((document->>'at')::bigint) DESC,pick DESC)
 WHERE document->>'status'<>'ACTIVE';
ALTER TABLE market_scan ENABLE ROW LEVEL SECURITY;
ALTER TABLE market_revision ENABLE ROW LEVEL SECURITY;
CREATE POLICY scoped ON market_scan USING(tenant_id=tenant_key() AND member_id=member_key() AND account_id=account_key() AND authorized());
CREATE POLICY scoped ON market_revision USING(EXISTS(SELECT FROM market_scan WHERE id=scan AND NOT revoked));
CREATE FUNCTION market_grant_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF old.revoked OR (old.id,old.tenant_id,old.member_id,old.account_id,old.terms,old.valid_from,old.valid_until,old.chart)
 IS DISTINCT FROM (new.id,new.tenant_id,new.member_id,new.account_id,new.terms,new.valid_from,new.valid_until,new.chart)
 THEN RAISE EXCEPTION 'immutable market qualification'; END IF;
 RETURN new;
END $$;
CREATE TRIGGER qualification BEFORE UPDATE ON market_scan FOR EACH ROW EXECUTE FUNCTION market_grant_guard();

CREATE FUNCTION market_picks(op text,p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE job market_scan; doc jsonb; seq_ bigint; result jsonb; stamp timestamptz:=clock_timestamp();
BEGIN
 IF current_database()<>'ta_paper' THEN RAISE EXCEPTION 'PAPER only'; END IF;
 PERFORM b11_fence();
 IF op='read' THEN
   WITH allowed AS (SELECT * FROM market_scan WHERE NOT revoked AND valid_from<=stamp AND valid_until>stamp ORDER BY id LIMIT 16),
   page AS (
    SELECT checkpoint->'active' AS document FROM allowed WHERE p->>'view'='current' AND checkpoint ? 'active'
    UNION ALL
    SELECT d.document FROM allowed a CROSS JOIN LATERAL (
      SELECT r.document FROM market_revision r WHERE r.scan=a.id AND r.document->>'status'<>'ACTIVE'
        AND ((r.document->>'at')::bigint,r.pick)<(coalesce((p->>'before')::bigint,9223372036854775807),p->>'key')
      ORDER BY (r.document->>'at')::bigint DESC,r.pick DESC LIMIT 51
    ) d WHERE p->>'view'='history')
   SELECT jsonb_build_object('scans',coalesce((SELECT jsonb_agg(jsonb_build_object('scanId',id,'instrumentKey',terms->>'instrumentKey',
    'strategy',terms->>'strategy','timeframe',terms->>'resolution','health',health,'cut',checkpoint->'cut','until',valid_until)) FROM allowed),'[]'),
    'items',coalesce((SELECT jsonb_agg(document-'bars' ORDER BY (document->>'at')::bigint DESC,document->>'pickId' DESC)
      FROM (SELECT document FROM page ORDER BY (document->>'at')::bigint DESC,document->>'pickId' DESC LIMIT 51) d),'[]'),
    'chart',(SELECT document FROM market_revision r JOIN allowed a ON a.id=r.scan
       WHERE a.chart AND r.pick=p->>'id' AND r.revision=(p->>'revision')::int LIMIT 1)) INTO result;
   RETURN result;
 END IF;
 IF op='claim' THEN
   SELECT * INTO job FROM market_scan WHERE NOT revoked AND valid_from<=stamp AND valid_until>stamp AND due<=stamp
    AND (lease_until IS NULL OR lease_until<=stamp) ORDER BY due,id LIMIT 1 FOR UPDATE SKIP LOCKED;
   IF NOT FOUND THEN RETURN '{}'::jsonb; END IF;
   UPDATE market_scan SET lease=gen_random_uuid(),lease_until=stamp+interval '30 seconds' WHERE id=job.id RETURNING * INTO job;
   RETURN jsonb_build_object('id',job.id,'lease',job.lease,'terms',job.terms,'checkpoint',job.checkpoint,
      'until',floor(extract(epoch FROM job.valid_until)*1000));
 END IF;
 SELECT * INTO STRICT job FROM market_scan WHERE id=(p->>'id')::uuid AND lease=(p->>'lease')::uuid FOR UPDATE;
 IF job.revoked OR job.valid_until<=clock_timestamp() OR job.lease_until<=clock_timestamp() OR job.lease_until IS NULL THEN
   RAISE EXCEPTION 'market scan fenced'; END IF;
 IF op='valid' THEN RETURN 'true'; END IF;
 IF op<>'commit' OR p->>'health' NOT IN ('ready','degraded') OR jsonb_array_length(p->'events')>6 THEN RAISE EXCEPTION 'invalid scan'; END IF;
 IF coalesce((p->'checkpoint'->>'cut')::bigint,0)<coalesce((job.checkpoint->>'cut')::bigint,0) THEN RAISE EXCEPTION 'cursor regression'; END IF;
 FOR doc IN SELECT value FROM jsonb_array_elements(p->'events') LOOP
   IF doc->>'origin' IS DISTINCT FROM 'DELTA_INDIA_TESTNET' OR doc->>'scanId' IS DISTINCT FROM job.id::text
     OR doc->>'event' NOT IN ('PICK_NEW','INVALIDATED','EXPIRED','ENTRY_ZONE','TARGET_OBSERVED','STOP_OBSERVED','AMBIGUOUS')
     THEN RAISE EXCEPTION 'invalid market revision'; END IF;
   INSERT INTO market_revision VALUES(job.id,doc->>'pickId',(doc->>'revision')::int,doc);
   UPDATE account SET next_event=next_event+1 WHERE tenant_id=tenant_key() AND account_id=account_key() AND mode='PAPER'
     RETURNING next_event-1 INTO STRICT seq_;
   INSERT INTO outbox VALUES(tenant_key(),account_key(),seq_,gen_random_uuid(),'pick.market.'||(doc->>'event'),1,transaction_timestamp(),
     jsonb_build_object('memberId',member_key(),'scanId',job.id,'pickId',doc->>'pickId','revision',doc->'revision',
       'event',doc->>'event','origin','DELTA_INDIA_TESTNET','hypothetical',true));
 END LOOP;
 UPDATE market_scan SET checkpoint=p->'checkpoint',health=p->>'health',lease=NULL,lease_until=NULL,
    due=greatest(clock_timestamp()+interval '5 seconds',least(to_timestamp((p->>'next')::bigint/1000.0),job.valid_until))
    WHERE id=job.id AND valid_until>clock_timestamp() AND lease_until>clock_timestamp();
 IF NOT FOUND THEN RAISE EXCEPTION 'market scan expired'; END IF;
 RETURN 'true';
END $$;
REVOKE ALL ON FUNCTION market_picks(text,jsonb),market_grant_guard() FROM PUBLIC;
DO $$ DECLARE w text:=current_database()||'_linear_writer';
BEGIN
 EXECUTE format('GRANT SELECT,UPDATE(lease,lease_until,due,checkpoint,health) ON market_scan TO %I',w);
 EXECUTE format('GRANT SELECT,INSERT ON market_revision TO %I',w);
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',w);
 EXECUTE format('ALTER FUNCTION market_picks(text,jsonb) OWNER TO %I',w);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',w);
 IF current_database()='ta_paper' THEN GRANT EXECUTE ON FUNCTION market_picks(text,jsonb) TO ta_paper_linear; END IF;
END $$;
