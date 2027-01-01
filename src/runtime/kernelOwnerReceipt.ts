// Staged, read-only supervisor receipt. No owner election or file publication.
import {constants,closeSync,fstatSync,lstatSync,openSync,readSync,readFileSync,realpathSync,type BigIntStats} from "node:fs";
export const physicalOwnerPath="/run/tradeastra-control/kernel-owner.json";
export const physicalOwnerRevision="b29-kernel-physical-owner.1";
export const kernelOwnerReceiptPath="/run/tradeastra-kernel-readiness/paper.json";
export const receiptRevision="b29-kernel-owner-receipt.1";
export const challengeRevision="b29-kernel-scan-challenge.1";
export const receiptMaxAge=1500,scanMaxAge=15000,challengeMaxAge=3000;
const maxBytes=2048;
const unavailable=()=>Error("Kernel ownership readiness unavailable");
const hex=(x:unknown,n:number)=>typeof x==="string"&&x.length===n&&/^[a-f0-9]+$/.test(x);
const decimal=(x:unknown)=>typeof x==="string"&&/^(0|[1-9][0-9]{0,19})$/.test(x);
const number=(x:unknown):x is number=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=0;
const id=(x:unknown):x is number=>number(x)&&x>=1000&&x<=0xfffffffe;
const record=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==="object"&&!Array.isArray(x);
const exact=(x:unknown,keys:string[]):x is Record<string,unknown>=>record(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const boot=(x:unknown)=>typeof x==="string"&&/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
export const monotonicMs=()=>Number(process.hrtime.bigint()/1000000n);
export type KernelOwnerPin=Readonly<{release:string;closureDigest:string;kernelPid:number;kernelStartTime:string;lockDev:string;lockInode:string;paperUid:number;paperGid:number}>;
export type PhysicalKernelOwnerPin=Readonly<{release:string;closureDigest:string;kernelPid:number;kernelStartTime:string;lockDev:string;lockInode:string;kernelUid:number;socketGid:number}>;
export type KernelScanChallenge=Readonly<{revision:typeof challengeRevision;nonce:string;issuedMonoMs:number}>;
export type KernelScanAnswer=Readonly<{revision:typeof challengeRevision;nonce:string;issuedMonoMs:number;scanMonoMs:number;observedMonoMs:number}>;
export function validKernelScanChallenge(value:unknown,now=monotonicMs()):value is KernelScanChallenge{
 return exact(value,["revision","nonce","issuedMonoMs"])&&value.revision===challengeRevision&&hex(value.nonce,64)&&number(value.issuedMonoMs)&&number(now)&&now>=value.issuedMonoMs&&now-value.issuedMonoMs<challengeMaxAge;
}
export function validateKernelOwnerPin(value:unknown):value is KernelOwnerPin{
 return exact(value,["release","closureDigest","kernelPid","kernelStartTime","lockDev","lockInode","paperUid","paperGid"])&&
  hex(value.release,40)&&hex(value.closureDigest,64)&&number(value.kernelPid)&&value.kernelPid>1&&decimal(value.kernelStartTime)&&value.kernelStartTime!=="0"&&
  decimal(value.lockDev)&&decimal(value.lockInode)&&value.lockInode!=="0"&&id(value.paperUid)&&id(value.paperGid);
}
// Sorted, canonical UTF-8 JSON rejects duplicate keys, alternate numbers,
// extra fields and arbitrary raw data. This pure validator is not authority.
export function matchesKernelOwnerReceipt(bytes:Buffer,pin:KernelOwnerPin,bootId:string,now:number):boolean{
 try{
  if(!Buffer.isBuffer(bytes)||bytes.length<2||bytes.length>maxBytes||!validateKernelOwnerPin(pin)||!boot(bootId)||!number(now))return false;
  const text=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes),v:unknown=JSON.parse(text);
  if(!exact(v,["revision","release","closureDigest","kernelPid","kernelStartTime","lockDev","lockInode","bootId","scanMonoMs","issuedMonoMs","expiresMonoMs","nonce"]))return false;
  if(JSON.stringify(Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])))!==text)return false;
  if(v.revision!==receiptRevision||v.release!==pin.release||v.closureDigest!==pin.closureDigest||v.kernelPid!==pin.kernelPid||
    v.kernelStartTime!==pin.kernelStartTime||v.lockDev!==pin.lockDev||v.lockInode!==pin.lockInode||v.bootId!==bootId||!hex(v.nonce,64)||
    !number(v.scanMonoMs)||!number(v.issuedMonoMs)||!number(v.expiresMonoMs))return false;
  return v.scanMonoMs>0&&v.scanMonoMs<=v.issuedMonoMs&&v.issuedMonoMs<=now&&now<v.expiresMonoMs&&
    v.expiresMonoMs<=v.issuedMonoMs+receiptMaxAge&&v.expiresMonoMs<=v.scanMonoMs+scanMaxAge;
 }catch{return false;}
}
const same=(a:BigIntStats,b:BigIntStats)=>a.dev===b.dev&&a.ino===b.ino&&a.uid===b.uid&&a.gid===b.gid&&a.mode===b.mode&&a.nlink===b.nlink;
const sameFile=(a:BigIntStats,b:BigIntStats)=>same(a,b)&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
function parents(pin:KernelOwnerPin){
 const dir="/run/tradeastra-kernel-readiness";
 if(realpathSync(dir)!==dir)throw unavailable();
 const found=[dir,"/run","/"].map(path=>lstatSync(path,{bigint:true}));
 for(const [i,x] of found.entries())if(!x.isDirectory()||x.uid!==0n||x.ino===0n||
  (i===0?(x.gid!==BigInt(pin.paperGid)||(x.mode&0o7777n)!==0o750n):(x.mode&0o7022n)!==0n))throw unavailable();
 return found;
}
// Only this fixed real reader can feed non-fixture PAPER. No caller-selected
// path, clock, raw receipt, reader callback or credential.
export function createKernelOwnerReceiptReader(pin:KernelOwnerPin){
 if(!validateKernelOwnerPin(pin))throw unavailable();
 const expected=Object.freeze({...pin});
 return Object.freeze({verified(){
  let fd:number|undefined;
  try{
   if(process.platform!=="linux"||process.getuid?.()!==expected.paperUid||process.geteuid?.()!==expected.paperUid||
    process.getgid?.()!==expected.paperGid||process.getegid?.()!==expected.paperGid||process.getgroups?.().length!==1||
    process.getgroups?.()[0]!==expected.paperGid||typeof constants.O_NOFOLLOW!=="number")return false;
   const ancestry=parents(expected),before=lstatSync(kernelOwnerReceiptPath,{bigint:true});
   if(!before.isFile()||before.uid!==0n||before.gid!==BigInt(expected.paperGid)||(before.mode&0o7777n)!==0o640n||
    before.nlink!==1n||before.size<2n||before.size>BigInt(maxBytes))return false;
   fd=openSync(kernelOwnerReceiptPath,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
   if(!sameFile(before,fstatSync(fd,{bigint:true})))return false;
   const b=Buffer.alloc(maxBytes+1);let total=0;
   while(total<b.length){const n=readSync(fd,b,total,b.length-total,null);if(!n)break;total+=n;}
   if(BigInt(total)!==before.size||!sameFile(before,fstatSync(fd,{bigint:true}))||!sameFile(before,lstatSync(kernelOwnerReceiptPath,{bigint:true})))return false;
   if(!parents(expected).every((x,i)=>same(x,ancestry[i]!)))return false;
   const bootId=readFileSync("/proc/sys/kernel/random/boot_id","utf8").trim();
   return matchesKernelOwnerReceipt(b.subarray(0,total),expected,bootId,monotonicMs());
  }catch{return false;}finally{if(fd!==undefined)closeSync(fd);}
 }});
}

// Distinct startup/physical custody evidence: deliberately has no scan status,
// API PID, strategy readiness or permission to transfer ownership.
export function validatePhysicalKernelOwnerPin(value:unknown):value is PhysicalKernelOwnerPin{
 return exact(value,["release","closureDigest","kernelPid","kernelStartTime","lockDev","lockInode","kernelUid","socketGid"])&&
  hex(value.release,40)&&hex(value.closureDigest,64)&&number(value.kernelPid)&&value.kernelPid>1&&decimal(value.kernelStartTime)&&value.kernelStartTime!=="0"&&
  decimal(value.lockDev)&&decimal(value.lockInode)&&value.lockInode!=="0"&&id(value.kernelUid)&&id(value.socketGid);
}
export function matchesPhysicalKernelOwnerReceipt(bytes:Buffer,pin:PhysicalKernelOwnerPin,bootId:string,now:number):boolean{
 try{
  if(!Buffer.isBuffer(bytes)||bytes.length<2||bytes.length>maxBytes||!validatePhysicalKernelOwnerPin(pin)||!boot(bootId)||!number(now))return false;
  const text=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes),v:unknown=JSON.parse(text);
  if(!exact(v,["revision","release","closureDigest","kernelPid","kernelStartTime","lockDev","lockInode","bootId","issuedMonoMs","expiresMonoMs","nonce"]))return false;
  if(JSON.stringify(Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])))!==text)return false;
  return v.revision===physicalOwnerRevision&&v.release===pin.release&&v.closureDigest===pin.closureDigest&&
   v.kernelPid===pin.kernelPid&&v.kernelStartTime===pin.kernelStartTime&&v.lockDev===pin.lockDev&&v.lockInode===pin.lockInode&&
   v.bootId===bootId&&hex(v.nonce,64)&&number(v.issuedMonoMs)&&number(v.expiresMonoMs)&&v.issuedMonoMs>0&&
   v.issuedMonoMs<=now&&now<v.expiresMonoMs&&v.expiresMonoMs<=v.issuedMonoMs+receiptMaxAge;
 }catch{return false;}
}
function ownStartTime(pid:number){
 const raw=readFileSync("/proc/self/stat","utf8"),end=raw.lastIndexOf(")");
 if(!raw.startsWith(String(pid)+" (")||end<0)throw unavailable();
 const field=raw.slice(end+1).trim().split(/\s+/)[19];
 if(!decimal(field)||field==="0")throw unavailable();
 return field;
}
// The kernel may only read a proof pinned to its own PID/start time, release,
// credential lane, retained lock inode and boot. No caller supplied clock or
// source. Absence is unverified, NOT proof of physical predecessor death.
export function createPhysicalKernelOwnerReader(pin:PhysicalKernelOwnerPin){
 if(!validatePhysicalKernelOwnerPin(pin))throw unavailable();
 const expected=Object.freeze({...pin}),dir="/run/tradeastra-control";
 const ancestry=()=>{
  if(realpathSync(dir)!==dir)throw unavailable();
  const found=[dir,"/run","/"].map(path=>lstatSync(path,{bigint:true}));
  if(found.some((x,i)=>!x.isDirectory()||x.uid!==0n||x.ino===0n||
   (i===0?(x.gid!==BigInt(expected.socketGid)||(x.mode&0o7777n)!==0o750n):(x.mode&0o7022n)!==0n)))throw unavailable();
  return found;
 };
 return Object.freeze({verified(){
  let fd:number|undefined;
  try{
   if(process.platform!=="linux"||process.pid!==expected.kernelPid||ownStartTime(process.pid)!==expected.kernelStartTime||
    process.getuid?.()!==expected.kernelUid||process.geteuid?.()!==expected.kernelUid||
    process.getgid?.()!==expected.socketGid||process.getegid?.()!==expected.socketGid||
    process.getgroups?.().some(g=>g!==expected.socketGid)||typeof constants.O_NOFOLLOW!=="number")return false;
   const parents=ancestry(),before=lstatSync(physicalOwnerPath,{bigint:true});
   if(!before.isFile()||before.uid!==0n||before.gid!==BigInt(expected.socketGid)||(before.mode&0o7777n)!==0o640n||
    before.nlink!==1n||before.size<2n||before.size>BigInt(maxBytes))return false;
   fd=openSync(physicalOwnerPath,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
   if(!sameFile(before,fstatSync(fd,{bigint:true})))return false;
   const b=Buffer.alloc(maxBytes+1);let total=0;
   while(total<b.length){const n=readSync(fd,b,total,b.length-total,null);if(!n)break;total+=n;}
   if(BigInt(total)!==before.size||!sameFile(before,fstatSync(fd,{bigint:true}))||!sameFile(before,lstatSync(physicalOwnerPath,{bigint:true})))return false;
   if(!ancestry().every((x,i)=>same(x,parents[i]!))||ownStartTime(process.pid)!==expected.kernelStartTime)return false;
   const bootId=readFileSync("/proc/sys/kernel/random/boot_id","utf8").trim();
   return matchesPhysicalKernelOwnerReceipt(b.subarray(0,total),expected,bootId,monotonicMs());
  }catch{return false;}finally{if(fd!==undefined)closeSync(fd);}
 }});
}
