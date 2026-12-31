import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createReadFrameDecoder} from "../src/runtime/testnetControlUds.ts";
import {encodeControlRead,decodeControlRead,readMaxRequest,readMaxReply} from "../src/runtime/testnetControlReadV2.ts";
import {fixture,request,tokenB,csrf,id,scopeA,scopeB,board,broker,performance,lifecycle,preview} from "./fixtures/b29-read-uds-process.mjs";

test("read v2 scope, all typed read capabilities, exact opt-ins, no command/credential/scope injection",async()=>{
 const f=fixture(),call=async r=>decodeControlRead(await f.dispatch(encodeControlRead(r)),r);
 const cases=[
   ["board",{},board],["performance",{accountPnlEvidence:false},performance],["performance",{accountPnlEvidence:true},performance],
   ["broker",{positionPnlEvidence:false},broker],["broker",{positionPnlEvidence:true},broker],
   ["sync-health",{},{fresh:false,state:"disconnected",lastVerifiedAt:null,failures:0,retryAt:null}],
   ["execution",{},{armed:true}],["lifecycle",{filter:"all"},lifecycle],["resume-preview",{id,csrf},preview],
   ["watermark",{},createHash("sha256").update(JSON.stringify(scopeA)).digest("hex")],
   ["bot-count",{},2],["account-proof",{},{generation:"1",stamp:"2026-01-01T00:00:00.000Z"}]
 ];
 for(const [operation,extra,value] of cases)assert.deepEqual(await call(request(operation,extra)),{ok:true,value},operation);
 assert.deepEqual(f.calls().filter(c=>c.op==="performance"||c.op==="broker").map(c=>c.args),[[false],[true],[false],[true]]);
 assert.deepEqual(await call(request("bot-count",{token:tokenB})),{ok:true,value:3});
 assert.deepEqual(f.calls().at(-1).scope,scopeB);
 assert.deepEqual(await call(request("account-proof",{token:tokenB})),{ok:true,value:null});
 const before=f.calls().length;
 for(const op of ["command","enroll","reveal-key","refresh","disconnect","archive","delete","preview","confirm","watch-watermark","order","gate","owner","tickAll","maintenance"])
   assert.throws(()=>encodeControlRead(request(op)));
 for(const r of [request("board",{tenantId:scopeB.tenantId}),request("broker"),request("performance",{accountPnlEvidence:"v1"}),
     request("board",{protocol:"testnet-control-read.1"})])assert.throws(()=>encodeControlRead(r));
 assert.deepEqual(await call(request("resume-preview",{id})),{ok:false,code:"forbidden"});
 assert.deepEqual(await call(request("board",{sessionRevision:"2"})),{ok:false,code:"forbidden"});
 f.setMode("revoked");assert.deepEqual(await call(request("board")),{ok:false,code:"forbidden"});
 assert.equal(f.calls().length,before);
 for(const mode of ["raw-error","bad-result"]){
   f.setMode(mode);assert.deepEqual(await call(request("board")),{ok:false,code:"unavailable"});
 }
 assert.throws(()=>decodeControlRead(Buffer.from(JSON.stringify({protocol:"testnet-control-read.2",requestId:request("board").requestId,ok:true,operation:"board",value:board})),request("board")));
});


test("bounded read framing rejects malformed lengths, trailing and duplicate frames without allocating oversize",()=>{
 const frame=body=>{const h=Buffer.alloc(4);h.writeUInt32BE(body.length);return Buffer.concat([h,body]);};
 const input=Buffer.from('{"fixture":true}'),bytes=frame(input),decode=createReadFrameDecoder(readMaxRequest);
 for(let i=0;i<bytes.length-1;i++)assert.equal(decode(bytes.subarray(i,i+1)),null);
 assert.deepEqual(decode(bytes.subarray(bytes.length-1)),input);
 assert.throws(()=>decode(bytes),/testnet_control_unavailable/);
 for(const limit of [readMaxRequest,readMaxReply]){
   for(const size of [0,1,limit+1,0xffffffff]){const h=Buffer.alloc(4);h.writeUInt32BE(size);assert.throws(()=>createReadFrameDecoder(limit)(h));}
   assert.throws(()=>createReadFrameDecoder(limit)(Buffer.concat([bytes,bytes])));
 }
 assert.throws(()=>createReadFrameDecoder(0xffffffff));
});

test("read reply opt-out cannot leak additive account, bot or position evidence to old strict clients",()=>{
 const stamp="2026-01-01T00:00:00.000Z";
 const accountMarked={...performance,observedAt:stamp,accountPnlEvidence:{revision:"verified-account-pnl.1",observedAt:stamp}};
 const positionMarked={...broker,positions:[{productId:"17",symbol:"BTCUSD",size:"1",entryPrice:"1",markPrice:"2",margin:null,
   liquidationPrice:null,unrealizedPnl:"1",unrealizedPnlEvidence:{revision:"verified-position-pnl.1",productId:"17",size:"1",amount:"1",currency:"USD",method:"venue_reported",observedAt:stamp}}]};
 for(const [operation,field,value] of [["performance","accountPnlEvidence",accountMarked],["broker","positionPnlEvidence",positionMarked]]){
   for(const optIn of [false,true]){
     const r=request(operation,{[field]:optIn});
     const reply=Buffer.from(JSON.stringify({protocol:r.protocol,requestId:r.requestId,ok:true,operation,value}));
     if(optIn)assert.deepEqual(decodeControlRead(reply,r),{ok:true,value});
     else assert.throws(()=>decodeControlRead(reply,r),/invalid response/);
   }
 }
});
