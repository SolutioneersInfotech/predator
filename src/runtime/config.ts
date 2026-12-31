import {diagnosticFor,RuntimeDiagnosticError} from './diagnostics.js';
import {Pool} from "pg";
import {validateContract} from "../contracts/validation.js";
export const allowedPermissions=["picks.read","notifications.manageOwn","operation.read","strategy.read","research.run","research.read","bot.manage","audit.read"];
export const credentialNames=['B04_PAPER_PASSWORD','B04_BACKTEST_PASSWORD','B12_LINEAR_PAPER_PASSWORD','B12_LINEAR_BACKTEST_PASSWORD','B09_BACKTEST_PASSWORD','B10_OPERATOR_PASSWORD','B10_FORWARD_PASSWORD'] as const;
export type Binding={issuer:string;subject:string;tenantId:string;memberId:string;accounts:{PAPER:string;BACKTEST:string};permissions:string[]};
export function configuration(env:NodeJS.ProcessEnv){
 const port=Number(env.PORT??3000),origin=env.TA_ORIGIN;
 if(env.B03_HOST!=='127.0.0.1'||(!/^\d+$/.test(env.B03_PORT??'')||Number(env.B03_PORT)<1||Number(env.B03_PORT)>65535))throw new RuntimeDiagnosticError('CONFIGURATION_MISSING','Set B03_HOST=127.0.0.1 and a valid B03_PORT.');
 if(env.TA_ONCHAIN_SPOT_PICKS!==undefined&&!["0","1"].includes(env.TA_ONCHAIN_SPOT_PICKS))throw new RuntimeDiagnosticError("CONFIGURATION_INVALID","TA_ONCHAIN_SPOT_PICKS must be 0 or 1.");
 const cloud=env.TA_PROFILE==="gcp-loopback";
 if(env.TA_STRATEGY_SIMULATION!==undefined&&!["0","1"].includes(env.TA_STRATEGY_SIMULATION))throw new RuntimeDiagnosticError("CONFIGURATION_INVALID","TA_STRATEGY_SIMULATION must be 0 or 1.");
 if(cloud&&(origin!=="https://tradeastra.solutioneers.in"||env.TA_OIDC_ISSUER!=="https://auth.solutioneers.in"||
   !env.TA_OIDC_CLIENT_ID||env.TA_IDENTITY_STORE!=="database"||env.TA_BINDINGS||env.TA_ISSUER_MODULE||
   env.TA_LOCAL_HTTPS_PROXY||env.B03_ADMIN_PASSWORD||env.B03_ADMIN_USER||
   env.TA_EXECUTION_MODE!=="PAPER"||env.TA_OIDC_ALLOWED_ORIGINS))throw new RuntimeDiagnosticError("CONFIGURATION_INVALID","Check canonical GCP origin, issuer, database identity policy and restricted service environment. Administrator credentials and issuer overrides are prohibited.");
 if(cloud){
  if(env.TA_TESTNET_ARMED!==undefined&&!["0","1"].includes(env.TA_TESTNET_ARMED))throw new RuntimeDiagnosticError("CONFIGURATION_INVALID","TA_TESTNET_ARMED must be 0 or 1.");
  if(env.TA_TESTNET_ARMED==="1"&&(!env.TA_TESTNET_SECRET_KEY||env.TA_TESTNET_SECRET_KEY.length<32||
    !env.B10_OPERATOR_PASSWORD||env.B10_OPERATOR_PASSWORD.length<32))
    throw new RuntimeDiagnosticError("CONFIGURATION_MISSING","Armed GCP TESTNET requires the original persistent TA_TESTNET_SECRET_KEY and restricted B10_OPERATOR_PASSWORD in both services.");
 }
 const proxied=env.TA_LOCAL_HTTPS_PROXY==='1'&&!!origin&&new URL(origin).protocol==='https:'&&new URL(origin).hostname==='127.0.0.1'&&Number(new URL(origin).port)>=1024&&Number(new URL(origin).port)<=65535;
 if(!origin||new URL(origin).origin!==origin||!Number.isInteger(port)||port<1024||port>65535||
 (!['http://127.0.0.1:'+port,'https://127.0.0.1:'+port].includes(origin)&&!proxied&&!cloud))throw Error('Runtime requires a canonical loopback origin');
 if(env.TA_IDENTITY_STORE&&env.TA_IDENTITY_STORE!=='database')throw Error('Identity store denied');
 if(env.B11_OFFLINE_DEMO==='1'||env.TA_EXECUTION_MODE&&env.TA_EXECUTION_MODE!=='PAPER')throw Error('Runtime environment denied');
 if(credentialNames.some(k=>!env[k]||env[k]!.length<32))throw new RuntimeDiagnosticError('CONFIGURATION_MISSING','Add restricted role credentials: '+credentialNames.filter(k=>!env[k]||env[k]!.length<32).join(', '));
 return {port,origin,bindings:env.TA_IDENTITY_STORE==='database'&&!env.TA_BINDINGS?[]:parseBindings(env.TA_BINDINGS)};
}
export async function validateStorage(env:NodeJS.ProcessEnv,bindings:Binding[]){
 for(const [database,user,key] of [['ta_paper','ta_paper_linear','B12_LINEAR_PAPER_PASSWORD'],['ta_backtest','ta_backtest_linear','B12_LINEAR_BACKTEST_PASSWORD'],['ta_backtest','ta_backtest_replay','B09_BACKTEST_PASSWORD'],['ta_paper','ta_paper_operator','B10_OPERATOR_PASSWORD'],['ta_paper','ta_paper_forward','B10_FORWARD_PASSWORD']]){
  const pool=new Pool({host:env.B03_HOST,port:Number(env.B03_PORT),database,user,password:env[key!],max:1,connectionTimeoutMillis:2000,query_timeout:3000});
  try{await pool.query('select 1');if(user!.endsWith('_linear'))for(const b of bindings){const mode=database==='ta_paper'?'PAPER':'BACKTEST';await pool.query('begin');await pool.query("select set_config('ta.tenant_id',$1,true),set_config('ta.member_id',$2,true),set_config('ta.account_id',$3,true)",[b.tenantId,b.memberId,b.accounts[mode]]);await pool.query("select ta.futures_api('entitlement',null,'{}'::jsonb)");await pool.query('rollback');}}catch(error){const issue=diagnosticFor(error,'database');throw new RuntimeDiagnosticError(issue.code,'Role '+user+' on '+database+'. '+issue.action);}
  finally{await pool.end();}
 }

 for(const mode of ['PAPER','BACKTEST'] as const){
  const pool=new Pool({host:env.B03_HOST,port:Number(env.B03_PORT),database:'ta_'+mode.toLowerCase(),user:'ta_'+mode.toLowerCase()+'_identity',password:env['B04_'+mode+'_PASSWORD'],max:1,connectionTimeoutMillis:2000,query_timeout:3000});
  try{await pool.query('select 1');for(const b of bindings){
   const member=await pool.query('select * from ta.identity_memberships($1,$2) where tenant_id=$3 and user_id=$4',[b.issuer,b.subject,b.tenantId,b.memberId]);
   const accounts=await pool.query('select * from ta.identity_accounts($1,$2,$3) where account_id=$4',[b.issuer,b.subject,b.tenantId,b.accounts[mode]]);
   if(member.rowCount!==1||accounts.rowCount!==1)throw new RuntimeDiagnosticError('IDENTITY_BINDING_NOT_PROVISIONED','Check active membership and the configured account grant.');
   if(mode==='PAPER'){await pool.query('begin');try{const fence=await pool.query('select ta.runtime_identity_fence($1,$2,$3,$4) as allowed',[b.tenantId,b.memberId,b.issuer,b.subject]);if(fence.rows[0].allowed!==true)throw new RuntimeDiagnosticError('IDENTITY_BINDING_NOT_PROVISIONED','The identity mapping did not pass the database admission fence.');}finally{await pool.query('rollback');}}
  }
  const schema=await pool.query("select to_regprocedure('ta.bot_dashboard(text,uuid,jsonb)') is not null and to_regprocedure('ta.runtime_identity_fence(uuid,uuid,text,text)') is not null as ready");if(!schema.rows[0].ready)throw new RuntimeDiagnosticError('DATABASE_MIGRATIONS_MISSING','Apply local versioned migrations with npm run setup:local.');
  }catch(error){const issue=diagnosticFor(error,'database');throw new RuntimeDiagnosticError(issue.code,'Role '+pool.options.user+' on '+pool.options.database+'. '+issue.action);}
  finally{await pool.end();}
 }
}

