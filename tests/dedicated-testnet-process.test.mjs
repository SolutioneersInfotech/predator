import test from "node:test";
import assert from "node:assert/strict";
import {createDedicatedTestnetProcessFixture,projectDedicatedProcessEnvironment,createStagedPhysicalDedicatedTestnet} from "../src/runtime/dedicatedTestnetProcess.ts";
const env={B03_HOST:"127.0.0.1",B03_PORT:"1",TA_IDENTITY_STORE:"database",TA_TESTNET_KERNEL_PASSWORD:"K".repeat(32),TA_TESTNET_AUTHORITY_PASSWORD:"A".repeat(32),TA_TESTNET_SECRET_KEY:"V".repeat(32),TA_TESTNET_SESSION_PASSWORD:"S".repeat(32),TA_TESTNET_ATTESTATION_PASSWORD:"T".repeat(32)};
const options=(more={})=>({env,origin:"https://staged.invalid",custody:{version:"testnet-cross-uid-path.1",kernelUid:2101,apiUid:2102,socketGid:2103},peer:{ca:Buffer.from("fixture"),key:Buffer.from("fixture"),cert:Buffer.from("fixture"),peerFingerprint256:"AA:".repeat(31)+"AA"},ownerLost:new AbortController().signal,shutdown:new AbortController().signal,verifyExternalOwner:async()=>true,transport:async()=>{assert.fail("unexpected transport");},...more});
test("process role projections reject aliases and cross-role secret reuse, preserve only required lane credentials",()=>{
 const p=projectDedicatedProcessEnvironment(env);
 assert.deepEqual(Object.keys(p.authority).sort(),["B03_HOST","B03_PORT","TA_TESTNET_AUTHORITY_PASSWORD"]);
 assert.deepEqual(Object.keys(p.session).sort(),["B03_HOST","B03_PORT","TA_TESTNET_SESSION_PASSWORD"]);
 assert.deepEqual(Object.keys(p.attestation).sort(),["B03_HOST","B03_PORT","TA_TESTNET_ATTESTATION_PASSWORD"]);
 assert.equal(p.execution.TA_TESTNET_SESSION_PASSWORD,undefined);assert.equal(p.execution.TA_TESTNET_ATTESTATION_PASSWORD,undefined);
 for(const extra of [{B04_PAPER_PASSWORD:"anything"},{TA_TESTNET_SESSION_PASSWORD:env.TA_TESTNET_AUTHORITY_PASSWORD},{TA_TESTNET_ATTESTATION_PASSWORD:env.TA_TESTNET_SECRET_KEY}])assert.throws(()=>projectDedicatedProcessEnvironment({...env,...extra}));
 assert.throws(()=>projectDedicatedProcessEnvironment(Object.defineProperty({...env},"TA_TESTNET_SESSION_PASSWORD",{enumerable:true,get(){assert.fail("getter executed")}})),/unavailable/);
});
test("external owner denial or preexisting loss fail closed, and hung verifier is bounded before any bind",async()=>{
 const controller=new AbortController();controller.abort();
 for(const extra of [{ownerLost:controller.signal},{verifyExternalOwner:async()=>false},{verifyExternalOwner:()=>new Promise(()=>{})}]){
   const p=createDedicatedTestnetProcessFixture(options(extra),async()=>assert.fail("unexpected bind"));
   await assert.rejects(p.start(),/unavailable/);assert.equal(await p.answerRootSupervisorOnce(),false);await p.close();
   assert.deepEqual(await p.observeLocalReadiness(),{stage:"closed",firstScan:"pending",listeners:"unavailable",physicalOwner:"unverified"});
 }
});

test("staged physical factory cannot open storage, bind or transport with a forged physical PID",async()=>{
 const pin={release:"a".repeat(40),closureDigest:"b".repeat(64),kernelPid:101,kernelStartTime:"42",lockDev:"2058",lockInode:"123",kernelUid:2101,socketGid:2103,lockFd:7};
 const {verifyExternalOwner,...input}=options();
 const p=createStagedPhysicalDedicatedTestnet(input,pin);
 await assert.rejects(p.start(),/unavailable/);
 await p.close();
 assert.deepEqual(await p.observeLocalReadiness(),{stage:"closed",firstScan:"pending",listeners:"unavailable",physicalOwner:"unverified"});
});
