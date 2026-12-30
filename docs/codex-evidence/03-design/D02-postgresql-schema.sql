-- D02 design specimen for an empty PostgreSQL 16+ database. Do not run as a migration.
-- Install once per execution mode under a dedicated DDL owner. Runtime roles own no objects.
BEGIN;
CREATE SCHEMA ta;
REVOKE ALL ON SCHEMA ta FROM PUBLIC;
SET LOCAL search_path = ta, pg_catalog;
CREATE TYPE mode_code AS ENUM ('BACKTEST','PAPER','SANDBOX','LIVE');
-- Unconstrained numeric plus checks avoids implicit typmod rounding at INSERT.
CREATE DOMAIN amount AS numeric CHECK (VALUE > -1e20 AND VALUE < 1e20 AND scale(VALUE) <= 18);
CREATE DOMAIN pos_amount AS amount CHECK (VALUE > 0);
CREATE DOMAIN digest_hex AS text CHECK (VALUE ~ '^[0-9a-f]{64}$');
CREATE TABLE environment (singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 mode mode_code NOT NULL UNIQUE CHECK(mode <> 'LIVE'));
-- Deployment owner seeds exactly one permitted mode. Missing environment blocks account creation.


-- Organization boundary. Suspension denies admission.
CREATE TABLE tenant (
  tenant_id uuid,
  state text NOT NULL CHECK(state IN ('active','suspended','closed')),
  PRIMARY KEY (tenant_id)
);

-- Curated application permission.
CREATE TABLE permission (
  code text,
  PRIMARY KEY (code)
);

-- Tenant-local verified subject. Email is display metadata.
CREATE TABLE member (
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid,
  issuer text NOT NULL,
  subject text NOT NULL,
  state text NOT NULL CHECK(state IN ('active','revoked')),
  UNIQUE(tenant_id,issuer,subject),
  PRIMARY KEY (tenant_id, user_id)
);

-- Tenant-specific named role.
CREATE TABLE app_role (
  tenant_id uuid NOT NULL REFERENCES tenant,
  role_id uuid,
  name text NOT NULL,
  UNIQUE(tenant_id,name),
  PRIMARY KEY (tenant_id, role_id)
);

-- Permission assignment.
CREATE TABLE role_permission (
  tenant_id uuid NOT NULL REFERENCES tenant,
  role_id uuid,
  permission_code text REFERENCES permission,
  FOREIGN KEY(tenant_id,role_id) REFERENCES app_role,
  PRIMARY KEY (tenant_id, role_id, permission_code)
);

-- Membership authorization.
CREATE TABLE member_role (
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid,
  role_id uuid,
  FOREIGN KEY(tenant_id,user_id) REFERENCES member,
  FOREIGN KEY(tenant_id,role_id) REFERENCES app_role,
  PRIMARY KEY (tenant_id, user_id, role_id)
);

-- Posting unit, including crypto. Quantum may differ from display precision.
CREATE TABLE currency (
  ccy text,
  quantum pos_amount NOT NULL,
  PRIMARY KEY (ccy)
);

-- Trusted registration ID and adapter revision.
CREATE TABLE provider (
  provider_id text,
  adapter_revision text NOT NULL,
  PRIMARY KEY (provider_id)
);

-- Immutable calendar revision including sessions, holidays and timezone.
CREATE TABLE calendar (
  calendar_id uuid,
  zone_name text NOT NULL,
  rules_hash digest_hex NOT NULL,
  sessions jsonb NOT NULL,
  PRIMARY KEY (calendar_id)
);

-- Canonical economic instrument, independent of vendor symbol.
CREATE TABLE instrument (
  instrument_id uuid,
  market text NOT NULL CHECK(market IN ('crypto','metals','oil','sp500','sensex')),
  kind text NOT NULL CHECK(kind IN ('spot','equity','future','perpetual','index')),
  economic_id text NOT NULL UNIQUE,
  PRIMARY KEY (instrument_id)
);

-- Immutable instrument terms. New revision gets a new ID.
CREATE TABLE contract_spec (
  spec_id uuid,
  instrument_id uuid NOT NULL REFERENCES instrument,
  revision integer NOT NULL CHECK(revision>0),
  calendar_id uuid NOT NULL REFERENCES calendar,
  quantity_unit text NOT NULL,
  lot_step pos_amount NOT NULL,
  tick pos_amount NOT NULL,
  multiplier pos_amount NOT NULL,
  payoff text NOT NULL CHECK(payoff IN ('cash','linear','inverse','reference')),
  allow_negative_price boolean NOT NULL,
  quote_ccy text NOT NULL REFERENCES currency,
  settle_ccy text NOT NULL REFERENCES currency,
  expiry timestamptz,
  terms_hash digest_hex NOT NULL,
  UNIQUE(instrument_id,revision),
  PRIMARY KEY (spec_id)
);

-- Versioned product and environment evidence. Only verified eligible combinations may execute.
CREATE TABLE capability (
  cap_id uuid,
  provider_id text NOT NULL REFERENCES provider,
  mode mode_code NOT NULL,
  spec_id uuid NOT NULL REFERENCES contract_spec,
  venue_product text NOT NULL,
  revision integer NOT NULL CHECK(revision>0),
  state text NOT NULL CHECK(state IN ('unverified','verified','withdrawn')),
  features jsonb NOT NULL,
  evidence_hash digest_hex,
  CHECK(state<>'verified' OR evidence_hash IS NOT NULL),
  UNIQUE(provider_id,mode,venue_product,revision),
  PRIMARY KEY (cap_id)
);

-- Stable catalogue ID.
CREATE TABLE family (
  family_id text,
  name text NOT NULL UNIQUE,
  PRIMARY KEY (family_id)
);

