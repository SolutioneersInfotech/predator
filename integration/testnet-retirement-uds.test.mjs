import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,chmodSync,rmSync} from "node:fs";
import {join} from "node:path";
import {fork,execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {once} from "node:events";
import {randomUUID} from "node:crypto";
import tls from "node:tls";
import {retirementRequest,base,preview,tokenB,scopeB} from "../tests/fixtures/b29-retirement-uds-process.mjs";
import {config,request} from "../tests/fixtures/b29-read-uds-process.mjs";
import {encodeControlRead,readMaxReply} from "../src/runtime/testnetControlReadV2.ts";
import {createPrivateRetirementClient,createPrivateCommandClient,createPrivateReadClient,createReadFrameDecoder} from "../src/runtime/testnetControlUds.ts";

test("fixed retirement UDS mTLS: all typed operations, API replacement before/after final fence, no automatic replay",{timeout:30000},async t=>{
 const dir=mkdtempSync("/tmp/b29-retirement-");chmodSync(dir,0o700);
 const children=[];
 t.after(async()=>{for(const c of children){if(c.exitCode===null&&c.signalCode===null){c.kill("SIGKILL");await once(c,"exit").catch(()=>{});}}rmSync(dir,{recursive:true,force:true});});
 for(const name of ["kernel","api","rogue"]){
   execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN="+name,
     "-keyout",join(dir,name+".key"),"-out",join(dir,name+".crt")],{stdio:"ignore"});chmodSync(join(dir,name+".key"),0o600);
 }
 const spawn=async role=>{
   const c=fork(fileURLToPath(new URL("../tests/fixtures/b29-retirement-uds-process.mjs",import.meta.url)),[role,dir],
     {execArgv:["--import","tsx"],env:{PATH:process.env.PATH},stdio:["ignore","ignore","ignore","ipc"]});
   children.push(c);
   const [ready]=await Promise.race([once(c,"message"),once(c,"exit").then(()=>{throw Error("fixture child exited");})]);
   assert.equal(ready.ready,true);assert.equal(ready.pid,c.pid);return c;
 };
 const ask=async(c,m)=>{const pending=once(c,"message");c.send(m);return (await pending)[0];};
 const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const until=async(kernel,predicate)=>{
   for(let i=0;i<200;i++){const state=await ask(kernel,"state");if(predicate(state))return state;await wait(20);}
   throw Error("mock kernel phase not observed");
 };
 const kernel=await spawn("retirement-kernel"),pid=kernel.pid;let api=await spawn("retirement-api");
 for(const [action,input] of [["archive",{...base,confirmation:"archive"}],["delete",{...base,confirmation:"delete"}],
    ["discover",base],["preview",{...base,orderId:"77"}],["confirm",{...base,orderId:"77",token:preview.token,expiresAt:preview.expiresAt,disposition:"manual_close",confirmation:"manual_close"}]]){
   const r=retirementRequest(action,input),reply=await ask(api,r);assert.equal(reply.result.ok,true,action);
   assert.deepEqual(await ask(api,{...r,requestId:randomUUID(),sentAt:Date.now()}),reply);
 }
 assert.equal((await ask(kernel,"state")).commits.length,5);
 const foreign=await ask(api,retirementRequest("archive",{...base,confirmation:"archive"},{token:tokenB}));assert.equal(foreign.result.ok,true);
 assert.deepEqual((await ask(kernel,"state")).commits.at(-1).scope,scopeB);
 const wrong={...config(dir,"rogue","kernel"),path:join(dir,"retirement.sock")};
 await assert.rejects(createPrivateRetirementClient(wrong)(retirementRequest("discover",base)),/testnet_control_unavailable|testnet_command_outcome_unknown/);
 assert.throws(()=>createPrivateRetirementClient(config(dir,"api","kernel")));
 const peer={...config(dir,"api","kernel"),path:join(dir,"retirement.sock")};
 assert.throws(()=>createPrivateCommandClient(peer));assert.throws(()=>createPrivateReadClient(peer));
 const raw=tls.connect({path:peer.path,ca:peer.ca,cert:peer.cert,key:peer.key,minVersion:"TLSv1.3",rejectUnauthorized:true,checkServerIdentity:()=>undefined});
 raw.on("error",()=>{});await once(raw,"secureConnect");
 const wire=encodeControlRead(request("board")),h=Buffer.alloc(4);h.writeUInt32BE(wire.length);
 const decoder=createReadFrameDecoder(readMaxReply),replies=[];
 raw.on("data",chunk=>{const v=decoder(chunk);if(v)replies.push(JSON.parse(v));});
 const closed=once(raw,"close");raw.write(Buffer.concat([h,wire]));await closed;
 assert.deepEqual(replies,[{protocol:"testnet-control-retirement.1",operation:"retirement",action:null,requestId:null,ok:false,code:"invalid_request"}]);
 assert.equal((await ask(kernel,"state")).commits.length,6);
 // Request had entered authorized mock prepare, but the API is gone
 // before the local retirement fence. The retained kernel must refuse
 // that decision (already-authorized preparation may have occurred).
 await ask(kernel,"prepare-delay");
 const beforeSettled=(await ask(kernel,"state")).settled;
 const beforeFence=retirementRequest("archive",{...base,confirmation:"archive"});
 api.send(beforeFence);await until(kernel,s=>s.prepares.length===7);
 const gone=once(api,"exit");api.kill("SIGKILL");await gone;
 const preFinal=await until(kernel,s=>s.settled>beforeSettled);
 assert.equal(preFinal.commits.length,6);
 api=await spawn("retirement-api");assert.equal(kernel.pid,pid);
 await ask(kernel,"commit-delay");
 const afterSettled=(await ask(kernel,"state")).settled;
 const afterFence=retirementRequest("delete",{...base,confirmation:"delete"});
 api.send(afterFence);await until(kernel,s=>s.commits.length===7);
 const goneAfter=once(api,"exit");api.kill("SIGKILL");await goneAfter;
 await until(kernel,s=>s.settled>afterSettled);await ask(kernel,"normal");
 api=await spawn("retirement-api");assert.equal(kernel.pid,pid);assert.equal(kernel.exitCode,null);
 const replay=await ask(api,{...afterFence,requestId:randomUUID(),sentAt:Date.now()});
 assert.deepEqual(replay,{result:{ok:true,value:{id:base.id,disposition:"delete"}}});
 assert.equal((await ask(kernel,"state")).commits.length,7);
 const done=once(kernel,"exit");kernel.send("close");await done;
});
