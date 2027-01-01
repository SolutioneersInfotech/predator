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
