// Run only on two new disposable B03 databases, before integration fixtures.
// Exercise the real SQL files across an interrupted upgrade and checksum mismatch.
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import {admin, migrate, migrations, modes} from "./admin.mjs";

const files=await migrations();
assert.ok(files.length>=2);
for (const mode of modes) {
    const database="ta_"+mode.toLowerCase();
    const client=await admin(database);
    try {
        const {rows:[before]}=await client.query("SELECT to_regclass('b03_admin.migrations') AS ledger");
        assert.equal(before.ledger,null,"Migration rehearsal requires a fresh database");
        await migrate(mode,files.slice(0,1));
        const revised=files.map((f,i)=>i===0?{...f,sql:f.sql+"\n-- changed"}:f);
        await assert.rejects(migrate(mode,revised), /digest or ordering/);
        const interrupted={...files[1],sql:files[1].sql+"\nCREATE TABLE b03_admin.rollback_probe(id integer); SELECT 1/0;"};
        await assert.rejects(migrate(mode,[files[0],interrupted]),{code:"22012"});
        const {rows:[checkpoint]}=await client.query("SELECT count(*)::int AS installed,to_regclass('b03_admin.rollback_probe') AS leaked FROM b03_admin.migrations");
        assert.equal(checkpoint.installed,1);
        assert.equal(checkpoint.leaked,null);
        // Exercise the precision upgrade on booked cent facts, then discard
        // the probe data and DDL before the ordinary migration/re-run checks.
        await migrate(mode, files.slice(0,16));
        await client.query("BEGIN");
        try {
            await client.query(await readFile(new URL("../../integration/seed.sql",import.meta.url),"utf8"));
            await client.query(`
              insert into linear_spec values('upgrade.1','crypto',1,1,1,'USD','positive',1,100,500,500,25,10,1,10);
              set local ta.tenant_id='00000000-0000-4000-8000-000000000001';
              set local ta.member_id='00000000-0000-4000-8000-000000000002';
              set local ta.account_id='00000000-0000-4000-8000-000000000099';
              insert into account(tenant_id,account_id,mode,provider_id,identity_fingerprint,position_mode,base_ccy,state)
                select tenant_key(),account_key(),mode,'fixture-linear-v1',repeat('a',64),'netted','USD','ready' from environment;
              insert into account_grant values(tenant_key(),account_key(),member_key());
              insert into linear_wallet(tenant_id,account_id,controller,revision)
                values(tenant_key(),account_key(),member_key(),'upgrade.1');
              select linear_apply('deposit',gen_random_uuid(),1,'{"amount":"100.01"}');
            `);
            const facts = async () => (await client.query(`select to_jsonb(j)::text journal,to_jsonb(p)::text posting,
                linear_read(1) projection from journal j join posting p using(tenant_id,account_id,journal_id)
                where j.account_id=account_key() order by p.line_no`)).rows;
            const booked = await facts();
            assert.equal(booked.length,2);
            await client.query(files[16].sql);
            assert.deepEqual(await facts(),booked);
            assert.equal((await client.query("select usd_policy from linear_spec where revision='upgrade.1'")).rows[0].usd_policy,"usd-cent.1");
        } finally { await client.query("ROLLBACK"); }
        const testnet = files.findIndex(file => file.name === "026-testnet.sql");
        assert.ok(testnet > 0);
        await migrate(mode,files.slice(0,testnet));
        await migrate(mode,files);
        await migrate(mode,files);
        const {rows:[after]}=await client.query("SELECT count(*)::int AS installed FROM b03_admin.migrations");
        assert.equal(after.installed,files.length);
    } finally {await client.end();}
}
process.stdout.write("Both modes passed migration upgrade, rollback, digest and re-run checks.\n");
