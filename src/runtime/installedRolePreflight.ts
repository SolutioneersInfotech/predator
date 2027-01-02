// Protected first-adoption role verification only. No provider transport,
// application listener, worker loop, enrollment, order or database mutation.
import {fstatSync,readSync,closeSync,readlinkSync,readFileSync,realpathSync,lstatSync,type BigIntStats} from "node:fs";
import {pathToFileURL} from "node:url";
import {validateSplitApiProfile,validateSplitKernelProfile,validateSplitPaperProfile,type SplitConfigAttestation} from "./splitConfigAttestation.js";
import {projectDedicatedProcessEnvironment} from "./dedicatedTestnetProcess.js";
import {createDedicatedTestnetKernelPool,validateDedicatedTestnetKernelPool} from "../testnet/dedicatedKernelStorage.js";
import {createTestnetScopeAuthority,createTestnetRetirementAttester} from "../testnet/narrowIdentityPorts.js";
import {createKernelSessionAuthority} from "./stagedKernelSessionAuthority.js";
import {createStagedApiIdentityPorts} from "./stagedApiIdentity.js";
import {createStagedApiDataPorts} from "./stagedApiDataPorts.js";
import {createStagedCombinedPaperPorts} from "./stagedPaperResearchPorts.js";
import {createDedicatedPollBudget} from "../testnet/pollBudget.js";
import {createDedicatedSpotAdmission} from "../testnet/spotAdmission.js";
type Role="kernel"|"api"|"paper";
const unavailable=()=>Error("Installed role preflight unavailable");
function require(ok:unknown):asserts ok {if(!ok)throw unavailable();}
function canonical(v:unknown):unknown{
 if(Array.isArray(v))return v.map(canonical);
 if(v&&typeof v==="object"){require(Object.getPrototypeOf(v)===Object.prototype);const d=Object.getOwnPropertyDescriptors(v);require(Reflect.ownKeys(d).every(k=>typeof k==="string"&&"value" in d[k as string]!&&d[k as string]!.enumerable));return Object.fromEntries(Object.keys(d).sort().map(k=>[k,canonical(d[k]!.value)]));}
 return v;
}
export async function verifyInstalledRolePorts(role:Role,profile:unknown,expected:SplitConfigAttestation):Promise<true>{
 const cleanup:Array<()=>Promise<unknown>|void>=[];
 const use=<T extends {close:()=>Promise<unknown>|void}>(p:T)=>{cleanup.push(()=>p.close());return p;};
 try{
  if(role==="kernel"){
   const {env}=validateSplitKernelProfile(profile,expected),p=projectDedicatedProcessEnvironment(env);
   const pool=createDedicatedTestnetKernelPool(p.execution);cleanup.push(()=>pool.end());await validateDedicatedTestnetKernelPool(pool);
   use(await createTestnetScopeAuthority(p.authority));use(await createKernelSessionAuthority(p.session));use(await createTestnetRetirementAttester(p.attestation));
   await validateDedicatedTestnetKernelPool(pool);
  }else if(role==="api"){
   const {env}=validateSplitApiProfile(profile,expected);
   const identity=use(await createStagedApiIdentityPorts(env)),data=use(await createStagedApiDataPorts(env));
   require(await identity.verify()===true&&await data.verify()===true);
  }else if(role==="paper"){
   const {env,flags}=validateSplitPaperProfile(profile,expected);
   const ports=use(await createStagedCombinedPaperPorts(profile,expected));
   require(await ports.verifyResearchPorts()===true);
   if(flags.TA_MARKET_PICKS==="1"||flags.TA_INTELLIGENCE_PICKS==="1")use(await createDedicatedPollBudget(env));
   if(flags.TA_ONCHAIN_SPOT_PICKS==="1")use(await createDedicatedSpotAdmission(env));
   require(await ports.verifyResearchPorts()===true);
  }else throw unavailable();
  return true;
 }catch{throw unavailable();}
 finally{
  const result=await Promise.allSettled(cleanup.reverse().map(close=>Promise.resolve().then(close)));
  if(result.some(r=>r.status==="rejected"))throw unavailable();
 }
}
const same=(a:BigIntStats,b:BigIntStats)=>a.dev===b.dev&&a.ino===b.ino&&a.uid===b.uid&&a.gid===b.gid&&a.mode===b.mode&&a.nlink===b.nlink&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
function readRole(role:Role,fd:number){
 try{
  const path="/etc/tradeastra/split/"+role+".preflight.json",fdinfo="/proc/self/fd/"+fd;
  const before=fstatSync(fd,{bigint:true}),flags=readFileSync('/proc/self/fdinfo/'+fd,'utf8').match(/^flags:\s+([0-7]+)$/m);require(flags!==null&&(parseInt(flags[1]!,8)&3)===0);require(readlinkSync(fdinfo)===path&&before.isFile()&&before.uid===0n&&before.gid===0n&&(before.mode&0o7777n)===0o400n&&before.nlink===1n&&before.size>1n&&before.size<=262144n);
  const b=Buffer.alloc(Number(before.size)+1);let offset=0;
  while(offset<b.length){const n=readSync(fd,b,offset,b.length-offset,null);if(!n)break;offset+=n;}
  require(BigInt(offset)===before.size&&same(before,fstatSync(fd,{bigint:true}))&&readlinkSync(fdinfo)===path);
  const raw=new TextDecoder("utf-8",{fatal:true}).decode(b.subarray(0,offset)),v=JSON.parse(raw);
  require(JSON.stringify(canonical(v))===raw&&Object.keys(v).sort().join(",")==="expected,gid,profile,release,revision,role"&&v.revision==="b29-installed-role-preflight.1"&&v.role===role&&typeof v.release==="string"&&/^[a-f0-9]{40}$/.test(v.release));
  return v as {role:Role;release:string;gid:number;profile:{uid:number;env:NodeJS.ProcessEnv};expected:SplitConfigAttestation};
 }finally{closeSync(fd);}
}
async function main(){
 const [,,role,fdRaw,...extra]=process.argv;
 require(process.platform==="linux"&&process.pid>1&&extra.length===0&&(role==="kernel"||role==="api"||role==="paper")&&typeof fdRaw==="string"&&/^[1-9][0-9]{0,3}$/.test(fdRaw)&&Number(fdRaw)>=3&&Number(fdRaw)<=1024);
 require(Object.keys(process.env).every(k=>k==="PATH")&&process.env.PATH==="/usr/bin:/bin");
 const {release,gid,profile,expected}=readRole(role,Number(fdRaw)),directory="/opt/tradeastra/"+release,st=lstatSync(directory);
 require(process.argv[1]===directory+"/dist/runtime/installedRolePreflight.js"&&process.cwd()===directory&&realpathSync(directory)===directory&&st.isDirectory()&&st.uid===0&&(st.mode&0o7022)===0);
 require(Number.isSafeInteger(profile.uid)&&profile.uid>=1000&&process.getuid?.()===profile.uid&&process.geteuid?.()===profile.uid&&Number.isSafeInteger(gid)&&gid>=1000&&process.getgid?.()===gid&&process.getegid?.()===gid&&process.getgroups?.().every(g=>g===gid));
 await verifyInstalledRolePorts(role,profile,expected);console.info("tradeastra_installed_role_preflight_verified");
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(()=>{console.error("tradeastra_installed_role_preflight_unavailable");process.exitCode=1;});
