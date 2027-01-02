// Disposable PG anchor only. The normal hosted PG fixture remains unchanged.
import assert from "node:assert/strict";
import {existsSync,readdirSync,mkdirSync,writeFileSync,lstatSync,rmSync} from "node:fs";
import {join} from "node:path";
import {prepareCombinedFixtureProfiles} from "./b29-combined-service-handover.mjs";
import {buildCombinedApiArtifacts} from "./b29-combined-api-artifacts.mjs";
import {verifyInstalledRolePorts} from "../../dist/runtime/installedRolePreflight.js";
export async function serveHostCompositionHandoff(options){
 assert.equal(process.env.B29_PG_ROLE_DISPOSABLE,"1");assert.equal(process.env.B29_HOSTED_NAMESPACE_COMPOSITION,"1");
 assert.ok(existsSync("/.dockerenv")&&process.getuid()!==0&&process.pid===1);
 assert.deepEqual(readdirSync("/sys/class/net"),["lo"]);
 const dir="/tmp/b29-composition-handoff";
 assert.ok(!existsSync(dir));mkdirSync(dir,{mode:0o700});
 let artifacts;
 const stop=new AbortController(),onStop=()=>stop.abort();
 process.once("SIGTERM",onStop);process.once("SIGINT",onStop);
 try{
  const {profiles,expected,issued,scope}=await prepareCombinedFixtureProfiles(options,2105);
  console.log("HOSTED_FULL_COMPOSITION_PROFILE_PREPARED");
  for(const role of ["kernel","api","paper"])assert.equal(await verifyInstalledRolePorts(role,profiles[role],expected),true);
  const invalid=structuredClone(profiles.api);invalid.env.TA_API_PAPER_IDENTITY_PASSWORD="invalid_fixture_preflight_password_000000000000000000";
  await assert.rejects(verifyInstalledRolePorts("api",invalid,expected),/Installed role preflight unavailable/);
  await assert.rejects(verifyInstalledRolePorts("kernel",profiles.api,expected),/Installed role preflight unavailable/);
  console.log("HOSTED_FIRST_ADOPTION_ROLE_PREFLIGHT_PASS actual_restricted_pg_roles wrong_password_cross_role_refused no_provider");
  artifacts=buildCombinedApiArtifacts(options.root);console.log("HOSTED_FULL_COMPOSITION_ARTIFACTS_EMITTED");
  if(stop.signal.aborted)return;
  // Only synthetic fixture issuer secret and profile passwords ever enter
  // this private anchor directory. The trusted root fixture copies exactly
  // one protected role file per dedicated child. No output or all-role file.
  function write(name,value){
   const path=join(dir,name);writeFileSync(path,JSON.stringify(value),{flag:"wx",mode:0o600});
   const st=lstatSync(path);assert.ok(st.isFile()&&st.nlink===1&&st.uid===process.getuid()&&(st.mode&0o777)===0o600);
  }
  for(const role of ["kernel","api","paper"])write(role+".json",{profile:profiles[role],expected});
  write("session.json",{scope,issued});
  write("artifacts.json",{prior:artifacts.prior.home,candidate:artifacts.candidate.home,priorMeasured:artifacts.prior.measured,candidateMeasured:artifacts.candidate.measured});
  console.log("HOSTED_FULL_COMPOSITION_HANDOFF_READY");
  if(!stop.signal.aborted)await new Promise(resolve=>stop.signal.addEventListener("abort",resolve,{once:true}));
  artifacts.verify(artifacts.prior);artifacts.verify(artifacts.candidate);
 }finally{
  process.removeListener("SIGTERM",onStop);process.removeListener("SIGINT",onStop);
  artifacts?.close();rmSync(dir,{recursive:true,force:true});
 }
}
