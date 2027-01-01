import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,chmodSync,rmSync} from "node:fs";
import {join} from "node:path";
import {fork,execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {once} from "node:events";
import {randomUUID} from "node:crypto";
import tls from "node:tls";
import {encodeControlRead,readMaxReply} from "../src/runtime/testnetControlReadV2.ts";
import {admissionRequest,create,id,tokenB,scopeB} from "../tests/fixtures/b29-admission-uds-process.mjs";
import {config,request} from "../tests/fixtures/b29-read-uds-process.mjs";
import {createPrivateAdmissionClient,createPrivateReadClient,createReadFrameDecoder} from "../src/runtime/testnetControlUds.ts";

test("fixed admission UDS mTLS: lost reply and API replacement retain kernel and immutable same-key result",{timeout:30000},async t=>{
 const dir=mkdtempSync("/tmp/b29-admission-");chmodSync(dir,0o700);
 const children=[];
 t.after(async()=>{for(const c of children){if(c.exitCode===null&&c.signalCode===null){c.kill("SIGKILL");await once(c,"exit").catch(()=>{});}}rmSync(dir,{recursive:true,force:true});});
 for(const name of ["kernel","api","rogue"]){
   execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN="+name,
     "-keyout",join(dir,name+".key"),"-out",join(dir,name+".crt")],{stdio:"ignore"});
   chmodSync(join(dir,name+".key"),0o600);
 }
 const spawn=async role=>{
   const c=fork(fileURLToPath(new URL("../tests/fixtures/b29-admission-uds-process.mjs",import.meta.url)),[role,dir],
     {execArgv:["--import","tsx"],env:{PATH:process.env.PATH},stdio:["ignore","ignore","ignore","ipc"]});
   children.push(c);
   const [ready]=await Promise.race([once(c,"message"),once(c,"exit").then(()=>{throw Error("fixture child exited");})]);
   assert.equal(ready.ready,true);assert.equal(ready.pid,c.pid);return c;
 };
 const ask=async(c,m)=>{const pending=once(c,"message");c.send(m);return (await pending)[0];};
 const kernel=await spawn("admission-kernel"),pid=kernel.pid;
 let api=await spawn("admission-api");
 const first=admissionRequest(create);
 const one=await ask(api,first);assert.equal(one.result.ok,true);
 assert.deepEqual(await ask(api,{...first,requestId:randomUUID(),sentAt:Date.now()}),one);
 assert.equal((await ask(kernel,"state")).commits.length,1);
 assert.deepEqual(await ask(api,admissionRequest({action:"pause",id,revision:"1"})),{error:"testnet_control_unavailable"});
 const peer={...config(dir,"rogue","kernel"),path:join(dir,"admission.sock")};
 await assert.rejects(createPrivateAdmissionClient(peer)(admissionRequest({action:"start",id,revision:"1"})),/testnet_control_unavailable|testnet_command_outcome_unknown/);
 assert.throws(()=>createPrivateAdmissionClient(config(dir,"api","kernel")));
 // A read client on the admission endpoint cannot invoke the admission ABI.
 assert.throws(()=>createPrivateReadClient({...config(dir,"api","kernel"),path:join(dir,"admission.sock")}),/testnet_control_unavailable/);
 // Raw mTLS peer cannot bypass the fixed server-side admission ABI by
 // writing a read protocol frame; no admission receipt is reached.
 const validPeer=config(dir,"api","kernel");
 const raw=tls.connect({path:join(dir,"admission.sock"),ca:validPeer.ca,cert:validPeer.cert,key:validPeer.key,
   minVersion:"TLSv1.3",rejectUnauthorized:true,checkServerIdentity:()=>undefined});
 raw.on("error",()=>{});await once(raw,"secureConnect");
 const wire=encodeControlRead(request("board")),h=Buffer.alloc(4);h.writeUInt32BE(wire.length);
 const decode=createReadFrameDecoder(readMaxReply),replies=[];
 raw.on("data",chunk=>{const result=decode(chunk);if(result)replies.push(JSON.parse(result));});
 const closed=once(raw,"close");raw.write(Buffer.concat([h,wire]));await closed;
 assert.deepEqual(replies,[{protocol:"testnet-control-admission.1",operation:"bot-admission",requestId:null,ok:false,code:"invalid_request"}]);
 assert.equal((await ask(kernel,"state")).commits.length,1);
 await ask(kernel,"revoked");
 assert.deepEqual(await ask(api,first),{result:{ok:false,code:"forbidden"}});
 await ask(kernel,"delay-prep");
 const late=admissionRequest({action:"start",id,revision:"1"});
 api.send(late);
 for(let i=0;;i++){
   const state=await ask(kernel,"state");if(state.prepares.length===2)break;
   assert.ok(i<50,"preparation not observed");await new Promise(resolve=>setTimeout(resolve,10));
 }
 const exit=once(api,"exit");api.kill("SIGKILL");await exit;
 await new Promise(resolve=>setTimeout(resolve,1200));
 assert.equal((await ask(kernel,"state")).commits.length,1);
 api=await spawn("admission-api");assert.equal(kernel.pid,pid);assert.equal(kernel.exitCode,null);
 await ask(kernel,"lost");
 const next=admissionRequest({action:"start",id,revision:"1"},{token:tokenB});
 assert.deepEqual(await ask(api,next),{result:{ok:false,code:"outcome_unknown"}});
 assert.equal((await ask(kernel,"state")).commits.length,2);
 await ask(kernel,"normal");
 const replay=await ask(api,{...next,requestId:randomUUID(),sentAt:Date.now()});assert.equal(replay.result.ok,true);
 assert.equal(replay.result.value.bot.state,"running");assert.equal(replay.result.value.bot.revision,"2");
 const state=await ask(kernel,"state");assert.equal(state.commits.length,2);assert.deepEqual(state.commits.at(-1).scope,scopeB);
 const done=once(kernel,"exit");kernel.send("close");await done;
});