-- Immutable implementation + parameter schema.
CREATE TABLE strategy_version (
  strategy_id uuid,
  family_id text NOT NULL REFERENCES family,
  version text NOT NULL,
  code_hash digest_hex NOT NULL,
  parameter_schema jsonb NOT NULL,
  UNIQUE(family_id,version),
  PRIMARY KEY (strategy_id)
);

-- Immutable licensed dataset manifest. Content-addressed private reference.
CREATE TABLE manifest (
  tenant_id uuid NOT NULL REFERENCES tenant,
  manifest_id uuid,
  content_hash digest_hex NOT NULL,
  archive_ref text NOT NULL,
  as_of timestamptz NOT NULL,
  entitlement_ref text NOT NULL,
  lineage jsonb NOT NULL,
  UNIQUE(tenant_id,content_hash),
  PRIMARY KEY (tenant_id, manifest_id)
);

-- Validated immutable parameters.
CREATE TABLE strategy_config (
  tenant_id uuid NOT NULL REFERENCES tenant,
  config_id uuid,
  strategy_id uuid NOT NULL REFERENCES strategy_version,
  params jsonb NOT NULL,
  config_hash digest_hex NOT NULL,
  UNIQUE(tenant_id,strategy_id,config_hash),
  PRIMARY KEY (tenant_id, config_id)
);

-- Evidence per candidate, instrument, timeframe and strategy config.
CREATE TABLE qualification (
  tenant_id uuid NOT NULL REFERENCES tenant,
  qualification_id uuid,
  config_id uuid NOT NULL,
  candidate_id text NOT NULL,
  spec_id uuid NOT NULL REFERENCES contract_spec,
  timeframe text NOT NULL,
  manifest_id uuid NOT NULL,
  stage text NOT NULL CHECK(stage IN ('specified','backtested','validated','paper_tested','approved','rejected','retired')),
  evidence_hash digest_hex NOT NULL,
  recorded_at timestamptz NOT NULL,
  FOREIGN KEY(tenant_id,config_id) REFERENCES strategy_config,
  FOREIGN KEY(tenant_id,manifest_id) REFERENCES manifest,
  PRIMARY KEY (tenant_id, qualification_id)
);

-- Canonical serialization root. Fingerprint identifies verified external account or unique simulator/run wallet.
CREATE TABLE account (
  tenant_id uuid NOT NULL REFERENCES tenant,
  account_id uuid,
  mode mode_code NOT NULL REFERENCES environment(mode),
  provider_id text NOT NULL REFERENCES provider,
  identity_fingerprint digest_hex NOT NULL,
  position_mode text NOT NULL CHECK(position_mode IN ('netted','hedged')),
  base_ccy text NOT NULL REFERENCES currency,
  state text NOT NULL CHECK(state IN ('pending','ready','paused','draining','blocked','disconnected')),
  version bigint NOT NULL DEFAULT 0 CHECK(version>=0),
  next_event bigint NOT NULL DEFAULT 1 CHECK(next_event>0),
  match_generation bigint NOT NULL DEFAULT 1 CHECK(match_generation>0),
  UNIQUE(mode,provider_id,identity_fingerprint),
  UNIQUE(tenant_id,account_id,mode),
  PRIMARY KEY (tenant_id, account_id)
);

-- Explicit account authority within tenant.
CREATE TABLE account_grant (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  user_id uuid,
  FOREIGN KEY(tenant_id,user_id) REFERENCES member,
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, user_id)
);

-- Several connections may reference one verified account.
CREATE TABLE connection (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  connection_id uuid,
  owner_id uuid NOT NULL,
  state text NOT NULL CHECK(state IN ('pending','active','draining','revoked')),
  FOREIGN KEY(tenant_id,owner_id) REFERENCES member,
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, connection_id)
);

-- Opaque reference to envelope-encrypted secret in scoped secret store. Sandbox-only binding.
CREATE TABLE credential_ref (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  ref_id uuid,
  connection_id uuid NOT NULL,
  mode mode_code NOT NULL CHECK(mode='SANDBOX'),
  secret_locator text NOT NULL,
  key_version text NOT NULL,
  revoked_at timestamptz,
  FOREIGN KEY(tenant_id,account_id,mode) REFERENCES account(tenant_id,account_id,mode),
  FOREIGN KEY (tenant_id, account_id, connection_id) REFERENCES connection (tenant_id, account_id, connection_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, ref_id)
);

-- Desired state commands and independently reported runtime.
CREATE TABLE bot (
  display_name text,
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  bot_id uuid,
  config_id uuid NOT NULL,
  spec_id uuid NOT NULL REFERENCES contract_spec,
  desired text NOT NULL CHECK(desired IN ('running','paused','stopped')),
  runtime text NOT NULL CHECK(runtime IN ('stopped','starting','running','paused','draining','blocked')),
  revision bigint NOT NULL CHECK(revision>=0),
  FOREIGN KEY(tenant_id,config_id) REFERENCES strategy_config,
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, bot_id)
);

-- Monotonic input cursor per run. Fenced update.
CREATE TABLE checkpoint (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  bot_id uuid,
  run_id uuid,
  bar_seq bigint NOT NULL,
  state jsonb NOT NULL,
  epoch bigint NOT NULL,
  FOREIGN KEY (tenant_id, account_id, bot_id) REFERENCES bot (tenant_id, account_id, bot_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, bot_id, run_id)
);

