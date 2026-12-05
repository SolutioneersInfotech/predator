SET LOCAL search_path = ta, pg_catalog;

INSERT INTO currency VALUES ('USD', 0.01) ON CONFLICT DO NOTHING;
INSERT INTO calendar VALUES ('a0500000-0000-4000-8000-000000000003', 'UTC',
    encode(sha256(convert_to('synthetic.utc.24x7.daily.1', 'UTF8')), 'hex'), '{"continuous":true}');
INSERT INTO instrument VALUES ('a0500000-0000-4000-8000-000000000001',
    'crypto', 'spot', 'synthetic-spot-usd');
INSERT INTO contract_spec (spec_id, instrument_id, revision, calendar_id, quantity_unit, lot_step,
    tick, multiplier, payoff, allow_negative_price, quote_ccy, settle_ccy, terms_hash)
VALUES ('a0500000-0000-4000-8000-000000000002', 'a0500000-0000-4000-8000-000000000001',
    1, 'a0500000-0000-4000-8000-000000000003', 'base', 0.001, 0.01, 1, 'cash', false, 'USD', 'USD',
    encode(sha256(convert_to('synthetic-spot-usd.1:USD:base:0.001:0.01:1:utc-24x7', 'UTF8')), 'hex'));

-- Account-scoped offline fixture facts. No provider connectivity or shared-feed entitlements.
CREATE TABLE synthetic_closed_bar (
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    spec_id uuid NOT NULL REFERENCES contract_spec CHECK(spec_id='a0500000-0000-4000-8000-000000000002'),
    source_id text NOT NULL CHECK(source_id='synthetic-spot.1'),
    opens_at bigint NOT NULL CHECK(opens_at % 86400000 = 0),
    closes_at bigint NOT NULL CHECK(closes_at = opens_at + 86400000),
    revision smallint NOT NULL CHECK(revision BETWEEN 1 AND 32),
    observed_at bigint NOT NULL CHECK(observed_at >= closes_at),
    received_at bigint NOT NULL CHECK(received_at >= observed_at),
    available_at bigint NOT NULL CHECK(available_at >= received_at),
    open pos_amount NOT NULL CHECK(open % 0.01 = 0),
    high pos_amount NOT NULL CHECK(high % 0.01 = 0),
    low pos_amount NOT NULL CHECK(low % 0.01 = 0),
    close pos_amount NOT NULL CHECK(close % 0.01 = 0),
    volume amount CHECK(volume >= 0 AND volume % 0.001 = 0),
    CHECK(low <= least(open, close) AND high >= greatest(open, close)),
    PRIMARY KEY(tenant_id, account_id, spec_id, source_id, opens_at, revision),
    FOREIGN KEY(tenant_id, account_id) REFERENCES account
);

ALTER TABLE synthetic_closed_bar ENABLE ROW LEVEL SECURITY;
ALTER TABLE synthetic_closed_bar FORCE ROW LEVEL SECURITY;
CREATE POLICY scoped ON synthetic_closed_bar
    USING (tenant_id = ta.tenant_key() AND account_id = ta.account_key() AND ta.authorized())
    WITH CHECK (tenant_id = ta.tenant_key() AND account_id = ta.account_key() AND ta.authorized());

DO $$ BEGIN
    EXECUTE format('GRANT SELECT, INSERT ON ta.synthetic_closed_bar TO %I', current_database()||'_app');
END $$;
