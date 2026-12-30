import {readFile} from "node:fs/promises";
import {Client} from "pg";
import {verifier} from "./admin.mjs";

const {B132_DB_PORT,B132_DB_ADMIN_PASSWORD,B132_DB_OPERATOR_PASSWORD,B132_TENANT,B132_ACCOUNT,B132_VENUE_USER}=process.env;
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const fail=()=>{throw Error("sandbox_provision_failed");};
if(!/^\d{1,5}$/.test(B132_DB_PORT??"")||!B132_DB_ADMIN_PASSWORD||!/^[a-f0-9]{64}$/.test(B132_DB_OPERATOR_PASSWORD??"")||
    !uuid.test(B132_TENANT??"")||!uuid.test(B132_ACCOUNT??"")||!/^\d{1,20}$/.test(B132_VENUE_USER??""))fail();
const config={host:"127.0.0.1",port:Number(B132_DB_PORT),user:"postgres",password:B132_DB_ADMIN_PASSWORD,connectionTimeoutMillis:2500};
async function using(database,work){
    const client=new Client({...config,database});
    try{await client.connect();return await work(client);}
    finally{await client.end();}
}
try{
    // First installation only. Existing databases and role credentials are never changed.
    await using("postgres",async client=>{
        await client.query("create role ta_sandbox_operator login password '"+verifier(B132_DB_OPERATOR_PASSWORD)+"'");
        await client.query("create database tradeastra_sandbox");
        await client.query("revoke connect,temp on database tradeastra_sandbox from public");
        await client.query("grant connect on database tradeastra_sandbox to ta_sandbox_operator");
    });
    await using("tradeastra_sandbox",async client=>{
        await client.query(await readFile(new URL("../sandbox-migrations/001_execution.sql",import.meta.url),"utf8"));
        await client.query("insert into sandbox.binding(tenant,account,venue_user) values($1,$2,$3)",
            [B132_TENANT,B132_ACCOUNT,B132_VENUE_USER]);
    });
    process.stdout.write("Sandbox database initialized\n");
}catch{process.stderr.write("sandbox_provision_failed\n");process.exitCode=1;}