-- Final-bar facts and deterministic intent target or no-trade reason.
CREATE TABLE strategy_decision (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  decision_id uuid,
  bot_id uuid NOT NULL,
  run_id uuid NOT NULL,
  bar_seq bigint NOT NULL,
  config_id uuid NOT NULL,
  target_lots bigint,
  reason text NOT NULL,
  input_hash digest_hex NOT NULL,
  decided_at timestamptz NOT NULL,
  UNIQUE(tenant_id,account_id,bot_id,run_id,bar_seq),
  FOREIGN KEY(tenant_id,config_id) REFERENCES strategy_config,
  FOREIGN KEY (tenant_id, account_id, bot_id, run_id) REFERENCES checkpoint (tenant_id, account_id, bot_id, run_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, decision_id)
);

-- Immutable account limits, per-bot allocation rules and base currency limits.
CREATE TABLE risk_policy (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  policy_id uuid,
  revision integer NOT NULL CHECK(revision>0),
  limits jsonb NOT NULL,
  effective_at timestamptz NOT NULL,
  UNIQUE(tenant_id,account_id,revision),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, policy_id)
);

-- Assigned ceiling in currency. Account-level ceiling belongs to risk policy.
CREATE TABLE budget (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  bot_id uuid,
  ccy text REFERENCES currency,
  ceiling amount NOT NULL CHECK(ceiling>=0),
  FOREIGN KEY (tenant_id, account_id, bot_id) REFERENCES bot (tenant_id, account_id, bot_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, bot_id, ccy)
);

-- Request identity and immutable decision at locked account snapshot.
CREATE TABLE risk_decision (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  risk_id uuid,
  request_key text NOT NULL,
  payload_hash digest_hex NOT NULL,
  policy_id uuid NOT NULL,
  account_version bigint NOT NULL,
  allowed boolean NOT NULL,
  reason text NOT NULL,
  snapshot_hash digest_hex NOT NULL,
  decided_at timestamptz NOT NULL,
  UNIQUE(tenant_id,account_id,request_key),
  UNIQUE(tenant_id,account_id,risk_id,allowed),
  FOREIGN KEY (tenant_id, account_id, policy_id) REFERENCES risk_policy (tenant_id, account_id, policy_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, risk_id)
);

-- Approved normalized parent. Every path including protective exits uses this row.
CREATE TABLE intent (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  intent_id uuid,
  risk_id uuid NOT NULL,
  allowed boolean NOT NULL DEFAULT true CHECK(allowed),
  spec_id uuid NOT NULL REFERENCES contract_spec,
  side smallint NOT NULL CHECK(side IN (-1,1)),
  lots bigint NOT NULL CHECK(lots>0),
  leg text NOT NULL,
  reduce_only boolean NOT NULL,
  order_terms jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE(tenant_id,account_id,risk_id),
  UNIQUE(tenant_id,account_id,intent_id,spec_id),
  FOREIGN KEY (tenant_id, account_id, risk_id, allowed) REFERENCES risk_decision (tenant_id, account_id, risk_id, allowed),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, intent_id)
);

-- Immutable demand and stable attribution tie-break. Null bot denotes manual owner.
CREATE TABLE child_plan (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  intent_id uuid,
  child_id uuid,
  bot_id uuid,
  decision_id uuid,
  planned_lots bigint NOT NULL CHECK(planned_lots>0),
  FOREIGN KEY (tenant_id, account_id, intent_id) REFERENCES intent (tenant_id, account_id, intent_id),
  FOREIGN KEY (tenant_id, account_id, bot_id) REFERENCES bot (tenant_id, account_id, bot_id),
  FOREIGN KEY (tenant_id, account_id, decision_id) REFERENCES strategy_decision (tenant_id, account_id, decision_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, intent_id, child_id)
);

-- Cash/margin quantity in native currency or reserved close lots per leg.
CREATE TABLE reservation (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  reserve_id uuid,
  intent_id uuid NOT NULL,
  kind text NOT NULL CHECK(kind IN ('cash','margin','exit_lots')),
  ccy text REFERENCES currency,
  initial pos_amount NOT NULL,
  remaining amount NOT NULL CHECK(remaining>=0 AND remaining<=initial),
  CHECK((kind='exit_lots')=(ccy IS NULL)),
  CHECK(kind<>'exit_lots' OR (initial=trunc(initial) AND remaining=trunc(remaining))),
  FOREIGN KEY (tenant_id, account_id, intent_id) REFERENCES intent (tenant_id, account_id, intent_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, reserve_id)
);

-- One immutable client submission identity per intent. Replacements require fresh approved intent.
CREATE TABLE venue_order (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  order_id uuid,
  intent_id uuid NOT NULL,
  spec_id uuid NOT NULL,
  client_id text NOT NULL,
  venue_id text,
  state text NOT NULL CHECK(state IN ('ready','submitting','unknown','open','partial','filled','cancel_pending','canceled','expired','rejected')),
  epoch bigint NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE(tenant_id,account_id,intent_id),
  UNIQUE(tenant_id,account_id,client_id),
  UNIQUE(tenant_id,account_id,order_id,spec_id),
  FOREIGN KEY (tenant_id, account_id, intent_id, spec_id) REFERENCES intent (tenant_id, account_id, intent_id, spec_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, order_id)
);

-- Idempotent command, terminal status requires venue reconciliation.
CREATE TABLE cancel_request (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  cancel_id uuid,
  order_id uuid NOT NULL,
  state text NOT NULL CHECK(state IN ('pending','acknowledged','unknown','confirmed','failed')),
  requested_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, account_id, order_id) REFERENCES venue_order (tenant_id, account_id, order_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, cancel_id)
);

-- Scoped recovery and evidence cursor.
CREATE TABLE reconcile (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  case_id uuid,
  order_id uuid,
  state text NOT NULL CHECK(state IN ('open','investigating','resolved')),
  reason text NOT NULL,
  source_cursor text,
  observed_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, account_id, order_id) REFERENCES venue_order (tenant_id, account_id, order_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, case_id)
);

