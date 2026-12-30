import {parseBindings} from '../../src/runtime/config.ts';import {admin} from './admin.mjs';
async function main(){
// Optional one-time administrative adoption of existing bindings. No account/identity/financial writes.
const bindings=parseBindings(process.env.TA_BINDINGS),seen=new Set();
for(const b of bindings){const key=JSON.stringify([b.issuer,b.subject]);if(seen.has(key))throw Error('Ambiguous initial identity');seen.add(key);}
if(!process.argv.includes('--apply')){console.info('Binding import validated; no writes');process.exit(0);}
if(process.env.TA_IMPORT_BINDINGS!=='preserve-existing')throw Error('Explicit import approval required');
for(const mode of ['PAPER','BACKTEST']){const db=await admin('ta_'+mode.toLowerCase());try{await db.query('begin');for(const b of bindings){
 const facts=await db.query("select 1 from ta.member m join ta.tenant t using(tenant_id) join ta.account_grant g using(tenant_id,user_id) join ta.account a using(tenant_id,account_id) join ta.b11_anchor x on (x.tenant_id,x.account_id,x.controller)=(m.tenant_id,a.account_id,m.user_id) where m.issuer=$1 and m.subject=$2 and m.tenant_id=$3 and m.user_id=$4 and a.account_id=$5 and m.state='active' and t.state='active' and a.state='ready' and a.mode=$6 and a.provider_id='fixture' and a.base_ccy='USD' and a.position_mode='netted'",[b.issuer,b.subject,b.tenantId,b.memberId,b.accounts[mode],mode]);if(facts.rowCount!==1)throw Error('Existing binding prerequisites unavailable');
 await db.query("insert into ta.runtime_binding(issuer,subject,tenant_id,member_id,paper_id,backtest_id,permissions,state) values($1,$2,$3,$4,$5,$6,$7,'ready') on conflict do nothing",[b.issuer,b.subject,b.tenantId,b.memberId,b.accounts.PAPER,b.accounts.BACKTEST,b.permissions]);
 const existing=(await db.query('select * from ta.runtime_binding where issuer=$1 and subject=$2',[b.issuer,b.subject])).rows[0];
 if(!existing||existing.tenant_id!==b.tenantId||existing.member_id!==b.memberId||existing.paper_id!==b.accounts.PAPER||existing.backtest_id!==b.accounts.BACKTEST||existing.state!=='ready'||JSON.stringify(existing.permissions)!==JSON.stringify(b.permissions))throw Error('Binding import conflict');
 }await db.query('commit');}catch(e){await db.query('rollback');throw e;}finally{await db.end();}}
console.info('Existing bindings adopted without account changes');
}
main().catch(()=>{console.error('Runtime binding import rejected');process.exitCode=1;});
