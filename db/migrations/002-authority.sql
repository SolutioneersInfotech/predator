SET LOCAL search_path = ta, pg_catalog;

-- Only the trusted application supplies these three transaction-local context values.
CREATE FUNCTION tenant_key() RETURNS uuid LANGUAGE sql STABLE AS
 $$ SELECT nullif(current_setting('ta.tenant_id',true),'')::uuid $$;
CREATE FUNCTION member_key() RETURNS uuid LANGUAGE sql STABLE AS
 $$ SELECT nullif(current_setting('ta.member_id',true),'')::uuid $$;
CREATE FUNCTION account_key() RETURNS uuid LANGUAGE sql STABLE AS
 $$ SELECT nullif(current_setting('ta.account_id',true),'')::uuid $$;

CREATE FUNCTION authorized() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
 SET search_path=pg_catalog,ta,pg_temp AS $$
 SELECT EXISTS (SELECT FROM tenant t JOIN member m USING(tenant_id)
 JOIN account_grant g USING(tenant_id,user_id)
 WHERE t.tenant_id=tenant_key() AND m.user_id=member_key() AND g.account_id=account_key()
 AND t.state='active' AND m.state='active')
$$;

DO $$
DECLARE r record; condition text;
BEGIN
 FOR r IN SELECT table_name, bool_or(column_name='account_id') AS account_scoped
 FROM information_schema.columns WHERE table_schema='ta'
 GROUP BY table_name HAVING bool_or(column_name='tenant_id')
 LOOP
   condition := 'tenant_id=ta.tenant_key()';
   IF r.account_scoped THEN condition := condition || ' AND account_id=ta.account_key()'; END IF;
   IF r.table_name IN ('member','account_grant') THEN condition := condition || ' AND user_id=ta.member_key()'; END IF;
   IF r.table_name NOT IN ('tenant','member','account_grant') THEN condition := condition || ' AND ta.authorized()'; END IF;
   EXECUTE format('ALTER TABLE ta.%I ENABLE ROW LEVEL SECURITY',r.table_name);
   EXECUTE format('ALTER TABLE ta.%I FORCE ROW LEVEL SECURITY',r.table_name);
   EXECUTE format('CREATE POLICY scoped ON ta.%I USING (%s) WITH CHECK (%s)',r.table_name,condition,condition);
 END LOOP;
END $$;

CREATE FUNCTION lock_account() RETURNS void LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,ta,pg_temp AS $$
BEGIN
 PERFORM 1 FROM account WHERE tenant_id=tenant_key() AND account_id=account_key()
 AND mode=(SELECT mode FROM environment) AND state='ready' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'account unavailable' USING ERRCODE='42501'; END IF;
END $$;

CREATE FUNCTION post_journal(p_key text, lines jsonb) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE t uuid := tenant_key(); a uuid := account_key(); jid uuid; h digest_hex;
 stored digest_hex; seq_no bigint; event uuid := gen_random_uuid(); c text; qty amount;
BEGIN
 PERFORM lock_account();
 IF p_key IS NULL OR length(p_key) NOT BETWEEN 1 AND 160 OR jsonb_typeof(lines) IS DISTINCT FROM 'array'
 THEN RAISE EXCEPTION 'invalid funding command'; END IF;
 IF jsonb_array_length(lines)<>2 OR EXISTS (
   SELECT FROM jsonb_array_elements(lines) x WHERE jsonb_typeof(x)<>'object'
    OR NOT (x ?& ARRAY['book','ccy','delta']) OR x - ARRAY['book','ccy','delta'] <> '{}'::jsonb
    OR jsonb_typeof(x->'delta') IS DISTINCT FROM 'string'
    OR x->>'delta' !~ '^-?(0|[1-9][0-9]{0,19})(\.[0-9]{1,18})?$')
 THEN RAISE EXCEPTION 'invalid funding lines'; END IF;
 SELECT x->>'ccy',(x->>'delta')::amount INTO STRICT c,qty FROM jsonb_array_elements(lines) x WHERE x->>'book'='available';
 IF qty<=0 OR NOT EXISTS (SELECT FROM jsonb_array_elements(lines) x WHERE x->>'book'='external'
   AND x->>'ccy'=c AND (x->>'delta')::amount=-qty) THEN RAISE EXCEPTION 'invalid funding pair'; END IF;
 h := encode(sha256(convert_to(jsonb_build_array('deposit',c,trim_scale(qty)::text)::text,'UTF8')),'hex');
 SELECT journal_id,request_hash INTO jid,stored FROM journal WHERE tenant_id=t AND account_id=a AND source_key=p_key;
 IF FOUND THEN
   IF stored<>h THEN RAISE EXCEPTION 'idempotency conflict'; END IF;
   RETURN jid;
 END IF;
 jid := gen_random_uuid();
 INSERT INTO journal(tenant_id,account_id,journal_id,source_key,kind,effective_at,recorded_at,request_hash)
 VALUES(t,a,jid,p_key,'deposit',transaction_timestamp(),transaction_timestamp(),h);
 INSERT INTO posting(tenant_id,account_id,journal_id,line_no,book,ccy,delta)
 VALUES(t,a,jid,1,'available',c,qty),(t,a,jid,2,'external',c,-qty);
 UPDATE account SET next_event=next_event+1,version=version+1 WHERE tenant_id=t AND account_id=a RETURNING next_event-1 INTO seq_no;
 INSERT INTO outbox VALUES(t,a,seq_no,event,'simulator.deposit.recorded',1,transaction_timestamp(),jsonb_build_object('journalId',jid));
 INSERT INTO audit VALUES(t,a,gen_random_uuid(),member_key()::text,'simulator.deposit',event,transaction_timestamp(),'synthetic funding');
 RETURN jid;
