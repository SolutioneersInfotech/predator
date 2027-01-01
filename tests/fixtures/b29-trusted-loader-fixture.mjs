// Synthetic root fixture boundary ONLY. Not a service-facing loader,
// not in the production src tree, no filesystem, process.env, DB, provider,
// key generation, credential storage, runtime entrypoint or activation.
import {X509Certificate,createPrivateKey} from "node:crypto";
import {attestSplitConfiguration,validateSplitKernelProfile,validateSplitApiProfile,validateSplitPaperProfile} from "../../src/runtime/splitConfigAttestation.ts";
import {crossUidPath,crossUidSocketNames} from "../../src/runtime/testnetCrossUidPath.ts";
const unavailable=()=>Error("Synthetic protected loader unavailable");
const maxPem=65536;
const fingerprint=/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/;
const serviceNames=["kernel","api","paper"];
const id=v=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=1000&&v<=2147483647;
function data(value,keys){
 if(!value||typeof value!=="object"||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))throw unavailable();
 const d=Object.getOwnPropertyDescriptors(value);
 if(Reflect.ownKeys(d).length!==keys.length||keys.some(k=>!Object.hasOwn(d,k)||!("value" in d[k])||!d[k].enumerable))throw unavailable();
 return Object.fromEntries(keys.map(k=>[k,d[k].value]));
}
function same(actual,expected){
 if(expected===null||typeof expected!=="object")return actual===expected;
 if(Array.isArray(expected)){
  if(!Array.isArray(actual))return false;
  const d=Object.getOwnPropertyDescriptors(actual),keys=expected.map((_,i)=>String(i));
  return Reflect.ownKeys(d).length===keys.length+1&&d.length?.value===keys.length&&
   keys.every((k,i)=>Object.hasOwn(d,k)&&"value" in d[k]&&d[k].enumerable&&same(d[k].value,expected[i]));
 }
 const keys=Object.keys(expected),a=data(actual,keys);
 return keys.every(k=>same(a[k],expected[k]));
}
function pemBytes(v){
 if(!Buffer.isBuffer(v)||v.length<2||v.length>maxPem)throw unavailable();
 return Buffer.from(v);
}
function peerMaterial(value,approved){
 const row=data(value,["cert","key"]),cert=pemBytes(row.cert),key=pemBytes(row.key);
 if(typeof approved!=="string"||!fingerprint.test(approved))throw unavailable();
 // Only a single exact certificate and a single unencrypted private-key PEM
 // in this synthetic fixture. No chain/path discovery or fallback.
 const parsed=new X509Certificate(cert),pub=parsed.toString(),now=Date.now();
 if(!(Date.parse(parsed.validFrom)<=now&&now<Date.parse(parsed.validTo)))throw unavailable();
 if(cert.toString("utf8").trim()!==pub.trim()||parsed.fingerprint256!==approved||
  !/^-----BEGIN ((?:RSA |EC )?PRIVATE KEY)-----\r?\n(?:[A-Za-z0-9+/=]+\r?\n)+-----END \1-----\r?\n?$/.test(key.toString("utf8")))throw unavailable();
 const privateKey=createPrivateKey({key,format:"pem"});
 if(!parsed.checkPrivateKey(privateKey))throw unavailable();
 return {cert:Buffer.from(pub.trim()+"\n"),key,pin:approved,publicKey:parsed.publicKey.export({type:"spki",format:"der"})};
}
const prerequisites=Object.freeze(["independent_protected_map_origin_and_acl","actual_cross_service_secret_separation_and_vault_compatibility",
 "reviewed_real_tls_ca_peer_key_custody","same_pid_retained_lock_fd7_and_root_publication","actual_unit_identity_acl_and_resource_acceptance","protected_first_adoption_approval"]);
/** Root-side one-shot synthetic selection only. All three explicit maps are
 * validated together (within this disposable fixture's root boundary), then
 * a single scoped profile and, where appropriate, own key + public trust
 * material is returned. Never hand this selector/bundle to a service. */
/** @param {unknown} input @param {import("../../src/runtime/splitConfigAttestation.ts").SplitService} service */
export function selectSyntheticProtectedService(input,service){
 try{
  if(!serviceNames.includes(service))throw unavailable();
  const root=data(input,["mode","profiles","attestation","peerReview","peerMaterial"]);
  if(root.mode!=="disposable-synthetic-fixture-only")throw unavailable();
  const profiles=data(root.profiles,serviceNames),attestation=attestSplitConfiguration(profiles);
  if(!same(root.attestation,attestation))throw unavailable();
  const review=data(root.peerReview,["kernelFingerprint256","apiFingerprint256","socketGid","paperGid"]);
  if(!id(review.socketGid)||!id(review.paperGid)||review.socketGid===review.paperGid||
   review.kernelFingerprint256===review.apiFingerprint256)throw unavailable();
  const peers=data(root.peerMaterial,["kernel","api"]);
  const kernel=peerMaterial(peers.kernel,review.kernelFingerprint256),api=peerMaterial(peers.api,review.apiFingerprint256);
  if(kernel.publicKey.equals(api.publicKey))throw unavailable();
  const selected=service==="kernel"?validateSplitKernelProfile(profiles.kernel,attestation):
   service==="api"?validateSplitApiProfile(profiles.api,attestation):validateSplitPaperProfile(profiles.paper,attestation);
  const uid=attestation.services.find(s=>s.service===service).configuredUid;
  const profile=Object.freeze({uid,env:selected.env});
  const base={mode:"disposable-synthetic-fixture-only",service,profile,attestation,
   physicalCustody:"unverified",actualEffectivePrivileges:"unverified",productionActivation:false,prerequisites};
  if(service==="paper")return Object.freeze(base);
  /** @type {import("../../src/runtime/testnetCrossUidPath.ts").CrossUidCustody} */
  const custody=Object.freeze({version:"testnet-cross-uid-path.1",
   kernelUid:attestation.services[0].configuredUid,apiUid:attestation.services[1].configuredUid,socketGid:review.socketGid});
  const own=service==="kernel"?kernel:api,opposite=service==="kernel"?api:kernel;
  // Public trust only, restricted to the two reviewed synthetic certificates.
  // Every output owns fresh buffers; no opposite private key in any result.
  const peer=()=>Object.freeze({ca:Buffer.concat([kernel.cert,api.cert]),cert:Buffer.from(own.cert),key:Buffer.from(own.key),peerFingerprint256:opposite.pin});
  if(service==="kernel")return Object.freeze({...base,custody,peer:peer()});
  const names={read:"control.sock",command:"command.sock",retirement:"retirement.sock",refresh:"refresh.sock",
   admission:"admission.sock",reveal:"reveal.sock",enroll:"enroll.sock",disconnect:"disconnect.sock"};
  if(Object.values(names).length!==crossUidSocketNames.length||!crossUidSocketNames.every(x=>Object.values(names).includes(x)))throw unavailable();
  const apiPeers=Object.freeze(Object.fromEntries(Object.entries(names).map(([operation,name])=>[operation,Object.freeze({...peer(),
   path:crossUidPath(name),ownerUid:custody.kernelUid,crossUidCustody:custody})])));
  return Object.freeze({...base,custody,apiPeers});
 }catch{throw unavailable();}
}
