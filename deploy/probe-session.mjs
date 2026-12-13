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
