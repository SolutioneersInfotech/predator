import {admin,verifier} from "./admin.mjs";
const rows=[["ta_paper_operator",process.env.B10_OPERATOR_PASSWORD],["ta_paper_forward",process.env.B10_FORWARD_PASSWORD]];
const existing=Object.entries(process.env).filter(([key])=>/^B0[34789]_.*PASSWORD$/.test(key)).map(([,v])=>v);
if(rows.some(([,v])=>!v||v.length<32||existing.includes(v))||rows[0][1]===rows[1][1]) throw Error("Distinct disposable PAPER configuration required");
const db=await admin("postgres");
try {
    await db.query("begin");
    for(const [role,v] of rows) await db.query("alter role "+role+" login password '"+verifier(v)+"'");
    await db.query("commit");
} catch {throw Error("Disposable PAPER provisioning failed");}
finally {await db.end();}
