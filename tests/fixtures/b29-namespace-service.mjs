// Actual PG role reachability + real retained-lock matcher. Topology only.
import assert from "node:assert/strict";
import {existsSync,readdirSync,readFileSync,fstatSync} from "node:fs";
import {createConnection} from "node:net";
import {Client} from "pg";
import {matchesRetainedKernelLock} from "./retainedKernelOwner.js";
assert.equal(process.env.B29_NAMESPACE_DISPOSABLE,"1");
assert.ok(existsSync("/.dockerenv")&&process.pid>1);
assert.deepEqual(readdirSync("/sys/class/net"),["lo"]);
assert.equal(readFileSync("/proc/net/route","utf8").trim().split("\n").length,1);
const role=process.argv[2],roles={kernel:[2101,2103],api:[2102,2103],paper:[2105,2104]};
assert.ok(Object.hasOwn(roles,role)&&process.argv.length===3);
assert.deepEqual([process.getuid(),process.getgid()],roles[role]);
const db=new Client({host:"127.0.0.1",port:55439,user:"topology_"+role,password:process.env.B29_FIXTURE_ROLE_PASSWORD,database:"postgres",ssl:false,connectionTimeoutMillis:3000,query_timeout:3000});
await db.connect();
try{
 assert.deepEqual((await db.query("select receipt from topology."+role)).rows,[{receipt:1}]);
 for(const other of Object.keys(roles).filter(x=>x!==role))await assert.rejects(db.query("select receipt from topology."+other),{code:"42501"});
}finally{await db.end();}
if(role==="kernel"){
 const s=fstatSync(7,{bigint:true});
 assert.equal(s.uid,0n);assert.equal(s.gid,0n);assert.equal(s.mode&0o7777n,0o600n);
 assert.ok(matchesRetainedKernelLock(readFileSync("/proc/self/fdinfo/7","utf8"),readFileSync("/proc/locks","utf8"),{kernelPid:process.pid,lockDev:String(s.dev),lockInode:String(s.ino)}));
}
console.log("topology-"+role+"-local");
if(role==="kernel"){
 const path="/run/b29-namespace/peer.sock",end=performance.now()+15000;
 while(!existsSync(path)){assert.ok(performance.now()<end);await new Promise(r=>setTimeout(r,25));}
 await new Promise((resolve,reject)=>{
  const sock=createConnection(path);const timer=setTimeout(()=>{sock.destroy();reject(Error("fixture peer timeout"));},3000);
  let bytes=Buffer.alloc(0);
  sock.once("connect",()=>sock.write("kernel\n"));sock.on("data",data=>{bytes=Buffer.concat([bytes,data]);if(bytes.length<4)return;clearTimeout(timer);sock.destroy();bytes.toString()==="ack\n"?resolve():reject(Error("fixture peer mismatch"));});sock.once("error",()=>{clearTimeout(timer);reject(Error("fixture peer unavailable"));});
 });
 console.log("topology-kernel-peer-verified");
}
const timer=setInterval(()=>{},1000);
process.once("SIGTERM",()=>clearInterval(timer));
