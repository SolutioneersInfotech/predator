import {test} from "node:test";
import assert from "node:assert/strict";
import {admin} from "../db/scripts/admin.mjs";

test("PAPER ledger fails closed on sub-cent BTCUSD ticks and precision",async t=>{
    const db=await admin("ta_paper");
    t.after(()=>db.end());
    await assert.rejects(db.query(`insert into ta.linear_spec values(
        'delta.fixture.subcent','crypto',0.5,1,0.001,'USD','positive',100,100000,9007199254740991,
        50,25,1,0.01,1)`),{code:"23514"});
    await assert.rejects(db.query("select ta.linear_cents(to_jsonb('0.000059295'::text))"),/invalid USD amount/);
    assert.equal((await db.query("select count(*)::int n from ta.linear_spec where revision='delta.fixture.subcent'")).rows[0].n,0);
});
