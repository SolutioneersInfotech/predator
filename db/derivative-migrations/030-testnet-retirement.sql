-- Independent, append-only decisions. A deleted unused configuration becomes
-- an invisible tombstone so its UUID, audit trail and receipts cannot be reused.
-- A receipt alone is writable by the operator. Require independent API
-- identity-role attestation bound to this exact transaction and decision.
create table ta.retirement_attestation (
 tx xid8 primary key, digest bytea not null check(octet_length(digest)=32)
);
revoke all on ta.retirement_attestation from public;
create table ta_testnet.retirement_admin (
 tenant_id uuid not null, member_id uuid not null, primary key(tenant_id,member_id)
);
create table ta_testnet.retirement (
 bot_id uuid not null references ta_testnet.bot(id), tenant_id uuid not null, member_id uuid not null,
 generation bigint not null, venue text not null, instrument text not null,
 kind text not null check(kind in ('archive','delete','manual_close','quarantine')),
 revision integer not null, evidence jsonb not null, recorded_at timestamptz not null default clock_timestamp(),
 primary key(bot_id,kind)
);
create unique index retirement_final on ta_testnet.retirement(bot_id) where kind in ('archive','delete');
create unique index retirement_resolution on ta_testnet.retirement(bot_id) where kind in ('manual_close','quarantine');
create unique index retirement_external_order on ta_testnet.retirement(venue,(evidence->>'orderId')) where kind='manual_close';
revoke all on ta_testnet.retirement,ta_testnet.retirement_admin from public;

create function ta_testnet.instrument_blocked(t uuid,m uuid,p text,s text) returns boolean
language sql stable security definer set search_path=pg_catalog,pg_temp as $$
 select exists(select from ta_testnet.bot b where (b.tenant_id,b.member_id)=(t,m) and (b.instrument_id=p or b.symbol=s)
   and (exists(select from ta_testnet.owner_resolution q where q.bot_id=b.id)
     or exists(select from ta_testnet.retirement r where r.bot_id=b.id and r.kind='quarantine')))
$$;
create function ta_testnet.retirement_fence() returns trigger language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
begin
 if tg_table_name='bot' then
   if tg_op='UPDATE' and exists(select from ta_testnet.retirement where bot_id=old.id) then
     if new.state='running' or new.state='paused' then raise exception 'retired bot'; end if;
     return null;
   end if;
   if (tg_op='INSERT' or new.state='running') and ta_testnet.instrument_blocked(new.tenant_id,new.member_id,new.instrument_id,new.symbol)
     then raise exception 'quarantined instrument'; end if;
 elsif exists(select from ta_testnet.retirement where bot_id=new.bot_id)
   or (tg_op='UPDATE' and exists(select from ta_testnet.retirement where bot_id=old.bot_id)) then
   raise exception 'retired attribution';
 end if;
 return new;
end $$;
create trigger retirement_bot before insert or update on ta_testnet.bot for each row execute function ta_testnet.retirement_fence();
create trigger retirement_intent before insert or update on ta_testnet.intent for each row execute function ta_testnet.retirement_fence();

create function ta_testnet.retire(t uuid,m uuid,bid uuid,rev integer,gen bigint,operation text,proof jsonb)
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
   and state='stopped' and not stop_pending for update;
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
revoke all on function ta_testnet.retire(uuid,uuid,uuid,integer,bigint,text,jsonb),ta_testnet.instrument_blocked(uuid,uuid,text,text),ta_testnet.retirement_fence() from public;
do $$ begin
 if current_database()='ta_paper' then
 grant insert on ta.retirement_attestation to ta_paper_identity;
 grant select on ta_testnet.retirement,ta_testnet.retirement_admin to ta_paper_operator;
 grant execute on function ta_testnet.retire(uuid,uuid,uuid,integer,bigint,text,jsonb),ta_testnet.instrument_blocked(uuid,uuid,text,text) to ta_paper_operator;
 end if;
end $$;