export function permissionsForIdentity(bindings:Binding[],r:{issuer:string;subject:string;tenant_id:string;user_id:string}){const b=bindings.find(b=>b.tenantId===r.tenant_id&&b.memberId===r.user_id&&b.issuer===r.issuer&&b.subject===r.subject);if(!b||r.issuer==="fixture")throw Error("unauthorized");return b.permissions;}

export function parseBindings(raw:string|undefined){
 let bindings:Binding[];try{bindings=JSON.parse(raw??'null') as Binding[];}catch{throw new RuntimeDiagnosticError('IDENTITY_BINDINGS_INVALID','Correct TA_BINDINGS JSON in the protected configuration.');}
 if(!Array.isArray(bindings)||!bindings.length||bindings.length>256)throw new RuntimeDiagnosticError('IDENTITY_BINDINGS_MISSING','Configure exact legacy TA_BINDINGS or TA_IDENTITY_STORE=database.');
 const seen=new Set();
 for(const b of bindings){
  if(!b||Object.keys(b).sort().join()!=['accounts','issuer','memberId','permissions','subject','tenantId'].sort().join()||
   typeof b.issuer!=='string'||!b.issuer||b.issuer==='fixture'||typeof b.subject!=='string'||!b.subject||
   !validateContract('Id',b.tenantId)||!validateContract('Id',b.memberId)||!b.accounts||
   Object.keys(b.accounts).sort().join()!=='BACKTEST,PAPER'||!Object.values(b.accounts).every(id=>validateContract('Id',id))||
   !Array.isArray(b.permissions)||new Set(b.permissions).size!==b.permissions.length||b.permissions.some(p=>!allowedPermissions.includes(p)))throw new RuntimeDiagnosticError('IDENTITY_BINDINGS_INVALID','Correct the scoped identity mapping.');
  const key=b.tenantId+':'+b.memberId;if(seen.has(key))throw new RuntimeDiagnosticError('IDENTITY_BINDINGS_INVALID','Duplicate scoped identity mapping.');seen.add(key);
 }
 return bindings;
}

