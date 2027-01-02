// Continuing installed role authority, distinct from the one-shot startup
// marker. Root alone publishes the fixed group-readable current API receipt.
import {constants,fstatSync,lstatSync,openSync,readSync,closeSync,realpathSync,readFileSync} from "node:fs";
import {readRotatingReceiptBytes,monotonicMs} from "./kernelOwnerReceipt.js";
type Pin=Readonly<{release:string;closureDigest:string;uid:number;gid:number;pid:number;starttime:string}>;
const unavailable=()=>Error("Installed API authority unavailable");
const hex=(v:unknown,n:number)=>typeof v==="string"&&new RegExp("^[a-f0-9]{"+n+"}$").test(v);
const id=(v:unknown)=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=1000;
const validPin=(p:Pin)=>hex(p.release,40)&&hex(p.closureDigest,64)&&id(p.uid)&&id(p.gid)&&Number.isSafeInteger(p.pid)&&p.pid>1&&typeof p.starttime==="string"&&/^[1-9][0-9]{0,19}$/.test(p.starttime);
export function matchesActiveApiReceipt(bytes:Buffer,pin:Pin,bootId:string,now:number){
 try{
  if(!validPin(pin)||!Buffer.isBuffer(bytes)||bytes.length<2||bytes.length>2048||!Number.isSafeInteger(now))return false;
  const raw=new TextDecoder("utf-8",{fatal:true}).decode(bytes),v=JSON.parse(raw),keys=["revision","release","closureDigest","pid","starttime","uid","gid","bootId","issuedMonoMs","expiresMonoMs","nonce"];
  return !!v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))&&
   JSON.stringify(Object.fromEntries([...keys].sort().map(k=>[k,v[k]])))===raw&&v.revision==="b29-api-active.1"&&
   v.release===pin.release&&v.closureDigest===pin.closureDigest&&v.pid===pin.pid&&v.starttime===pin.starttime&&v.uid===pin.uid&&v.gid===pin.gid&&
   typeof v.bootId==="string"&&v.bootId===bootId&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(bootId)&&hex(v.nonce,64)&&
   Number.isSafeInteger(v.issuedMonoMs)&&Number.isSafeInteger(v.expiresMonoMs)&&v.issuedMonoMs>0&&v.issuedMonoMs<=now&&now<v.expiresMonoMs&&v.expiresMonoMs<=v.issuedMonoMs+5000;
 }catch{return false;}
}
function ownStarttime(){
 const raw=readFileSync("/proc/self/stat","utf8"),end=raw.lastIndexOf(")");
 if(end<0||!raw.startsWith(String(process.pid)+" ("))throw unavailable();return raw.slice(end+1).trim().split(/\s+/)[19];
}
export function createInstalledApiActiveReader(pin:Omit<Pin,"pid"|"starttime">){
 const expected={...pin,pid:process.pid,starttime:ownStarttime()??""};if(!validPin(expected))throw unavailable();
 const dir="/run/tradeastra-control",path=dir+"/api-active.json";
 const ancestry=()=>{
  if(realpathSync(dir)!==dir)throw unavailable();
  const st=[dir,"/run","/"].map(p=>lstatSync(p,{bigint:true}));
  for(const [i,x] of st.entries())if(!x.isDirectory()||x.uid!==0n||x.ino===0n||(i===0?(x.gid!==BigInt(expected.gid)||(x.mode&0o7777n)!==0o750n):(x.mode&0o7022n)!==0n))throw unavailable();
  return st;
 };
 return Object.freeze({verified(){
  try{
   if(process.platform!=="linux"||process.pid!==expected.pid||ownStarttime()!==expected.starttime||process.getuid?.()!==expected.uid||process.geteuid?.()!==expected.uid||process.getgid?.()!==expected.gid||process.getegid?.()!==expected.gid||process.getgroups?.().some(g=>g!==expected.gid))return false;
   const b=readRotatingReceiptBytes({ancestry,named:()=>lstatSync(path,{bigint:true}),open:()=>openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK),stat:fd=>fstatSync(fd,{bigint:true}),read:(fd,b,off,len)=>readSync(fd,b,off,len,null),close:fd=>closeSync(fd)},expected.gid);
   return !!b&&matchesActiveApiReceipt(b,expected,readFileSync("/proc/sys/kernel/random/boot_id","utf8").trim(),monotonicMs());
  }catch{return false;}
 }});
}
