SET LOCAL search_path = ta, pg_catalog;

-- Deliberately separate from executable risk_decision/intent/reservation.
CREATE TABLE b07_decision (
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    risk_id uuid NOT NULL,
    request_key text NOT NULL,
    request_hash digest_hex NOT NULL,
    result jsonb NOT NULL,
    PRIMARY KEY (tenant_id, account_id, risk_id),
    UNIQUE (tenant_id, account_id, request_key),
    FOREIGN KEY (tenant_id, account_id) REFERENCES account
);
CREATE TABLE b07_hold (
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    risk_id uuid NOT NULL,
    bot_id uuid NOT NULL,
    target_id digest_hex NOT NULL,
    signed_lots bigint NOT NULL CHECK(signed_lots<>0 AND signed_lots> -9223372036854775808),
    cash_usd amount NOT NULL,
    loss_usd amount NOT NULL,
    CHECK ((signed_lots>0 AND cash_usd>=signed_lots::numeric/100 AND loss_usd>0)
        OR (signed_lots<0 AND cash_usd=0 AND loss_usd=0)),
    CHECK (mod(cash_usd,0.01)=0),
    PRIMARY KEY (tenant_id, account_id, risk_id, bot_id),
    UNIQUE (tenant_id, account_id, target_id),
    FOREIGN KEY (tenant_id, account_id, risk_id) REFERENCES b07_decision,
    FOREIGN KEY (tenant_id, account_id, bot_id) REFERENCES bot
);

ALTER TABLE b07_decision ENABLE ROW LEVEL SECURITY;
ALTER TABLE b07_decision FORCE ROW LEVEL SECURITY;
ALTER TABLE b07_hold ENABLE ROW LEVEL SECURITY;
ALTER TABLE b07_hold FORCE ROW LEVEL SECURITY;
CREATE POLICY scoped ON b07_decision USING (tenant_id=ta.tenant_key() AND account_id=ta.account_key() AND ta.authorized());
CREATE POLICY scoped ON b07_hold USING (tenant_id=ta.tenant_key() AND account_id=ta.account_key() AND ta.authorized());
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON b07_decision FOR EACH ROW EXECUTE FUNCTION refuse_change();
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON b07_hold FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE FUNCTION b07_lock() RETURNS account LANGUAGE plpgsql
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE locked account;
BEGIN
    PERFORM lock_account();
    SELECT * INTO STRICT locked FROM account WHERE tenant_id=tenant_key() AND account_id=account_key();
    IF locked.base_ccy<>'USD' OR locked.position_mode<>'netted' OR locked.provider_id<>'fixture'
    THEN RAISE EXCEPTION 'unsupported B07 account' USING ERRCODE='42501'; END IF;
    RETURN locked;
END $$;

CREATE FUNCTION b07_ledger() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE locked account := b07_lock(); free_cash numeric; staged jsonb;
BEGIN
    SELECT coalesce(sum(delta),0) INTO free_cash FROM posting
    WHERE tenant_id=locked.tenant_id AND account_id=locked.account_id AND ccy='USD' AND book='available';
    SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t."botId"),'[]'::jsonb) INTO staged FROM (
        SELECT bot_id AS "botId",
            coalesce(sum(signed_lots) FILTER (WHERE signed_lots>0),0)::text AS "increaseLots",
            coalesce(-sum(signed_lots) FILTER (WHERE signed_lots<0),0)::text AS "exitLots",
            trim_scale(sum(loss_usd))::text AS "lossUSD"
        FROM b07_hold WHERE tenant_id=locked.tenant_id AND account_id=locked.account_id GROUP BY bot_id
    ) t;
    RETURN jsonb_build_object('version',locked.version::text,'cashUSD',trim_scale(free_cash)::text,
        'entryLatched',EXISTS(SELECT FROM b07_decision d WHERE d.tenant_id=locked.tenant_id
            AND d.account_id=locked.account_id AND d.result->>'latch' IN ('DAILY_LOSS_LIMIT','DRAWDOWN_LIMIT')),
        'staged',staged);
END $$;

