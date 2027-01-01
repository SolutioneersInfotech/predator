import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,chmodSync,rmSync} from "node:fs";
import {join} from "node:path";
import {fork,execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {once} from "node:events";
import {randomUUID} from "node:crypto";
import tls from "node:tls";
import {disconnectRequest,tokenA,tokenB,scopeB,secret} from "../tests/fixtures/b29-disconnect-uds-process.mjs";
import {config,request} from "../tests/fixtures/b29-read-uds-process.mjs";
import {encodeControlRead,readMaxReply} from "../src/runtime/testnetControlReadV2.ts";
import {createPrivateDisconnectClient,createPrivateEnrollClient,createPrivateCommandClient,createPrivateReadClient,createReadFrameDecoder} from "../src/runtime/testnetControlUds.ts";

test("fixed disconnect UDS mTLS: credential disconnect scope, API replacement during disconnect and no automatic retry",{timeout:30000},async t=>{
 const dir=mkdtempSync("/tmp/b29-disconnect-");chmodSync(dir,0o700);
 const children=[];
 t.after(async()=>{for(const c of children){if(c.exitCode===null&&c.signalCode===null){c.kill("SIGKILL");await once(c,"exit").catch(()=>{});}}rmSync(dir,{recursive:true,force:true});});
 for(const name of ["kernel","api","rogue"]){
   execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN="+name,
     "-keyout",join(dir,name+".key"),"-out",join(dir,name+".crt")],{stdio:"ignore"});chmodSync(join(dir,name+".key"),0o600);
 }
 const spawn=async role=>{
   const c=fork(fileURLToPath(new URL("../tests/fixtures/b29-disconnect-uds-process.mjs",import.meta.url)),[role,dir],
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
 const kernel=await spawn("disconnect-kernel"),pid=kernel.pid;let api=await spawn("disconnect-api");
 assert.equal((await ask(api,disconnectRequest())).result.value.state,"disconnected");
 assert.equal((await ask(api,disconnectRequest({token:tokenB}))).result.value.state,"disconnected");
 assert.deepEqual((await ask(kernel,"state")).calls.at(-1),{scope:scopeB});
 const wrong={...config(dir,"rogue","kernel"),path:join(dir,"disconnect.sock")};
 await assert.rejects(createPrivateDisconnectClient(wrong)(disconnectRequest()),/testnet_control_unavailable|testnet_command_outcome_unknown/);
 const peer={...config(dir,"api","kernel"),path:join(dir,"disconnect.sock")};
 assert.throws(()=>createPrivateReadClient(peer));assert.throws(()=>createPrivateEnrollClient(peer));assert.throws(()=>createPrivateCommandClient(peer));
 assert.throws(()=>createPrivateDisconnectClient(config(dir,"api","kernel")));
 const raw=tls.connect({path:peer.path,ca:peer.ca,cert:peer.cert,key:peer.key,minVersion:"TLSv1.3",rejectUnauthorized:true,checkServerIdentity:()=>undefined});
 raw.on("error",()=>{});await once(raw,"secureConnect");
 const wire=encodeControlRead(request("board")),h=Buffer.alloc(4);h.writeUInt32BE(wire.length);
 const decoder=createReadFrameDecoder(readMaxReply),replies=[];
 raw.on("data",chunk=>{const v=decoder(chunk);if(v)replies.push(JSON.parse(v));});
 const closed=once(raw,"close");raw.write(Buffer.concat([h,wire]));await closed;
 assert.deepEqual(replies,[{protocol:"testnet-control-disconnect.1",operation:"broker-disconnect",requestId:null,ok:false,code:"invalid_request"}]);
 assert.equal((await ask(kernel,"state")).calls.length,2);assert.equal((await ask(kernel,"state")).commits,2);
 await ask(kernel,"delay");const before=(await ask(kernel,"state")).settled;
 api.send(disconnectRequest());await until(kernel,s=>s.calls.length===3);
 const gone=once(api,"exit");api.kill("SIGKILL");await gone;
 await until(kernel,s=>s.settled>before);await ask(kernel,"normal");
 api=await spawn("disconnect-api");assert.equal(kernel.pid,pid);assert.equal((await ask(kernel,"state")).calls.length,3);assert.equal((await ask(kernel,"state")).commits,2);
 // No cached replay or command receipt; explicit request performs new authorized disconnect.
 assert.equal((await ask(api,disconnectRequest())).result.ok,true);assert.equal((await ask(kernel,"state")).calls.length,4);
 await ask(kernel,"bad");const bad=await ask(api,disconnectRequest());assert.deepEqual(bad,{result:{ok:false,code:"outcome_unknown"}});assert.ok(!JSON.stringify(bad).includes(secret));
 await ask(kernel,"disabled");assert.deepEqual(await ask(api,disconnectRequest()),{result:{ok:false,code:"unavailable"}});assert.equal((await ask(kernel,"state")).calls.length,5);
 // Actual API adapter composition against same fixed native socket.
 await ask(kernel,"normal");
 assert.equal((await ask(api,{bound:true,token:tokenB,expectedToken:tokenB})).result.value.state,"disconnected");
 assert.deepEqual((await ask(kernel,"state")).calls.at(-1),{scope:scopeB});
 assert.deepEqual(await ask(api,{bound:true,token:tokenB,expectedToken:tokenA}),{error:"forbidden"});
 assert.equal((await ask(kernel,"state")).calls.length,6);
 const done=once(kernel,"exit");kernel.send("close");await done;
});
