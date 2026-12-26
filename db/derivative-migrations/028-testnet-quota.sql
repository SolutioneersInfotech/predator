-- A single rolling admission window per venue/environment across all operators.
create table ta_testnet.request_budget (
 provider text primary key,
 admissions timestamptz[] not null default '{}',
 blocked_until timestamptz not null default '-infinity',
 admitted bigint not null default 0,
 denied bigint not null default 0,
 throttles bigint not null default 0
);
insert into ta_testnet.request_budget(provider) values ('delta-india-testnet');
create function ta_testnet.admit_request(kind text, cooldown integer)
returns boolean language plpgsql security definer set search_path=pg_catalog as $$
declare
 b ta_testnet.request_budget%rowtype;
 stamp timestamptz;
 ceiling integer;
 ok boolean;
begin
 select * into strict b from ta_testnet.request_budget where provider='delta-india-testnet' for update;
 stamp:=clock_timestamp();
 ceiling:=case kind when 'poll' then 32 when 'entry' then 36 when 'reconcile' then 44 when 'emergency' then 48 end;
 if ceiling is null or cooldown is null or cooldown not between 0 and 86400 then raise exception 'invalid quota request'; end if;
 b.admissions:=array(select a from unnest(b.admissions) a where a>stamp-interval '1 second');
 ok:=cooldown=0 and stamp>=b.blocked_until and cardinality(b.admissions)<ceiling;
 update ta_testnet.request_budget set
 admissions=case when ok then array_append(b.admissions,stamp) else b.admissions end,
 blocked_until=case when cooldown>0 then greatest(blocked_until,stamp+make_interval(secs=>cooldown)) else blocked_until end,
 admitted=admitted+ok::integer, denied=denied+(not ok and cooldown=0)::integer,
 throttles=throttles+(cooldown>0)::integer where provider=b.provider;
 return ok;
end $$;
revoke all on function ta_testnet.admit_request(text,integer) from public;
create view ta_testnet.request_metrics as
 select admitted,denied,throttles,blocked_until>clock_timestamp() as cooling,
 (select count(*)::integer from unnest(admissions) a where a>clock_timestamp()-interval '1 second') as recent
 from ta_testnet.request_budget where provider='delta-india-testnet';
do $$ begin
 if current_database()='ta_paper' then
 grant execute on function ta_testnet.admit_request(text,integer) to ta_paper_operator;
 grant select on ta_testnet.request_metrics to ta_paper_operator;
 end if;
end $$;
