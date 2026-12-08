import { randomUUID } from "node:crypto";
import { adverse, breached, profitable } from "./fixtures/perpetual.mjs";

if (process.env.B12_PERPETUAL_DEMO !== "1") throw Error("Explicit synthetic local perpetual demo required");

function summary(projection) {
    return {
        mode: projection.mode,
        equityUSD: projection.equityUSD,
        realizedUSD: projection.realizedUSD,
        fundingUSD: projection.perpetualRisk.fundingUSD,
        remainingLots: projection.signedLots,
        liquidation: projection.perpetualRisk.liquidationState,
        deficitUSD: projection.perpetualRisk.flatDeficitUSD,
    };
}

try {
    const green = await profitable(), red = await adverse(), { f } = await breached();
    try {
        const order = await f.prepare(104, await f.apply("perpLiquidate", 103, {}));
        const first = randomUUID(), second = randomUUID();
        await f.fill(105, order, 1, "1", "1", first);
        await f.fill(106, order, 1, "1", "1", second);
        await f.terminal(107, order, "complete", 2, [first, second]);
        const liquidated = await f.read(107);
        process.stdout.write(JSON.stringify({ origin: "synthetic", profitable: summary(green.projection),
            adverse: summary(red), liquidated: summary(liquidated) }, null, 2) + "\n");
    } finally {
        await f.close();
    }
} catch (error) {
    const code = typeof error?.code === "string" && /^[0-9A-Z]{5}$/.test(error.code) ? error.code : "INVALID_FIXTURE";
    process.stderr.write("Synthetic perpetual demo failed (" + code + ")\n");
    process.exitCode = 1;
}
