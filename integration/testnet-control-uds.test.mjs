import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,chmodSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fork,execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {once} from "node:events";
import tls from "node:tls";
import {createHash} from "node:crypto";
import {createPrivateReadClient,createReadFrameDecoder} from "../src/runtime/testnetControlUds.ts";
import {request,config,tokenB,scopeB,scopeA,paperA,paperB,board} from "../tests/fixtures/b29-read-uds-process.mjs";

test("fixed UDS mTLS, isolated replaceable API process and retained kernel PID; peer/version/oversize/timeout fail closed",{timeout:30000},async t=>{
 const dir=mkdtempSync(join(tmpdir(),"b29-read-"));chmodSync(dir,0o700);
 const children=[];
 t.after(async()=>{for(const c of children){if(c.exitCode===null&&c.signalCode===null){c.kill("SIGKILL");await once(c,"exit").catch(()=>{});}}rmSync(dir,{recursive:true,force:true});});
 for(const name of ["kernel","api","rogue"]){
   execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN="+name,
     "-keyout",join(dir,name+".key"),"-out",join(dir,name+".crt")],{stdio:"ignore"});
   chmodSync(join(dir,name+".key"),0o600);
 }
 const spawn=async role=>{
   const c=fork(fileURLToPath(new URL("../tests/fixtures/b29-read-uds-process.mjs",import.meta.url)),[role,dir],
     {execArgv:["--import","tsx"],env:{PATH:process.env.PATH},stdio:["ignore","ignore","ignore","ipc"]});
   children.push(c);
   const [ready]=await Promise.race([once(c,"message"),once(c,"exit").then(()=>{throw Error("fixture child exited");})]);
   assert.equal(ready.ready,true);assert.equal(ready.pid,c.pid);return c;
 };
 const ask=async(c,message)=>{const pending=once(c,"message");c.send(message);return (await pending)[0];};
 const kernel=await spawn("kernel"),pid=kernel.pid;
 let api=await spawn("api");
 assert.deepEqual(await ask(api,request("bot-count")),{result:{ok:true,value:2}});
 assert.deepEqual(await ask(api,request("bot-count",{token:tokenB})),{result:{ok:true,value:3}});
 const digest=scope=>createHash("sha256").update(JSON.stringify(scope)).digest("hex");
 assert.deepEqual(await ask(api,request("watch-watermark",{paperAccountId:paperA})),{result:{ok:true,value:digest(scopeA)}});
 assert.deepEqual(await ask(api,request("watch-watermark",{token:tokenB,paperAccountId:paperB})),{result:{ok:true,value:digest(scopeB)}});
 assert.deepEqual(await ask(api,request("watch-watermark",{token:tokenB,paperAccountId:paperA})),{result:{ok:false,code:"forbidden"}});
 await ask(kernel,"revoked");
 assert.deepEqual(await ask(api,request("board")),{result:{ok:false,code:"forbidden"}});
 assert.deepEqual(await ask(api,request("watch-watermark",{paperAccountId:paperA})),{result:{ok:false,code:"forbidden"}});
 await ask(kernel,"normal");
 const exit=once(api,"exit");api.send("close");await exit;
 api=await spawn("api");assert.equal(kernel.pid,pid);assert.equal(kernel.exitCode,null);
 assert.deepEqual(await ask(api,request("board")),{result:{ok:true,value:board}});
 assert.deepEqual(await ask(api,request("watch-watermark",{paperAccountId:paperA})),{result:{ok:true,value:digest(scopeA)}});
 // The rogue cert is trusted by our test CA bundle but NOT the exact peer pin.
 const wrongClient=createPrivateReadClient(config(dir,"rogue","kernel"));
 await assert.rejects(wrongClient(request("board")),/testnet_control_unavailable/);
 const wrongServerPin=createPrivateReadClient(config(dir,"api","rogue"));
 await assert.rejects(wrongServerPin(request("board")),/testnet_control_unavailable/);
 assert.deepEqual(await ask(api,request("board",{protocol:"testnet-control-read.1"})),{error:"testnet_control_unavailable"});
 assert.deepEqual(await ask(api,request("board",{memberId:scopeB.memberId})),{error:"testnet_control_unavailable"});
 // Authenticate transport but claim oversized frame length; no dispatch.
 const peer=config(dir,"api","kernel");
 const connect=async()=>{
   const s=tls.connect({path:peer.path,ca:peer.ca,cert:peer.cert,key:peer.key,minVersion:"TLSv1.3",rejectUnauthorized:true,checkServerIdentity:()=>undefined});
   s.on("error",()=>{});await once(s,"secureConnect");return s;
 };
 const socket=await connect();
 const closed=once(socket,"close");
 const oversized=Buffer.alloc(4);oversized.writeUInt32BE(16385);socket.write(oversized);
 await closed;
 // Raw valid mTLS peer uses wrong ABI; server must reject, not just client encoder.
 const oldWire=await connect(),wrong=Buffer.from(JSON.stringify(request("board",{protocol:"testnet-control-read.1"})));
 const h=Buffer.alloc(4);h.writeUInt32BE(wrong.length);
 const decoder=createReadFrameDecoder(1024*1024),chunks=[];
 oldWire.on("data",chunk=>{const reply=decoder(chunk);if(reply)chunks.push(JSON.parse(reply));});
 const oldClosed=once(oldWire,"close");oldWire.write(Buffer.concat([h,wrong]));await oldClosed;
 assert.deepEqual(chunks,[{protocol:"testnet-control-read.2",requestId:null,ok:false,code:"invalid_request"}]);
 const before=(await ask(kernel,"calls")).calls.length;
 assert.equal(before,6);
 await ask(kernel,"delay");
 const late=request("board",{sentAt:Date.now()-13000});
 assert.deepEqual(await ask(api,late),{error:"testnet_control_unavailable"});
 assert.equal((await ask(kernel,"calls")).calls.length,before+1,"late read began exactly once before deadline");
 await ask(kernel,"normal");
 assert.deepEqual(await ask(api,request("board")),{result:{ok:true,value:board}});
 assert.equal(kernel.pid,pid);assert.equal(kernel.exitCode,null);
 const done=once(kernel,"exit");kernel.send("close");await done;
});
