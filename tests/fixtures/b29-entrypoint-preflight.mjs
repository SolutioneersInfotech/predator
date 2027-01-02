// Disposable hosted child preflight, not a production entrypoint.
// Root fixture supplies independently measured nonsecret artifact evidence.
import {constants,closeSync,fstatSync,lstatSync,openSync,readSync,readdirSync,existsSync,realpathSync} from "node:fs";
import {measureControlAbiContent,controlAbiProtocols} from "./control-abi-content.mjs";
const path="/opt/tradeastra/.fixture-preflight.json",R="a".repeat(40),N="b".repeat(40);
const refuse=()=>Error("fixture_preflight_unavailable"),must=v=>{if(!v)throw refuse();};
const exact=(v,keys)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype&&
 Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const sha=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.mode===b.mode&&a.uid===b.uid&&a.gid===b.gid&&a.nlink===b.nlink&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
function readPlan(){
 const before=lstatSync(path,{bigint:true});
 must(realpathSync(path)===path&&before.isFile()&&before.uid===0n&&before.gid===0n&&(before.mode&0o7777n)===0o444n&&before.nlink===1n&&before.size>0n&&before.size<16384n);
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  must(same(before,fstatSync(fd,{bigint:true})));const b=Buffer.alloc(Number(before.size)+1);let n,total=0;
  while((n=readSync(fd,b,total,b.length-total,null))>0){total+=n;must(total<=Number(before.size));}
  must(total===Number(before.size)&&same(before,fstatSync(fd,{bigint:true}))&&same(before,lstatSync(path,{bigint:true})));
  return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(b.subarray(0,total)));
 }finally{closeSync(fd);}
}
export function fixtureEntrypointPreflight(role){
 try{
  // No real host, provider, DB, service-manager or network access.
  must(process.env.B29_HOSTED_FIXTURE==="1"&&existsSync("/.dockerenv")&&JSON.stringify(readdirSync("/sys/class/net"))==='["lo"]');
  const ids={kernel:[2101,2103],api:[2102,2103],paper:[2105,2104]},identity=Object.hasOwn(ids,role)?ids[role]:null;
  must(identity&&process.getuid()===identity[0]&&process.geteuid()===identity[0]&&process.getgid()===identity[1]&&process.getegid()===identity[1]&&process.getgroups().every(g=>g===identity[1]));
  const plan=readPlan();
  must(exact(plan,["mode","artifacts","kernelLock","protocols"])&&plan.mode==="disposable-entrypoint-fixture.1"&&exact(plan.artifacts,[R,N])&&
   exact(plan.kernelLock,["dev","ino"])&&typeof plan.kernelLock.dev==="string"&&typeof plan.kernelLock.ino==="string"&&/^(0|[1-9][0-9]{0,19})$/.test(plan.kernelLock.dev)&&/^[1-9][0-9]{0,19}$/.test(plan.kernelLock.ino));
  must(exact(plan.protocols,Object.keys(controlAbiProtocols))&&Object.entries(controlAbiProtocols).every(([k,v])=>plan.protocols[k]===v));
  for(const a of Object.values(plan.artifacts))must(exact(a,["fullArtifactDigest","abiContractDigest","schemaDigest"])&&Object.values(a).every(sha));
  must(plan.artifacts[R].abiContractDigest===plan.artifacts[N].abiContractDigest&&plan.artifacts[R].schemaDigest===plan.artifacts[N].schemaDigest);
  const cwd=process.cwd(),release=cwd==="/opt/tradeastra/"+R?R:cwd==="/opt/tradeastra/"+N&&role==="api"?N:null;
  must(release!==null&&realpathSync(cwd)===cwd);
  if(role==="kernel"){
   const s=fstatSync(7,{bigint:true});
   must(s.isFile()&&s.uid===0n&&s.gid===0n&&(s.mode&0o7777n)===0o600n&&s.nlink===1n&&String(s.dev)===plan.kernelLock.dev&&String(s.ino)===plan.kernelLock.ino);
  }
  const approved=plan.artifacts[release],e=measureControlAbiContent(cwd,release,0,approved.fullArtifactDigest);
  must(e.abiContractDigest===approved.abiContractDigest&&e.schemaDigest===approved.schemaDigest&&e.activation==="FORBIDDEN");
  return Object.freeze({role,release,abi:"matching_fixture_content_only",activation:"FORBIDDEN",actualCompatibility:"unverified"});
 }catch{throw refuse();}
}
