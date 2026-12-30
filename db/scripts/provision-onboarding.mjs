import {admin,verifier} from './admin.mjs';
async function main(){
// Operator role activation only. Does not enable policy, create users or use application credentials.
const values=['PAPER','BACKTEST'].map(m=>process.env['B15_'+m+'_ONBOARDING_PASSWORD']);
const others=Object.entries(process.env).filter(([k])=>k.endsWith('_PASSWORD')&&!k.startsWith('B15_')).map(([,v])=>v);
if(values.some(v=>!v||v.length<32||others.includes(v))||new Set(values).size!==2)throw Error('Distinct protected onboarding credentials required');
for(const [i,mode] of ['PAPER','BACKTEST'].entries()){
 const db=await admin('ta_'+mode.toLowerCase());try{await db.query("ALTER ROLE ta_"+mode.toLowerCase()+"_onboarding LOGIN PASSWORD '"+verifier(values[i])+"'");}finally{await db.end();}
}
}
main().catch(()=>{console.error('Onboarding role provisioning rejected');process.exitCode=1;});
