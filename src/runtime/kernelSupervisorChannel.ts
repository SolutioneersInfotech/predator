// Staged one-shot connected channel. Root is trusted by the immutable
// filesystem endpoint; the root issuer authenticates the kernel SO_PEERCRED.
import {createConnection,type Socket} from "node:net";
import {lstatSync,realpathSync,type BigIntStats} from "node:fs";
import {validKernelScanChallenge,challengeMaxAge,monotonicMs,scanMaxAge,type KernelScanAnswer,type KernelScanChallenge} from "./kernelOwnerReceipt.js";
import type {CrossUidCustody} from "./testnetCrossUidPath.js";
export const supervisorSocket="/run/tradeastra-control/readiness.sock";
const maxBody=1024;
const unavailable=()=>Error("Kernel supervisor channel unavailable");
const same=(a:BigIntStats,b:BigIntStats)=>a.dev===b.dev&&a.ino===b.ino&&a.uid===b.uid&&a.gid===b.gid&&a.mode===b.mode&&a.nlink===b.nlink;
function observe(c:CrossUidCustody){
 if(process.platform!=="linux"||c.version!=="testnet-cross-uid-path.1"||!Number.isSafeInteger(c.kernelUid)||c.kernelUid<1000||
  !Number.isSafeInteger(c.socketGid)||c.socketGid<1000||c.apiUid===c.kernelUid||
  process.getuid?.()!==c.kernelUid||process.geteuid?.()!==c.kernelUid||process.getgid?.()!==c.socketGid||process.getegid?.()!==c.socketGid||
  process.getgroups?.().length!==1||process.getgroups?.()[0]!==c.socketGid||realpathSync("/run/tradeastra-control")!=="/run/tradeastra-control")throw unavailable();
 const parents=["/","/run","/run/tradeastra-control"].map(p=>lstatSync(p,{bigint:true})),s=lstatSync(supervisorSocket,{bigint:true});
 if(parents.some((p,i)=>!p.isDirectory()||p.uid!==0n||(p.mode&0o7022n)!==0n||(i===2&&(p.gid!==BigInt(c.socketGid)||(p.mode&0o7777n)!==0o750n)))||
  !s.isSocket()||s.uid!==0n||s.gid!==BigInt(c.socketGid)||(s.mode&0o7777n)!==0o660n||s.nlink!==1n)throw unavailable();
 return [...parents,s];
}
export function decodeSupervisorChallenge(frame:Buffer):KernelScanChallenge{
 try{
  if(!Buffer.isBuffer(frame)||frame.length<2||frame.length>maxBody)throw unavailable();
  const raw=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(frame),v:unknown=JSON.parse(raw);
  if(JSON.stringify(v)!==raw||!validKernelScanChallenge(v))throw unavailable();
  return v;
 }catch{throw unavailable();}
}
function receive(socket:Socket):Promise<Buffer>{
 return new Promise((resolve,reject)=>{
  let done=false,used=0,length:number|undefined;const buf=Buffer.alloc(maxBody+4);
  const finish=(value?:Buffer)=>{
   if(done)return;done=true;socket.off("data",data);socket.off("error",end);socket.off("close",end);socket.off("end",end);
   if(value){socket.on("data",()=>socket.destroy());resolve(value);}else reject(unavailable());
  };
  const end=()=>finish();
  const data=(chunk:Buffer)=>{
   if(used+chunk.length>buf.length)return finish();
   chunk.copy(buf,used);used+=chunk.length;
   if(length===undefined&&used>=4){length=buf.readUInt32BE(0);if(length<2||length>maxBody)return finish();}
   if(length!==undefined&&used>=length+4)finish(used===length+4?buf.subarray(4,used):undefined);
  };
  socket.on("data",data);socket.once("close",end);socket.once("end",end);socket.once("error",end);
 });
}
// Called only by the actual dedicated process; no caller-selected path or
// transport, and no retries. Joining the responder is mandatory even after
// timeout so the actual kernel storage cannot be closed under its query.
export async function answerSupervisorOnce(custody:CrossUidCustody,signal:AbortSignal,respond:(q:KernelScanChallenge)=>Promise<KernelScanAnswer|null>):Promise<boolean>{
 let socket:Socket|undefined,timer:ReturnType<typeof setTimeout>|undefined,expired=false;
 const abort=()=>{expired=true;socket?.destroy();};
 try{
  if(signal.aborted)return false;
  const pre=observe(custody),deadline=monotonicMs()+challengeMaxAge;
  const current=()=>{const post=observe(custody);if(!post.every((x,i)=>same(x,pre[i]!))||!socket||socket.destroyed||expired||signal.aborted||monotonicMs()>=deadline)throw unavailable();};
  socket=createConnection({path:supervisorSocket});socket.on("error",()=>{});
  timer=setTimeout(abort,challengeMaxAge);signal.addEventListener("abort",abort,{once:true});if(signal.aborted)abort();
  const payload=await receive(socket);current();const challenge=decodeSupervisorChallenge(payload);
  const reply=await respond(challenge);current();
  if(!reply||reply.revision!==challenge.revision||reply.nonce!==challenge.nonce||reply.issuedMonoMs!==challenge.issuedMonoMs||
    !Number.isSafeInteger(reply.scanMonoMs)||reply.scanMonoMs<=0||!Number.isSafeInteger(reply.observedMonoMs)||
    reply.scanMonoMs>reply.observedMonoMs||reply.observedMonoMs<challenge.issuedMonoMs||
    reply.observedMonoMs>monotonicMs()||monotonicMs()-reply.scanMonoMs>=scanMaxAge)return false;
  // Explicit projection, never emit arbitrary responder keys/data.
  const body=Buffer.from(JSON.stringify({revision:reply.revision,nonce:reply.nonce,issuedMonoMs:reply.issuedMonoMs,scanMonoMs:reply.scanMonoMs,observedMonoMs:reply.observedMonoMs}),"utf8");
  if(body.length>maxBody)return false;
  const h=Buffer.alloc(4);h.writeUInt32BE(body.length);current();
  await new Promise<void>((resolve,reject)=>{
    const fail=()=>reject(unavailable());socket!.once("error",fail);socket!.once("close",fail);
    socket!.end(Buffer.concat([h,body]),()=>{socket!.off("error",fail);socket!.off("close",fail);resolve();});
  });return !expired&&!signal.aborted;
 }catch{return false;}
 finally{if(timer)clearTimeout(timer);signal.removeEventListener("abort",abort);socket?.destroy();}
}

// Staged serial heartbeat for the actual dedicated process. Readiness channel
// failure is not physical owner loss; it must not stop protective execution.
// No provider is contacted and no independent authority is granted by this loop.
export async function runSupervisorReadinessHeartbeat(signal:AbortSignal,answer:()=>Promise<boolean>){
 const {setTimeout:wait}=await import("node:timers/promises");
 while(!signal.aborted){
  try{await answer();}catch{/* A root proof is absent; never claim readiness. */}
  if(!signal.aborted)await wait(250,undefined,{signal}).catch(()=>{});
 }
}
