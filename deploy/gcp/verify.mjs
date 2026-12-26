import {spawnSync} from 'node:child_process';
// Disposable cluster only. Run via integration/gcp.sh.
import {bootstrap} from './bootstrap.mjs';
import {admin,migrate,migrations,modes} from '../../db/scripts/admin.mjs';
import {startRuntime} from '../../dist/runtime/api.js';
import {runWorker} from '../../dist/runtime/worker.js';
import {parseEnv} from 'node:util';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {request} from 'node:http';
const path=process.argv[2];
const db=await admin('postgres');
await db.query('create table public.existing(id integer)');
await assert.rejects(bootstrap(path),/not fresh/);
await db.query('drop table public.existing');
await db.end();
await bootstrap(path);
await assert.rejects(bootstrap(path),/not fresh/);
for(const mode of modes){
 await migrate(mode,await migrations());
 const conn=await admin('ta_'+mode.toLowerCase());
 await conn.query("insert into ta.onboarding_policy values($1,true,clock_timestamp()+interval '1 hour',2,'synthetic-paper-v1')",['https://auth.solutioneers.in']);
 await conn.end();
}
const env={...parseEnv(readFileSync('deploy/gcp/runtime.env.example','utf8')),...parseEnv(readFileSync(path,'utf8')),B03_PORT:process.env.B03_PORT,PORT:'35172',TA_OIDC_CLIENT_ID:'test'};
assert(!env.B03_ADMIN_PASSWORD);
env.TA_TESTNET_ARMED='1';env.TA_TESTNET_SECRET_KEY='disposable-qualification-only-'+crypto.randomUUID();
// No enrolled venue accounts exist. Armed startup must not contact an exchange.
globalThis.fetch=async()=>{throw Error('Unexpected exchange transport');};
const {maintenance}=await import('./maintenance.mjs');
await maintenance(env);
await assert.rejects(maintenance({...env,TA_TESTNET_ARMED:'0'}),/Profile denied/);
const api=await startRuntime({...env,...parseEnv(readFileSync(path+'.onboarding','utf8'))},{clientId:'test',authorizationEndpoint:env.TA_OIDC_ISSUER+'/authorize'});
const controller=new AbortController();
const worker=runWorker(env,controller.signal);
function get(headers={},path='/health'){
 return new Promise((resolve,reject)=>request({host:'127.0.0.1',port:35172,path,headers:{host:new URL(env.TA_ORIGIN).host,'x-forwarded-proto':'https',...headers}},r=>{r.resume();resolve(r.statusCode)}).on('error',reject).end());
}
try{
 assert.equal(await get(),200);
 for(const headers of [{host:'evil.invalid'},{'x-forwarded-proto':'http'},{'x-forwarded-host':'evil.invalid'}])assert.equal(await get(headers),403);
 assert.equal(await get({origin:'https://evil.invalid'},'/api/v1/session'),403);
 await new Promise(r=>setTimeout(r,700));
}finally{controller.abort();await worker;await api.close();}
const checks=spawnSync(process.execPath,['--import','tsx','--test','integration/testnet-storage.test.mjs'],{stdio:'inherit'});
assert.equal(checks.status,0);
console.log('GCP provisioning, migration replay, worker and ingress checks passed');