-- Normalized execution fact. Source key includes venue-specific scope. Nullable order for external fills.
CREATE TABLE fill (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  fill_id uuid,
  source_key text NOT NULL,
  order_id uuid,
  spec_id uuid NOT NULL REFERENCES contract_spec,
  side smallint NOT NULL CHECK(side IN (-1,1)),
  lots bigint NOT NULL CHECK(lots>0),
  price amount NOT NULL,
  leg text NOT NULL,
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL,
  UNIQUE(tenant_id,account_id,source_key),
  FOREIGN KEY (tenant_id, account_id, order_id, spec_id) REFERENCES venue_order (tenant_id, account_id, order_id, spec_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, fill_id)
);

-- Actual filled lots per child or explicit external bucket.
CREATE TABLE fill_alloc (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  fill_id uuid,
  slice_id uuid,
  intent_id uuid,
  child_id uuid,
  bucket text NOT NULL CHECK(bucket IN ('child','unattributed')),
  lots bigint NOT NULL CHECK(lots>0),
  CHECK((bucket='child' AND intent_id IS NOT NULL AND child_id IS NOT NULL) OR
        (bucket='unattributed' AND intent_id IS NULL AND child_id IS NULL)),
  FOREIGN KEY (tenant_id, account_id, fill_id) REFERENCES fill (tenant_id, account_id, fill_id),
  FOREIGN KEY (tenant_id, account_id, intent_id, child_id) REFERENCES child_plan (tenant_id, account_id, intent_id, child_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, fill_id, slice_id)
);

-- Signed charge per fill per currency. Negative means rebate.
CREATE TABLE fill_fee (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  fill_id uuid,
  ccy text REFERENCES currency,
  charge amount NOT NULL,
  FOREIGN KEY (tenant_id, account_id, fill_id) REFERENCES fill (tenant_id, account_id, fill_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, fill_id, ccy)
);

-- Exact conserved fee share.
CREATE TABLE fee_alloc (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  fill_id uuid,
  slice_id uuid,
  ccy text,
  charge amount NOT NULL,
  FOREIGN KEY (tenant_id, account_id, fill_id, ccy) REFERENCES fill_fee (tenant_id, account_id, fill_id, ccy),
  FOREIGN KEY (tenant_id, account_id, fill_id, slice_id) REFERENCES fill_alloc (tenant_id, account_id, fill_id, slice_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, fill_id, slice_id, ccy)
);

-- Rebuildable signed net or specific hedge leg.
CREATE TABLE position (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  instrument_id uuid REFERENCES instrument,
  leg text,
  signed_lots bigint NOT NULL,
  cost amount NOT NULL,
  asof_seq bigint NOT NULL,
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, instrument_id, leg)
);

-- Rebuildable FIFO attributed opening lots. Source fill supplies direction, price and terms.
CREATE TABLE open_lot (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  fill_id uuid,
  slice_id uuid,
  remaining_lots bigint NOT NULL CHECK(remaining_lots>=0),
  remaining_basis amount NOT NULL,
  FOREIGN KEY (tenant_id, account_id, fill_id, slice_id) REFERENCES fill_alloc (tenant_id, account_id, fill_id, slice_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, fill_id, slice_id)
);

-- Rebuildable valuation snapshot with missing/stale marks represented explicitly.
CREATE TABLE portfolio_mark (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  asof_seq bigint,
  at_time timestamptz NOT NULL,
  equity_base amount,
  unrealized_base amount,
  quality text NOT NULL CHECK(quality IN ('fresh','stale','incomplete')),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, asof_seq)
);

-- Immutable rate in units of to currency per one from currency.
CREATE TABLE fx_fix (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  fix_id uuid,
  from_ccy text NOT NULL REFERENCES currency,
  to_ccy text NOT NULL REFERENCES currency,
  rate pos_amount NOT NULL,
  source text NOT NULL,
  as_of timestamptz NOT NULL,
  CHECK(from_ccy<>to_ccy),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, fix_id)
);

-- Sealed immutable header. Insert lines before header in same transaction.
CREATE TABLE journal (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  journal_id uuid,
  source_key text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('opening','deposit','withdrawal','reserve','release','trade','fee','funding','financing','fx','settlement','correction')),
  fill_id uuid,
  reverses uuid,
  effective_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL,
  UNIQUE(tenant_id,account_id,source_key),
  UNIQUE(tenant_id,account_id,reverses),
  CHECK((kind='correction')=(reverses IS NOT NULL)),
  CHECK(reverses IS DISTINCT FROM journal_id),
  FOREIGN KEY (tenant_id, account_id, fill_id) REFERENCES fill (tenant_id, account_id, fill_id),
  FOREIGN KEY (tenant_id, account_id, reverses) REFERENCES journal (tenant_id, account_id, journal_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, journal_id)
);

-- Signed debit positive, credit negative in native currency at booked quantum.
CREATE TABLE posting (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  journal_id uuid,
  line_no integer CHECK(line_no>0),
  book text NOT NULL CHECK(book IN ('available','reserved','collateral','inventory','external','realized','fees','funding','financing','fx_clearing','rounding')),
  ccy text NOT NULL REFERENCES currency,
  delta amount NOT NULL CHECK(delta<>0),
  fix_id uuid,
  FOREIGN KEY (tenant_id, account_id, fix_id) REFERENCES fx_fix (tenant_id, account_id, fix_id),
  FOREIGN KEY (tenant_id, account_id, journal_id) REFERENCES journal (tenant_id, account_id, journal_id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, journal_id, line_no)
);

