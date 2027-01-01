// MUST execute only in the explicitly isolated hosted container workflow.
import test from "node:test";
import assert from "node:assert/strict";
import {existsSync,lstatSync,readFileSync,readdirSync,mkdirSync,chmodSync,chownSync,renameSync,writeFileSync,symlinkSync,unlinkSync,rmSync} from "node:fs";
import {execFileSync,spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import readline from "node:readline";
import {once} from "node:events";
import {crossUidRoot,crossUidDirectory,crossUidPath,crossUidSocketNames} from "../../src/runtime/testnetCrossUidPath.ts";
import {request,tokenB,board} from "./b29-read-uds-process.mjs";
const root=crossUidRoot,dir=crossUidDirectory,socket=crossUidPath("control.sock");
function disposable(){
 assert.equal(process.env.B29_CROSS_UID_DISPOSABLE,"1");assert.equal(process.geteuid(),0);assert.ok(existsSync("/.dockerenv"));
 const mounts=readFileSync("/proc/self/mountinfo","utf8").split("\n");for(const p of ["/run","/tmp"])assert.ok(mounts.some(x=>x.split(" ")[4]===p&&x.split(" - ")[1]?.startsWith("tmpfs ")));
 assert.deepEqual(readdirSync("/sys/class/net"),["lo"]);assert.equal(existsSync(root),false);
}
const childfile=fileURLToPath(new URL("./b29-cross-uid-process.mjs",import.meta.url));
const pathMode=(p,uid,gid,mode)=>{const s=lstatSync(p);assert.equal(s.uid,uid);assert.equal(s.gid,gid);assert.equal(s.mode&0o7777,mode);};
test("isolated distinct kernel/API effective UIDs: exact socket custody, pinned mTLS, retained kernel, reject physical/ABI/peer violations",{timeout:60000},async t=>{
 disposable();const children=[];t.after(async()=>{for(const c of children)if(c.exitCode===null&&c.signalCode===null){const e=once(c,"exit");c.kill("SIGKILL");await e.catch(()=>{});}rmSync(root,{recursive:true,force:true});});
 for(const [p,uid,gid,mode] of [[root,0,2103,0o750],[dir,2101,2103,0o750],[root+"/keys-kernel",2101,2103,0o700],[root+"/keys-api",2102,2103,0o700]]){mkdirSync(p,{mode});chownSync(p,uid,gid);chmodSync(p,mode);pathMode(p,uid,gid,mode);}
 for(const [name,uid] of [["kernel",2101],["api",2102],["rogue",2102]]){
  const key=root+"/keys-"+(name==="kernel"?"kernel":"api")+"/"+name+".key",crt=root+"/"+name+".crt";
  execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=fixture-"+name,"-keyout",key,"-out",crt],{stdio:"ignore"});
  chownSync(key,uid,2103);chmodSync(key,0o600);chownSync(crt,0,2103);chmodSync(crt,0o640);
 }
 for(const p of [root,dir,root+"/keys-kernel",root+"/keys-api"]){const acl=execFileSync("getfacl",["-c","-p",p],{encoding:"utf8"});assert.ok(!acl.split("\n").some(x=>/^default:|^(user|group):[^:]+:|^mask:/.test(x)));}
 const spawnChild=async(role,uid,gid=2103)=>{
  const c=spawn("setpriv",["--reuid",String(uid),"--regid",String(gid),"--clear-groups","--no-new-privs",process.execPath,"--import","tsx",childfile,role],{env:{PATH:process.env.PATH,B29_CROSS_UID_DISPOSABLE:"1"},stdio:["pipe","pipe","ignore"]});children.push(c);const rl=readline.createInterface({input:c.stdout}),it=rl[Symbol.asyncIterator]();
  const next=async()=>{const r=await it.next();assert.equal(r.done,false);return JSON.parse(r.value);};const ready=await next();
  assert.equal(ready.identity.uid,uid);assert.equal(ready.identity.euid,uid);assert.equal(ready.identity.gid,gid);assert.equal(ready.identity.egid,gid);assert.deepEqual(ready.identity.groups,[gid]);
  return {c,ready,ask:async m=>{c.stdin.write(JSON.stringify(m)+"\n");return next();}};
 };
 // Preexisting regular and symlink reject without chmod/unlink.
 writeFileSync(socket,"synthetic",{mode:0o640});chownSync(socket,2101,2103);chmodSync(socket,0o640);
 const regular=await spawnChild("cross-kernel",2101);assert.equal(regular.ready.ready,false);pathMode(socket,2101,2103,0o640);unlinkSync(socket);
 symlinkSync(root+"/kernel.crt",socket);const alias=await spawnChild("cross-kernel",2101);assert.equal(alias.ready.ready,false);assert.ok(lstatSync(socket).isSymbolicLink());unlinkSync(socket);
 const kernel=await spawnChild("cross-kernel",2101);assert.equal(kernel.ready.ready,true);const pid=kernel.ready.identity.pid;pathMode(socket,2101,2103,0o660);
 const stale=await spawnChild("cross-kernel",2101);assert.equal(stale.ready.ready,false);pathMode(socket,2101,2103,0o660);
 let api=await spawnChild("cross-api",2102);assert.equal(api.ready.ready,true);assert.deepEqual(await api.ask({action:"permissions"}),{denied:[true,true,true,true]});
 assert.deepEqual(await api.ask({request:request("bot-count")}),{result:{ok:true,value:2}});assert.deepEqual(await api.ask({request:request("bot-count",{token:tokenB})}),{result:{ok:true,value:3}});
 const exit=once(api.c,"exit");assert.deepEqual(await api.ask({action:"close"}),{closed:true});await exit;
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
 const end=once(kernel.c,"exit");assert.deepEqual(await kernel.ask({action:"close"}),{closed:true});await end;assert.equal(existsSync(socket),false);
 // All eight actual fixed endpoint binders coexist under one distinct-UID
 // child. The dispatcher is deliberately a synthetic transport probe; the
 // separate disposable PG fixture tests the actual typed service handlers.
 const all=await spawnChild("cross-kernel-all",2101);assert.equal(all.ready.ready,true);
 const allApi=await spawnChild("cross-api",2102);assert.equal(allApi.ready.ready,true);
 for(const name of crossUidSocketNames){
  pathMode(crossUidPath(name),2101,2103,0o660);
  const rejected=await allApi.ask({action:"raw-all",name,wrong:true});
  assert.equal(rejected.responses.length,1);assert.equal(rejected.responses[0].code,"invalid_request");
  const accepted=await allApi.ask({action:"raw-all",name});assert.deepEqual(accepted,{responses:[{fixture:name,accepted:true}]});
 }
 assert.deepEqual(await all.ask({action:"all-count"}),{calls:crossUidSocketNames});
 const allExit=once(all.c,"exit");assert.deepEqual(await all.ask({action:"close"}),{closed:true});await allExit;
 for(const name of crossUidSocketNames)assert.equal(existsSync(crossUidPath(name)),false);

});
