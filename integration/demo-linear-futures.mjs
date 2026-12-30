import { demonstrate } from "./fixtures/linear-futures.mjs";

if (process.env.B12_LINEAR_DEMO !== "1") throw Error("Explicit local synthetic futures demo required");
try {
    const { settled, projection } = await demonstrate();
    process.stdout.write(JSON.stringify({ settled, projection }, null, 2) + "\n");
} catch (error) {
    const code = typeof error?.code === "string" && /^[0-9A-Z]{5}$/.test(error.code) ? error.code : "INVALID_FIXTURE";
    process.stderr.write("Synthetic futures demo failed (" + code + ")\n");
    process.exitCode = 1;
}
