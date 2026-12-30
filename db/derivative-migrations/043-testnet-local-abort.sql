-- Local non-dispatch is not a venue order rejection or cancellation.
-- Existing unknowns stay unknown. Only an atomic local-abort receipt
-- written by the live, pre-I/O execution path authorizes the terminal state.
alter table ta_testnet.intent drop constraint intent_outcome_check,
 add constraint intent_outcome_check check (state in (
   'submitting','acknowledged','unknown','canceling','observed_working',
   'observed_filled','observed_canceled','discrepancy','observed_rejected','not_dispatched'
 ) and (state <> 'observed_rejected' or (venue_order_id is null and (terms->>'action') is not distinct from 'open'))),
 add constraint intent_local_abort_check check (state <> 'not_dispatched' or
  (venue_order_id is null and terms->>'action' in ('open','close') and
   jsonb_typeof(terms->'candleClose')='number' and terms->>'candleClose' ~ '^[1-9][0-9]{0,11}$') is true);
alter table ta_testnet.event drop constraint event_kind_check,
 add constraint event_kind_check check (kind in ('submitting','canceling','unknown','observed','not_dispatched')),
 add constraint event_local_abort_check check (kind <> 'not_dispatched' or
  (facts->>'localOutcome'='not_dispatched' and facts->>'reason' in ('expired_before_dispatch','authorization_revoked') and
   jsonb_typeof(facts)='object' and facts - 'localOutcome' - 'reason'='{}'::jsonb) is true);

-- A contradictory late update/fill cannot mutate a proven local abort.
create function ta_testnet.guard_local_abort_intent() returns trigger
language plpgsql set search_path=pg_catalog,pg_temp as $$
begin
 if old.state='not_dispatched' and new is distinct from old then raise exception 'local non-dispatch is terminal'; end if;
 return new;
end $$;
create trigger guard_local_abort_intent before update on ta_testnet.intent
 for each row execute function ta_testnet.guard_local_abort_intent();
create function ta_testnet.guard_local_abort_fill() returns trigger
language plpgsql set search_path=pg_catalog,pg_temp as $$
declare st text;
begin
 select state into strict st from ta_testnet.intent where client_id=new.client_id for share;
 if st='not_dispatched' then raise exception 'local non-dispatch has no fills'; end if;
 return new;
end $$;
create trigger guard_local_abort_fill before insert or update on ta_testnet.fill
 for each row execute function ta_testnet.guard_local_abort_fill();
revoke all on function ta_testnet.guard_local_abort_intent(),ta_testnet.guard_local_abort_fill() from public;


create or replace function ta_testnet.retire(t uuid,m uuid,bid uuid,rev integer,gen bigint,operation text,proof jsonb)
 returns void language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare b ta_testnet.bot; a ta_testnet.broker_account; legacy boolean; disposition text; net numeric;
