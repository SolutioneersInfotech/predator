import assert from "node:assert/strict";
import { test } from "node:test";
import { linearEconomics, perpetualFunding } from "../src/derivatives/contract.ts";

const spec = {
    version: "linear-contract.1", revision: "synthetic-usd-perpetual.1", market: "crypto", kind: "perpetual",
    positionEligibility: "synthetic-netted", payoff: "linear", settlementCurrency: "USD",
    tick: "1", lot: "1", multiplier: "10", priceDomain: "positive", minPrice: "1", maxPrice: "10",
    margin: { model: "synthetic-stress.1", initialBps: 2000, maintenanceBps: 1000,
        maxLeverage: 10, feeCeilingPerLot: "1", maxLots: 10 },
    funding: { model: "synthetic-perpetual.1", intervalMs: 100, maxRate: "0.25" },
};

test("perpetual funding is symmetric and settles native half-even cents", () => {
    assert.equal(perpetualFunding(spec, 1, "5", "0.025"), "-1.25");
    assert.equal(perpetualFunding(spec, -1, "5", "0.025"), "1.25");
    assert.equal(perpetualFunding(spec, 1, "5", "-0.025"), "1.25");
    assert.equal(perpetualFunding(spec, 1, "1", "0.0005"), "0");
    assert.equal(perpetualFunding(spec, 1, "1", "0.0015"), "-0.02");
    assert.equal(perpetualFunding(spec, 0, "1", "0.25"), "0");
    assert.equal(linearEconomics(spec, "short", 2, "4", "2", 5).pnl, "40");
});

test("invalid perpetual profile or unqualified fixing fails closed", () => {
    assert.throws(() => perpetualFunding({ ...spec, priceDomain: "signed" }, 1, "5", "0.01"));
    for (const [lots, index, rate] of [[1,"5","0.26"],[1,"5.1","0.01"],[1,"0","0.01"],[11,"5","0.01"]])
        assert.throws(() => perpetualFunding(spec, lots, index, rate));
});
