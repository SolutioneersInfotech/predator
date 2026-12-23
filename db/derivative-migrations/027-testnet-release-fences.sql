-- Existing account hints are not authenticated venue identities.
alter table ta_testnet.broker_account add column verified_venue_id text
  check (verified_venue_id ~ '^[1-9][0-9]{0,19}$');
alter table ta_testnet.broker_account add column generation bigint not null default 1;
create unique index testnet_unique_venue_account on ta_testnet.broker_account (provider, environment, verified_venue_id);
alter table ta_testnet.bot add column stop_pending boolean not null default false;

-- Existing bot state was written without a verified venue binding. Require a fresh start.
update ta_testnet.bot set state = 'stopped', revision = revision + 1 where state in ('running','paused');

create table ta_testnet.command_receipt (
  tenant_id uuid not null,
  member_id uuid not null,
  request_key uuid not null,
  fingerprint text not null,
  response jsonb,
  primary key (tenant_id, member_id, request_key)
);
do $$
begin
  if current_database() = 'ta_paper' then
    grant select, insert, update on ta_testnet.command_receipt to ta_paper_operator;
    revoke delete on ta_testnet.broker_account from ta_paper_operator;
  end if;
end $$;
