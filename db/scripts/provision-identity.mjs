import {admin,modes,verifier} from "./admin.mjs";
// Separate explicit, disposable-only enrollment. Installation alone leaves identity logins disabled.
const passwords=modes.map(mode=>process.env["B04_"+mode+"_PASSWORD"]);
if(passwords.some(s=> !s || s.length<32) ||
    new Set([...passwords,...["ADMIN",...modes].map(k=>process.env["B03_"+k+"_PASSWORD"])]).size!==5)
    throw Error("Distinct disposable credentials required");
const db=await admin("postgres");
try {
    await db.query("BEGIN");
    for(const [i,mode] of modes.entries()) {
        const role="ta_"+mode.toLowerCase()+"_identity";
        await db.query("ALTER ROLE "+role+" LOGIN PASSWORD '"+verifier(passwords[i])+"'");
    }
    await db.query("COMMIT");
} catch {throw Error("Disposable identity provisioning failed");}
finally {await db.end();}
