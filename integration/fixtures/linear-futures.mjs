import { createHash, randomUUID } from "node:crypto";
import { admin } from "../../db/scripts/admin.mjs";
import { createFuturesStore } from "../../src/derivatives/store.ts";

export const perpetualRevision = "B12.3-perpetual-1";
export const signedRevision = "B12.3-signed-oil-1";
export const expiry = 100_000;
export const baseScope = {
    tenantId: "00000000-0000-4000-8000-000000000001",
    memberId: "00000000-0000-4000-8000-000000000002",
};

export async function fixtureWallet(mode = "BACKTEST", accountId = randomUUID(), revision = signedRevision) {
    const scope = { ...baseScope, accountId };
    const db = await admin("ta_" + mode.toLowerCase());
    try {
        await db.query("begin");
        await db.query("insert into ta.provider values ('fixture-linear-v1','1') on conflict do nothing");
        await db.query(`insert into ta.linear_spec values
           ($1,'oil',1,1,100,'USD','signed',-5,5,$2,10000,1000,2,2,10),
           ('B12.3-fee-stress-1','oil',1,1,1,'USD','signed',-1,1,$2,100,100,1,1000,10),
           ('B12.3-precision-1','metals',1,1,99999999999999999.99,'USD','positive',1,2,$2,10,1,3,0,1)
           on conflict do nothing`, [signedRevision, expiry]);
        if (revision === perpetualRevision) {
            await db.query("insert into ta.linear_spec values ($1,'crypto',1,1,10,'USD','positive',1,10,9007199254740991,2000,1000,10,1,10) on conflict do nothing", [revision]);
            await db.query("insert into ta.perpetual_spec values ($1,'synthetic-perpetual.1',100,0.25) on conflict do nothing", [revision]);
        }
        await db.query(`insert into ta.account(tenant_id,account_id,mode,provider_id,identity_fingerprint,position_mode,base_ccy,state)
            values($1,$2,$3,'fixture-linear-v1',$4,'netted','USD','ready')`,
            [scope.tenantId, scope.accountId, mode, createHash("sha256").update(scope.accountId).digest("hex")]);
        await db.query("insert into ta.account_grant values($1,$2,$3)", [scope.tenantId, scope.accountId, scope.memberId]);
        await db.query("insert into ta.linear_wallet(tenant_id,account_id,controller,revision) values($1,$2,$3,$4)",
            [scope.tenantId, scope.accountId, scope.memberId, revision]);
        if (revision === perpetualRevision) await db.query("insert into ta.perpetual_wallet(tenant_id,account_id,next_cut) values($1,$2,100)", [scope.tenantId, scope.accountId]);
        await db.query("commit");
    } catch (error) {
        await db.query("rollback");
        throw error;
    } finally {
        await db.end();
    }
    return scope;
}

export function simulator(scope, mode = "BACKTEST") {
    const store = createFuturesStore(mode, process.env);
    const apply = (op, cut, payload, id = randomUUID()) => store.apply(scope, id, cut, { op, payload });
    const reserve = (cut, side, lots, limit, attribution, reduceOnly = false, expires = cut + 100) =>
        apply("reserve", cut, { side, lots, limit, attribution, reduceOnly, expires, leverage: 1 });
    const fill = (cut, order, lots, price, fee = "0", id = randomUUID(), effectiveCut = cut) =>
        apply("fill", cut, { orderId: order.orderId, epoch: order.epoch, lots, price, fee, effectiveCut }, id);
    const terminal = (cut, order, state, filled, fills) =>
        apply("terminal", cut, { orderId: order.orderId, epoch: order.epoch, state, filled, quiesced: true, fills });
    return {
        apply, reserve, fill, terminal,
        prepare: (cut, order) => apply("prepare", cut, { orderId: order.orderId, epoch: order.epoch }),
        read: cut => store.read(scope, cut), close: store.close,
    };
}

export async function demonstrate() {
    const scope = await fixtureWallet();
    const f = simulator(scope);
    const attribution = randomUUID();
    try {
        await f.apply("deposit", 1, { amount: "2000" });
        await f.apply("mark", 2, { price: "-5" });
        const entry = await f.prepare(3, await f.reserve(2, "long", 1, "-5", attribution));
        const entryFill = randomUUID();
        await f.fill(4, entry, 1, "-5", "0", entryFill);
        await f.terminal(5, entry, "complete", 1, [entryFill]);
        const settled = await f.apply("settle", 6, { price: "-4" });
        await f.apply("mark", 7, { price: "-3" });
        const exit = await f.prepare(8, await f.reserve(7, "short", 1, "-3", attribution, true));
        const exitFill = randomUUID();
        await f.fill(9, exit, 1, "-3", "0", exitFill);
        await f.terminal(10, exit, "complete", 1, [exitFill]);
        return { settled, projection: await f.read(11), scope };
    } finally {
        await f.close();
    }
}
