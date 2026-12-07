// Dedicated, disposable fixture logins. No credential is returned or logged.
import { admin, modes, verifier } from "./admin.mjs";

const passwords = modes.map(mode => process.env["B12_LINEAR_" + mode + "_PASSWORD"]);
const existing = ["B03_ADMIN_PASSWORD", "B10_OPERATOR_PASSWORD", "B10_FORWARD_PASSWORD",
    ...modes.flatMap(mode => ["B03", "B04", "B07", "B08", "B09"].map(stage => stage + "_" + mode + "_PASSWORD"))]
    .map(name => process.env[name]);
if (passwords.some(value => !value || value.length < 32 || existing.includes(value)) ||
    new Set(passwords).size !== modes.length) throw Error("Distinct disposable futures credentials required");

const db = await admin("postgres");
try {
    await db.query("begin");
    for (const [index, mode] of modes.entries()) {
        const role = "ta_" + mode.toLowerCase() + "_linear";
        await db.query("ALTER ROLE " + role + " LOGIN PASSWORD '" + verifier(passwords[index]) + "'");
    }
    await db.query("commit");
} catch {
    throw Error("Disposable futures provisioning failed");
} finally {
    await db.end();
}