END $$;

CREATE FUNCTION enqueue_job(p_lane text,p_key text) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE result uuid;
BEGIN
 PERFORM lock_account();
 IF length(p_lane) NOT BETWEEN 1 AND 64 OR length(p_key) NOT BETWEEN 1 AND 160 THEN RAISE EXCEPTION 'invalid job'; END IF;
 INSERT INTO job(tenant_id,account_id,job_id,lane,work_key,due_at,state)
 VALUES(tenant_key(),account_key(),gen_random_uuid(),p_lane,p_key,clock_timestamp(),'ready')
 ON CONFLICT(tenant_id,account_id,lane,work_key) DO NOTHING;
 SELECT job_id INTO STRICT result FROM job WHERE tenant_id=tenant_key() AND account_id=account_key()
 AND lane=p_lane AND work_key=p_key;
 RETURN result;
END $$;

CREATE FUNCTION claim_job(p_lane text,p_holder uuid,ttl_seconds integer) RETURNS TABLE(job_id uuid,epoch bigint)
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ta,pg_temp AS $$
BEGIN
 PERFORM lock_account();
 IF ttl_seconds IS NULL OR ttl_seconds NOT BETWEEN 1 AND 300 OR p_holder IS NULL THEN RAISE EXCEPTION 'invalid lease'; END IF;
 RETURN QUERY WITH due AS (
 SELECT j.job_id FROM job j WHERE j.tenant_id=tenant_key() AND j.account_id=account_key() AND j.lane=p_lane
 AND ((j.state='ready' AND j.due_at<=clock_timestamp()) OR (j.state='leased' AND j.expires_at<=clock_timestamp()))
 ORDER BY j.due_at,j.job_id LIMIT 1 FOR UPDATE SKIP LOCKED)
 UPDATE job j SET state='leased',epoch=j.epoch+1,attempts=j.attempts+1,holder=p_holder,
 expires_at=clock_timestamp()+make_interval(secs=>ttl_seconds) FROM due
 WHERE j.tenant_id=tenant_key() AND j.account_id=account_key() AND j.job_id=due.job_id RETURNING j.job_id,j.epoch;
END $$;

CREATE FUNCTION complete_job(p_job uuid,p_holder uuid,p_epoch bigint) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,ta,pg_temp AS $$
BEGIN
 PERFORM lock_account();
 UPDATE job SET state='done',holder=NULL,expires_at=NULL WHERE tenant_id=tenant_key() AND account_id=account_key()
 AND job_id=p_job AND holder=p_holder AND epoch=p_epoch AND state='leased' AND expires_at>clock_timestamp();
 IF NOT FOUND THEN RAISE EXCEPTION 'stale lease'; END IF;
END $$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA ta FROM PUBLIC;
DO $$
DECLARE app text := current_database()||'_app'; writer text := current_database()||'_writer'; f regprocedure;
BEGIN
 EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS',writer);
 EXECUTE format('GRANT USAGE, CREATE ON SCHEMA ta TO %I',writer);
 EXECUTE format('GRANT USAGE ON SCHEMA ta TO %I',app);
 EXECUTE format('GRANT SELECT ON environment,currency,account,journal,posting,outbox,audit,job TO %I,%I',writer,app);
 EXECUTE format('GRANT SELECT ON tenant,member,account_grant TO %I',writer);
 EXECUTE format('GRANT UPDATE(version,next_event) ON account TO %I',writer);
 EXECUTE format('GRANT INSERT ON journal,posting,outbox,audit,job TO %I',writer);
 EXECUTE format('GRANT UPDATE(state,epoch,attempts,holder,expires_at) ON job TO %I',writer);
 EXECUTE format('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ta TO %I',writer);
 FOREACH f IN ARRAY ARRAY['tenant_key()','member_key()','account_key()','authorized()','lock_account()',
 'post_journal(text,jsonb)','enqueue_job(text,text)','claim_job(text,uuid,integer)','complete_job(uuid,uuid,bigint)']::regprocedure[]
 LOOP
   EXECUTE format('ALTER FUNCTION %s OWNER TO %I',f,writer);
   EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I',f,app);
 END LOOP;
 EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',writer);
END $$;
