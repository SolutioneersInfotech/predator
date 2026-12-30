-- Also installable under an exclusive owner hold on 027. Normal migration
-- adoption must preserve all pre-upgrade evidence, including the original UNKNOWN.
create table if not exists ta_testnet.owner_resolution (
 client_id text primary key references ta_testnet.intent(client_id),
 bot_id uuid not null unique references ta_testnet.bot(id),
 tenant_id uuid not null, member_id uuid not null, instrument_id text not null,
 venue text not null, generation bigint not null, intent_digest bytea not null,
 last_event bigint not null, verified_at timestamptz not null,
 recorded_at timestamptz not null default clock_timestamp(),
 operator_uid bigint not null, release_sha text not null check(release_sha ~ '^[a-f0-9]{40}$'),
 disposition text not null default 'owner_flat_attribution_unknown'
   check(disposition='owner_flat_attribution_unknown')
);
revoke all on ta_testnet.owner_resolution from public;

-- Invalidated by new evidence, account reassignment, rotation or changed intent.
create or replace view ta_testnet.valid_owner_resolution as
 select r.client_id from ta_testnet.owner_resolution r
 join ta_testnet.intent i using(client_id,bot_id,tenant_id,member_id,instrument_id)
 join ta_testnet.bot b on (b.id,b.tenant_id,b.member_id,b.instrument_id)=(r.bot_id,r.tenant_id,r.member_id,r.instrument_id)
 join ta_testnet.broker_account a on (a.tenant_id,a.member_id,a.verified_venue_id,a.generation)=
     (r.tenant_id,r.member_id,r.venue,r.generation)
 where a.state='connected' and i.state='unknown' and b.state='stopped' and not b.stop_pending
 and sha256(convert_to((to_jsonb(i)-'created_at'-'updated_at')::text,'UTF8'))=r.intent_digest
 and r.last_event=(select max(sequence) from ta_testnet.event where client_id=r.client_id)
 and not exists(select from ta_testnet.fill where client_id=r.client_id);

create or replace function ta_testnet.guard_quarantine() returns trigger
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
 if tg_table_name='bot' then
   if exists(select from ta_testnet.owner_resolution where bot_id=old.id) then
     if new.state in ('running','paused') then raise exception 'TESTNET attribution quarantined'; end if;
     -- An account-wide emergency stop must still reach every other bot.
     return null;
   end if;
 elsif tg_op='UPDATE' and exists(select from ta_testnet.owner_resolution where bot_id=old.bot_id) then
   raise exception 'TESTNET attribution quarantined';
 elsif exists(select from ta_testnet.owner_resolution where bot_id=new.bot_id) then
   raise exception 'TESTNET attribution quarantined';
 end if;
 return new;
end $$;
revoke all on function ta_testnet.guard_quarantine() from public;
create or replace trigger guard_quarantined_bot before update on ta_testnet.bot
 for each row execute function ta_testnet.guard_quarantine();
create or replace trigger guard_quarantined_intent before insert or update on ta_testnet.intent
 for each row execute function ta_testnet.guard_quarantine();

-- Administrator only. The owner helper verifies the remote identity and flat
-- state under the VM hold. Bind the resulting fresh snapshot to this transaction.
create or replace function ta_testnet.owner_quarantine(target text, expected_scope text, expected_stops integer,
 actor bigint, release_id text, checked_at timestamptz) returns void
