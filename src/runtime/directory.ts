import {RuntimeDiagnosticError} from './diagnostics.js';
import {Pool} from 'pg';
import {setTimeout as wait} from 'node:timers/promises';
import type {StoredBinding} from './config.js';
type Row={issuer:string;subject:string;tenant_id:string;member_id:string;paper_id:string;backtest_id:string;permissions:string[];state:string};
const binding=(r:Row):StoredBinding=>({issuer:r.issuer,subject:r.subject,tenantId:r.tenant_id,memberId:r.member_id,accounts:{PAPER:r.paper_id,BACKTEST:r.backtest_id},permissions:r.permissions,state:r.state as StoredBinding['state']});
export function identityDirectory(env:NodeJS.ProcessEnv){
 return identityDirectoryFromPools((mode,enroll)=>{
  if(env.B03_HOST!=="127.0.0.1")throw Error("Identity database denied");
  const name=enroll?"B15_"+mode+"_ONBOARDING_PASSWORD":"B04_"+mode+"_PASSWORD";
  const password=env[name];
  if(!password||password.length<32)throw new RuntimeDiagnosticError("CONFIGURATION_MISSING","Configure "+name+" in the protected runtime environment.");
  const p=new Pool({host:env.B03_HOST,port:Number(env.B03_PORT),database:"ta_"+mode.toLowerCase(),user:"ta_"+mode.toLowerCase()+(enroll?"_onboarding":"_identity"),password,max:2,connectionTimeoutMillis:3000,options:"-c statement_timeout=5s -c search_path=pg_catalog"});
  p.on("error",()=>{});return p;
 });
}
// Trusted fixed pool factory; each existing directory lane stays separate
// from the session transaction pool and other mutation lanes.
export function identityDirectoryFromPools(open:(mode:"PAPER"|"BACKTEST",enroll:boolean)=>Pool){
 const pools=new Map<string,Pool>();
 function pool(mode:"PAPER"|"BACKTEST",enroll=false,lane="default"){
  const key=mode+enroll+lane;let p=pools.get(key);if(p)return p;
  p=open(mode,enroll);pools.set(key,p);return p;
 }
 async function list(issuer?:string,subject?:string,tenantId?:string,memberId?:string){const r=await pool('PAPER').query<Row>('select * from ta.runtime_bindings($1,$2,$3,$4)',[issuer??null,subject??null,tenantId??null,memberId??null]);return r.rows.map(binding);}
 return {list,
  async profileGrants(t?:string,u?:string){
   const r=await pool("PAPER").query<{tenant_id:string;member_id:string;permissions:string[]}>("select * from ta.workspace_profile_grants($1,$2)",[t??null,u??null]);
   return r.rows.map(x=>({tenantId:x.tenant_id,memberId:x.member_id,permissions:x.permissions}));
  },
  async profileControl(t:string,u:string,action:string,input:object={}){
   return (await pool("PAPER",true).query("select ta.workspace_profile_control($1,$2,$3,$4) as result",[t,u,action,input])).rows[0].result;
  },
  async memberships(issuer?:string,subject?:string,t?:string,u?:string){
   const r=await pool("PAPER").query<Row>("select * from ta.workspace_memberships($1,$2,$3,$4)",[issuer??null,subject??null,t??null,u??null]);
   return r.rows.map(binding);
  },
  async control(t:string,u:string,action:string,input:object){
   // Credential loads/confirmations can run under the session fence. Reserve
   // their directory capacity separately from membership mutations.
   const personal=["load","save","confirm","forget"].includes(action);
   const connection=pool("PAPER",true,personal?"credentials":"default");
   const delays=[50,100,200,400,800,1600];
   for(let attempt=0;;attempt++){
    try{return (await connection.query("select ta.workspace_control($1,$2,$3,$4) as result",[t,u,action,input])).rows[0].result;}
    catch(error){
     if(!["role","remove"].includes(action)||(error as {code?:string}).code!=="55P03"||attempt===delays.length)throw error;
     // NOWAIT rejected the target row lock before any mutation. pool.query
     // has released its connection; do not tie up a slot during backoff.
     await wait(delays[attempt]);
    }
   }
  },
  async selfDisplayName(t:string,u:string,name?:string|null):Promise<string|null>{
   const result=await pool("PAPER",true,"profile").query<{display_name:string|null}>("select ta.self_display_name($1,$2,$3,$4) as display_name",[t,u,name!==undefined,name??null]);
   return result.rows[0]!.display_name;
  },
  async renameWorkspace(t:string,u:string,name:string){
   await pool("PAPER",true).query("select ta.workspace_rename($1,$2,$3)",[t,u,name]);
  },
  async activate(guest:object){
   for(const mode of ["BACKTEST","PAPER"] as const)await pool(mode,true).query("select ta.workspace_activate($1)",[guest]);
  },
  async health(enrollment=false){await list();if(enrollment)for(const mode of ['PAPER','BACKTEST'] as const)await pool(mode,true).query('select 1');},
  async enroll(issuer:string,subject:string){
   const call=async(mode:'PAPER'|'BACKTEST',mirror:Row|null,activate:boolean)=>(await pool(mode,true).query<Row>('select * from ta.onboard_identity($1,$2,$3,$4)',[issuer,subject,mirror,activate])).rows[0]!;
   const existing=(await list(issuer,subject))[0];if(existing){if(existing.state!=='ready')throw Error('Identity unavailable');return existing;}
   const paper=await call('PAPER',null,false);
   // A pending mapping is never session/worker authority. Separate DB commits are retried idempotently.
   await call('BACKTEST',paper,true);
   return binding(await call('PAPER',null,true));
  },
  close:()=>Promise.all([...pools.values()].map(p=>p.end()))
 };
}
