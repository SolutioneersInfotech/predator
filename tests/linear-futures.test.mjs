import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { linearEconomics, validateFuture } from "../src/derivatives/contract.ts";

const spec = {
    version: "linear-contract.1", revision: "fixture.1", market: "oil", kind: "future",
    positionEligibility: "synthetic-netted", payoff: "linear", settlementCurrency: "USD",
    tick: "1", lot: "1", multiplier: "100", priceDomain: "signed", minPrice: "-5", maxPrice: "5", expiry: 1000,
    margin: { model: "synthetic-stress.1", initialBps: 10000, maintenanceBps: 1000,
        maxLeverage: 2, feeCeilingPerLot: "2", maxLots: 10 },
};
const vectors = JSON.parse(readFileSync(new URL("../docs/codex-evidence/03-design/D05-golden-vectors.json", import.meta.url)));
const find = node => node && typeof node === "object" &&
    (node.id === "sim-negative-linear-settlement" ? node : Object.values(node).map(find).find(Boolean));

test("D05 signed linear settlement preserves position sign and avoids double counting", () => {
    const { inputs, expected } = find(vectors);
    const variation = linearEconomics(spec, "long", inputs.lots, inputs.entry, inputs.variationPrice, 1);
    const close = linearEconomics(spec, "long", inputs.lots, expected.settledBasis, inputs.exit, 1);
    const short = linearEconomics(spec, "short", inputs.lots, inputs.entry, inputs.variationPrice, 1);
    assert.equal(variation.pnl, expected.changeAtVariation);
    assert.equal(close.pnl, expected.changeAtExit);
    assert.equal(short.pnl, "-" + variation.pnl);
    assert.equal(short.signedExposure, "-400");
    assert.equal(variation.initialMargin, expected.releasedMargin);
    assert.equal(variation.maintenanceMargin, "50");
    assert.equal(linearEconomics(spec, "long", 1, "-5", "0", 1).grossStressExposure, "500");
});

test("future terms fail closed for unsupported profiles, missing revision, units and leverage", () => {
    for (const override of [
        { kind: "perpetual", positionEligibility: "unsupported-funding" }, { kind: "index", positionEligibility: "reference-only" },
        { revision: undefined }, { payoff: "inverse" }, { settlementCurrency: "INR" },
        { priceDomain: "positive" }, { lot: "0.00001" }, { expiry: NaN },
        { margin: { ...spec.margin, initialBps: 1 } },
    ]) assert.throws(() => validateFuture({ ...spec, ...override }));
    for (const [size, mark, leverage] of [[0,"0",1], [1,"-0.5",1], [1,"-7",1], [1,"0",3]]) {
        assert.throws(() => linearEconomics(spec, "long", size, "-5", mark, leverage));
    }
    const precise = { ...spec, multiplier: "99999999999999999.99", minPrice: "1", maxPrice: "2",
        priceDomain: "positive", margin: { ...spec.margin, maxLeverage: 3, initialBps: 10, maintenanceBps: 1 } };
    assert.equal(linearEconomics(precise, "long", 1, "1", "1", 3).initialMargin,"66666666666666666.66");
});
