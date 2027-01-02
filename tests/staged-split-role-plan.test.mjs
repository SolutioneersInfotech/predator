import assert from "node:assert/strict";
import test from "node:test";
import {buildStagedSplitRolePlan,stagedSplitRolePlanDigest} from "../src/runtime/stagedSplitRolePlan.ts";
import {splitPaperFlags} from "../src/runtime/splitConfigAttestation.ts";
const flags=Object.fromEntries(splitPaperFlags.map(k=>[k,"0"]));
test("additive split grants are fixed and credential-free, with NOLOGIN before protected installation",()=>{
 const p=buildStagedSplitRolePlan({...flags,TA_ONCHAIN_SPOT_PICKS:"1",TA_STRATEGY_SIMULATION:"1"});
 assert.equal(p.activation,"FORBIDDEN");assert.equal(p.requiredSchema,"051-strategy-history.sql");
 assert.equal(p.credentials.length,15);assert.equal(new Set(p.roles).size,p.roles.length);
 assert.ok(p.clusterCreateNoLogin.every(x=>/^create role ta_[a-z_]+ nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication$/.test(x)));
 const sql=[...p.db.ta_paper,...p.db.ta_backtest];
 assert.ok(sql.includes("grant select(singleton,attempt_sha) on ta_testnet.release_admission to ta_paper_spot_admission_definer"));
 assert.ok(sql.includes("grant execute on function ta_testnet.spot_admission_open() to ta_paper_spot_admission"));
 assert.ok(sql.some(x=>x.includes("ta.strategy_lab_daily_job(text,jsonb)")&&x.endsWith("to ta_paper_worker_linear")));
 assert.ok(p.newObjects.some(x=>x.name==="ta_testnet.spot_admission_open()"));
 assert.ok(sql.every(x=>!/^alter role |^drop |^truncate |^revoke all on all|^grant .* to public$/i.test(x)));
 assert.ok(p.credentials.every(x=>x.key.endsWith("_PASSWORD")&&!Object.hasOwn(x,"password")));
 assert.ok(p.db.ta_backtest.every(s=>!s.includes("ta_testnet.")));
 assert.ok(Object.isFrozen(p.db.ta_paper));
 assert.equal(new Set(p.newObjects.map(x=>[x.database,x.kind,x.name].join("|"))).size,p.newObjects.length);
 for(const grant of sql.filter(x=>x.startsWith("grant create on schema ")))assert.ok(sql.includes(grant.replace("grant create","revoke create").replace(" to "," from ")));
 assert.ok(!p.roles.includes("ta_paper_operator"));
});
test("poll source must be independently qualified; reject unexpected flags and never alter existing poll wrapper",()=>{
 for(const active of ["TA_MARKET_PICKS","TA_INTELLIGENCE_PICKS"])assert.throws(()=>buildStagedSplitRolePlan({...flags,[active]:"1"}),/unavailable/);
 assert.throws(()=>buildStagedSplitRolePlan({...flags,TESTNET_LIVE:"1"}),/unavailable/);
 assert.throws(()=>buildStagedSplitRolePlan({...flags,TA_ONCHAIN_SPOT_PICKS:"true"}),/unavailable/);
 const p=buildStagedSplitRolePlan(flags);assert.equal(p.credentials.length,14);
 assert.ok(!p.roles.includes("ta_paper_spot_admission"));
 assert.ok(!p.db.ta_paper.some(x=>x.includes("admit_poll(")));
});

test("approval digest binds fixed plan and rejects unsupported flags, independent of input key order",()=>{
 const first=stagedSplitRolePlanDigest(flags),second=stagedSplitRolePlanDigest(Object.fromEntries(Object.entries(flags).reverse()));
 assert.match(first,/^[a-f0-9]{64}$/);assert.equal(first,second);
 assert.notEqual(first,stagedSplitRolePlanDigest({...flags,TA_ONCHAIN_SPOT_PICKS:"1"}));
 assert.throws(()=>stagedSplitRolePlanDigest({...flags,TA_MARKET_PICKS:"1"}),/unavailable/);
});
