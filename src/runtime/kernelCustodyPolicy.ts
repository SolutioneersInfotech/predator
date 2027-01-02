// Staged policy, not a runtime activation or permission to execute. The fixed
// retained descriptor observer is the only production candidate input.
// A fresh root receipt is required to start and for any new admission;
// losing the publisher alone must not discard an already-certified holder.
// Independent durable release, risk, identity, and lease checks are still
// mandatory; neither observation here grants orders or changes ownership.
import {createRetainedKernelOwnerObserver,type RetainedKernelOwnerPin} from "./retainedKernelOwner.js";

type Observe=ReturnType<typeof createRetainedKernelOwnerObserver>["observe"];
type State="waiting"|"certified"|"lost";
type Decision=Readonly<{state:State;retainExistingOwner:boolean;freshAdmissionEvidence:boolean}>;
function classify(observe:Observe) {
 let state:State="waiting";
 const read=():Decision=>{
  if(state==="lost")return Object.freeze({state,retainExistingOwner:false,freshAdmissionEvidence:false});
  let sample:ReturnType<Observe>|undefined;
  try{sample=observe();}catch{/* physical evidence unavailable */}
  if(state==="certified"&&sample?.retained!=="verified"){
   // Once certified, uncertain local custody is a sticky physical failure.
   // No fresh later receipt can silently revive the same process instance.
   state="lost";
  }else if(state==="waiting"&&sample?.retained==="verified"&&sample.root==="verified"){
   state="certified";
  }
  const retainExistingOwner=state==="certified"&&sample?.retained==="verified";
  return Object.freeze({state,retainExistingOwner,freshAdmissionEvidence:retainExistingOwner&&sample?.root==="verified"});
 };
 return Object.freeze({observe:read});
}
export function createStagedKernelCustodyPolicy(pin:RetainedKernelOwnerPin){
 return classify(createRetainedKernelOwnerObserver(pin).observe);
}
// Test only; no fixture observation establishes physical process authority.
export function createKernelCustodyPolicyFixture(observe:Observe){return classify(observe);}


// Only initial startup may wait for a root publication. No DB, listener,
// scheduler or network operation begins inside this bounded observation loop.
async function waitForInitial(read:()=>Decision,signal:AbortSignal,now:()=>number,wait:(signal:AbortSignal)=>Promise<void>){
 const began=now();
 while(!signal.aborted){
  const age=now()-began;
  if(!Number.isFinite(age)||age<0||age>=4000)return false;
  const decision=read();
  if(decision.state==="lost")return false;
  if(decision.freshAdmissionEvidence)return !signal.aborted;
  await wait(signal);
 }
 return false;
}
export function awaitStagedInitialPhysicalCustody(policy:ReturnType<typeof createStagedKernelCustodyPolicy>,signal:AbortSignal){
 return waitForInitial(policy.observe,signal,()=>performance.now(),s=>new Promise<void>(resolve=>{
  if(s.aborted){resolve();return;}
  const done=()=>{clearTimeout(timer);s.removeEventListener("abort",done);resolve();};
  const timer=setTimeout(done,100);s.addEventListener("abort",done,{once:true});
  if(s.aborted)done();
 }));
}
// Deterministic timing-only exercise; cannot satisfy actual physical startup.
export const waitForInitialCustodyFixture=waitForInitial;
