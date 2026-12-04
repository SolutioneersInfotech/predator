// Run only on two new disposable B03 databases, before integration fixtures.
// Exercise the real SQL files across an interrupted upgrade and checksum mismatch.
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
        await migrate(mode,files);
        await migrate(mode,files);
        const {rows:[after]}=await client.query("SELECT count(*)::int AS installed FROM b03_admin.migrations");
        assert.equal(after.installed,files.length);
    } finally {await client.end();}
}
process.stdout.write("Both modes passed migration upgrade, rollback, digest and re-run checks.\n");
