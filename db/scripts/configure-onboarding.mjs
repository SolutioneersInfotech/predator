import {readFile} from 'node:fs/promises';import {admin} from './admin.mjs';
async function main(){
// Explicit operator-managed issuer eligibility; never imported by API or worker.
const p=JSON.parse(await readFile(process.env.TA_ONBOARDING_POLICY_FILE,'utf8'));
const issuer=new URL(p.issuer);
if(Object.keys(p).sort().join()!=='enabled,expiresAt,issuer,maxUsers'||issuer.protocol!=='https:'||issuer.username||issuer.password||issuer.search||issuer.hash||issuer.href.replace(/\/$/,'')!==p.issuer||typeof p.enabled!=='boolean'||!Number.isInteger(p.maxUsers)||p.maxUsers<1||p.maxUsers>10000||!Number.isFinite(Date.parse(p.expiresAt))||Date.parse(p.expiresAt)>Date.now()+30*86400000)throw Error('Onboarding policy denied');
if(!process.argv.includes('--apply')){console.info('Onboarding policy validated; no writes');process.exit(0);}
if(process.env.TA_ONBOARDING_APPROVAL!=='synthetic-paper-v1')throw Error('Operator approval required');
for(const mode of ['paper','backtest']){const db=await admin('ta_'+mode);try{await db.query("insert into ta.onboarding_policy values($1,$2,$3,$4,'synthetic-paper-v1') on conflict(issuer) do update set enabled=excluded.enabled,expires_at=excluded.expires_at,max_users=excluded.max_users",[p.issuer,p.enabled,p.expiresAt,p.maxUsers]);}finally{await db.end();}}
console.info('Onboarding policy committed to both databases');
}
main().catch(()=>{console.error('Onboarding policy configuration rejected');process.exitCode=1;});
