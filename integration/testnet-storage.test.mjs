import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { admin } from "../db/scripts/admin.mjs";
import { createPostgresTestnetStore, createTestnetPool, TestnetBusyError } from "../src/testnet/store.ts";
import { validateTestnetStorage } from "../src/testnet/readiness.ts";

test("TESTNET migration, restricted roles and independent scheduler locks", async t => {
  const env = {...process.env, TA_TESTNET_SECRET_KEY: randomUUID()};
  await validateTestnetStorage(env);
  const db = await admin("ta_paper");
  t.after(() => db.end());
  const {rows} = await db.query("select version from b03_admin.migrations where version between 24 and 26 order by version");
  assert.deepEqual(rows.map(x => x.version), [24,25,26]);
  const {rows:[acl]} = await db.query(`select has_schema_privilege('ta_paper_app','ta_testnet','USAGE') as app,
    has_table_privilege('ta_paper_operator','ta_testnet.event','DELETE') as delete_events`);
  assert.deepEqual(acl,{app:false,delete_events:false});
  const store = createPostgresTestnetStore(createTestnetPool(env));
  const rival = createPostgresTestnetStore(createTestnetPool(env));
  t.after(() => Promise.all([store.close(),rival.close()]));
  const scope={tenantId:randomUUID(),memberId:randomUUID()};
  await store.withLock(scope,"17", async () => {
    await assert.rejects(rival.withLock(scope,"17",()=>assert.fail("overlapping lock")), TestnetBusyError);
    await rival.withLock({...scope,tenantId:randomUUID()},"17",async()=>{});
  });
  await assert.rejects(store.withLock(scope,"17",async()=>{throw Error("interrupted");}),/interrupted/);
  await rival.withLock(scope,"17",async()=>{});
  const wrongRole=new Pool({host:env.B03_HOST,port:Number(env.B03_PORT),database:"ta_paper",user:"ta_paper_app",password:env.B03_PAPER_PASSWORD});
  t.after(()=>wrongRole.end());
  await assert.rejects(wrongRole.query("select * from ta_testnet.broker_account"),{code:"42501"});
});
