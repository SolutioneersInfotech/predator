import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createReadFrameDecoder} from "../src/runtime/testnetControlUds.ts";
import {encodeControlRead,decodeControlRead,readMaxRequest,readMaxReply} from "../src/runtime/testnetControlReadV2.ts";
import {fixture,request,tokenB,csrf,id,scopeA,scopeB,paperA,paperB,board,broker,performance,lifecycle,preview} from "./fixtures/b29-read-uds-process.mjs";

test("read v2 scope, all typed read capabilities, exact opt-ins, no command/credential/scope injection",async()=>{
 const f=fixture(),call=async r=>decodeControlRead(await f.dispatch(encodeControlRead(r)),r);
 const cases=[
   ["board",{},board],["performance",{accountPnlEvidence:false},performance],["performance",{accountPnlEvidence:true},performance],
   ["broker",{positionPnlEvidence:false},broker],["broker",{positionPnlEvidence:true},broker],
   ["sync-health",{},{fresh:false,state:"disconnected",lastVerifiedAt:null,failures:0,retryAt:null}],
   ["execution",{},{armed:true}],["lifecycle",{filter:"all"},lifecycle],["resume-preview",{id,csrf},preview],
   ["watermark",{},createHash("sha256").update(JSON.stringify(scopeA)).digest("hex")],
   ["watch-watermark",{paperAccountId:paperA},createHash("sha256").update(JSON.stringify(scopeA)).digest("hex")],
   ["bot-count",{},2],["account-proof",{},{generation:"1",stamp:"2026-01-01T00:00:00.000Z"}]
 ];
 for(const [operation,extra,value] of cases)assert.deepEqual(await call(request(operation,extra)),{ok:true,value},operation);
 assert.deepEqual(f.calls().filter(c=>c.op==="performance"||c.op==="broker").map(c=>c.args),[[false],[true],[false],[true]]);
 assert.deepEqual(await call(request("bot-count",{token:tokenB})),{ok:true,value:3});
 assert.deepEqual(f.calls().at(-1).scope,scopeB);
 assert.deepEqual(await call(request("account-proof",{token:tokenB})),{ok:true,value:null});
 assert.deepEqual(await call(request("watch-watermark",{token:tokenB,paperAccountId:paperB})),{ok:true,value:createHash("sha256").update(JSON.stringify(scopeB)).digest("hex")});
 assert.deepEqual(await call(request("watch-watermark",{token:tokenB,paperAccountId:paperA})),{ok:false,code:"forbidden"});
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

test("private endpoint path trust rejects mismatched euid, writable ancestors, preexisting file and symlink before chmod",async t=>{
 const {mkdtempSync,chmodSync,mkdirSync,writeFileSync,symlinkSync,lstatSync,rmSync}=await import("node:fs");
 const {join}=await import("node:path");
 const {validatePrivateReadPath,startPrivateReadServer}=await import("../src/runtime/testnetControlUds.ts");
 const root=mkdtempSync("/tmp/b29-path-");chmodSync(root,0o700);
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const ownerUid=process.geteuid(),peerFingerprint256="AA:".repeat(31)+"AA";
 const path=join(root,"control.sock"),base={path,ownerUid,peerFingerprint256};
 assert.equal(validatePrivateReadPath(base,"directory"),undefined);
 assert.throws(()=>validatePrivateReadPath({...base,ownerUid:ownerUid+1},"directory"),/testnet_control_unavailable/);
 assert.throws(()=>validatePrivateReadPath({...base,path:"relative.sock"},"directory"));
 assert.throws(()=>validatePrivateReadPath({...base,path:join(root,"../control.sock")+"/../x.sock"},"directory"));
 writeFileSync(path,"synthetic target",{mode:0o644});chmodSync(path,0o644);
 for(const phase of ["bound","ready"])assert.throws(()=>validatePrivateReadPath(base,phase));
 await assert.rejects(startPrivateReadServer({...base,key:Buffer.alloc(0),cert:Buffer.alloc(0),ca:Buffer.alloc(0)},()=>assert.fail("must not bind")),/testnet_control_unavailable/);
 assert.equal(lstatSync(path).mode&0o777,0o644);
 const alias=join(root,"alias.sock");symlinkSync(path,alias);
 for(const phase of ["bound","ready"])assert.throws(()=>validatePrivateReadPath({...base,path:alias},phase));
 await assert.rejects(startPrivateReadServer({...base,path:alias,key:Buffer.alloc(0),cert:Buffer.alloc(0),ca:Buffer.alloc(0)},()=>assert.fail("must not bind")));
 assert.equal(lstatSync(path).mode&0o777,0o644);
 const child=join(root,"secure");mkdirSync(child,{mode:0o700});
 const nested={...base,path:join(child,"control.sock")};
 assert.equal(validatePrivateReadPath(nested,"directory"),undefined);
 // The secure leaf itself does not suffice if a protected ancestor
 // becomes writable to other identities.
 chmodSync(root,0o777);assert.throws(()=>validatePrivateReadPath(nested,"directory"));
 chmodSync(root,0o700);
 const aliasDir=join(root,"directory-alias");symlinkSync(child,aliasDir);
 assert.throws(()=>validatePrivateReadPath({...base,path:join(aliasDir,"control.sock")},"directory"));
 chmodSync(root,0o755);assert.throws(()=>validatePrivateReadPath(base,"directory"));
});

test("all staged private capabilities have disjoint protocol and socket boundaries",async()=>{
    const uds=await import("../src/runtime/testnetControlUds.ts");
    const {readProtocol}=await import("../src/runtime/testnetControlReadV2.ts");
    const {admissionProtocol}=await import("../src/runtime/testnetControlAdmission.ts");
    const {revealProtocol}=await import("../src/runtime/testnetControlReveal.ts");
    const {enrollProtocol}=await import("../src/runtime/testnetControlEnroll.ts");
    const {disconnectProtocol}=await import("../src/runtime/testnetControlDisconnect.ts");
    const {commandProtocol}=await import("../src/runtime/testnetControlCommand.ts");
    const {retirementProtocol}=await import("../src/runtime/testnetControlRetirement.ts");
    const {refreshProtocol}=await import("../src/runtime/testnetControlRefresh.ts");
    const sentinel=Buffer.from('{"fixture":true}'),seen=[];
    const capabilities=[
        {protocol:readProtocol,bind:uds.bindPrivateReadProtocol,client:uds.createPrivateReadClient,start:uds.startPrivateReadServer,socket:"control.sock"},
        {protocol:admissionProtocol,bind:uds.bindPrivateAdmissionProtocol,client:uds.createPrivateAdmissionClient,start:uds.startPrivateAdmissionServer,socket:"admission.sock"},
        {protocol:revealProtocol,bind:uds.bindPrivateRevealProtocol,client:uds.createPrivateRevealClient,start:uds.startPrivateRevealServer,socket:"reveal.sock"},
        {protocol:enrollProtocol,bind:uds.bindPrivateEnrollProtocol,client:uds.createPrivateEnrollClient,start:uds.startPrivateEnrollServer,socket:"enroll.sock"},
        {protocol:disconnectProtocol,bind:uds.bindPrivateDisconnectProtocol,client:uds.createPrivateDisconnectClient,start:uds.startPrivateDisconnectServer,socket:"disconnect.sock"},
        {protocol:commandProtocol,bind:uds.bindPrivateCommandProtocol,client:uds.createPrivateCommandClient,start:uds.startPrivateCommandServer,socket:"command.sock"},
        {protocol:retirementProtocol,bind:uds.bindPrivateRetirementProtocol,client:uds.createPrivateRetirementClient,start:uds.startPrivateRetirementServer,socket:"retirement.sock"},
        {protocol:refreshProtocol,bind:uds.bindPrivateRefreshProtocol,client:uds.createPrivateRefreshClient,start:uds.startPrivateRefreshServer,socket:"refresh.sock"},
    ];
    for(const owner of capabilities){
        const dispatch=owner.bind(async()=>{seen.push(owner.protocol);return sentinel;});
        for(const caller of capabilities){
            const frame=Buffer.from(JSON.stringify({protocol:caller.protocol}));
            const result=await dispatch(frame);
            if(owner===caller)assert.deepEqual(result,sentinel);
            else{
                assert.equal(JSON.parse(result).protocol,owner.protocol);
                assert.equal(JSON.parse(result).ok,false);
                assert.equal(JSON.parse(result).code,"invalid_request");
                const config={path:"/unused/"+caller.socket,ownerUid:process.geteuid(),
                    ca:Buffer.alloc(0),cert:Buffer.alloc(0),key:Buffer.alloc(0),
                    peerFingerprint256:"AA:".repeat(31)+"AA"};
                assert.throws(()=>owner.client(config),/testnet_control_unavailable/);
                await assert.rejects(owner.start(config,()=>assert.fail("cross-socket dispatch")),/testnet_control_unavailable/);
            }
        }
    }
    assert.deepEqual(seen,capabilities.map(x=>x.protocol));
});
