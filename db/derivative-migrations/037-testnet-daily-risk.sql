-- Durable per-bot UTC daily-risk evaluation. An interrupted pending check
-- cannot be converted into permission to enter on a subsequent evaluation.
create table ta_testnet.daily_risk_day (
  bot_id uuid not null references ta_testnet.bot(id),
  tenant_id uuid not null,
  member_id uuid not null,
  utc_day date not null,
  state text not null check(state in ('pending','clear','halted')),
  primary key(bot_id,utc_day)
);
revoke all on ta_testnet.daily_risk_day from public;
do $$
begin
  if current_database()='ta_paper' then
    grant select,insert,update on ta_testnet.daily_risk_day to ta_paper_operator;
  end if;
end $$;
