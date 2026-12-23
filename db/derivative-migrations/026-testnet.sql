-- Forward migration of the TESTNET schema originally numbered 012.
create schema if not exists ta_testnet;
revoke all on schema ta_testnet from public;

create table if not exists ta_testnet.broker_account (
  tenant_id uuid not null,
  member_id uuid not null,
  provider text not null check (provider = 'delta-india'),
  environment text not null check (environment = 'india-testnet'),
  encrypted_credentials bytea not null,
  account_hint text not null,
  venue_user_id text,
  state text not null check (state in ('disconnected', 'connected', 'error', 'unauthorized')),
  last_verified_at timestamptz,
  last_error text,
  snapshot jsonb,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (tenant_id, member_id)
);

create table if not exists ta_testnet.bot (
  id uuid primary key,
  tenant_id uuid not null,
  member_id uuid not null,
  revision integer not null check (revision >= 1),
  state text not null check (state in ('stopped', 'running', 'paused', 'emergency_stopped')),
  instrument_id text not null,
  symbol text not null,
  strategy_id text not null,
  frame text not null,
  position_size text not null,
  max_position_size text not null,
  max_daily_loss text not null,
  stop_loss_pct text not null,
  take_profit_pct text not null,
  leverage text not null,
  cumulative_loss text not null default '0',
  last_signal jsonb,
  last_error text,
  updated_at timestamptz not null default clock_timestamp()
);

create unique index if not exists testnet_one_active_bot_per_instrument
  on ta_testnet.bot (tenant_id, member_id, instrument_id)
  where state in ('running', 'paused');

create table if not exists ta_testnet.intent (
  client_id text primary key check (client_id ~ '^[a-f0-9]{32}$'),
  bot_id uuid not null references ta_testnet.bot(id),
  tenant_id uuid not null,
  member_id uuid not null,
  instrument_id text not null,
  terms jsonb not null,
  reservation text not null,
  state text not null check (state in (
    'submitting', 'acknowledged', 'canceling', 'unknown',
    'observed_working', 'observed_filled', 'observed_canceled', 'discrepancy'
  )),
  venue_order_id text,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp()
);

create index if not exists testnet_intent_bot_idx
  on ta_testnet.intent (bot_id, created_at desc);

create table if not exists ta_testnet.event (
  sequence bigint generated always as identity primary key,
  client_id text not null references ta_testnet.intent(client_id),
  kind text not null check (kind in ('submitting', 'canceling', 'unknown', 'observed')),
  facts jsonb,
  recorded_at timestamptz not null default clock_timestamp()
);

create index if not exists testnet_event_lookup_idx
  on ta_testnet.event (client_id, sequence desc);

create table if not exists ta_testnet.fill (
  venue_id text primary key,
  client_id text not null references ta_testnet.intent(client_id),
  bot_id uuid not null references ta_testnet.bot(id),
  facts jsonb not null,
  recorded_at timestamptz not null default clock_timestamp()
);

create table if not exists ta_testnet.activity (
  sequence bigint generated always as identity primary key,
  bot_id uuid not null references ta_testnet.bot(id),
  tenant_id uuid not null,
  member_id uuid not null,
  event text not null,
  detail text not null,
  recorded_at timestamptz not null default clock_timestamp()
);

create index if not exists testnet_activity_bot_idx
  on ta_testnet.activity (bot_id, sequence desc);

-- PAPER hosts the separate TESTNET schema. Neither the base app nor BACKTEST
-- may read encrypted venue credentials or write the execution journal.
do $$
begin
  if current_database() = 'ta_paper' then
    revoke all on schema ta_testnet from ta_paper_app, ta_paper_operator;
    revoke all on all tables in schema ta_testnet from ta_paper_app, ta_paper_operator;
    revoke all on all sequences in schema ta_testnet from ta_paper_app, ta_paper_operator;
    grant usage on schema ta_testnet to ta_paper_operator;
    grant select, insert, update, delete on ta_testnet.broker_account to ta_paper_operator;
    grant select, insert, update on ta_testnet.bot, ta_testnet.intent to ta_paper_operator;
    grant select, insert on ta_testnet.event, ta_testnet.fill, ta_testnet.activity to ta_paper_operator;
    grant usage on all sequences in schema ta_testnet to ta_paper_operator;
  end if;
end $$;
