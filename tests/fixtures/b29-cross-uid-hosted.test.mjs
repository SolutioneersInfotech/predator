// MUST execute only in the explicitly isolated hosted container workflow.
import test from "node:test";
import assert from "node:assert/strict";
import {existsSync,lstatSync,readFileSync,readdirSync,mkdirSync,chmodSync,chownSync,renameSync,writeFileSync,symlinkSync,unlinkSync,rmSync} from "node:fs";
import {execFileSync,spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import readline from "node:readline";
import {once} from "node:events";
import net from "node:net";
import {X509Certificate} from "node:crypto";
import {attestSplitConfiguration} from "../../src/runtime/splitConfigAttestation.ts";
import {workerResearchFixtureBundle} from "./b29-worker-research-profile.mjs";
import {selectSyntheticProtectedService} from "./b29-trusted-loader-fixture.mjs";
import {monotonicMs} from "../../src/runtime/kernelOwnerReceipt.ts";
import {crossUidRoot,crossUidDirectory,crossUidPath,crossUidSocketNames} from "../../src/runtime/testnetCrossUidPath.ts";
import {request,tokenB,board} from "./b29-read-uds-process.mjs";
const root=crossUidRoot,dir=crossUidDirectory,socket=crossUidPath("control.sock");
function disposable(){
 assert.equal(process.env.B29_CROSS_UID_DISPOSABLE,"1");assert.equal(process.geteuid(),0);assert.ok(existsSync("/.dockerenv"));
 const mounts=readFileSync("/proc/self/mountinfo","utf8").split("\n");for(const p of ["/run","/tmp"])assert.ok(mounts.some(x=>x.split(" ")[4]===p&&x.split(" - ")[1]?.startsWith("tmpfs ")));
 assert.deepEqual(readdirSync("/sys/class/net"),["lo"]);assert.equal(existsSync(root),false);
}
const childfile=fileURLToPath(new URL("./b29-cross-uid-process.mjs",import.meta.url));
// Each exchange has a finite bound independently of node:test's outer timeout.
async function bounded(promise,label,ms=5000){
 let timer;
 try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("fixture timeout: "+label)),ms);})]);}
 finally{clearTimeout(timer);}
}
const pathMode=(p,uid,gid,mode)=>{const s=lstatSync(p);assert.equal(s.uid,uid);assert.equal(s.gid,gid);assert.equal(s.mode&0o7777,mode);};
test("isolated distinct kernel/API effective UIDs: exact socket custody, pinned mTLS, retained kernel, reject physical/ABI/peer violations",{timeout:60000},async t=>{
 disposable();const children=[];t.after(async()=>{
  const failures=[];
  for(const c of children){
   c.stdin.destroy();
   if(c.exitCode===null&&c.signalCode===null){
    const e=once(c,"exit");
    try{assert.equal(c.kill("SIGKILL"),true);await bounded(e,"synthetic child cleanup",2000);}catch{failures.push("child cleanup");}
   }
   c.stdout.destroy();
  }
  rmSync(root,{recursive:true,force:true});
  assert.deepEqual(failures,[]);
 });
 for(const [p,uid,gid,mode] of [[root,0,2103,0o750],[dir,2101,2103,0o750],[root+"/keys-kernel",2101,2103,0o700],[root+"/keys-api",2102,2103,0o700]]){mkdirSync(p,{mode});chownSync(p,uid,gid);chmodSync(p,mode);pathMode(p,uid,gid,mode);}
 for(const [name,uid] of [["kernel",2101],["api",2102],["rogue",2102]]){
  const key=root+"/keys-"+(name==="kernel"?"kernel":"api")+"/"+name+".key",crt=root+"/"+name+".crt";
  execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=fixture-"+name,"-keyout",key,"-out",crt],{stdio:"ignore",timeout:5000});
  chownSync(key,uid,2103);chmodSync(key,0o600);chownSync(crt,0,2103);chmodSync(crt,0o640);
 }
 // Separate one-shot root-side synthetic loader. The only bytes supplied
 // are disposable fixture certificates/keys created above. No actual service
 // is launched from this selector; existing child tests still exercise
 // OS custody and mTLS independently.
 const profiles=workerResearchFixtureBundle(5432,false),attestation=attestSplitConfiguration(profiles);
 const material=name=>({cert:readFileSync(root+"/"+name+".crt"),key:readFileSync(root+"/keys-"+(name==="kernel"?"kernel":"api")+"/"+name+".key")});
 const kernelMaterial=material("kernel"),apiMaterial=material("api");
 const kernelPin=new X509Certificate(kernelMaterial.cert).fingerprint256,apiPin=new X509Certificate(apiMaterial.cert).fingerprint256;
 const bundle=()=>({mode:"disposable-synthetic-fixture-only",profiles:structuredClone(profiles),attestation:structuredClone(attestation),
  peerReview:{kernelFingerprint256:kernelPin,apiFingerprint256:apiPin,socketGid:2103,paperGid:2104},
  peerMaterial:{kernel:{cert:Buffer.from(kernelMaterial.cert),key:Buffer.from(kernelMaterial.key)},api:{cert:Buffer.from(apiMaterial.cert),key:Buffer.from(apiMaterial.key)}}});
 const kernelLoad=selectSyntheticProtectedService(bundle(),"kernel"),apiLoad=selectSyntheticProtectedService(bundle(),"api"),paperLoad=selectSyntheticProtectedService(bundle(),"paper");
 for(const item of [kernelLoad,apiLoad,paperLoad]){
  assert.equal(item.productionActivation,false);assert.equal(item.physicalCustody,"unverified");assert.equal(item.actualEffectivePrivileges,"unverified");
  assert.deepEqual(item.profile,profiles[item.service]);assert.deepEqual(item.attestation,attestation);assert.ok(Object.isFrozen(item.profile.env));
  for(const other of Object.keys(profiles).filter(k=>k!==item.service)){
   for(const [key,value] of Object.entries(profiles[other].env).filter(([k])=>/PASSWORD|SECRET/.test(k))){
    assert.equal(Object.hasOwn(item.profile.env,key),false);assert.ok(!Object.values(item.profile.env).includes(value));
   }
  }
 }
 assert.ok(kernelLoad.peer.key.equals(kernelMaterial.key));assert.equal(kernelLoad.peer.peerFingerprint256,apiPin);
 assert.ok(kernelLoad.peer.ca.includes(Buffer.from(kernelMaterial.cert.toString("utf8").trim())));assert.ok(kernelLoad.peer.ca.includes(Buffer.from(apiMaterial.cert.toString("utf8").trim())));
 assert.ok(!kernelLoad.peer.ca.includes(apiMaterial.key));
 const expectedPeers={read:"control.sock",command:"command.sock",retirement:"retirement.sock",refresh:"refresh.sock",admission:"admission.sock",
  reveal:"reveal.sock",enroll:"enroll.sock",disconnect:"disconnect.sock"};
 assert.deepEqual(Object.keys(apiLoad.apiPeers),Object.keys(expectedPeers));
 for(const [op,name] of Object.entries(expectedPeers)){
  const peer=apiLoad.apiPeers[op];assert.equal(peer.path,crossUidPath(name));assert.equal(peer.ownerUid,2101);
  assert.equal(peer.peerFingerprint256,kernelPin);assert.ok(peer.key.equals(apiMaterial.key));assert.ok(!peer.ca.includes(kernelMaterial.key));
 }
 assert.equal(Object.hasOwn(paperLoad,"custody"),false);assert.equal(Object.hasOwn(paperLoad,"peer"),false);assert.equal(Object.hasOwn(paperLoad,"apiPeers"),false);
 const otherKey=Buffer.from(apiLoad.apiPeers.command.key);apiLoad.apiPeers.read.key.fill(0);
 assert.ok(apiLoad.apiPeers.command.key.equals(otherKey));assert.ok(otherKey.equals(apiMaterial.key));
 for(const alter of [
  b=>b.mode="production", b=>b.profiles.api.env.TA_TESTNET_SECRET_KEY=b.profiles.kernel.env.TA_TESTNET_SECRET_KEY,
  b=>b.profiles.paper.env.TA_PAPER_LINEAR_PASSWORD=b.profiles.kernel.env.TA_TESTNET_AUTHORITY_PASSWORD,
  b=>b.profiles.kernel.env.B10_OPERATOR_PASSWORD="never-echo",
  b=>Object.defineProperty(b.profiles.kernel.env,"TA_TESTNET_SECRET_KEY",{get(){throw Error("never-echo")},enumerable:true}),
  b=>b.attestation.revision="b29-split-config.2",b=>b.attestation.services[0].configuredUid++,
  b=>b.peerReview.paperGid=b.peerReview.socketGid,b=>b.peerReview.kernelFingerprint256=apiPin,
  b=>b.peerMaterial.kernel.key=Buffer.from(b.peerMaterial.api.key),
  b=>b.peerMaterial.api.cert=Buffer.concat([b.peerMaterial.api.cert,b.peerMaterial.kernel.cert]),
  b=>b.peerMaterial.api.key=Buffer.concat([b.peerMaterial.api.key,b.peerMaterial.kernel.key]),
  b=>b.peerMaterial.api=material("rogue"),b=>b.peerMaterial.paper=material("rogue"),
  b=>b.peerMaterial.api.cert=Buffer.alloc(65537),b=>b.extra="never-echo"
 ]){
  const invalid=bundle();alter(invalid);
  assert.throws(()=>selectSyntheticProtectedService(invalid,"api"),{message:"Synthetic protected loader unavailable"});
 }
 assert.throws(()=>selectSyntheticProtectedService(bundle(),"supervisor"),{message:"Synthetic protected loader unavailable"});
 for(const p of [root,dir,root+"/keys-kernel",root+"/keys-api"]){const acl=execFileSync("getfacl",["-c","-p",p],{encoding:"utf8",timeout:5000});assert.ok(!acl.split("\n").some(x=>/^default:|^(user|group):[^:]+:|^mask:/.test(x)));}
 const spawnChild=async(role,uid,gid=2103)=>{
  const c=spawn("setpriv",["--reuid",String(uid),"--regid",String(gid),"--clear-groups","--no-new-privs",process.execPath,"--v8-pool-size=2","--import","tsx",childfile,role],{env:{PATH:process.env.PATH,UV_THREADPOOL_SIZE:"2",B29_CROSS_UID_DISPOSABLE:"1"},stdio:["pipe","pipe","ignore"]});children.push(c);const closed=once(c,"close");const failedSpawn=new Promise((_,reject)=>c.once("error",reject));closed.catch(()=>{});failedSpawn.catch(()=>{});const rl=readline.createInterface({input:c.stdout}),it=rl[Symbol.asyncIterator]();
  const next=async()=>{const r=await bounded(Promise.race([it.next(),failedSpawn]),"synthetic child reply");assert.equal(r.done,false);return JSON.parse(r.value);};const ready=await next();
  assert.equal(ready.identity.uid,uid);assert.equal(ready.identity.euid,uid);assert.equal(ready.identity.gid,gid);assert.equal(ready.identity.egid,gid);assert.deepEqual(ready.identity.groups,[gid]);assert.equal(ready.identity.capabilitiesClear,true);assert.equal(ready.identity.noNewPrivs,true);
  if(ready.ready===false){c.stdin.end();assert.deepEqual(await bounded(closed,"negative fixture child exit"),[1,null]);rl.close();}
  return {c,ready,ask:async m=>{c.stdin.write(JSON.stringify(m)+"\n");const response=await next();if(m.action==="close")c.stdin.end();return response;}};
 };
 // Preexisting regular and symlink reject without chmod/unlink.
 writeFileSync(socket,"synthetic",{mode:0o640});chownSync(socket,2101,2103);chmodSync(socket,0o640);
 const regular=await spawnChild("cross-kernel",2101);assert.equal(regular.ready.ready,false);pathMode(socket,2101,2103,0o640);unlinkSync(socket);
 symlinkSync(root+"/kernel.crt",socket);const alias=await spawnChild("cross-kernel",2101);assert.equal(alias.ready.ready,false);assert.ok(lstatSync(socket).isSymbolicLink());unlinkSync(socket);
 const kernel=await spawnChild("cross-kernel",2101);assert.equal(kernel.ready.ready,true);const pid=kernel.ready.identity.pid;pathMode(socket,2101,2103,0o660);
 const stale=await spawnChild("cross-kernel",2101);assert.equal(stale.ready.ready,false);pathMode(socket,2101,2103,0o660);
 let api=await spawnChild("cross-api",2102);assert.equal(api.ready.ready,true);assert.deepEqual(await api.ask({action:"permissions"}),{denied:[true,true,true,true]});
 assert.deepEqual(await api.ask({request:request("bot-count")}),{result:{ok:true,value:2}});assert.deepEqual(await api.ask({request:request("bot-count",{token:tokenB})}),{result:{ok:true,value:3}});
 const exit=once(api.c,"exit");assert.deepEqual(await api.ask({action:"close"}),{closed:true});assert.deepEqual(await bounded(exit,"API graceful exit"),[0,null]);
 api=await spawnChild("cross-api",2102);assert.equal(api.ready.ready,true);assert.equal(kernel.c.pid,pid);assert.equal(kernel.c.exitCode,null);assert.deepEqual(await api.ask({request:request("board")}),{result:{ok:true,value:board}});
 const before=(await kernel.ask({action:"calls"})).count;for(const action of ["rogue","wrong-pin"])assert.deepEqual(await api.ask({action}),{error:"testnet_control_unavailable"});
 assert.deepEqual(await api.ask({action:"raw",kind:"oversize"}),{responses:[]});assert.deepEqual(await api.ask({action:"raw",kind:"wrong-abi"}),{responses:[{protocol:"testnet-control-read.2",requestId:null,ok:false,code:"invalid_request"}]});assert.equal((await kernel.ask({action:"calls"})).count,before);
 // A root-owned test mutation simulates unsafe custody. Existing connection
 // must not return a reply after endpoint identity changes; restore exact bound
 // inode before closing since Node owns unlink at close.
 await kernel.ask({action:"mode",mode:"delay"});const pending=api.ask({request:request("board")});let started=false;
 for(let i=0;i<30;i++){if((await kernel.ask({action:"calls"})).count>before){started=true;break;}await new Promise(r=>setTimeout(r,30));}assert.ok(started);
 renameSync(socket,socket+".held");writeFileSync(socket,"synthetic",{mode:0o660});chownSync(socket,2101,2103);chmodSync(socket,0o660);
 assert.deepEqual(await pending,{error:"testnet_control_unavailable"});unlinkSync(socket);renameSync(socket+".held",socket);await kernel.ask({action:"mode",mode:"normal"});
 chmodSync(socket,0o666);assert.deepEqual(await api.ask({request:request("board")}),{error:"testnet_control_unavailable"});chmodSync(socket,0o660);
 chownSync(socket,2101,2104);assert.deepEqual(await api.ask({request:request("board")}),{error:"testnet_control_unavailable"});chownSync(socket,2101,2103);
 const wrong=await spawnChild("cross-api",2102,2104);assert.equal(wrong.ready.ready,false);const wrongUid=await spawnChild("cross-api",2104);assert.equal(wrongUid.ready.ready,false);
 assert.deepEqual(await api.ask({request:request("board")}),{result:{ok:true,value:board}});assert.equal(kernel.c.pid,pid);
 const end=once(kernel.c,"exit");assert.deepEqual(await kernel.ask({action:"close"}),{closed:true});assert.deepEqual(await bounded(end,"kernel graceful exit"),[0,null]);assert.equal(existsSync(socket),false);
 const apiEnd=once(api.c,"exit");assert.deepEqual(await api.ask({action:"close"}),{closed:true});assert.deepEqual(await bounded(apiEnd,"API graceful exit"),[0,null]);
 // All eight actual fixed endpoint binders coexist under one distinct-UID
 // child. The dispatcher is deliberately a synthetic transport probe; the
 // separate disposable PG fixture tests the actual typed service handlers.
 const all=await spawnChild("cross-kernel-all",2101);assert.equal(all.ready.ready,true);
 const allApi=await spawnChild("cross-api",2102);assert.equal(allApi.ready.ready,true);
 assert.deepEqual(await allApi.ask({action:"probe-all"}),{probed:true});
 assert.deepEqual(await all.ask({action:"all-count"}),{calls:[]});
 assert.deepEqual(await allApi.ask({action:"probe-all",wrong:true}),{error:"testnet_control_unavailable"});
 assert.deepEqual(await all.ask({action:"all-count"}),{calls:[]});
 for(const name of crossUidSocketNames){
  pathMode(crossUidPath(name),2101,2103,0o660);
  const rejected=await allApi.ask({action:"raw-all",name,wrong:true});
  assert.equal(rejected.responses.length,1);assert.equal(rejected.responses[0].code,"invalid_request");
  const accepted=await allApi.ask({action:"raw-all",name});assert.deepEqual(accepted,{responses:[{fixture:name,accepted:true}]});
 }
 assert.deepEqual(await all.ask({action:"all-count"}),{calls:crossUidSocketNames});
 // Actual root-owned supervisor socket, synthetic kernel scan challenge.
 // Existing physical host custody fixture authenticates the peer separately.
 const supervisor=root+"/readiness.sock";assert.equal(existsSync(supervisor),false);
 let answerResolve,answerReject;const answer=new Promise((r,j)=>{answerResolve=r;answerReject=j;});answer.catch(()=>{});
 const challengeServer=net.createServer(s=>{
  s.on("error",answerReject);let bytes=Buffer.alloc(0);
  const q={revision:"b29-kernel-scan-challenge.1",nonce:"e".repeat(64),issuedMonoMs:monotonicMs()},body=Buffer.from(JSON.stringify(q));const header=Buffer.alloc(4);header.writeUInt32BE(body.length);
  s.on("data",chunk=>{
   bytes=Buffer.concat([bytes,chunk]);if(bytes.length>1028){s.destroy();answerReject(Error("fixture frame overflow"));return;}
   if(bytes.length<4)return;const len=bytes.readUInt32BE(0);if(bytes.length<4+len)return;
   try{assert.equal(bytes.length,len+4);const got=JSON.parse(bytes.subarray(4).toString());assert.equal(got.nonce,q.nonce);assert.equal(got.issuedMonoMs,q.issuedMonoMs);assert.ok(got.scanMonoMs<=got.observedMonoMs);answerResolve(true);}catch(e){answerReject(e);}
   s.end();
  });s.write(Buffer.concat([header,body]));
 });
 try{
  await bounded(new Promise((r,j)=>{challengeServer.once("error",j);challengeServer.listen(supervisor,r);}),"root fixture bind");
  chownSync(supervisor,0,2103);chmodSync(supervisor,0o660);pathMode(supervisor,0,2103,0o660);
  chmodSync(supervisor,0o666);assert.deepEqual(await all.ask({action:"supervisor-answer"}),{answered:false});
  chmodSync(supervisor,0o660);assert.deepEqual(await all.ask({action:"supervisor-answer"}),{answered:true});assert.equal(await bounded(answer,"root fixture answer"),true);
 }finally{await bounded(new Promise(r=>challengeServer.close(r)),"root fixture close");}
 assert.equal(existsSync(supervisor),false);

 // Actual unprivileged root-file reader on this disposable /run tmpfs.
 // Root data is a synthetic format/custody test, not a physical owner proof.
 const readinessDir="/run/tradeastra-kernel-readiness",file=readinessDir+"/paper.json";
 assert.equal(existsSync(readinessDir),false);mkdirSync(readinessDir,{mode:0o750});chownSync(readinessDir,0,2103);chmodSync(readinessDir,0o750);
 try{
  const pin={release:"a".repeat(40),closureDigest:"b".repeat(64),kernelPid:all.c.pid,kernelStartTime:"1",lockDev:"1",lockInode:"2",paperUid:2102,paperGid:2103};
  const publish=(patch={})=>{
   const now=Number(process.hrtime.bigint()/1000000n),r={revision:"b29-kernel-owner-receipt.1",release:pin.release,closureDigest:pin.closureDigest,kernelPid:pin.kernelPid,kernelStartTime:pin.kernelStartTime,lockDev:pin.lockDev,lockInode:pin.lockInode,bootId:readFileSync("/proc/sys/kernel/random/boot_id","utf8").trim(),scanMonoMs:now,issuedMonoMs:now,expiresMonoMs:now+1500,nonce:"c".repeat(64),...patch};
   writeFileSync(file,JSON.stringify(Object.fromEntries(Object.keys(r).sort().map(k=>[k,r[k]]))));chownSync(file,0,2103);chmodSync(file,0o640);
  };
  const read=()=>allApi.ask({action:"receipt",pin});
  publish();assert.deepEqual(await read(),{verified:true});
  chmodSync(file,0o660);assert.deepEqual(await read(),{verified:false});
  publish();chownSync(file,2102,2103);assert.deepEqual(await read(),{verified:false});
  publish({scanMonoMs:1,issuedMonoMs:1,expiresMonoMs:2});assert.deepEqual(await read(),{verified:false});
  unlinkSync(file);symlinkSync(root+"/kernel.crt",file);assert.deepEqual(await read(),{verified:false});
  unlinkSync(file);publish();assert.deepEqual(await read(),{verified:true});unlinkSync(file);assert.deepEqual(await read(),{verified:false});
 }finally{rmSync(readinessDir,{recursive:true,force:true});}

 const allExit=once(all.c,"exit");assert.deepEqual(await all.ask({action:"close"}),{closed:true});assert.deepEqual(await bounded(allExit,"all-kernel graceful exit"),[0,null]);
 const allApiExit=once(allApi.c,"exit");assert.deepEqual(await allApi.ask({action:"close"}),{closed:true});assert.deepEqual(await bounded(allApiExit,"all-API graceful exit"),[0,null]);
 for(const name of crossUidSocketNames)assert.equal(existsSync(crossUidPath(name)),false);

});
