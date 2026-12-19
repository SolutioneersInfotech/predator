import {Pool} from "pg";
import {validateContract} from "../contracts/validation.js";
import {RuntimeDiagnosticError,diagnosticFor} from "./diagnostics.js";
export const allowedPermissions=["picks.read","notifications.manageOwn","operation.read","strategy.read","research.run","research.read","bot.manage","audit.read"];
export const credentialNames=['B04_PAPER_PASSWORD','B04_BACKTEST_PASSWORD','B12_LINEAR_PAPER_PASSWORD','B12_LINEAR_BACKTEST_PASSWORD','B09_BACKTEST_PASSWORD','B10_OPERATOR_PASSWORD','B10_FORWARD_PASSWORD'] as const;
export type Binding={issuer:string;subject:string;tenantId:string;memberId:string;accounts:{PAPER:string;BACKTEST:string};permissions:string[]};
export function configuration(env:NodeJS.ProcessEnv){
 const port=Number(env.PORT??3000),origin=env.TA_ORIGIN;
 if(env.B03_HOST!=='127.0.0.1'||(!/^\d+$/.test(env.B03_PORT??'')||Number(env.B03_PORT)<1||Number(env.B03_PORT)>65535))throw new RuntimeDiagnosticError("CONFIGURATION_MISSING","Set B03_HOST=127.0.0.1 and a valid B03_PORT in the protected local configuration.");
 let proxied=false;
 try{proxied=env.TA_LOCAL_HTTPS_PROXY==='1'&&!!origin&&new URL(origin).protocol==='https:'&&new URL(origin).hostname==='127.0.0.1'&&Number(new URL(origin).port)>=1024&&Number(new URL(origin).port)<=65535;}catch{}
 let canonical=false;
 try{canonical=!!origin&&new URL(origin).origin===origin&&Number.isInteger(port)&&port>=1024&&port<=65535&&(['http://127.0.0.1:'+port,'https://127.0.0.1:'+port].includes(origin)||proxied);}catch{}
 if(!canonical)throw new RuntimeDiagnosticError("CONFIGURATION_MISSING","Set PORT and the matching canonical loopback TA_ORIGIN (or the already-qualified HTTPS proxy pair).");
 if(env.B11_OFFLINE_DEMO==='1'||env.TA_EXECUTION_MODE&&env.TA_EXECUTION_MODE!=='PAPER')throw new RuntimeDiagnosticError("CONFIGURATION_INVALID","Remove B11_OFFLINE_DEMO or unsupported TA_EXECUTION_MODE. Normal runtime remains non-fixture synthetic PAPER/BACKTEST.");
 const missing=credentialNames.filter(k=>!env[k]||env[k]!.length<32);
 if(missing.length)throw new RuntimeDiagnosticError("CONFIGURATION_MISSING","Add valid restricted role credentials to protected configuration: "+missing.join(", ")+". Run npm run setup:local if this is a new local setup.");
 const bindings=parseBindings(env.TA_BINDINGS);
 return {port,origin:origin!,bindings};
}
async function rolePool(env:NodeJS.ProcessEnv,database:string,user:string,password:string){
 const pool=new Pool({host:env.B03_HOST,port:Number(env.B03_PORT),database,user,password,max:1,connectionTimeoutMillis:2000,query_timeout:3000});
 try{await pool.query('select 1');return pool;}catch(error){await pool.end();const issue=diagnosticFor(error,"database");throw new RuntimeDiagnosticError(issue.code,"Restricted role "+user+" cannot connect to "+database+". "+issue.action);}
}

export async function validateRestrictedRoles(env:NodeJS.ProcessEnv,bindings:Binding[]){
 for(const [database,user,key] of [['ta_paper','ta_paper_linear','B12_LINEAR_PAPER_PASSWORD'],['ta_backtest','ta_backtest_linear','B12_LINEAR_BACKTEST_PASSWORD'],['ta_backtest','ta_backtest_replay','B09_BACKTEST_PASSWORD'],['ta_paper','ta_paper_operator','B10_OPERATOR_PASSWORD'],['ta_paper','ta_paper_forward','B10_FORWARD_PASSWORD']]){
  const pool=await rolePool(env,database,user!,env[key!]!);
  try{await pool.query('select 1');if(user!.endsWith('_linear'))for(const b of bindings){const mode=database==='ta_paper'?'PAPER':'BACKTEST';await pool.query('begin');await pool.query("select set_config('ta.tenant_id',$1,true),set_config('ta.member_id',$2,true),set_config('ta.account_id',$3,true)",[b.tenantId,b.memberId,b.accounts[mode]]);await pool.query("select ta.futures_api('entitlement',null,'{}'::jsonb)");await pool.query('rollback');}}
  catch(error){if(error instanceof RuntimeDiagnosticError)throw error;const issue=diagnosticFor(error,"database");throw new RuntimeDiagnosticError(issue.code,"Restricted role "+user+" cannot validate "+database+". "+issue.action);}
  finally{await pool.end();}
 }
 for(const mode of ['PAPER','BACKTEST'] as const){const pool=await rolePool(env,'ta_'+mode.toLowerCase(),'ta_'+mode.toLowerCase()+'_identity',env['B04_'+mode+'_PASSWORD']!);await pool.end();}
}