CREATE FUNCTION b07_find(p_key text,p_hash text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE locked account := b07_lock(); d b07_decision;
BEGIN
    SELECT * INTO d FROM b07_decision WHERE tenant_id=locked.tenant_id AND account_id=locked.account_id AND request_key=p_key;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF d.request_hash IS DISTINCT FROM p_hash THEN RAISE EXCEPTION 'risk idempotency conflict'; END IF;
    RETURN d.result || jsonb_build_object('riskDecisionId',d.risk_id);
END $$;

CREATE FUNCTION b07_record(p_key text,p_hash text,p_result jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,ta,pg_temp AS $$
DECLARE locked account := b07_lock(); prior jsonb; ledger jsonb; allocation jsonb;
    rid uuid := gen_random_uuid(); jid uuid; event uuid := gen_random_uuid(); seq bigint;
    quantity bigint; bot_key uuid; amount_cash amount; amount_loss amount; total_cash numeric := 0;
    attributed numeric; held_exit numeric; has_grant boolean := false;
    spec constant uuid := 'a0500000-0000-4000-8000-000000000002';
BEGIN
    IF p_key IS NULL OR p_key !~ '^[a-zA-Z0-9_.-]{1,120}$' OR p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$'
    THEN RAISE EXCEPTION 'invalid risk command'; END IF;
    prior := b07_find(p_key,p_hash);
    IF prior IS NOT NULL THEN RETURN prior; END IF;
    IF p_result->>'accountVersion' IS DISTINCT FROM locked.version::text
    THEN RAISE EXCEPTION 'risk account version changed' USING ERRCODE='40001'; END IF;
    IF p_result->>'algorithm' IS DISTINCT FROM 'spot-risk.1' OR jsonb_typeof(p_result->'allocations') IS DISTINCT FROM 'array'
        OR NOT coalesce(p_result->>'status' IN ('approved','reduced','denied','deferred'),false)
        OR NOT coalesce(p_result->>'snapshotHash' ~ '^[0-9a-f]{64}$',false)
        OR (p_result->>'latch' IS NOT NULL AND p_result->>'latch' NOT IN ('DAILY_LOSS_LIMIT','DRAWDOWN_LIMIT'))
    THEN RAISE EXCEPTION 'invalid risk result'; END IF;
    IF jsonb_array_length(p_result->'allocations') NOT BETWEEN 1 AND 100
    THEN RAISE EXCEPTION 'invalid risk allocations'; END IF;

    ledger := b07_ledger();
    INSERT INTO b07_decision VALUES(locked.tenant_id,locked.account_id,rid,p_key,p_hash,p_result);
    FOR allocation IN SELECT value FROM jsonb_array_elements(p_result->'allocations') LOOP
        quantity := (allocation->>'granted')::bigint;
        IF quantity IS NULL THEN RAISE EXCEPTION 'missing grant'; END IF;
        IF quantity=0 THEN CONTINUE; END IF;
        has_grant := true;
        IF NOT coalesce(allocation->>'status' IN ('approved','reduced'),false) OR p_result->>'policyId' IS NULL
        THEN RAISE EXCEPTION 'grant without approved policy'; END IF;
        bot_key := (allocation->>'botId')::uuid;
        amount_cash := (allocation->>'cashUSD')::amount;
        amount_loss := (allocation->>'lossUSD')::amount;
        IF NOT EXISTS(SELECT FROM bot b WHERE b.tenant_id=locked.tenant_id AND b.account_id=locked.account_id
                AND b.bot_id=bot_key AND b.spec_id=spec)
        THEN RAISE EXCEPTION 'unowned risk bot' USING ERRCODE='42501'; END IF;
        IF quantity>0 THEN
            IF (ledger->>'entryLatched')::boolean OR p_result->>'latch' IS NOT NULL
            THEN RAISE EXCEPTION 'new exposure is latched'; END IF;
            total_cash := total_cash + amount_cash;
        ELSE
            -- Read confirmed attributed inventory. Outstanding legacy exit holds
            -- are conservatively counted account-wide until R09 provides attribution.
            SELECT coalesce(sum(l.remaining_lots),0) INTO attributed FROM open_lot l
                JOIN fill f USING (tenant_id,account_id,fill_id)
                JOIN fill_alloc fa USING (tenant_id,account_id,fill_id,slice_id)
                JOIN child_plan cp USING (tenant_id,account_id,intent_id,child_id)
                WHERE l.tenant_id=locked.tenant_id AND l.account_id=locked.account_id
                AND f.spec_id=spec AND f.side=1 AND cp.bot_id=bot_key;
            SELECT coalesce(-sum(signed_lots),0) INTO held_exit FROM b07_hold
                WHERE tenant_id=locked.tenant_id AND account_id=locked.account_id AND bot_id=bot_key AND signed_lots<0;
            SELECT held_exit+coalesce(sum(remaining),0) INTO held_exit FROM reservation
                WHERE tenant_id=locked.tenant_id AND account_id=locked.account_id AND kind='exit_lots';
            IF -(quantity::numeric)>attributed-held_exit THEN RAISE EXCEPTION 'confirmed exit lots unavailable'; END IF;
        END IF;
        INSERT INTO b07_hold VALUES(locked.tenant_id,locked.account_id,rid,bot_key,allocation->>'targetId',
            quantity,amount_cash,amount_loss);
    END LOOP;
    IF has_grant IS DISTINCT FROM (p_result->>'status' IN ('approved','reduced'))
    THEN RAISE EXCEPTION 'inconsistent risk result'; END IF;
    IF total_cash > greatest(0,(ledger->>'cashUSD')::numeric)
    THEN RAISE EXCEPTION 'insufficient settled USD'; END IF;

    IF total_cash>0 THEN
        jid := gen_random_uuid();
        INSERT INTO journal(tenant_id,account_id,journal_id,source_key,kind,effective_at,recorded_at,request_hash)
            VALUES(locked.tenant_id,locked.account_id,jid,'b07:'||rid,'reserve',
                transaction_timestamp(),transaction_timestamp(),p_hash);
        INSERT INTO posting(tenant_id,account_id,journal_id,line_no,book,ccy,delta)
            VALUES(locked.tenant_id,locked.account_id,jid,1,'available','USD',-total_cash),
                (locked.tenant_id,locked.account_id,jid,2,'reserved','USD',total_cash);
    END IF;
    UPDATE account SET version=version+1,next_event=next_event+1
        WHERE tenant_id=locked.tenant_id AND account_id=locked.account_id RETURNING next_event-1 INTO seq;
    INSERT INTO outbox VALUES(locked.tenant_id,locked.account_id,seq,event,'b07.risk.recorded',1,
        transaction_timestamp(),jsonb_build_object('riskDecisionId',rid,'dispatchable',false));
    INSERT INTO audit VALUES(locked.tenant_id,locked.account_id,gen_random_uuid(),member_key()::text,
        'b07.risk.recorded',event,transaction_timestamp(),'non-dispatchable risk decision');
    RETURN p_result || jsonb_build_object('riskDecisionId',rid);
END $$;

DO $$
DECLARE admission text := current_database()||'_risk'; writer text := current_database()||'_writer'; f regprocedure;
BEGIN
    EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOBYPASSRLS',admission);
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I',current_database(),admission);
    EXECUTE format('GRANT USAGE ON SCHEMA ta TO %I',admission);
    EXECUTE format('GRANT SELECT ON ta.environment TO %I',admission);
    -- The existing deferred conservation trigger runs as the login at COMMIT.
    -- Only its referenced columns are granted, under the existing posting RLS.
    EXECUTE format('GRANT SELECT (tenant_id,account_id,journal_id,ccy,delta) ON ta.posting TO %I',admission);
    EXECUTE format('GRANT EXECUTE ON FUNCTION ta.tenant_key(),ta.account_key(),ta.authorized() TO %I',admission);
    EXECUTE format('GRANT EXECUTE ON FUNCTION ta.lock_account() TO %I',admission);
    EXECUTE format('GRANT SELECT, INSERT ON b07_decision,b07_hold TO %I',writer);
    EXECUTE format('GRANT SELECT ON bot,open_lot,fill,fill_alloc,child_plan,reservation TO %I',writer);
    EXECUTE format('GRANT CREATE ON SCHEMA ta TO %I',writer);
    FOREACH f IN ARRAY ARRAY['b07_lock()','b07_ledger()','b07_find(text,text)','b07_record(text,text,jsonb)']::regprocedure[]
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
        EXECUTE format('ALTER FUNCTION %s OWNER TO %I',f,writer);
        IF f<>'b07_lock()'::regprocedure THEN
            EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I',f,admission);
        END IF;
    END LOOP;
    EXECUTE format('REVOKE CREATE ON SCHEMA ta FROM %I',writer);
END $$;
