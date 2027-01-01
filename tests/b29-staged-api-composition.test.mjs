import test from "node:test";
import assert from "node:assert/strict";
import {assembleStagedApi,createStagedApiComposition} from "../src/runtime/stagedApiComposition.ts";
import {probeSplitPrivatePeer} from "../src/runtime/testnetControlUds.ts";
const env={TA_ORIGIN:"https://tradeastra.solutioneers.in",TA_OIDC_CLIENT_ID:"fixture-web",TA_OIDC_ISSUER:"https://auth.solutioneers.in",TA_WORKSPACE_SECRET_KEY:"fixture-only-independent-workspace-key-".repeat(2)};
const issuer={authorizationEndpoint:"https://auth.solutioneers.in/authorize",clientId:"fixture-web",exchange:async()=>{throw Error("Unexpected issuer");}};
test("explicit staged composition rejects missing config or same-UID proof before opening any port",async()=>{
 await assert.rejects(createStagedApiComposition({mode:"legacy"}),/Staged API unavailable/);
 await assert.rejects(probeSplitPrivatePeer({path:"/tmp/invalid.sock",ownerUid:process.getuid(),ca:Buffer.from("fixture"),cert:Buffer.from("fixture"),key:Buffer.from("fixture"),peerFingerprint256:"invalid"},"control.sock"),/testnet_control_unavailable/);
});
test("failed verification or invalid issuer closes both actual composition owners with no route fallback",async()=>{
 for(const scenario of ["peer","identity","data","issuer","legacy","vault"]){
  let ic=0,dc=0,pc=0;
  const identity={auth:{},directory:{},verify:async()=>scenario!=="identity",close:async()=>{ic++;}};
  const data={verify:async()=>scenario!=="data",close:async()=>{dc++;}};
  const selected=scenario==="legacy"?{...env,TA_TESTNET_SECRET_KEY:"synthetic legacy forbidden"}:scenario==="vault"?{...env,TA_WORKSPACE_SECRET_KEY:"short"}:env;
  await assert.rejects(assembleStagedApi(selected,identity,data,{},scenario==="issuer"?{...issuer,clientId:"wrong"}:issuer,
   async()=>{pc++;if(scenario==="peer")throw Error("synthetic handshake failure");}),/Staged API unavailable/);
  assert.deepEqual([ic,dc],[1,1]);assert.equal(pc,["issuer","legacy","vault"].includes(scenario)?0:1);
 }
});