begin
 select * into strict a from ta_testnet.broker_account where (tenant_id,member_id,generation)=(t,m,gen)
   and state='connected' and verified_venue_id is not null
   and last_verified_at between clock_timestamp()-interval '15 seconds' and clock_timestamp()
   and snapshot->>'state'='connected' and snapshot->'orders'='[]'
   and jsonb_typeof(snapshot->'positions')='array'
   and not exists(select from jsonb_array_elements(snapshot->'positions') p where coalesce(p->>'size','') !~ '^0([.]0+)?$')
   for update;
 select * into strict b from ta_testnet.bot where (tenant_id,member_id,id,revision)=(t,m,bid,rev)
   and not stop_pending and (state='stopped' or
     (operation in ('archive','manual_close','quarantine') and ta_testnet.emergency_complete(bot))) for update;
 -- Require a live, scope-bound command receipt and complete evidence even
 -- when the routine is called directly by the restricted operator.
 if not exists(select from ta.retirement_attestation where tx=pg_current_xact_id()
    and digest=sha256(convert_to(proof::text,'UTF8'))) then raise exception 'invalid retirement evidence'; end if;
 if (proof->>'confirmation'=operation and proof->>'id'=bid::text
    and proof->>'revision'=rev::text and proof->>'generation'=gen::text
    and proof#>>'{scope,tenantId}'=t::text and proof#>>'{scope,memberId}'=m::text
    and (proof->>'verifiedAt')::timestamptz=a.last_verified_at
    and proof->>'localDigest' ~ '^[a-f0-9]{64}$'
    and exists(select from ta_testnet.command_receipt where tenant_id=t and member_id=m
      and request_key=(proof->>'request')::uuid and response is null)) is not true then
    raise exception 'invalid retirement evidence';
 end if;
 select exists(select from ta_testnet.owner_resolution where bot_id=bid) into legacy;
 select kind into disposition from ta_testnet.retirement where bot_id=bid and kind in ('manual_close','quarantine');
 select coalesce(sum(case i.terms->>'side' when 'buy' then 1 when 'sell' then -1 end
    * (f.facts->>'size')::numeric),0) into net
    from ta_testnet.fill f join ta_testnet.intent i using(client_id,bot_id) where f.bot_id=bid;
 if operation='archive' and not legacy and disposition is null and net<>0 then raise exception 'nonflat inventory'; end if;
 if operation in ('manual_close','quarantine') and
    (net<>0 and proof->>'historyDigest' ~ '^[a-f0-9]{64}$' and proof->>'disposition'=operation
      and (proof->>'expiresAt')::bigint between extract(epoch from clock_timestamp())*1000 and extract(epoch from clock_timestamp())*1000+61000)
      is not true then raise exception 'invalid reconciliation proof'; end if;
 if operation in ('manual_close','quarantine') and not exists(select from ta_testnet.command_receipt where tenant_id=t and member_id=m
        and response->>'id'=bid::text and response->>'token'=proof->>'previewToken'
        and response->>'disposition'=operation and response->>'expiresAt'=proof->>'expiresAt') then raise exception 'missing preview'; end if;
 if operation='manual_close' and (
      proof->>'orderId' ~ '^[1-9][0-9]{0,14}$' and proof->>'lots'=abs(net)::text
      and proof->>'side'=case when net>0 then 'sell' else 'buy' end
      and jsonb_array_length(proof->'fillIds')>0
      and not exists(select from ta_testnet.intent where tenant_id=t and member_id=m and instrument_id=b.instrument_id and bot_id<>bid)
      and not exists(select from ta_testnet.intent where venue_order_id=proof->>'orderId')
      and not exists(select from ta_testnet.fill where venue_id in (select jsonb_array_elements_text(proof->'fillIds')))
     ) is not true then raise exception 'unverified closing attribution'; end if;
 if exists(select from ta_testnet.retirement where bot_id=bid and kind in ('archive','delete'))
   or exists(select from ta_testnet.bot where tenant_id=t and member_id=m and (stop_pending or state='running'))
   or exists(select from ta_testnet.intent where tenant_id=t and member_id=m
      and state not in ('observed_filled','observed_canceled','observed_rejected','not_dispatched') and client_id not in (select client_id from ta_testnet.valid_owner_resolution))
   or (legacy and not exists(select from ta_testnet.owner_resolution q join ta_testnet.valid_owner_resolution v using(client_id) where q.bot_id=bid))
   or ((legacy or disposition is not null) and operation<>'archive')
   or exists(select from ta_testnet.retirement r where r.bot_id=bid and r.kind in ('manual_close','quarantine')
       and (r.tenant_id,r.member_id,r.generation,r.venue,r.instrument,r.revision)
         is distinct from (t,m,gen,a.verified_venue_id,b.instrument_id,rev))
   or (operation='quarantine' and not exists(
       select from ta_testnet.retirement_admin where tenant_id=t and member_id=m))
   or (operation='delete' and (rev<>1 or b.last_signal is not null or exists(select from ta_testnet.intent where bot_id=bid)
       or exists(select from ta_testnet.fill where bot_id=bid) or exists(select from ta_testnet.activity where bot_id=bid and event<>'created')))
   then raise exception 'retirement denied'; end if;
 insert into ta_testnet.retirement(bot_id,tenant_id,member_id,generation,venue,instrument,kind,revision,evidence)
 values(bid,t,m,gen,a.verified_venue_id,b.instrument_id,operation,rev,proof);
 insert into ta_testnet.activity(bot_id,tenant_id,member_id,event,detail)
 values(bid,t,m,'owner_'||operation,'Owner confirmed TESTNET lifecycle decision. Historical records retained.');
end $$;

-- Keep the legacy singleton operator quarantine's unresolved set aligned.
create or replace function ta_testnet.owner_quarantine(target text, expected_scope text, expected_stops integer,
 actor bigint, release_id text, checked_at timestamptz) returns void
language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare i ta_testnet.intent; a ta_testnet.broker_account; latest bigint; stopped integer;
begin
 if current_database()<>'ta_paper' or not pg_try_advisory_xact_lock(30302) then raise exception 'maintenance unavailable'; end if;
 lock table ta_testnet.bot,ta_testnet.intent,ta_testnet.broker_account,ta_testnet.event,ta_testnet.fill in share row exclusive mode nowait;
 select * into strict i from ta_testnet.intent where state not in ('observed_filled','observed_canceled','observed_rejected','not_dispatched')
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
