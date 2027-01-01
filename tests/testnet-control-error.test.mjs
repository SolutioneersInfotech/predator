import test from "node:test";
import assert from "node:assert/strict";
import {knownLegacyError,legacyErrorDetail,validLegacyErrorFields} from "../src/runtime/testnetControlError.ts";
import {TestnetError} from "../src/testnet/service.ts";
import {RetirementError} from "../src/testnet/retirement.ts";
import {decodeDisconnectReply,disconnectProtocol} from "../src/runtime/testnetControlDisconnect.ts";
import {disconnectRequest} from "./fixtures/b29-disconnect-uds-process.mjs";
import {decodeCommandReply,commandProtocol} from "../src/runtime/testnetControlCommand.ts";
import {commandRequest,id} from "./fixtures/b29-command-uds-process.mjs";

test("allowlisted legacy details exact capability/code status only, never raw or unknown outcome downgrade",()=>{
 const known=new TestnetError(422,"Unsupported strategy.");
 const detail=knownLegacyError("admission",known);
 assert.ok(detail);assert.deepEqual(legacyErrorDetail("admission","command_rejected",detail),{status:422,code:"testnet_request_rejected",message:"Unsupported strategy.",retryable:false});
 assert.equal(legacyErrorDetail("admission","outcome_unknown",detail),undefined);
 assert.equal(legacyErrorDetail("disconnect","legacy_rejected",detail),undefined);
 assert.equal(knownLegacyError("command",new TestnetError(422,"Unsupported strategy. fixture-raw-secret")),undefined);
 assert.equal(knownLegacyError("command",Error("Unsupported strategy.")),undefined);
 assert.equal(knownLegacyError("retirement",new RetirementError(409,"account_changed","fixture-raw-secret")),undefined);
 const r=commandRequest({action:"stop",id,revision:"1"}),frame={protocol:commandProtocol,operation:r.operation,requestId:r.requestId,ok:false,code:"command_rejected",legacyError:detail};
 assert.deepEqual(decodeCommandReply(Buffer.from(JSON.stringify(frame)),r),{ok:false,code:"command_rejected",legacyError:detail});
 for(const bad of [{...frame,code:"outcome_unknown"},{...frame,legacyError:"fixture-secret"},{...frame,message:"private payload"}])
   assert.throws(()=>decodeCommandReply(Buffer.from(JSON.stringify(bad)),r),/testnet_command_outcome_unknown/);
 const d=disconnectRequest(),base={protocol:disconnectProtocol,operation:d.operation,requestId:d.requestId,ok:false,code:"legacy_rejected"};
 assert.throws(()=>decodeDisconnectReply(Buffer.from(JSON.stringify(base)),d),/testnet_command_outcome_unknown/);
 assert.equal(validLegacyErrorFields("disconnect",{...base,legacyError:detail},["protocol","operation","requestId","ok","code"]),false);
});

test("typed outer failures after completed fenced work stay outcome unknown, including on a durable receipt",async()=>{
 const {createCommandDispatcher,encodeCommand}=await import("../src/runtime/testnetControlCommand.ts");
 const {createAdmissionDispatcher,encodeAdmission,decodeAdmissionReply}=await import("../src/runtime/testnetControlAdmission.ts");
 const {createRetirementDispatcher,encodeRetirement,decodeRetirementReply}=await import("../src/runtime/testnetControlRetirement.ts");
 const {admissionRequest,create}=await import("./fixtures/b29-admission-uds-process.mjs");
 const {retirementRequest,base}=await import("./fixtures/b29-retirement-uds-process.mjs");
 const {scopeA,origin,csrf,board}=await import("./fixtures/b29-read-uds-process.mjs");
 const {report}=await import("./fixtures/b29-command-uds-process.mjs");
 const s={tenantId:scopeA.tenantId,userId:scopeA.memberId,sessionRevision:"1",expiresAt:new Date(Date.now()+60000).toISOString(),csrfToken:csrf,permissions:["account.read","bot.manage","audit.read"]};
 const authority=(failAt,err)=>{let phase=0;return {readPassive:async()=>s,withSession:async(_t,_s,work)=>{const v=await work();if(++phase===failAt)throw err;return v;}};};
 const command=commandRequest({action:"stop",id,revision:"1"}),a=admissionRequest(create),r=retirementRequest("archive",{...base,confirmation:"archive"});
 let commits=0;
 const cmd=createCommandDispatcher({command:async()=>{commits++;return {bot:report(id),board};}},authority(1,new TestnetError(409,"Bot revision conflict.")),origin);
 assert.deepEqual(decodeCommandReply(await cmd(encodeCommand(command)),command),{ok:false,code:"outcome_unknown"});
 const admit=createAdmissionDispatcher({command:async(_s,_c,_k,_i,fence)=>fence(async()=>{commits++;return {bot:report(id,"stopped","1"),board};})},authority(2,new TestnetError(422,"Unsupported strategy.")),origin);
 assert.deepEqual(decodeAdmissionReply(await admit(encodeAdmission(a)),a),{ok:false,code:"outcome_unknown"});
 const retire=createRetirementDispatcher({retirement:{apply:async(_s,_a,_i,_k,fence)=>fence(async()=>{commits++;return {id,disposition:"archive"};})}},authority(2,new RetirementError(409,"account_changed","TESTNET retirement blocked. Refresh lifecycle and verify account changed.")),origin);
 assert.deepEqual(decodeRetirementReply(await retire(encodeRetirement(r)),r),{ok:false,code:"outcome_unknown"});
 assert.equal(commits,3);
});
