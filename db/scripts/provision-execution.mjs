import {admin,modes,verifier} from "./admin.mjs";

// Disposable local roles are disabled until explicit enrollment.
const passwords=modes.map(mode=>process.env["B08_"+mode+"_PASSWORD"]);
const previous=[
    ...["ADMIN",...modes].map(key=>process.env["B03_"+key+"_PASSWORD"]),
    ...modes.map(key=>process.env["B04_"+key+"_PASSWORD"]),
    ...modes.map(key=>process.env["B07_"+key+"_PASSWORD"]),
];
if (passwords.some(value=>!value || value.length<32 || previous.includes(value)) ||
    new Set(passwords).size!==modes.length) throw Error("Distinct disposable execution credentials required");
const db=await admin("postgres");
try {
    await db.query("BEGIN");
    for (const [index,mode] of modes.entries()) {
        const role="ta_"+mode.toLowerCase()+"_execution";
        await db.query("ALTER ROLE "+role+" LOGIN PASSWORD '"+verifier(passwords[index])+"'");
    }
    await db.query("COMMIT");
} catch { throw Error("Disposable execution provisioning failed"); }
finally { await db.end(); }