-- Immutable strategy, data, simulator, costs, seed, calendar and clock manifest.
CREATE TABLE experiment (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  experiment_id uuid,
  manifest_id uuid NOT NULL,
  config_id uuid NOT NULL,
  run_hash digest_hex NOT NULL,
  assumptions jsonb NOT NULL,
  FOREIGN KEY(tenant_id,manifest_id) REFERENCES manifest,
  FOREIGN KEY(tenant_id,config_id) REFERENCES strategy_config,
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, experiment_id)
);

-- One isolated BACKTEST wallet per run, even on retry.
CREATE TABLE backtest (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  run_id uuid,
  experiment_id uuid NOT NULL,
  mode mode_code NOT NULL CHECK(mode='BACKTEST'),
  state text NOT NULL CHECK(state IN ('queued','running','canceled','failed','complete')),
  UNIQUE(tenant_id,account_id),
  FOREIGN KEY(tenant_id,account_id,mode) REFERENCES account(tenant_id,account_id,mode),
  FOREIGN KEY (tenant_id, account_id, experiment_id) REFERENCES experiment (tenant_id, account_id, experiment_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, run_id)
);

-- Verified immutable output reference at completion.
CREATE TABLE run_result (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  run_id uuid,
  result_hash digest_hex NOT NULL,
  archive_ref text NOT NULL,
  metrics jsonb NOT NULL,
  FOREIGN KEY (tenant_id, account_id, run_id) REFERENCES backtest (tenant_id, account_id, run_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, run_id)
);

-- Due work item with claim epoch and lease. Target key identifies durable work.
CREATE TABLE job (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  job_id uuid,
  lane text NOT NULL,
  work_key text NOT NULL,
  due_at timestamptz NOT NULL,
  state text NOT NULL CHECK(state IN ('ready','leased','done','dead')),
  epoch bigint NOT NULL DEFAULT 0 CHECK(epoch>=0),
  holder uuid,
  expires_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),
  CHECK((state='leased' AND holder IS NOT NULL AND expires_at IS NOT NULL) OR
        (state<>'leased' AND holder IS NULL AND expires_at IS NULL)),
  UNIQUE(tenant_id,account_id,lane,work_key),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, job_id)
);

-- Immutable committed event, monotonic sequence per account.
CREATE TABLE outbox (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  seq bigint CHECK(seq>0),
  event_id uuid NOT NULL UNIQUE,
  event_type text NOT NULL,
  schema_version integer NOT NULL CHECK(schema_version>0),
  recorded_at timestamptz NOT NULL,
  payload jsonb NOT NULL,
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, seq)
);

-- Idempotent durable receipt. External and internal event identities namespaced by consumer.
CREATE TABLE inbox (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  consumer text,
  event_id text,
  received_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, consumer, event_id)
);

-- Highest contiguous committed sequence for each subscription.
CREATE TABLE relay_cursor (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  consumer text,
  last_seq bigint NOT NULL CHECK(last_seq>=0),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, consumer)
);

-- Append-only sanitized actor/action trail independent of telemetry.
CREATE TABLE audit (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  audit_id uuid,
  actor_ref text NOT NULL,
  action text NOT NULL,
  correlation_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL,
  reason text NOT NULL,
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, audit_id)
);

-- Provenance, mapping or quarantine. No raw legacy payload.
CREATE TABLE migration_map (
  tenant_id uuid NOT NULL REFERENCES tenant,
  collection text,
  legacy_id text,
  target_type text,
  target_id uuid,
  disposition text NOT NULL CHECK(disposition IN ('mapped','quarantined','archive_only')),
  reason text NOT NULL,
  source_digest digest_hex NOT NULL,
  CHECK(disposition<>'mapped' OR target_id IS NOT NULL),
  PRIMARY KEY (tenant_id, collection, legacy_id)
);

-- Full execution reversal. Corrected fill has its own execution revision and source identity.
CREATE TABLE fill_bust (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  bust_id uuid,
  fill_id uuid NOT NULL,
  reason text NOT NULL,
  source_key text NOT NULL,
  recorded_at timestamptz NOT NULL,
  UNIQUE(tenant_id,account_id,fill_id),
  UNIQUE(tenant_id,account_id,source_key),
  FOREIGN KEY (tenant_id, account_id, fill_id) REFERENCES fill (tenant_id, account_id, fill_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, bust_id)
);

-- Durable account/worker resource fencing independent of individual queued job.
CREATE TABLE risk_stream (
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  stream_key text,
  holder uuid NOT NULL,
  epoch bigint NOT NULL CHECK(epoch>0),
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, stream_key)
);

