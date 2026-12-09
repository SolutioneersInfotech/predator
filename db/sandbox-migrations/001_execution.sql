-- Run as administrator on the dedicated database, outside all simulator roles.
begin;
do $$ begin
  if current_database() <> 'tradeastra_sandbox' then raise exception 'sandbox database required'; end if;
end $$;
create schema if not exists sandbox;
revoke all on schema sandbox from public;
create table sandbox.binding (
  singleton boolean primary key default true check(singleton),
  tenant uuid not null,
  account uuid not null,
  venue_user text not null check(venue_user ~ '^[0-9]{1,20}$')
);
create table sandbox.intent (
  client_id text primary key check(client_id ~ '^[a-f0-9]{32}$'),
  terms jsonb not null,
  reservation text not null,
  qualification jsonb not null,
  created_at timestamptz not null default clock_timestamp()
);
create table sandbox.event (
  sequence bigint generated always as identity primary key,
  client_id text not null references sandbox.intent(client_id),
  kind text not null check(kind in ('submitting','canceling','unknown','observed')),
  facts jsonb,
  recorded_at timestamptz not null default clock_timestamp()
);
create index sandbox_event_lookup on sandbox.event(client_id,sequence desc);
create table sandbox.fill (
  venue_id text primary key,
  client_id text not null references sandbox.intent(client_id),
  facts jsonb not null
);
grant usage on schema sandbox to ta_sandbox_operator;
grant select on sandbox.binding to ta_sandbox_operator;
grant select,insert on sandbox.intent,sandbox.event,sandbox.fill to ta_sandbox_operator;
grant usage on all sequences in schema sandbox to ta_sandbox_operator;
commit;
