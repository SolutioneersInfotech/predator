import test from "node:test";
import assert from "node:assert/strict";
import {matchesActiveApiReceipt} from "../src/runtime/installedApiActiveReceipt.ts";
const pin={release:"a".repeat(40),closureDigest:"b".repeat(64),pid:1234,starttime:"500",uid:2102,gid:2103};
const boot="00000000-0000-0000-0000-000000000001";
const value={revision:"b29-api-active.1",...pin,bootId:boot,issuedMonoMs:1000,expiresMonoMs:6000,nonce:"c".repeat(64)};
const bytes=(o)=>Buffer.from(JSON.stringify(Object.fromEntries(Object.keys(o).sort().map(k=>[k,o[k]]))));
test("operational API receipt exact current identity, expiry and canonical bytes",()=>{
 assert.equal(matchesActiveApiReceipt(bytes(value),pin,boot,5999),true);
 for(const change of [{pid:1235},{uid:2101},{gid:2104},{starttime:"501"},{release:"c".repeat(40)},{closureDigest:"d".repeat(64)},{bootId:"10000000-0000-0000-0000-000000000001"},{issuedMonoMs:5001},{expiresMonoMs:6001},{nonce:"x".repeat(64)},{extra:true}])
  assert.equal(matchesActiveApiReceipt(bytes({...value,...change}),pin,boot,5000),false);
 assert.equal(matchesActiveApiReceipt(bytes(value),pin,boot,6000),false);
 assert.equal(matchesActiveApiReceipt(Buffer.from(JSON.stringify(value)),pin,boot,5000),false);
});
