SET LOCAL search_path=ta,pg_catalog;
CREATE TABLE paper_broker_profile (
 provider text PRIMARY KEY, environment text NOT NULL CHECK(environment='PAPER'),
 instruments text[] NOT NULL, active boolean NOT NULL DEFAULT true
);
CREATE TABLE paper_broker_selection (
 tenant_id uuid, account_id uuid, anchor_id uuid NOT NULL, member_id uuid NOT NULL,
 provider text NOT NULL REFERENCES paper_broker_profile, environment text NOT NULL CHECK(environment='PAPER'),
 broker_account_id uuid NOT NULL, PRIMARY KEY(tenant_id,account_id),
 FOREIGN KEY(tenant_id,account_id) REFERENCES continuous_paper,
 FOREIGN KEY(tenant_id,anchor_id) REFERENCES b11_anchor,
 FOREIGN KEY(tenant_id,broker_account_id) REFERENCES account,
 CHECK(broker_account_id=anchor_id)
);
ALTER TABLE paper_broker_selection ENABLE ROW LEVEL SECURITY;
ALTER TABLE paper_broker_selection FORCE ROW LEVEL SECURITY;
CREATE POLICY owned_paper_broker ON paper_broker_selection USING(
 tenant_id=tenant_key() AND member_id=member_key() AND authorized()
 AND (anchor_id=account_key() OR account_id=account_key()));
INSERT INTO paper_broker_profile(provider,environment,instruments) VALUES('synthetic-primary','PAPER',ARRAY['fixture.btc.paper.1','synthetic.crypto.1','synthetic.gold.1','synthetic.silver.1','synthetic.wti.1','synthetic.brent.1','synthetic.sp500.1','synthetic.sensex.1','synthetic.stock.1']);
INSERT INTO paper_broker_profile(provider,environment,instruments) VALUES('synthetic-secondary','PAPER',ARRAY['fixture.btc.paper.1','synthetic.crypto.1','synthetic.gold.1','synthetic.silver.1']);
-- Historical wallets retain the existing simulator and their default virtual provider.
INSERT INTO paper_broker_selection
 SELECT tenant_id,account_id,anchor_id,controller,'synthetic-primary','PAPER',anchor_id FROM continuous_paper;

CREATE FUNCTION paper_broker_bind() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE chosen jsonb:=nullif(current_setting('ta.paper_broker_selection',true),'')::jsonb; instrument text;
BEGIN
 chosen:=coalesce(chosen,jsonb_build_object('provider','synthetic-primary','environment','PAPER','accountId',NEW.anchor_id));
 IF chosen->>'environment' IS DISTINCT FROM 'PAPER' OR chosen->>'accountId' IS DISTINCT FROM NEW.anchor_id::text
 OR NEW.controller IS DISTINCT FROM member_key()
 THEN RAISE EXCEPTION 'broker account denied' USING ERRCODE='42501'; END IF;
 PERFORM set_config('ta.account_id',NEW.anchor_id::text,true);
 PERFORM b11_fence();
 PERFORM set_config('ta.account_id',NEW.account_id::text,true);
 SELECT manifest->>'initialRevision' INTO STRICT instrument FROM linear_run
 WHERE tenant_id=NEW.tenant_id AND account_id=NEW.account_id;
 IF NOT EXISTS(SELECT FROM paper_broker_profile WHERE provider=chosen->>'provider'
   AND active AND instrument=ANY(instruments))
 THEN RAISE EXCEPTION 'broker instrument denied' USING ERRCODE='P0422'; END IF;
 INSERT INTO paper_broker_selection VALUES(NEW.tenant_id,NEW.account_id,NEW.anchor_id,NEW.controller,
   chosen->>'provider','PAPER',NEW.anchor_id);
 RETURN NEW;
END $$;
CREATE TRIGGER paper_broker_bind AFTER INSERT ON continuous_paper FOR EACH ROW EXECUTE FUNCTION paper_broker_bind();

