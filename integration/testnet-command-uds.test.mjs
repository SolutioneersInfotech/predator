import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,chmodSync,rmSync} from "node:fs";
import {join} from "node:path";
import {fork,execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {once} from "node:events";
import {randomUUID} from "node:crypto";
import {commandRequest,id,tokenB,scopeB} from "../tests/fixtures/b29-command-uds-process.mjs";
import {config} from "../tests/fixtures/b29-read-uds-process.mjs";
import {createPrivateCommandClient,createPrivateReadClient} from "../src/runtime/testnetControlUds.ts";

test("fixed command UDS mTLS: lost reply and API replacement retain kernel and immutable same-key result",{timeout:30000},async t=>{
 const dir=mkdtempSync("/tmp/b29-command-");chmodSync(dir,0o700);
 const children=[];
 t.after(async()=>{for(const c of children){if(c.exitCode===null&&c.signalCode===null){c.kill("SIGKILL");await once(c,"exit").catch(()=>{});}}rmSync(dir,{recursive:true,force:true});});
 for(const name of ["kernel","api","rogue"]){
   execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN="+name,
     "-keyout",join(dir,name+".key"),"-out",join(dir,name+".crt")],{stdio:"ignore"});
   chmodSync(join(dir,name+".key"),0o600);
 }
 const spawn=async role=>{
   const c=fork(fileURLToPath(new URL("../tests/fixtures/b29-command-uds-process.mjs",import.meta.url)),[role,dir],
     {execArgv:["--import","tsx"],env:{PATH:process.env.PATH},stdio:["ignore","ignore","ignore","ipc"]});
   children.push(c);
   const [ready]=await Promise.race([once(c,"message"),once(c,"exit").then(()=>{throw Error("fixture child exited");})]);
   assert.equal(ready.ready,true);assert.equal(ready.pid,c.pid);return c;
 };
 const ask=async(c,m)=>{const pending=once(c,"message");c.send(m);return (await pending)[0];};
 const kernel=await spawn("command-kernel"),pid=kernel.pid;
 let api=await spawn("command-api");
 const first=commandRequest({action:"pause",id,revision:"1"});
 const one=await ask(api,first);assert.equal(one.result.ok,true);
 assert.deepEqual(await ask(api,{...first,requestId:randomUUID(),sentAt:Date.now()}),one);
 assert.equal((await ask(kernel,"calls")).calls.length,1);
 assert.equal((await ask(api,commandRequest({action:"stop",id,revision:"1"},{token:tokenB}))).result.ok,true);
 assert.deepEqual((await ask(kernel,"calls")).calls.at(-1).scope,scopeB);
 assert.deepEqual(await ask(api,commandRequest({action:"start",id,revision:"1"})),{error:"testnet_control_unavailable"});
 const peer={...config(dir,"rogue","kernel"),path:join(dir,"command.sock")};
 await assert.rejects(createPrivateCommandClient(peer)(commandRequest({action:"stop",id,revision:"1"})),/testnet_control_unavailable|testnet_command_outcome_unknown/);
 assert.throws(()=>createPrivateCommandClient(config(dir,"api","kernel")));
 // A read client on the command endpoint cannot invoke the command ABI.
 assert.throws(()=>createPrivateReadClient({...config(dir,"api","kernel"),path:join(dir,"command.sock")}),/testnet_control_unavailable/);
 await ask(kernel,"revoked");
 assert.deepEqual(await ask(api,first),{result:{ok:false,code:"forbidden"}});
 await ask(kernel,"delay");
 const late=commandRequest({action:"stop",id,revision:"2"},{sentAt:Date.now()-13000});
 assert.deepEqual(await ask(api,late),{error:"testnet_command_outcome_unknown"});
 assert.equal((await ask(kernel,"calls")).calls.length,3);
 await ask(kernel,"normal");
 const exit=once(api,"exit");api.send("close");await exit;
 api=await spawn("command-api");assert.equal(kernel.pid,pid);assert.equal(kernel.exitCode,null);
 const replay=await ask(api,{...late,requestId:randomUUID(),sentAt:Date.now()});assert.equal(replay.result.ok,true);
 assert.equal(replay.result.value.bot.state,"stopped");
 assert.equal((await ask(kernel,"calls")).calls.length,3);
 const done=once(kernel,"exit");kernel.send("close");await done;
});