export type StoredBinding=Binding & {state:'ready'|'revoked'};
export function mergeBindings(legacy:Binding[],stored:StoredBinding[],guests:StoredBinding[]=[]):Binding[]{
 const result=new Map<string,Binding>();
 const storedByIdentity=new Map(stored.map(b=>[JSON.stringify([b.issuer,b.subject]),b]));
 for(const b of legacy){const found=storedByIdentity.get(JSON.stringify([b.issuer,b.subject]));if(found&&(found.tenantId!==b.tenantId||found.memberId!==b.memberId))throw Error('Conflicting runtime identity');}
 const revoked=new Set(stored.filter(b=>b.state==='revoked').map(b=>JSON.stringify([b.issuer,b.subject])));
 for(const b of legacy){if(!revoked.has(JSON.stringify([b.issuer,b.subject])))result.set(JSON.stringify([b.tenantId,b.memberId]),b);}
 for(const b of stored){
  if(b.state==='revoked'){const key=JSON.stringify([b.tenantId,b.memberId]),old=result.get(key);if(old&&(old.issuer!==b.issuer||old.subject!==b.subject))throw Error('Conflicting runtime identity');result.delete(key);continue;}
  const key=JSON.stringify([b.tenantId,b.memberId]),old=result.get(key);
  if(old){
   if(old.issuer!==b.issuer||old.subject!==b.subject||old.accounts.PAPER!==b.accounts.PAPER||old.accounts.BACKTEST!==b.accounts.BACKTEST||JSON.stringify([...old.permissions].sort())!==JSON.stringify([...b.permissions].sort()))throw Error('Conflicting runtime identity');
  }else result.set(key,b);
 }
 // Invitation memberships are additional scopes, never replacements for a primary mapping.
 for(const b of guests){
  if(b.state!=="ready"||revoked.has(JSON.stringify([b.issuer,b.subject])))continue;
  const key=JSON.stringify([b.tenantId,b.memberId]);
  if(result.has(key))throw Error("Conflicting workspace membership");
  result.set(key,b);
 }
 return [...result.values()];
}

// Profiles are an explicit data/research overlay, never an execution grant.
export const profilePermissions=["picks.read","notifications.manageOwn","strategy.read","research.run","research.read"] as const;
export function applyProfiles(bindings:Binding[],grants:readonly {tenantId:string;memberId:string;permissions:string[]}[]){
 const byMember=new Map(grants.map(g=>[g.tenantId+":"+g.memberId,g.permissions]));
 return bindings.map(b=>({...b,permissions:[...new Set([...b.permissions,...(byMember.get(b.tenantId+":"+b.memberId)??[]).filter(p=>profilePermissions.some(x=>x===p))])]}));
}
