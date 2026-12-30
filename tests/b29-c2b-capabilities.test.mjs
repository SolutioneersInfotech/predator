import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync,readdirSync} from "node:fs";
const manifest=JSON.parse(readFileSync(new URL("../docs/runtime/fixtures/b29-c2b-capabilities.json",import.meta.url)));
const sql=(prefix)=>readFileSync(new URL("../db/derivative-migrations/"+readdirSync(new URL("../db/derivative-migrations/",import.meta.url)).find(f=>f.startsWith(prefix+"-")),import.meta.url),"utf8");
test("C2b offline inventory matches known migration boundaries; executor is strictly narrower than legacy",()=>{
  const {legacyTestnet:legacy,executor,quota}=manifest;
  assert.equal(manifest.database,"ta_paper");
  for(const [table,permissions] of Object.entries(executor.tables))for(const p of permissions)assert.ok(legacy.tables[table].includes(p));
  assert.deepEqual(executor.columns,legacy.columns);assert.deepEqual(executor.sequences,legacy.sequences);
  assert.ok(executor.functions.every(f=>legacy.functions.includes(f)));
  assert.deepEqual(executor.tables.broker_account,["SELECT","UPDATE"]);
  assert.equal(Object.hasOwn(executor.tables,"command_receipt"),false);
  assert.equal(Object.hasOwn(executor.tables,"retirement_admin"),false);
  assert.ok(!executor.functions.some(f=>f.startsWith("retire(")||f.startsWith("owner_")));
  for(const table of ["event","fill","activity"])assert.deepEqual(executor.tables[table],["SELECT","INSERT"]);
  assert.deepEqual(executor.tables.release_admission,["SELECT"]);
  assert.match(sql("027"),/revoke delete on ta_testnet\.broker_account from ta_paper_operator/i);
  assert.match(sql("029"),/grant select\(bot_id\) on ta_testnet\.owner_resolution/i);
  assert.match(sql("038"),/grant select on ta_testnet\.release_admission/i);
  for(const [kind,limit] of Object.entries(quota.limits))assert.ok(sql("028").includes("when '"+kind+"' then "+limit));
  assert.match(sql("028"),/cooldown not between 0 and 86400/);
});
test("C2b.0b column ACL removes broad writes; fill definer is limited to relationship reads, row-lock columns and append",()=>{
  const {executor,columnExecutor,scopedFillFixture}=manifest;
  assert.deepEqual(Object.keys(columnExecutor.tables).sort(),Object.keys(executor.tables).sort());
  assert.ok(Object.values(columnExecutor.tables).every(p=>p.length===1&&p[0]==="SELECT"));
  assert.deepEqual(columnExecutor.functions,executor.functions);
  assert.deepEqual(columnExecutor.sequences,executor.sequences);
  for(const [field,permissions] of Object.entries(columnExecutor.columns)){
    const table=field.split(".")[0];
    for(const p of permissions)assert.ok(executor.tables[table]?.includes(p)||executor.columns[field]?.includes(p));
  }
  for(const prohibited of ["broker_account.encrypted_credentials","broker_account.generation","broker_account.verified_venue_id",
    "bot.tenant_id","bot.strategy_id","bot.max_daily_loss","intent.created_at","event.sequence","fill.recorded_at","activity.recorded_at"])
    assert.equal(Object.hasOwn(columnExecutor.columns,prohibited),false,prohibited);
  assert.deepEqual(columnExecutor.columns["intent.state"].sort(),["INSERT","UPDATE"]);
  assert.deepEqual(columnExecutor.columns["daily_risk_day.state"].sort(),["INSERT","UPDATE"]);
  for(const [field,permissions] of Object.entries(scopedFillFixture.ownerColumns)){
    if(permissions.includes("UPDATE"))assert.match(field,/^(intent|bot|broker_account)\.updated_at$/);
    if(permissions.includes("INSERT"))assert.match(field,/^fill\.(venue_id|client_id|bot_id|facts)$/);
  }
  assert.ok(!Object.keys(scopedFillFixture.ownerColumns).some(k=>k.includes("encrypted_credentials")));
});
