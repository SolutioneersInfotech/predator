import {randomBytes} from "node:crypto";
import {splitPaperFlags,attestSplitConfiguration} from "../../src/runtime/splitConfigAttestation.ts";
const secret=()=>randomBytes(32).toString("hex");
const roles=(prefix,keys)=>Object.fromEntries(keys.map(k=>[prefix+k+"_PASSWORD",secret()]));
function rootFixtureCandidate(port=5432,enabled=true){
 const common={TA_PROFILE:"gcp-loopback",TA_RUNTIME:"postgres",B03_HOST:"127.0.0.1",B03_PORT:String(port),TA_IDENTITY_STORE:"database",TA_EXECUTION_MODE:"PAPER"};
 const flags=Object.fromEntries(splitPaperFlags.map(k=>[k,enabled?"1":"0"]));
 const candidate={
  kernel:{uid:2101,env:{...common,TA_TESTNET_ARMED:"0",TA_TESTNET_SECRET_KEY:secret(),...roles("TA_TESTNET_",["KERNEL","AUTHORITY","ATTESTATION","SESSION"])}},
  api:{uid:2102,env:{...common,...flags,PORT:"3000",TA_ORIGIN:"https://tradeastra.solutioneers.in",TA_OIDC_ISSUER:"https://auth.solutioneers.in",TA_OIDC_CLIENT_ID:"synthetic-fixture",TA_OIDC_CLIENT_AUTH_METHOD:"none",
   TA_WORKSPACE_SECRET_KEY:secret(),TA_DELTA_INDIA_PRODUCTION_READ:"0",TA_GROWW_PRODUCTION_READ:"0",TA_BREEZE_PRODUCTION_READ:"0",...roles("TA_API_",["PAPER_IDENTITY","BACKTEST_IDENTITY","PAPER_ONBOARDING","BACKTEST_ONBOARDING","PAPER_LINEAR","BACKTEST_LINEAR","BACKTEST_REPLAY","PAPER_OPERATOR"])}},
  paper:{uid:2103,env:{...common,...flags,...roles("TA_PAPER_",["AUTHORITY","LINEAR"]),
   ...(enabled?{TA_DELTA_POLL_PASSWORD:secret(),TA_SPOT_ADMISSION_PASSWORD:secret()}:{})}}
 };
 return {candidate,flags};
}
// Root-only synthetic fixture material. Never hand this bundle to a service.
export function workerResearchFixtureBundle(port=5432,enabled=true){return rootFixtureCandidate(port,enabled).candidate;}
export function workerResearchProfile(port=5432,enabled=true){
 const {candidate,flags}=rootFixtureCandidate(port,enabled);
 return {profile:candidate.paper,expected:attestSplitConfiguration(candidate),flags};
}