export async function validateMigrations(env:NodeJS.ProcessEnv){
 for(const mode of ['PAPER','BACKTEST'] as const){
  const database='ta_'+mode.toLowerCase(),user=database+'_identity',pool=await rolePool(env,database,user,env['B04_'+mode+'_PASSWORD']!);
  try{
   const schema=await pool.query("select to_regprocedure('ta.bot_dashboard(text,uuid,jsonb)') is not null and to_regprocedure('ta.runtime_identity_fence(uuid,uuid,text,text)') is not null as ready");
   if(!schema.rows[0].ready)throw new RuntimeDiagnosticError("DATABASE_MIGRATIONS_MISSING","Versioned runtime migrations are incomplete in "+database+". Run npm run setup:local; migration history checks reject edited or reordered files.");
  }catch(error){if(error instanceof RuntimeDiagnosticError)throw error;const issue=diagnosticFor(error,"database");throw new RuntimeDiagnosticError(issue.code,"Could not validate migration prerequisites in "+database+". "+issue.action);}
  finally{await pool.end();}
 }
}

export async function validateIdentityBindings(env:NodeJS.ProcessEnv,bindings:Binding[]){
 for(const mode of ['PAPER','BACKTEST'] as const){
  const database='ta_'+mode.toLowerCase(),user=database+'_identity',pool=await rolePool(env,database,user,env['B04_'+mode+'_PASSWORD']!);
  try{for(const b of bindings){
   const member=await pool.query('select * from ta.identity_memberships($1,$2) where tenant_id=$3 and user_id=$4',[b.issuer,b.subject,b.tenantId,b.memberId]);
   const accounts=await pool.query('select * from ta.identity_accounts($1,$2,$3) where account_id=$4',[b.issuer,b.subject,b.tenantId,b.accounts[mode]]);
   if(member.rowCount!==1||accounts.rowCount!==1)throw new RuntimeDiagnosticError("IDENTITY_BINDING_NOT_PROVISIONED","No active exact issuer/subject membership and authorized "+mode+" account were found for a configured binding. Run npm run setup:local only after confirming the issuer subject; existing rows are not overwritten.");
   if(mode==='PAPER'){await pool.query('begin');try{const fence=await pool.query('select ta.runtime_identity_fence($1,$2,$3,$4) as allowed',[b.tenantId,b.memberId,b.issuer,b.subject]);if(fence.rows[0].allowed!==true)throw new RuntimeDiagnosticError("DATABASE_MIGRATIONS_MISSING","Apply migration 023 using npm run setup:local.");}finally{await pool.query('rollback');}}
  }}catch(error){if(error instanceof RuntimeDiagnosticError)throw error;const issue=diagnosticFor(error,"database");throw new RuntimeDiagnosticError(issue.code,"Could not validate configured identity/account bindings in "+database+". "+issue.action);}
  finally{await pool.end();}
 }
}

export async function validateStorage(env:NodeJS.ProcessEnv,bindings:Binding[]){await validateRestrictedRoles(env,bindings);await validateMigrations(env);await validateIdentityBindings(env,bindings);}

export function permissionsForIdentity(bindings:Binding[],r:{issuer:string;subject:string;tenant_id:string;user_id:string}){const b=bindings.find(b=>b.tenantId===r.tenant_id&&b.memberId===r.user_id&&b.issuer===r.issuer&&b.subject===r.subject);if(!b||r.issuer==="fixture")throw Error("unauthorized");return b.permissions;}

export function parseBindings(raw:string|undefined){
 if(!raw)throw new RuntimeDiagnosticError("IDENTITY_BINDINGS_MISSING","Set TA_BINDINGS to an approved exact issuer/subject and tenant/member/PAPER/BACKTEST account mapping. Run npm run setup:local to enter it interactively.");
 let bindings:Binding[];
 try{bindings=JSON.parse(raw) as Binding[];}catch{throw new RuntimeDiagnosticError("IDENTITY_BINDINGS_INVALID","TA_BINDINGS must be valid JSON. Use npm run setup:local or correct the protected binding configuration.");}
 if(!Array.isArray(bindings)||!bindings.length||bindings.length>256)throw new RuntimeDiagnosticError("IDENTITY_BINDINGS_MISSING","TA_BINDINGS must contain one or more approved identity/account mappings; no fixture subject is generated.");
 const seen=new Set();
 for(const b of bindings){
  if(!b||Object.keys(b).sort().join()!=['accounts','issuer','memberId','permissions','subject','tenantId'].sort().join()||
   typeof b.issuer!=='string'||!b.issuer||b.issuer==='fixture'||typeof b.subject!=='string'||!b.subject||
   !validateContract('Id',b.tenantId)||!validateContract('Id',b.memberId)||!b.accounts||
   Object.keys(b.accounts).sort().join()!=='BACKTEST,PAPER'||!Object.values(b.accounts).every(id=>validateContract('Id',id))||
   !Array.isArray(b.permissions)||new Set(b.permissions).size!==b.permissions.length||b.permissions.some(p=>!allowedPermissions.includes(p)))throw new RuntimeDiagnosticError("IDENTITY_BINDINGS_INVALID","A TA_BINDINGS entry has invalid issuer, exact subject, UUID, account or permission fields. Fixture identities and unknown permissions are rejected.");
  const key=b.tenantId+':'+b.memberId;if(seen.has(key))throw new RuntimeDiagnosticError("IDENTITY_BINDINGS_INVALID","TA_BINDINGS contains an ambiguous duplicate tenant/member pair.");seen.add(key);
 }
 return bindings;
}
