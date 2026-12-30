import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {validateContract, matchesMarketDataCapability} from "../src/contracts/validation.ts";
import {instrumentRegistry, syntheticRegistry, syntheticSpot} from "../src/marketData/gateway.ts";

test("D04 instrument example shares the frozen contract with the narrower B05 registry", () => {
    const {examples} = JSON.parse(readFileSync(new URL("../docs/codex-evidence/03-design/D04-instrument-examples.json",import.meta.url)));
    const reference = examples.find(row => row.instrument.market === "crypto");
    assert.equal(validateContract("Instrument",reference.instrument), true);
    assert.equal(matchesMarketDataCapability({tenantId:reference.instrument.instrumentId, accountId:reference.instrument.specId, mode:"PAPER"}, reference.capability),true);
    const binding = syntheticRegistry.resolve(syntheticSpot.specId,1);
    assert.equal(validateContract("Instrument",binding.instrument),true);
    assert.equal(binding.origin,"simulated");
    assert.throws(() => instrumentRegistry([{...binding, instrument:{...binding.instrument,tick:"0"}}]),/Invalid/);
    assert.throws(() => instrumentRegistry([binding,binding]),/Invalid/);
});
