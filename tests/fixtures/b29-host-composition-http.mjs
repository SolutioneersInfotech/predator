// Private anchor HTTP and scoped durable observation. Synthetic session never printed.
import assert from "node:assert/strict";
import {readFileSync,existsSync,readdirSync} from "node:fs";
import {request as httpRequest} from "node:http";
import {randomUUID} from "node:crypto";
import {openStagedCombinedPaperWorker} from "../../src/runtime/stagedCombinedPaperWorker.ts";
assert.equal(process.env.B29_HOSTED_NAMESPACE_COMPOSITION,"1");assert.ok(existsSync("/.dockerenv")&&process.getuid()!==0);
assert.deepEqual(readdirSync("/sys/class/net"),["lo"]);
const {scope,issued}=JSON.parse(readFileSync("/tmp/b29-composition-handoff/session.json","utf8"));
const action=process.argv[2],id=process.argv[3];
const board="/api/v1/continuous?profile=broker-selection-v1";
function request(path,body,extra={}){
 const payload=body===undefined?null:JSON.stringify(body);
 return new Promise((resolve,reject)=>{
  const req=httpRequest("http://127.0.0.1:3000"+path,{method:payload===null?"GET":"POST",headers:{Host:"tradeastra.solutioneers.in","X-Forwarded-Proto":"https",Origin:"https://tradeastra.solutioneers.in",Cookie:"__Host-ta_session="+issued.token,
   "X-CSRF-Token":issued.session.csrfToken,...extra,...(payload===null?{}:{"Content-Type":"application/json","Content-Length":Buffer.byteLength(payload)})}},res=>{
   const parts=[];let n=0;res.on("data",chunk=>{n+=chunk.length;if(n>2*1024*1024)req.destroy(Error("Disposable HTTP cap"));else parts.push(chunk);});
   res.once("end",()=>{try{const text=Buffer.concat(parts).toString();resolve({status:res.statusCode,body:text?JSON.parse(text):null,retryAfter:res.headers["retry-after"]??null});}catch{reject(Error("Disposable HTTP response"));}});
   res.on("error",reject);
  });req.on("error",reject);req.setTimeout(6000,()=>req.destroy(Error("Disposable HTTP timeout")));req.end(payload??undefined);
 });
}
if(action==="create"){
 const health=await request("/health");assert.equal(health.status,200);assert.equal(health.body.productionActivated,false);
 const session=await request("/api/v1/session");assert.equal(session.status,200);assert.equal(session.body.userId,scope.memberId);assert.equal(session.body.tenantId,scope.tenantId);
 const testnet=await request("/api/v1/testnet/sync-health");assert.equal(testnet.status,200);assert.equal(testnet.body.state,"disconnected");
 const created=await request(board,{action:"create",instrument:"synthetic.crypto.1",variant:"TA-003.futures@1",frame:"1m",scenario:"synthetic",capital:"100000",brokerSelection:{provider:"synthetic-primary",environment:"PAPER",accountId:scope.accountId}},{"Idempotency-Key":randomUUID()});
 assert.equal(created.status,200);const itemId=created.body.id;
 const initial=await request(board);assert.equal(initial.status,200);const bot=initial.body.items.find(x=>x.id===itemId);assert.ok(bot);
 const started=await request(board,{action:"start",id:itemId,revision:bot.revision},{"Idempotency-Key":randomUUID()});assert.equal(started.status,200);
 console.log(JSON.stringify({id:itemId}));
}else if(action==="cursor"){
 assert.match(id,/^[a-f0-9-]{36}$/i);
 const {profile,expected}=JSON.parse(readFileSync("/tmp/b29-composition-handoff/paper.json","utf8"));
 const ports=await openStagedCombinedPaperWorker(profile,expected);
 try{const z=await ports.runtime.status(scope,id);console.log(JSON.stringify({cursor:z.cursor,state:z.state}));}
 finally{await ports.runtime.close();}
}else if(action==="verify"){
 assert.match(id,/^[a-f0-9-]{36}$/i);
 const user=await request("/api/v1/session");assert.equal(user.status,200);assert.equal(user.body.userId,scope.memberId);
 const z=await request(board);assert.equal(z.status,200);const item=z.body.items.find(x=>x.id===id);assert.ok(item);
 const r=await request("/api/v1/testnet/sync-health");assert.equal(r.status,200);assert.equal(r.body.state,"disconnected");
 console.log(JSON.stringify({cursor:item.cursor}));
}else throw Error("unsupported disposable composition action");
