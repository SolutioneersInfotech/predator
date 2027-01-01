// Finite legacy HTTP error catalogue for staged private transport. No raw
// provider, database, session or credential error text crosses the boundary.
import {createHash} from "node:crypto";
import {TestnetError} from "../testnet/service.js";
import {TestnetBusyError} from "../testnet/store.js";
import {RetirementError} from "../testnet/retirement.js";
export type ErrorCapability="read"|"command"|"admission"|"retirement"|"refresh"|"reveal"|"enroll"|"disconnect";
type Detail={status:number;code:string;message:string;retryable:boolean};
type Row=readonly [ErrorCapability,number,string,string];
const rows:readonly Row[]=[
  ["retirement",403,"testnet_request_rejected","Venue identity could not be verified."],
  ["retirement",409,"refresh_required","Verify the TESTNET account again."],
  ["retirement",409,"outstanding_orders","Resolve outstanding TESTNET account orders before retirement."],
  ["retirement",409,"account_not_flat","Fresh flat TESTNET account with no open orders required."],
  ["retirement",409,"incomplete_close_history","Cannot verify complete TESTNET fill history."],
  ["retirement",422,"testnet_request_rejected","Invalid closing order ID."],
  ["retirement",409,"manual_order_unverified","Closing order not verified."],
  ["reveal",403,"testnet_request_rejected","No verified TESTNET enrollment."],
  ["reveal",403,"testnet_request_rejected","No current verified TESTNET enrollment."],
  ["reveal",503,"testnet_request_rejected","TESTNET key unavailable."],
  ["enroll",409,"testnet_request_rejected","Deployment maintenance is holding TESTNET broker changes. Retry after the release."],
  ["enroll",409,"testnet_request_rejected","TESTNET enrollment changed. Refresh before retrying."],
  ["enroll",409,"testnet_request_rejected","Legacy TESTNET orders lack verified venue ownership. Owner reconciliation is required."],
  ["enroll",409,"testnet_request_rejected","TESTNET enrollment evidence changed. Refresh before retrying."],
  ["enroll",409,"testnet_request_rejected","TESTNET enrollment evidence expired. Refresh before retrying."],
  ["enroll",409,"testnet_request_rejected","TESTNET venue account already assigned."],
  ["disconnect",403,"testnet_request_rejected","Session authority required."],
  ["disconnect",409,"testnet_request_rejected","Fresh verified flat TESTNET account, no working orders and fully reconciled bot history required before disconnecting."],
  ["disconnect",409,"testnet_request_rejected","Deployment maintenance is holding TESTNET broker changes. Retry after the release."],
  ["read",403,"testnet_request_rejected","Session authority required."],
  ["read",404,"testnet_request_rejected","Bot not found."],
  ["read",409,"testnet_request_rejected","TESTNET account changed. Refresh before preview."],
  ["command",403,"testnet_request_rejected","Session authority required."],
  ["command",404,"testnet_request_rejected","Bot not found."],
  ["command",409,"testnet_request_rejected","Emergency-stopped bots cannot be restarted."],
  ["command",409,"testnet_resume_refresh_required","Refresh TESTNET and review a new reconciliation preview."],
  ["command",409,"testnet_resume_preview_required","Resume with reconciliation preview required."],
  ["command",422,"testnet_request_rejected","Fresh TESTNET snapshot required."],
  ["command",422,"testnet_request_rejected","Connect and verify Delta Exchange India TESTNET before creating bots."],
  ["command",422,"testnet_request_rejected","Selected instrument is not qualified on Delta TESTNET."],
  ["command",409,"testnet_request_rejected","Instrument quarantined."],
  ["command",422,"testnet_request_rejected","Unsupported strategy."],
  ["command",422,"testnet_request_rejected","Unsupported timeframe."],
  ["command",422,"testnet_request_rejected","Invalid contract quantity, leverage, or risk parameters."],
  ["command",409,"testnet_request_rejected","Deployment maintenance is holding new TESTNET strategies. Retry after the release."],
  ["command",409,"testnet_request_rejected","TESTNET account disconnected. Verify protection and any orders directly at the broker."],
  ["command",409,"testnet_request_rejected","Bot revision conflict."],
  ["command",409,"testnet_request_rejected","Deployment maintenance is holding new TESTNET entries. Retry after the release."],
  ["command",409,"testnet_request_rejected","Historical attribution quarantined. Restart prohibited."],
  ["command",422,"testnet_request_rejected","Connected Delta Exchange India TESTNET broker required."],
  ["command",409,"testnet_request_rejected","Only one active TESTNET bot per account and instrument is permitted."],
  ["command",409,"testnet_resume_preview_required","Resume with reconciliation required for a previously used bot."],
  ["command",409,"testnet_resume_preview_changed","Reconciliation preview changed. Refresh and review before resuming."],
  ["command",409,"testnet_request_rejected","Reconciliation observation unavailable."],
  ["command",409,"testnet_request_rejected","TESTNET account changed. Refresh before retrying."],
  ["command",409,"testnet_request_rejected","Bot, account or entry admission changed. Refresh before retrying."],
  ["retirement",404,"not_found","TESTNET bot unavailable."],
  ["retirement",409,"account_changed","TESTNET retirement blocked. Refresh lifecycle and verify account changed."],
  ["retirement",409,"revision_or_state","TESTNET retirement blocked. Refresh lifecycle and verify revision or state."],
  ["retirement",409,"evidence_changed","TESTNET retirement blocked. Refresh lifecycle and verify evidence changed."],
  ["retirement",409,"refresh_required","TESTNET retirement blocked. Refresh lifecycle and verify refresh required."],
  ["retirement",409,"outstanding_orders","TESTNET retirement blocked. Refresh lifecycle and verify outstanding orders."],
  ["retirement",409,"account_not_flat","TESTNET retirement blocked. Refresh lifecycle and verify account not flat."],
  ["retirement",409,"history_conflict","TESTNET retirement blocked. Refresh lifecycle and verify history conflict."],
  ["retirement",409,"ambiguous_close","TESTNET retirement blocked. Refresh lifecycle and verify ambiguous close."],
  ["retirement",409,"invalid_history","TESTNET retirement blocked. Refresh lifecycle and verify invalid history."],
  ["retirement",409,"intervening_fills","TESTNET retirement blocked. Refresh lifecycle and verify intervening fills."],
  ["retirement",409,"incomplete_close_history","TESTNET retirement blocked. Refresh lifecycle and verify incomplete close history."],
  ["retirement",409,"manual_order_unverified","TESTNET retirement blocked. Refresh lifecycle and verify manual order unverified."],
  ["retirement",409,"administrative_grant_required","TESTNET retirement blocked. Refresh lifecycle and verify administrative grant required."],
  ["retirement",409,"preview_expired_or_changed","TESTNET retirement blocked. Refresh lifecycle and verify preview expired or changed."],
  ["retirement",409,"explicit_confirmation_required","TESTNET retirement blocked. Refresh lifecycle and verify explicit confirmation required."],
  ["retirement",409,"archived","TESTNET retirement blocked. Refresh lifecycle and verify archived."],
  ["retirement",409,"emergency_pending","TESTNET retirement blocked. Refresh lifecycle and verify emergency pending."],
  ["retirement",409,"not_stopped","TESTNET retirement blocked. Refresh lifecycle and verify not stopped."],
  ["retirement",409,"account_busy","TESTNET retirement blocked. Refresh lifecycle and verify account busy."],
  ["retirement",409,"invalid_disposition","TESTNET retirement blocked. Refresh lifecycle and verify invalid disposition."],
  ["retirement",409,"pending_execution","TESTNET retirement blocked. Refresh lifecycle and verify pending execution."],
  ["retirement",409,"quarantined","TESTNET retirement blocked. Refresh lifecycle and verify quarantined."],
  ["retirement",409,"manual_close","TESTNET retirement blocked. Refresh lifecycle and verify manual close."],
  ["retirement",409,"incomplete_inventory","TESTNET retirement blocked. Refresh lifecycle and verify incomplete inventory."],
  ["retirement",409,"inventory_mismatch","TESTNET retirement blocked. Refresh lifecycle and verify inventory mismatch."],
  ["retirement",409,"flat","TESTNET retirement blocked. Refresh lifecycle and verify flat."],
  ["command",409,"testnet_reconciliation_required","Reconciliation required: broker_refresh_required"],
  ["command",409,"testnet_reconciliation_required","Reconciliation required: position_unverified"],
  ["command",409,"testnet_reconciliation_required","Reconciliation required: working_orders"],
  ["command",409,"testnet_reconciliation_required","Reconciliation required: unknown_intent"],
  ["command",409,"testnet_reconciliation_required","Reconciliation required: pending_stop"],
  ["command",409,"testnet_reconciliation_required","Reconciliation required: peer_active"],
  ["command",409,"testnet_reconciliation_required","Reconciliation required: peer_inventory_unverified"],
  ["command",409,"testnet_reconciliation_required","Reconciliation required: retirement_or_quarantine"],
  ["command",409,"testnet_reconciliation_required","Reconciliation required: daily_risk_halted"],
  ["command",409,"testnet_reconciliation_required","Reconciliation required: risk_evidence_unavailable"],
  ["command",409,"testnet_reconciliation_required","Reconciliation required: position_mismatch"],
  ["command",409,"testnet_reconciliation_required","Reconciliation required: protective_threshold"],
  ["command",409,"testnet_reconciliation_required","Reconciliation required: not_stopped"],
  ["command",409,"testnet_reconciliation_required","Reconciliation required: deployment_hold"],
  ["command",409,"testnet_reconciliation_required","Reconciliation required: account_changed"],
  ["command",409,"testnet_reconciliation_required","Reconciliation required: execution_disarmed"],
  ["command",409,"testnet_reconciliation_required","Reconciliation required: identity_unverified"],
  ["command",409,"testnet_reconciliation_required","Reconciliation required: invalid lifecycle transition"],
];
// Distinguish actual local service lock/conflict from transport saturation.
const lock="TESTNET account/instrument execution is currently locked.";
const extras:Row[]=(["command","retirement","enroll","disconnect","reveal","read","refresh"] as const).map(group=>[group,409,"testnet_busy",lock] as const);
const entries=new Map<string,{group:ErrorCapability;detail:Detail}>();
for(const [group,status,code,message] of [...rows,...extras]){
  const detail={status,code,message,retryable:status===503||code==="testnet_busy"};
  const key=createHash("sha256").update(JSON.stringify([group,status,code,message])).digest("hex").slice(0,24);
  entries.set(key,{group,detail});
}
const groupFor=(cap:ErrorCapability)=>cap==="admission"?"command":cap;
export function knownLegacyError(cap:ErrorCapability,error:unknown):string|undefined{
  if(error instanceof TestnetBusyError){
    const code="testnet_busy";
    for(const [key,{group,detail}] of entries)if(group===groupFor(cap)&&detail.code===code&&detail.status===409)return key;
    return;
  }
  if(!(error instanceof TestnetError||error instanceof RetirementError))return;
  for(const [key,{group,detail}] of entries)if(group===groupFor(cap)&&error.status===detail.status&&error.code===detail.code&&error.message===detail.message)return key;
}
export function legacyErrorDetail(cap:ErrorCapability,coarse:string,id:unknown):Detail|undefined{
  if(typeof id!=="string")return;
  const entry=entries.get(id);
  if(!entry||entry.group!==groupFor(cap))return;
  const d=entry.detail;
  // A detail can only refine an explicitly known rejection. Never turn
  // timeout, transport failure, arbitrary text or unknown outcome into a 4xx.
  if(coarse==="busy"&&d.code==="testnet_busy")return {...d};
  if(coarse==="legacy_rejected"&&(cap==="enroll"||cap==="disconnect")&&d.status===409)return {...d};
  if(coarse==="forbidden"&&d.status===403||coarse==="not_found"&&d.status===404||
     coarse==="unavailable"&&cap==="read"&&(d.status===404||d.status===409)||
     (coarse==="command_rejected"||coarse==="retirement_rejected")&&(d.status===409||d.status===422)||
     coarse===d.code&&d.status===409)return {...d};
  if(coarse==="unavailable"&&cap==="reveal"&&d.status===503)return {...d};
}
export function legacyErrorField(cap:ErrorCapability,coarse:string,error:unknown){
  const id=knownLegacyError(cap,error);
  return id&&legacyErrorDetail(cap,coarse,id)?{legacyError:id}:{};
}
export function validLegacyErrorFields(cap:ErrorCapability,v:Record<string,unknown>,keys:string[]){
  const extra=Object.hasOwn(v,"legacyError");
  return Object.keys(v).length===keys.length+(extra?1:0)&&keys.every(k=>Object.hasOwn(v,k))&&
    (!extra||typeof v.code==="string"&&!!legacyErrorDetail(cap,v.code,v.legacyError))&&
    (v.code!=="legacy_rejected"||extra);
}