-- Append-only FIFO close attribution and consumed basis. Reverse via source bust/replay.
CREATE TABLE lot_match (
  generation bigint NOT NULL CHECK(generation>0),
  tenant_id uuid NOT NULL,
  account_id uuid NOT NULL,
  close_fill uuid,
  close_slice uuid,
  open_fill uuid,
  open_slice uuid,
  lots bigint NOT NULL CHECK(lots>0),
  basis amount NOT NULL,
  realized amount NOT NULL,
  FOREIGN KEY (tenant_id, account_id, close_fill, close_slice) REFERENCES fill_alloc (tenant_id, account_id, fill_id, slice_id),
  FOREIGN KEY (tenant_id, account_id, open_fill, open_slice) REFERENCES fill_alloc (tenant_id, account_id, fill_id, slice_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES account,
  PRIMARY KEY (tenant_id, account_id, generation, close_fill, close_slice, open_fill, open_slice)
);

-- Product-specific limits are additionally versioned in limits. Account base currency
-- supplies units for the two absolute caps. Reject unrecognized policy shapes.
ALTER TABLE risk_policy ADD COLUMN max_gross_base pos_amount NOT NULL,
 ADD COLUMN max_loss_base pos_amount NOT NULL, ADD COLUMN max_leverage pos_amount NOT NULL;
-- Split holds by leg/beneficiary under the account transaction.
ALTER TABLE reservation ADD COLUMN child_id uuid NOT NULL,
 ADD FOREIGN KEY(tenant_id,account_id,intent_id,child_id) REFERENCES child_plan;
-- Independently verified opening inventory, never represented as a fabricated historic fill.
CREATE TABLE opening_lot (
 tenant_id uuid NOT NULL, account_id uuid NOT NULL, opening_id uuid NOT NULL,
 bot_id uuid, spec_id uuid NOT NULL REFERENCES contract_spec, leg text NOT NULL,
 signed_lots bigint NOT NULL CHECK(signed_lots<>0), basis amount NOT NULL,
 as_of timestamptz NOT NULL, evidence_hash digest_hex NOT NULL,
 PRIMARY KEY(tenant_id,account_id,opening_id), FOREIGN KEY(tenant_id,account_id) REFERENCES account,
 FOREIGN KEY(tenant_id,account_id,bot_id) REFERENCES bot);
-- Matches can consume either a migrated opening position or a new execution lot.
CREATE TABLE opening_match (
 generation bigint NOT NULL CHECK(generation>0),
 tenant_id uuid NOT NULL, account_id uuid NOT NULL, opening_id uuid NOT NULL,
 close_fill uuid NOT NULL, close_slice uuid NOT NULL, lots bigint NOT NULL CHECK(lots>0),
 basis amount NOT NULL, realized amount NOT NULL,
 PRIMARY KEY(tenant_id,account_id,generation,opening_id,close_fill,close_slice),
 FOREIGN KEY(tenant_id,account_id,opening_id) REFERENCES opening_lot,
 FOREIGN KEY(tenant_id,account_id,close_fill,close_slice) REFERENCES fill_alloc);
CREATE TABLE settlement_fact (
 tenant_id uuid NOT NULL, account_id uuid NOT NULL, journal_id uuid NOT NULL,
 spec_id uuid NOT NULL REFERENCES contract_spec, leg text NOT NULL,
 basis_price amount NOT NULL, settled_price amount NOT NULL, signed_lots bigint NOT NULL,
 venue_ref text NOT NULL, effective_at timestamptz NOT NULL,
 PRIMARY KEY(tenant_id,account_id,journal_id),
 FOREIGN KEY(tenant_id,account_id,journal_id) REFERENCES journal DEFERRABLE INITIALLY DEFERRED);
-- A receipt can precede complete execution history. Conflicting evidence remains scoped
-- and redacted while a reconciliation case is open; never store raw provider responses.
ALTER TABLE reconcile ADD COLUMN evidence_hash digest_hex,
 ADD COLUMN expected_cumulative_lots bigint CHECK(expected_cumulative_lots>=0);
CREATE FUNCTION guard_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (NEW.tenant_id,NEW.account_id,NEW.mode,NEW.provider_id,NEW.identity_fingerprint,NEW.position_mode,NEW.base_ccy)
 IS DISTINCT FROM
 (OLD.tenant_id,OLD.account_id,OLD.mode,OLD.provider_id,OLD.identity_fingerprint,OLD.position_mode,OLD.base_ccy)
 THEN RAISE EXCEPTION 'account identity is immutable'; END IF; RETURN NEW;
END $$;
CREATE TRIGGER stable_account BEFORE UPDATE ON account FOR EACH ROW EXECUTE FUNCTION guard_identity();

CREATE INDEX job_due ON job(tenant_id,lane,due_at,account_id,job_id) WHERE state='ready';
CREATE INDEX job_expired ON job(tenant_id,lane,expires_at) WHERE state='leased';
CREATE INDEX open_orders ON venue_order(tenant_id,account_id,updated_at,order_id)
 WHERE state IN ('submitting','unknown','open','partial','cancel_pending');
CREATE INDEX fills_page ON fill(tenant_id,account_id,occurred_at DESC,fill_id DESC);
CREATE INDEX journal_source_fill ON journal(tenant_id,account_id,fill_id) WHERE fill_id IS NOT NULL;
CREATE INDEX active_reserve ON reservation(tenant_id,account_id,ccy) WHERE remaining>0;
CREATE INDEX fill_by_order ON fill(tenant_id,account_id,order_id);
CREATE INDEX child_by_bot ON child_plan(tenant_id,account_id,bot_id);
CREATE INDEX alloc_by_child ON fill_alloc(tenant_id,account_id,intent_id,child_id);
CREATE INDEX postings_by_unit ON posting(tenant_id,account_id,ccy,book);
CREATE INDEX reconcile_open ON reconcile(tenant_id,account_id,observed_at) WHERE state<>'resolved';

-- Tie all lines to the same writing transaction as the journal header. Even a balanced
-- pair cannot be appended later. tx_id is generated by triggers, never supplied by the caller.
ALTER TABLE journal ADD COLUMN tx_id text NOT NULL;
ALTER TABLE posting ADD COLUMN tx_id text NOT NULL;
ALTER TABLE journal ADD UNIQUE(tenant_id,account_id,journal_id,tx_id);
ALTER TABLE posting ADD FOREIGN KEY(tenant_id,account_id,journal_id,tx_id)
 REFERENCES journal(tenant_id,account_id,journal_id,tx_id) DEFERRABLE INITIALLY DEFERRED;
CREATE FUNCTION stamp_tx() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,ta AS $$
BEGIN NEW.tx_id := pg_current_xact_id()::text; RETURN NEW; END $$;
CREATE TRIGGER stamp BEFORE INSERT ON journal FOR EACH ROW EXECUTE FUNCTION stamp_tx();
CREATE TRIGGER stamp BEFORE INSERT ON posting FOR EACH ROW EXECUTE FUNCTION stamp_tx();
CREATE FUNCTION check_book() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,ta AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM posting WHERE (tenant_id,account_id,journal_id)=(NEW.tenant_id,NEW.account_id,NEW.journal_id))
 OR EXISTS(SELECT FROM posting WHERE (tenant_id,account_id,journal_id)=(NEW.tenant_id,NEW.account_id,NEW.journal_id)
 GROUP BY ccy HAVING sum(delta)<>0) THEN RAISE EXCEPTION 'unbalanced journal'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER sealed_balanced AFTER INSERT ON journal DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION check_book();
