import { randomUUID } from "node:crypto";
import { fixtureWallet, perpetualRevision, simulator } from "./linear-futures.mjs";

export const source = "synthetic-perpetual.1";
export async function perpetual(deposit = "1000", mode = "BACKTEST") {
    const scope = await fixtureWallet(mode, undefined, perpetualRevision);
    const f = simulator(scope, mode);
    try {
        await f.apply("deposit", 1, { amount: deposit });
        return { scope, f, owner: randomUUID() };
    } catch (error) {
        await f.close();
        throw error;
    }
}
export const observe = (f, cut, mark, index, effectiveCut = cut) =>
    f.apply("perpObserve", cut, { source, mark, index, effectiveCut });
export const fixing = (f, cut, cutoff, index, rate) =>
    f.apply("perpFixing", cut, { source, cutoff, index, rate });
export const fund = (f, cut, cutoff, id) => f.apply("perpFund", cut, { cutoff }, id);

export async function confirmed(f, owner, cut, side, lots, price, reduceOnly = false) {
    const entry = await f.prepare(cut + 1, await f.reserve(cut, side, lots, price, owner, reduceOnly));
    const id = randomUUID();
    await f.fill(cut + 2, entry, lots, price, "0", id);
    await f.terminal(cut + 3, entry, "complete", lots, [id]);
    return entry;
}

export async function profitable() {
    const { f, scope, owner } = await perpetual();
    try {
        await observe(f, 2, "2", "3");
        await confirmed(f, owner, 3, "long", 2, "2");
        await confirmed(f, owner, 80, "short", 1, "3", true);
        await confirmed(f, owner, 105, "short", 1, "4", true);
        await fixing(f, 110, 100, "3", "-0.1");
        const funding = await fund(f, 111, 100);
        return { funding, projection: await f.read(111), scope };
    } finally {
        await f.close();
    }
}

export async function adverse() {
    const { f, owner } = await perpetual("500");
    try {
        await observe(f, 2, "5", "6");
        await confirmed(f, owner, 3, "long", 1, "5");
        await observe(f, 100, "2", "4");
        await fixing(f, 100, 100, "4", "0.1");
        await fund(f, 100, 100);
        await confirmed(f, owner, 101, "short", 1, "2", true);
        return await f.read(104);
    } finally {
        await f.close();
    }
}

export async function breached() {
    const fixture = await perpetual("210", "PAPER");
    const { f, owner } = fixture;
    try {
        // Five-times requested leverage, 20% pinned initial requirement.
        await observe(f, 2, "10", "9");
        const reserved = await f.apply("reserve", 3,
            { attribution: owner, side: "long", lots: 2, reduceOnly: false, leverage: 5, expires: 90, limit: "10" });
        const sent = await f.prepare(4, reserved);
        const key = randomUUID();
        await f.fill(5, sent, 2, "10", "0", key);
        await f.terminal(6, sent, "complete", 2, [key]);
        await observe(f, 100, "10", "10");
        await fixing(f, 100, 100, "10", "0.25");
        await fund(f, 101, 100);
        await observe(f, 102, "1", "2");
        return fixture;
    } catch (error) {
        await f.close();
        throw error;
    }
}
