// CI-only assertion and cookie remain in memory inside the private rehearsal network.
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import {readFileSync} from "node:fs";
import {request} from "node:http";
const key=readFileSync(0);
function call(path,method,headers,body){
    return new Promise((resolve,reject)=>{
        const req=request({hostname:"127.0.0.1",port:8080,path:"/api/v1/"+path,method,headers:{host:"review.invalid",...headers}},res=>{
            let data="";res.setEncoding("utf8");res.on("data",chunk=>data+=chunk);
            res.on("end",()=>resolve({status:res.statusCode,headers:res.headers,data}));
        });req.on("error",reject);req.end(body);
    });
}
const assertion=sub=>jwt.sign({sub},key,{issuer:"https://issuer.invalid",audience:"review",algorithm:"RS256",expiresIn:"60s"});
const headers={"X-Reviewer-Assertion":assertion("reviewer"),origin:"https://review.invalid","X-TradeAstra-Staging":"1"};
assert.equal((await call("staging/session","POST",{...headers,origin:"https://other.invalid"})).status,403);
assert.equal((await call("staging/session","POST",{...headers,"X-Reviewer-Assertion":assertion("other")})).status,401);
const session=await call("staging/session","POST",headers);
assert.equal(session.status,200);
const cookie=session.headers["set-cookie"][0].split(";")[0];
const scoped={...headers,cookie};
assert.equal((await call("continuous","GET",scoped)).status,403);
const board=await call("continuous","GET",{...scoped,"X-CSRF-Token":JSON.parse(session.data).csrfToken});
assert.equal(board.status,200);
assert.equal(JSON.parse(board.data).mode,"PAPER");
assert.equal((await call("session/tenant","POST",scoped)).status,404);
console.log("Private assertion, tenant boundary, origin, session and CSRF checks passed.");
const catalog=JSON.parse(board.data);
const funded={...scoped,"X-CSRF-Token":JSON.parse(session.data).csrfToken,"Content-Type":"application/json"};
async function command(key,payload){
    const result=await call("continuous","POST",{...funded,"Idempotency-Key":key},JSON.stringify(payload));
    assert.equal(result.status,200);
    return JSON.parse(result.data);
}
const {id}=await command("b1400000-0000-4000-8000-000000000001",{action:"create",instrument:catalog.instruments[0].id,
    variant:catalog.strategies[0].id,scenario:"up",frame:"5m",capital:"3200"});
await command("b1400000-0000-4000-8000-000000000002",{action:"start",id,revision:"1"});
let completed=false;
for(let attempt=0;attempt<90;attempt++){
    const res=await call("continuous","GET",funded);
    assert.equal(res.status,200);
    const rows=JSON.parse(res.data).items.filter(row=>row.id===id);
    assert.equal(rows.length,1);
    if(rows[0].cursor===24){assert.equal(rows[0].fillCount,4);completed=true;break;}
    await new Promise(resolve=>setTimeout(resolve,1000));
}
assert.ok(completed,"two fenced workers failed to complete the fixture");
console.log("Two PAPER workers processed one 24-event wallet with four confirmed simulated fills.");