CREATE FUNCTION check_quantum() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,ta AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM currency WHERE ccy=NEW.ccy AND mod(NEW.delta,quantum)=0)
 THEN RAISE EXCEPTION 'posting quantum mismatch'; END IF; RETURN NEW;
END $$;
CREATE TRIGGER quantum BEFORE INSERT ON posting FOR EACH ROW EXECUTE FUNCTION check_quantum();
CREATE FUNCTION check_fill() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,ta AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM contract_spec WHERE spec_id=NEW.spec_id AND mod(NEW.price,tick)=0
 AND (allow_negative_price OR NEW.price>=0) AND (payoff<>'inverse' OR NEW.price>0))
 THEN RAISE EXCEPTION 'invalid execution price'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER fill_terms BEFORE INSERT ON fill FOR EACH ROW EXECUTE FUNCTION check_fill();

CREATE FUNCTION allocation_totals() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,ta AS $$
DECLARE f fill%ROWTYPE;
BEGIN
 SELECT * INTO STRICT f FROM fill WHERE (tenant_id,account_id,fill_id)=(NEW.tenant_id,NEW.account_id,NEW.fill_id);
 IF f.lots<>(SELECT coalesce(sum(lots),0) FROM fill_alloc WHERE (tenant_id,account_id,fill_id)=(f.tenant_id,f.account_id,f.fill_id))
 OR EXISTS(SELECT FROM fill_fee c WHERE (c.tenant_id,c.account_id,c.fill_id)=(f.tenant_id,f.account_id,f.fill_id)
 AND c.charge<>(SELECT coalesce(sum(x.charge),0) FROM fee_alloc x
 WHERE (x.tenant_id,x.account_id,x.fill_id,x.ccy)=(c.tenant_id,c.account_id,c.fill_id,c.ccy)))
 THEN RAISE EXCEPTION 'allocation mismatch'; END IF;
 IF EXISTS(SELECT FROM fill_alloc x WHERE (x.tenant_id,x.account_id,x.fill_id)=(f.tenant_id,f.account_id,f.fill_id)
 AND x.bucket='child' AND NOT EXISTS (SELECT FROM venue_order o WHERE
 (o.tenant_id,o.account_id,o.order_id,o.intent_id)=(f.tenant_id,f.account_id,f.order_id,x.intent_id)))
 THEN RAISE EXCEPTION 'allocation parent mismatch'; END IF;
 RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER allocated AFTER INSERT ON fill DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION allocation_totals();

CREATE CONSTRAINT TRIGGER allocated AFTER INSERT ON fill_alloc DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION allocation_totals();

CREATE CONSTRAINT TRIGGER allocated AFTER INSERT ON fill_fee DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION allocation_totals();

CREATE CONSTRAINT TRIGGER allocated AFTER INSERT ON fee_alloc DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION allocation_totals();

CREATE FUNCTION refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'append-only relation'; END $$;

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON manifest FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON strategy_config FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON qualification FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON strategy_decision FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON risk_policy FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON risk_decision FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON intent FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON child_plan FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON fill FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON fill_alloc FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON fill_fee FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON fee_alloc FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON fx_fix FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON journal FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON posting FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON experiment FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON run_result FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON outbox FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON inbox FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON audit FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON fill_bust FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON lot_match FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON contract_spec FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON calendar FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON strategy_version FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON currency FOR EACH ROW EXECUTE FUNCTION refuse_change();

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON environment FOR EACH ROW EXECUTE FUNCTION refuse_change();

-- Application establishes context after verifying tenant membership, before any private SQL.
-- Missing context returns NULL, malformed UUID fails closed. Never expose a runtime SQL login to end users.
CREATE FUNCTION request_tenant() RETURNS uuid LANGUAGE sql STABLE AS $$
 SELECT nullif(current_setting('ta.tenant',true),'')::uuid $$;

