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