ALTER FUNCTION bot_dashboard(text,uuid,jsonb) RENAME TO bot_dashboard_v1;
CREATE FUNCTION bot_dashboard(op text,command_id_ uuid,p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE chosen jsonb; prior futures_api_receipt; binding paper_broker_selection; result jsonb;
BEGIN
 PERFORM b11_fence();
 PERFORM 1 FROM account WHERE tenant_id=tenant_key() AND account_id=account_key() FOR UPDATE;
 IF op='command' AND p->>'action' IN ('enroll','enrollFixture') THEN
  chosen:=coalesce(p->'brokerSelection',jsonb_build_object('provider','synthetic-primary','environment','PAPER','accountId',account_key()));
  IF chosen->>'environment' IS DISTINCT FROM 'PAPER' OR chosen->>'accountId' IS DISTINCT FROM account_key()::text
   THEN RAISE EXCEPTION 'broker account denied' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS(SELECT FROM paper_broker_profile WHERE provider=chosen->>'provider' AND active)
   THEN RAISE EXCEPTION 'broker profile denied' USING ERRCODE='P0422'; END IF;
  SELECT * INTO prior FROM futures_api_receipt WHERE tenant_id=tenant_key() AND account_id=account_key() AND command_id=command_id_;
  IF FOUND THEN
   -- Receipts share the anchor namespace with preview and lifecycle commands.
   -- Validate their operation and normalized payload before interpreting the result as a bot ID.
   IF prior.operation IS DISTINCT FROM 'continuous' OR prior.request IS DISTINCT FROM (p-'brokerSelection')
    THEN RAISE EXCEPTION 'command conflict' USING ERRCODE='P0409'; END IF;
   SELECT * INTO STRICT binding FROM paper_broker_selection
    WHERE tenant_id=tenant_key() AND account_id=(prior.result->>'id')::uuid;
   IF binding.provider IS DISTINCT FROM chosen->>'provider' OR binding.environment IS DISTINCT FROM chosen->>'environment'
      OR binding.broker_account_id::text IS DISTINCT FROM chosen->>'accountId'
    THEN RAISE EXCEPTION 'broker command conflict' USING ERRCODE='P0409'; END IF;
  END IF;
  PERFORM set_config('ta.paper_broker_selection',chosen::text,true);
  result:=bot_dashboard_v1(op,command_id_,p-'brokerSelection');
  PERFORM set_config('ta.paper_broker_selection','',true);
  RETURN result;
 END IF;
 result:=bot_dashboard_v1(op,command_id_,p);
 IF op='snapshot' THEN
  SELECT coalesce(jsonb_agg(row.value||jsonb_build_object('brokerSelection',
    jsonb_build_object('provider',b.provider,'environment',b.environment,'accountId',b.broker_account_id)) ORDER BY row.n),'[]')
  INTO result FROM jsonb_array_elements(result) WITH ORDINALITY row(value,n)
  JOIN paper_broker_selection b ON b.tenant_id=tenant_key() AND b.account_id=(row.value->>'id')::uuid;
 END IF;
 RETURN result;
END $$;
CREATE FUNCTION paper_broker_read() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE b paper_broker_selection;
BEGIN
 PERFORM b11_fence();
 SELECT * INTO STRICT b FROM paper_broker_selection
 WHERE tenant_id=tenant_key() AND account_id=account_key() AND member_id=member_key();
 IF NOT EXISTS(SELECT FROM paper_broker_profile WHERE provider=b.provider AND active)
 THEN RAISE EXCEPTION 'broker profile denied' USING ERRCODE='42501'; END IF;
 PERFORM set_config('ta.account_id',b.anchor_id::text,true);
 PERFORM b11_fence();
 PERFORM set_config('ta.account_id',b.account_id::text,true);
 RETURN jsonb_build_object('provider',b.provider,'environment',b.environment,'accountId',b.broker_account_id);
END $$;
DO $$ DECLARE w text:=current_database()||'_linear_writer'; s text:=current_database()||'_linear';
BEGIN
 EXECUTE format('GRANT SELECT ON paper_broker_profile TO %I',w);
 EXECUTE format('GRANT SELECT,INSERT ON paper_broker_selection TO %I',w);
 EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',w);
 EXECUTE format('ALTER FUNCTION paper_broker_bind() OWNER TO %I',w);
 EXECUTE format('ALTER FUNCTION bot_dashboard(text,uuid,jsonb) OWNER TO %I',w);
 EXECUTE format('ALTER FUNCTION paper_broker_read() OWNER TO %I',w);
 REVOKE ALL ON FUNCTION paper_broker_bind(),bot_dashboard(text,uuid,jsonb),paper_broker_read() FROM PUBLIC;
 EXECUTE format('REVOKE EXECUTE ON FUNCTION bot_dashboard_v1(text,uuid,jsonb) FROM %I',s);
 EXECUTE format('GRANT EXECUTE ON FUNCTION bot_dashboard(text,uuid,jsonb),paper_broker_read() TO %I',s);
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',w);
END $$;
