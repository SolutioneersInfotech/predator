import {admin,verifier} from "./admin.mjs";
const secret=process.env.B09_BACKTEST_PASSWORD;
const previous=Object.entries(process.env).filter(([key])=>/^B0[3478]_.*PASSWORD$/.test(key)).map(([,value])=>value);
if (!secret||secret.length<32||previous.includes(secret)) throw Error("Distinct disposable replay credential required");
const db=await admin("postgres");
try {await db.query("ALTER ROLE ta_backtest_replay LOGIN PASSWORD '"+verifier(secret)+"'");}
catch {throw Error("Disposable replay provisioning failed");}
finally {await db.end();}