ALTER TABLE tenant ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON tenant USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE member ENABLE ROW LEVEL SECURITY;
ALTER TABLE member FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON member USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE app_role ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_role FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON app_role USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE role_permission ENABLE ROW LEVEL SECURITY;
ALTER TABLE role_permission FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON role_permission USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE member_role ENABLE ROW LEVEL SECURITY;
ALTER TABLE member_role FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON member_role USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE manifest ENABLE ROW LEVEL SECURITY;
ALTER TABLE manifest FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON manifest USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE strategy_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE strategy_config FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON strategy_config USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE qualification ENABLE ROW LEVEL SECURITY;
ALTER TABLE qualification FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON qualification USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE account ENABLE ROW LEVEL SECURITY;
ALTER TABLE account FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON account USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE account_grant ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_grant FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON account_grant USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE connection ENABLE ROW LEVEL SECURITY;
ALTER TABLE connection FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON connection USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE credential_ref ENABLE ROW LEVEL SECURITY;
ALTER TABLE credential_ref FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON credential_ref USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE bot ENABLE ROW LEVEL SECURITY;
ALTER TABLE bot FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON bot USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE checkpoint ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkpoint FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON checkpoint USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE strategy_decision ENABLE ROW LEVEL SECURITY;
ALTER TABLE strategy_decision FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON strategy_decision USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE risk_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE risk_policy FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON risk_policy USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE budget ENABLE ROW LEVEL SECURITY;
ALTER TABLE budget FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON budget USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE risk_decision ENABLE ROW LEVEL SECURITY;
ALTER TABLE risk_decision FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON risk_decision USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE intent ENABLE ROW LEVEL SECURITY;
ALTER TABLE intent FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON intent USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE child_plan ENABLE ROW LEVEL SECURITY;
ALTER TABLE child_plan FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON child_plan USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE reservation ENABLE ROW LEVEL SECURITY;
ALTER TABLE reservation FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON reservation USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE venue_order ENABLE ROW LEVEL SECURITY;
ALTER TABLE venue_order FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON venue_order USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE cancel_request ENABLE ROW LEVEL SECURITY;
ALTER TABLE cancel_request FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON cancel_request USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE reconcile ENABLE ROW LEVEL SECURITY;
ALTER TABLE reconcile FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON reconcile USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE fill ENABLE ROW LEVEL SECURITY;
ALTER TABLE fill FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON fill USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE fill_alloc ENABLE ROW LEVEL SECURITY;
ALTER TABLE fill_alloc FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON fill_alloc USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE fill_fee ENABLE ROW LEVEL SECURITY;
ALTER TABLE fill_fee FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON fill_fee USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE fee_alloc ENABLE ROW LEVEL SECURITY;
ALTER TABLE fee_alloc FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON fee_alloc USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE position ENABLE ROW LEVEL SECURITY;
ALTER TABLE position FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON position USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE open_lot ENABLE ROW LEVEL SECURITY;
ALTER TABLE open_lot FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON open_lot USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE portfolio_mark ENABLE ROW LEVEL SECURITY;
ALTER TABLE portfolio_mark FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON portfolio_mark USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE fx_fix ENABLE ROW LEVEL SECURITY;
ALTER TABLE fx_fix FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON fx_fix USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE journal ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON journal USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE posting ENABLE ROW LEVEL SECURITY;
ALTER TABLE posting FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON posting USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE experiment ENABLE ROW LEVEL SECURITY;
ALTER TABLE experiment FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON experiment USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE backtest ENABLE ROW LEVEL SECURITY;
ALTER TABLE backtest FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON backtest USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE run_result ENABLE ROW LEVEL SECURITY;
ALTER TABLE run_result FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON run_result USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE job ENABLE ROW LEVEL SECURITY;
ALTER TABLE job FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON job USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON outbox USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE inbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE inbox FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON inbox USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE relay_cursor ENABLE ROW LEVEL SECURITY;
ALTER TABLE relay_cursor FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON relay_cursor USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON audit USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE migration_map ENABLE ROW LEVEL SECURITY;
ALTER TABLE migration_map FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON migration_map USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE fill_bust ENABLE ROW LEVEL SECURITY;
ALTER TABLE fill_bust FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON fill_bust USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE risk_stream ENABLE ROW LEVEL SECURITY;
ALTER TABLE risk_stream FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON risk_stream USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE lot_match ENABLE ROW LEVEL SECURITY;
ALTER TABLE lot_match FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON lot_match USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());

ALTER TABLE opening_lot ENABLE ROW LEVEL SECURITY;
ALTER TABLE opening_lot FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON opening_lot USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON opening_lot FOR EACH ROW EXECUTE FUNCTION refuse_change();

ALTER TABLE opening_match ENABLE ROW LEVEL SECURITY;
ALTER TABLE opening_match FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON opening_match USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON opening_match FOR EACH ROW EXECUTE FUNCTION refuse_change();

ALTER TABLE settlement_fact ENABLE ROW LEVEL SECURITY;
ALTER TABLE settlement_fact FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON settlement_fact USING (tenant_id=ta.request_tenant()) WITH CHECK (tenant_id=ta.request_tenant());
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON settlement_fact FOR EACH ROW EXECUTE FUNCTION refuse_change();

-- Named NOLOGIN privilege bundles. Provisioning identities/membership is a separate reviewed operation.
CREATE ROLE ta_api NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE ta_executor NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE ta_research NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE ta_relay NOLOGIN NOSUPERUSER NOBYPASSRLS;
REVOKE ALL ON ALL TABLES IN SCHEMA ta FROM PUBLIC;
GRANT USAGE ON SCHEMA ta TO ta_api,ta_executor,ta_research,ta_relay;
GRANT SELECT ON instrument,contract_spec,calendar,currency,family,strategy_version,capability TO ta_api,ta_executor,ta_research;
GRANT SELECT ON member,member_role,role_permission,account_grant,bot,venue_order,fill,position,portfolio_mark TO ta_api;
GRANT SELECT ON outbox TO ta_relay;
GRANT SELECT,INSERT,UPDATE ON relay_cursor TO ta_relay;
GRANT SELECT ON manifest,experiment,backtest TO ta_research;
-- Scope grants to one environment. Mutation commands must be supplied by R05/R09/R10/R12
-- as reviewed, parameterized routines with dedicated non-owner, non-bypass execution roles.
-- No general-purpose direct financial write or secret-read grants to clients.
COMMIT;
