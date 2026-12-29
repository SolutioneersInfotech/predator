-- Use the same durable completion evidence for discovery and the locked write.
-- A residual-position event, pending stop or missing audit entry is insufficient.
create function ta_testnet.emergency_complete(b ta_testnet.bot) returns boolean
language sql stable security invoker set search_path=pg_catalog,pg_temp as $$
 select coalesce(b.state='emergency_stopped' and not b.stop_pending
   and b.last_error='Bot orders reconciled. No residual account position observed for this instrument.'
   and b.last_error=(select a.detail from ta_testnet.activity a
     where (a.tenant_id,a.member_id,a.bot_id)=(b.tenant_id,b.member_id,b.id)
       and a.event='emergency_reconciled' order by a.sequence desc limit 1),false)
$$;
revoke all on function ta_testnet.emergency_complete(ta_testnet.bot) from public;
do $$ begin
 if current_database()='ta_paper' then
   grant execute on function ta_testnet.emergency_complete(ta_testnet.bot) to ta_paper_operator;
 end if;
end $$;

-- Never convert emergency stop to an ordinary, restartable lifecycle state.
create function ta_testnet.keep_emergency_stop() returns trigger
language plpgsql set search_path=pg_catalog,pg_temp as $$
begin
 if old.state='emergency_stopped' and new.state is distinct from old.state then
   raise exception 'emergency stop is terminal';
 end if;
 return new;
end $$;
revoke all on function ta_testnet.keep_emergency_stop() from public;
create trigger terminal_emergency_stop before update of state on ta_testnet.bot
 for each row execute function ta_testnet.keep_emergency_stop();

-- Preserve 030's function privileges, attestation, ownership and proof checks.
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
      and state not in ('observed_filled','observed_canceled') and client_id not in (select client_id from ta_testnet.valid_owner_resolution))
   or (legacy and not exists(select from ta_testnet.owner_resolution q join ta_testnet.valid_owner_resolution v using(client_id) where q.bot_id=bid))
   or ((legacy or disposition is not null) and operation<>'archive')
   or ((legacy or disposition='quarantine' or operation='quarantine') and not exists(
       select from ta_testnet.retirement_admin where tenant_id=t and member_id=m))
   or (operation='delete' and (rev<>1 or b.last_signal is not null or exists(select from ta_testnet.intent where bot_id=bid)
       or exists(select from ta_testnet.fill where bot_id=bid) or exists(select from ta_testnet.activity where bot_id=bid and event<>'created')))
   then raise exception 'retirement denied'; end if;
 insert into ta_testnet.retirement(bot_id,tenant_id,member_id,generation,venue,instrument,kind,revision,evidence)
 values(bid,t,m,gen,a.verified_venue_id,b.instrument_id,operation,rev,proof);
 insert into ta_testnet.activity(bot_id,tenant_id,member_id,event,detail)
 values(bid,t,m,'owner_'||operation,'Owner confirmed TESTNET lifecycle decision. Historical records retained.');
end $$;