language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare i ta_testnet.intent; a ta_testnet.broker_account; latest bigint; stopped integer;
begin
 if current_database()<>'ta_paper' or not pg_try_advisory_xact_lock(30302) then raise exception 'maintenance unavailable'; end if;
 lock table ta_testnet.bot,ta_testnet.intent,ta_testnet.broker_account,ta_testnet.event,ta_testnet.fill in share row exclusive mode nowait;
 select * into strict i from ta_testnet.intent where state not in ('observed_filled','observed_canceled')
   and client_id not in (select client_id from ta_testnet.valid_owner_resolution);
 select * into strict a from ta_testnet.broker_account where tenant_id=i.tenant_id and member_id=i.member_id
   and state='connected' and verified_venue_id is not null
   and encode(sha256(convert_to(concat_ws(':',tenant_id,member_id,verified_venue_id,generation),'UTF8')),'hex')=expected_scope
   and last_verified_at=checked_at and checked_at between clock_timestamp()-interval '15 seconds' and clock_timestamp()
   and snapshot->>'state'='connected' and snapshot->'orders'='[]'::jsonb
   and jsonb_typeof(snapshot->'positions')='array'
   and not exists(select from jsonb_array_elements(snapshot->'positions') p where coalesce(p->>'size','') !~ '^0([.]0+)?$');
 select sequence into strict latest from ta_testnet.event where client_id=i.client_id order by sequence desc limit 1;
 if i.client_id is distinct from target or i.state<>'unknown' or i.venue_order_id is null
   or not exists(select from ta_testnet.event where sequence=latest and kind='unknown' and facts->>'status'='400')
   or not exists(select from ta_testnet.event where client_id=target and kind='observed'
      and facts->>'rawState'='closed' and facts->>'venueId'=i.venue_order_id)
   or exists(select from ta_testnet.fill where client_id=target)
   or not exists(select from ta_testnet.bot where (id,tenant_id,member_id,instrument_id)=(i.bot_id,i.tenant_id,i.member_id,i.instrument_id)
      and state in ('running','paused','stopped'))
   or exists(select from ta_testnet.bot where stop_pending or (state='running' and (tenant_id,member_id)<>(i.tenant_id,i.member_id)))
   then raise exception 'ineligible owner disposition'; end if;
 with changed as (
   update ta_testnet.bot set state='stopped',revision=revision+1,updated_at=clock_timestamp()
    where (tenant_id,member_id)=(i.tenant_id,i.member_id) and state in ('running','paused') returning *
 ) insert into ta_testnet.activity(bot_id,tenant_id,member_id,event,detail)
   select id,tenant_id,member_id,'owner_maintenance_stop','Explicit maintenance stop under owner disposition '||target from changed;
 get diagnostics stopped=row_count;
 if stopped is distinct from expected_stops then raise exception 'bot inventory changed'; end if;
 update ta_testnet.bot set revision=revision+1,last_error='Owner quarantine: historical attribution unresolved. Restart prohibited.'
   where id=i.bot_id;
 insert into ta_testnet.owner_resolution(client_id,bot_id,tenant_id,member_id,instrument_id,venue,generation,
    intent_digest,last_event,verified_at,operator_uid,release_sha)
 values(target,i.bot_id,i.tenant_id,i.member_id,i.instrument_id,a.verified_venue_id,a.generation,
    sha256(convert_to((to_jsonb(i)-'created_at'-'updated_at')::text,'UTF8')),latest,checked_at,actor,release_id);
 insert into ta_testnet.activity(bot_id,tenant_id,member_id,event,detail)
 values(i.bot_id,i.tenant_id,i.member_id,'owner_quarantine','Verified flat TESTNET account. Historical fill attribution remains unknown.');
 if not exists(select from ta_testnet.valid_owner_resolution where client_id=target) then raise exception 'disposition invalid'; end if;
end $$;
revoke all on function ta_testnet.owner_quarantine(text,text,integer,bigint,text,timestamptz) from public;
do $$ begin
 if current_database()='ta_paper' then
   revoke all on ta_testnet.owner_resolution from ta_paper_operator;
   grant select(bot_id) on ta_testnet.owner_resolution to ta_paper_operator;
   grant select on ta_testnet.valid_owner_resolution to ta_paper_operator;
 end if;
end $$;

-- A disposition cannot authorize a different owner, tenant, member or release.
create or replace function ta_testnet.owner_resume_allowed(actor bigint, tenant uuid, member uuid, release_id text)
returns boolean language sql stable security invoker set search_path=pg_catalog,pg_temp as $$
 select exists(select from ta_testnet.valid_owner_resolution v
    join ta_testnet.owner_resolution r using(client_id)
    where r.operator_uid=actor and r.tenant_id=tenant and r.member_id=member and r.release_sha=release_id)
$$;
revoke all on function ta_testnet.owner_resume_allowed(bigint,uuid,uuid,text) from public;
