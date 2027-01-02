// Staged Linux retained-description custody check. It does NOT start,
// promote, arm or schedule a kernel; no caller-selected path or clock.
import {closeSync,constants,fstatSync,openSync,readFileSync,readSync,type BigIntStats} from "node:fs";
import {createPhysicalKernelOwnerReader,validatePhysicalKernelOwnerPin,type PhysicalKernelOwnerPin} from "./kernelOwnerReceipt.js";

const unavailable=()=>Error("Retained kernel ownership unavailable");
const decimal=(v:string)=>/^(0|[1-9][0-9]{0,19})$/.test(v);
const hex=(v:string)=>/^[0-9a-f]{1,8}$/i.test(v);
function linuxDev(major:bigint,minor:bigint){
 // glibc gnu_dev_makedev: Linux dev_t is an encoded 64-bit integer.
 return ((major&0xfffn)<<8n)|((major&~0xfffn)<<32n)|(minor&0xffn)|((minor&~0xffn)<<12n);
}
type LockRecord={pid:number;dev:string;ino:string;kind:string;exclusive:boolean;start:string;end:string};
function records(lines:string,fdInfo:boolean):LockRecord[]{
 const out:LockRecord[]=[];
 for(const raw of lines.split("\n")){
  if(fdInfo&&!raw.startsWith("lock:"))continue;
  const parts=(fdInfo?raw.slice(5):raw).trim().split(/\s+/);
  // Waiters have a preceding -> and do not own the retained description.
  if(parts.length!==8||parts[1]!=="FLOCK"||parts[2]!=="ADVISORY"||!["WRITE","READ"].includes(parts[3]!))continue;
  const pid=Number(parts[4]),[major,minor,ino,...rest]=parts[5]!.split(":");
  if(!Number.isSafeInteger(pid)||pid<1||!major||!minor||!ino||rest.length||!hex(major)||!hex(minor)||!decimal(ino))continue;
  out.push({pid,dev:linuxDev(BigInt("0x"+major),BigInt("0x"+minor)).toString(),ino,kind:"FLOCK",exclusive:parts[3]==="WRITE",start:parts[6]!,end:parts[7]!});
 }
 return out;
}
export function matchesRetainedKernelLock(fdInfo:string,globalLocks:string,pin:Pick<PhysicalKernelOwnerPin,"kernelPid"|"lockDev"|"lockInode">):boolean{
 try{
  if(fdInfo.length>16384||globalLocks.length>262144||!decimal(pin.lockDev)||!decimal(pin.lockInode))return false;
  const exact=(r:LockRecord)=>r.dev===pin.lockDev&&r.ino===pin.lockInode;
  const owned=(r:LockRecord)=>r.pid===pin.kernelPid&&r.exclusive&&r.start==="0"&&r.end==="EOF";
  const fd=records(fdInfo,true).filter(exact),all=records(globalLocks,false).filter(exact);
  return fd.length===1&&all.length===1&&owned(fd[0]!)&&owned(all[0]!);
 }catch{return false;}
}
function bounded(path:string,limit:number){
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{
  const buf=Buffer.alloc(limit+1);let off=0;
  while(off<buf.length){const n=readSync(fd,buf,off,buf.length-off,null);if(!n)break;off+=n;}
  if(off>limit)throw unavailable();
  return new TextDecoder("utf8",{fatal:true}).decode(buf.subarray(0,off));
 }finally{closeSync(fd);}
}
const same=(a:BigIntStats,b:BigIntStats)=>a.dev===b.dev&&a.ino===b.ino&&a.uid===b.uid&&a.gid===b.gid&&a.mode===b.mode&&a.nlink===b.nlink;
function ownStartTime(pid:number){
 const raw=readFileSync("/proc/self/stat","utf8"),end=raw.lastIndexOf(")");
 if(end<0||!raw.startsWith(String(pid)+" ("))throw unavailable();
 return raw.slice(end+1).trim().split(/\s+/)[19];
}
export type RetainedKernelOwnerPin=Readonly<PhysicalKernelOwnerPin&{lockFd:number}>;
export function createRetainedKernelOwnerObserver(value:RetainedKernelOwnerPin){
 const {lockFd,...physical}=value;
 if(!validatePhysicalKernelOwnerPin(physical)||!Number.isInteger(lockFd)||lockFd<3||lockFd>65535)throw unavailable();
 const pin=Object.freeze({...physical}),root=createPhysicalKernelOwnerReader(pin);
 let certified=false,lost=false;
 const local=()=>{
  try{
   if(process.platform!=="linux"||process.pid!==pin.kernelPid||ownStartTime(process.pid)!==pin.kernelStartTime||
    process.getuid?.()!==pin.kernelUid||process.geteuid?.()!==pin.kernelUid||process.getgid?.()!==pin.socketGid||process.getegid?.()!==pin.socketGid||
    process.getgroups?.().some(g=>g!==pin.socketGid))return false;
   const first=fstatSync(lockFd,{bigint:true});
   if(!first.isFile()||first.uid!==0n||first.gid!==0n||(first.mode&0o7777n)!==0o600n||first.nlink!==1n||
    first.dev.toString()!==pin.lockDev||first.ino.toString()!==pin.lockInode)return false;
   const fdInfo=bounded("/proc/self/fdinfo/"+lockFd,16384),locks=bounded("/proc/locks",262144);
   return matchesRetainedKernelLock(fdInfo,locks,pin)&&same(first,fstatSync(lockFd,{bigint:true}))&&ownStartTime(process.pid)===pin.kernelStartTime;
  }catch{return false;}
 };
 return Object.freeze({observe(){
  if(lost)return Object.freeze({retained:"lost" as const,root:"unavailable" as const});
  const current=local();
  if(!current){if(certified)lost=true;return Object.freeze({retained:lost?"lost" as const:"unverified" as const,root:"unavailable" as const});}
  const fresh=root.verified();
  if(!local()){if(certified)lost=true;return Object.freeze({retained:lost?"lost" as const:"unverified" as const,root:"unavailable" as const});}
  if(fresh)certified=true;
  // After independently certified startup, an absent publisher is distinct
  // from losing the exact retained descriptor. This is evidence only.
  return Object.freeze({retained:certified?"verified" as const:"unverified" as const,root:fresh?"verified" as const:"unavailable" as const});
 }});
}
