import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,chmodSync,rmSync} from "node:fs";
import {join} from "node:path";
import {fork,execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {once} from "node:events";
import {randomUUID} from "node:crypto";
import tls from "node:tls";
import {revealRequest,tokenB,scopeB,keyA,keyB,secret} from "../tests/fixtures/b29-reveal-uds-process.mjs";
import {config,request} from "../tests/fixtures/b29-read-uds-process.mjs";
import {encodeControlRead,readMaxReply} from "../src/runtime/testnetControlReadV2.ts";
import {createPrivateRevealClient,createPrivateCommandClient,createPrivateReadClient,createReadFrameDecoder} from "../src/runtime/testnetControlUds.ts";

test("fixed reveal UDS mTLS: identifier-only scope, API replacement during reveal and no automatic retry",{timeout:30000},async t=>{
 const dir=mkdtempSync("/tmp/b29-reveal-");chmodSync(dir,0o700);
 const children=[];
 t.after(async()=>{for(const c of children){if(c.exitCode===null&&c.signalCode===null){c.kill("SIGKILL");await once(c,"exit").catch(()=>{});}}rmSync(dir,{recursive:true,force:true});});
 for(const name of ["kernel","api","rogue"]){
   execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN="+name,
     "-keyout",join(dir,name+".key"),"-out",join(dir,name+".crt")],{stdio:"ignore"});chmodSync(join(dir,name+".key"),0o600);
 }
 const spawn=async role=>{
   const c=fork(fileURLToPath(new URL("../tests/fixtures/b29-reveal-uds-process.mjs",import.meta.url)),[role,dir],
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
 const kernel=await spawn("reveal-kernel"),pid=kernel.pid;let api=await spawn("reveal-api");
 assert.deepEqual((await ask(api,revealRequest())).result,{ok:true,value:{apiKey:keyA}});
 assert.deepEqual((await ask(api,revealRequest({token:tokenB}))).result,{ok:true,value:{apiKey:keyB}});
 assert.deepEqual((await ask(kernel,"state")).calls.at(-1),{scope:scopeB});
 const wrong={...config(dir,"rogue","kernel"),path:join(dir,"reveal.sock")};
 await assert.rejects(createPrivateRevealClient(wrong)(revealRequest()),/testnet_control_unavailable|testnet_command_outcome_unknown/);
 const peer={...config(dir,"api","kernel"),path:join(dir,"reveal.sock")};
 assert.throws(()=>createPrivateReadClient(peer));assert.throws(()=>createPrivateCommandClient(peer));
 assert.throws(()=>createPrivateRevealClient(config(dir,"api","kernel")));
 const raw=tls.connect({path:peer.path,ca:peer.ca,cert:peer.cert,key:peer.key,minVersion:"TLSv1.3",rejectUnauthorized:true,checkServerIdentity:()=>undefined});
 raw.on("error",()=>{});await once(raw,"secureConnect");
 const wire=encodeControlRead(request("board")),h=Buffer.alloc(4);h.writeUInt32BE(wire.length);
 const decoder=createReadFrameDecoder(readMaxReply),replies=[];
 raw.on("data",chunk=>{const v=decoder(chunk);if(v)replies.push(JSON.parse(v));});
 const closed=once(raw,"close");raw.write(Buffer.concat([h,wire]));await closed;
 assert.deepEqual(replies,[{protocol:"testnet-control-reveal.1",operation:"broker-reveal",requestId:null,ok:false,code:"invalid_request"}]);
 assert.equal((await ask(kernel,"state")).calls.length,2);assert.equal((await ask(kernel,"state")).reads,2);
 await ask(kernel,"delay");const before=(await ask(kernel,"state")).settled;
 api.send(revealRequest());await until(kernel,s=>s.calls.length===3);
 const gone=once(api,"exit");api.kill("SIGKILL");await gone;
 await until(kernel,s=>s.settled>before);await ask(kernel,"normal");
 api=await spawn("reveal-api");assert.equal(kernel.pid,pid);assert.equal((await ask(kernel,"state")).calls.length,3);assert.equal((await ask(kernel,"state")).reads,2);
 // No cached replay or command receipt; explicit request performs a new current read.
 assert.equal((await ask(api,revealRequest())).result.ok,true);assert.equal((await ask(kernel,"state")).calls.length,4);
 await ask(kernel,"bad");const bad=await ask(api,revealRequest());assert.deepEqual(bad,{result:{ok:false,code:"unavailable"}});assert.ok(!JSON.stringify(bad).includes(secret));
 await ask(kernel,"disabled");assert.deepEqual(await ask(api,revealRequest()),{result:{ok:false,code:"unavailable"}});assert.equal((await ask(kernel,"state")).calls.length,5);
 const done=once(kernel,"exit");kernel.send("close");await done;
});
