// Explicit operator-only virtual account provisioning. Never called by application startup.
import {randomUUID} from 'node:crypto';
import {parseBindings} from '../../src/runtime/config.ts';
import {admin} from './admin.mjs';
async function main(){
const bindings=parseBindings(process.env.TA_BINDINGS),apply=process.argv.includes('--apply');
if(apply&&process.env.TA_PROVISION_NONFIXTURE!=='1')throw Error('Explicit non-fixture provisioning approval required');
if(!apply){console.log(JSON.stringify({status:'validated-dry-run',bindings:bindings.length}));process.exit(0);}
for(const mode of ['PAPER','BACKTEST']){
 const db=await admin('ta_'+mode.toLowerCase());
 try{await db.query('begin');for(const b of bindings){
  await db.query("insert into ta.tenant values($1,'active') on conflict do nothing",[b.tenantId]);
  await db.query("insert into ta.member values($1,$2,$3,$4,'active') on conflict do nothing",[b.tenantId,b.memberId,b.issuer,b.subject]);
  const identity=await db.query("select 1 from ta.member m join ta.tenant t using(tenant_id) where tenant_id=$1 and user_id=$2 and issuer=$3 and subject=$4 and m.state='active' and t.state='active'",[b.tenantId,b.memberId,b.issuer,b.subject]);if(identity.rowCount!==1)throw Error('Provisioning identity conflict');
  const account=b.accounts[mode];
  await db.query("insert into ta.account(tenant_id,account_id,mode,provider_id,identity_fingerprint,position_mode,base_ccy,state) values($1,$2,$3,'fixture',$4,'netted','USD','ready') on conflict do nothing",[b.tenantId,account,mode,randomUUID().replaceAll('-','')+randomUUID().replaceAll('-','')]);
  const wallet=await db.query("select 1 from ta.account where tenant_id=$1 and account_id=$2 and mode=$3 and provider_id='fixture' and base_ccy='USD' and position_mode='netted' and state='ready'",[b.tenantId,account,mode]);if(wallet.rowCount!==1)throw Error('Provisioning account conflict');
  await db.query('insert into ta.account_grant values($1,$2,$3) on conflict do nothing',[b.tenantId,account,b.memberId]);
  await db.query('insert into ta.b11_anchor values($1,$2,$3) on conflict do nothing',[b.tenantId,account,b.memberId]);
  const owner=await db.query('select 1 from ta.b11_anchor where tenant_id=$1 and account_id=$2 and controller=$3',[b.tenantId,account,b.memberId]);if(owner.rowCount!==1)throw Error('Provisioning anchor conflict');
 }await db.query('commit');}catch{await db.query('rollback');throw Error('Non-fixture provisioning rejected');}finally{await db.end();}
}
console.log(JSON.stringify({status:'committed',bindings:bindings.length,modes:['PAPER','BACKTEST']}));

}
main().catch(()=>{console.error("Non-fixture provisioning rejected");process.exitCode=1;});
