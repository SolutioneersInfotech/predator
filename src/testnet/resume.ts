// Pure read-only lifecycle evidence. This module cannot submit, cancel, refresh
// a venue snapshot, record a fill, or change a bot. A proof is a short-lived
// server MAC over the exact currently verified account and session evidence.
import {createHash,createHmac} from "node:crypto";
import {canonical} from "../backtest/manifest.js";
import {evaluateDailyLoss,replayProtectiveLosses,type Journal,type ProductTerms} from "./dailyLoss.js";
import {verifyBotHistory} from "./performance.js";
import type {StoredBotRecord,StoredBrokerRecord,TestnetStore} from "./store.js";
import type {TestnetBrokerStatus,TestnetScope} from "./service.js";

export type ResumeIdentity={sessionRevision:string;sessionKey:string};
export type ResumeAction="start"|"resume";
export const resumeBlockers=["broker_refresh_required","position_unverified","working_orders","unknown_intent",
    "pending_stop","peer_active","peer_inventory_unverified","retirement_or_quarantine","daily_risk_halted",
    "risk_evidence_unavailable","position_mismatch","protective_threshold","not_stopped","deployment_hold",
    "account_changed","execution_disarmed","identity_unverified"] as const;
type Blocker=typeof resumeBlockers[number];
export type ResumePreview={mode:"TESTNET";id:string;revision:string;generation:string|null;instrumentId:string;symbol:string;
    state:StoredBotRecord["state"];previouslyRun:boolean;observedAt:string|null;snapshotFresh:boolean;positionLots:string|null;
    recordedLots:string|null;workingOrders:number|null;eligibility:"new_flat"|"flat"|"attributed_open"|"reconciliation_required"|"unavailable"|"ineligible";
    action:ResumeAction|null;blockers:Blocker[];proof:string|null};
type Options={store:TestnetStore;scope:TestnetScope;bot:StoredBotRecord;account:StoredBrokerRecord|null;
    identity?:ResumeIdentity;key:Buffer;now:()=>number;fresh:(s?:TestnetBrokerStatus|null)=>boolean;
    micros:(x:unknown)=>number|null;armed:boolean;move:(entry:number,mark:number,size:number)=>number};
const terminal=new Set(["observed_filled","observed_canceled","observed_rejected","not_dispatched"]);
const integer=(s:string)=>/^-?(?:0(?:\.0+)?|[1-9]\d{0,14})$/.test(s)&&Number.isSafeInteger(Number(s));
const hash=(x:unknown)=>createHash("sha256").update(canonical(x)).digest("hex");
export const validResumeIdentity=(i?:ResumeIdentity)=>!!i&&/^[1-9]\d{0,19}$/.test(i.sessionRevision)&&/^[a-f0-9]{64}$/.test(i.sessionKey);

// Resume authority must originate from the complete, losslessly parsed
// private account pages, not from a lossy display mapper or a legacy cached
// projection. Unknown catalogue products are valid if their provider IDs are
// canonical; explicit contradictory aliases or user IDs are not.
export type ResumeSnapshotProof={revision:"testnet-resume-snapshot.1";observedAt:string;venueUserId:string;
 digest:string;fillHistoryComplete:boolean};
const exactId=(v:unknown)=>typeof v==="string"?v:typeof v==="number"&&Number.isSafeInteger(v)?String(v):null;
const productId=(v:unknown)=>{const id=exactId(v);return id&&/^[1-9]\d{0,19}$/.test(id)?id:null;};
const receiptId=(v:unknown)=>{const id=exactId(v);return !!id&&/^[A-Za-z0-9_.:-]{1,128}$/.test(id);};
const obj=(v:unknown)=>v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:null;
export function rawResumeIdentityComplete(rows:unknown[],kind:"position"|"order"|"fill",owner:string,
 symbols:ReadonlyMap<string,string>):boolean{
 if(!productId(owner))return false;
 const productsBySymbol=new Map([...symbols].map(([id,symbol])=>[symbol,id]));
 return rows.every(value=>{
   const r=obj(value);if(!r)return false;
   const id=productId(r.product_id);if(!id)return false;
   if(kind!=="position"&&!receiptId(r.id))return false;
   if(r.user_id!=null&&productId(r.user_id)!==owner)return false;
   const nested=r.product==null?null:obj(r.product);
   if(r.product!=null&&!nested)return false;
   if(nested?.id!=null&&productId(nested.id)!==id)return false;
   const aliases=[r.product_symbol,nested?.symbol].filter(v=>v!=null);
   if(aliases.some(v=>typeof v!=="string"||!v||symbols.has(id)&&symbols.get(id)!==v||
      productsBySymbol.has(String(v))&&productsBySymbol.get(String(v))!==id))return false;
   if(aliases.length>1&&aliases.some(v=>v!==aliases[0]))return false;
   return true;
 });
}
type SnapshotRows=Pick<TestnetBrokerStatus,"positions"|"orders"|"fills">;
const snapshotDigest=(rows:SnapshotRows)=>hash({positions:rows.positions,orders:rows.orders,fills:rows.fills});
export const sealResumeSnapshot=(rows:SnapshotRows,observedAt:string,venueUserId:string,fillHistoryComplete:boolean):ResumeSnapshotProof=>
 ({revision:"testnet-resume-snapshot.1",observedAt,venueUserId,digest:snapshotDigest(rows),fillHistoryComplete});
export function verifiedResumeSnapshot(snapshot:TestnetBrokerStatus|null|undefined,owner?:string|null):ResumeSnapshotProof|null{
 const proof=snapshot?.sync?.resumeProof;
 if(!snapshot||!owner||proof?.revision!=="testnet-resume-snapshot.1"||proof.venueUserId!==owner||
    proof.observedAt!==snapshot.lastVerifiedAt||typeof proof.fillHistoryComplete!=="boolean"||
    proof.digest!==snapshotDigest(snapshot))return null;
 return proof;
}

function journalInput(journal:Journal, bot:StoredBotRecord,venueUserId:string,terms:ProductTerms,
 currentSize:number,asOf:number,micros:Options["micros"],mark:string|null=null,entryPrice:string|null=null){
 return {journal,product:bot.instrumentId,venueUserId,terms,currentSize,mark,entryPrice,maxLoss:bot.maxDailyLoss,now:asOf,micros};
}
function validGeneration(journal:Journal,generation:string){
 return journal.intents.every(i=>!i.venueOrderId||((i.submitting as {riskBasis?:{generation?:string}}|null)?.riskBasis?.generation===generation));
}
// The caller holds the existing canonical venue lock. Also compare committed
// account watermark and fresh observations before issuing any proof.
export async function evaluateResume(o:Options):Promise<ResumePreview>{
 const {store,scope,bot,account,identity,key,now,fresh,micros,armed,move}=o;
 const blocked=new Set<Blocker>();
 const snapshot=account?.snapshot;
 const validSnapshot=!!(account?.venueUserId&&account.state==="connected"&&!account.lastError&&snapshot&&fresh(snapshot)&&
   account.lastVerifiedAt===snapshot.lastVerifiedAt&&!snapshot.lastError&&snapshot.sync?.riskVenueUserId===account.venueUserId&&
   verifiedResumeSnapshot(snapshot,account.venueUserId)&&snapshot.mode==="TESTNET"&&snapshot.provider==="delta-india"&&snapshot.environment==="india-testnet"&&
   snapshot.instruments.some(i=>i.id===bot.instrumentId&&i.symbol===bot.symbol));
 let previouslyRun=bot.revision!==1||bot.state!=="stopped"||!!bot.lastSignal||!!bot.lastError;
 let positionLots:string|null=null,recordedLots:string|null=null,workingOrders:number|null=null;
 const result:ResumePreview={mode:"TESTNET",id:bot.id,revision:String(bot.revision),generation:account?.generation??null,
    instrumentId:bot.instrumentId,symbol:bot.symbol,state:bot.state,previouslyRun,observedAt:validSnapshot?snapshot!.lastVerifiedAt:null,
    snapshotFresh:validSnapshot,positionLots:null,recordedLots:null,workingOrders:null,eligibility:"unavailable",action:null,blockers:[],proof:null};
 let before:string|undefined,journal:Journal|undefined;
 try{
   before=await store.watermark(scope);
   if(!armed)blocked.add("execution_disarmed");
   if(!validSnapshot)blocked.add("broker_refresh_required");
   if(bot.stopPending)blocked.add("pending_stop");
   if(bot.state!=="stopped"&&bot.state!=="paused")blocked.add("not_stopped");
   if(await store.isQuarantined(bot.id)||await store.hasDisposition(bot.id)||await store.instrumentBlocked(scope,bot.instrumentId,bot.symbol))
     blocked.add("retirement_or_quarantine");
   if(!await store.entryAdmissionOpen())blocked.add("deployment_hold");
   const peers=(await store.listBots(scope)).filter(b=>b.id!==bot.id);
   if(peers.some(p=>p.stopPending))blocked.add("pending_stop");
   const same=peers.filter(p=>p.instrumentId===bot.instrumentId);
   if(same.some(p=>p.state==="running"||p.state==="paused"))blocked.add("peer_active");
   if(same.length>16)blocked.add("peer_inventory_unverified");
   journal=await store.dailyLossJournal(bot);
   previouslyRun ||= journal.intents.length>0||journal.fills.length>0;
   if(journal.intents.length>10000||journal.fills.length>10000||journal.intents.some(i=>!terminal.has(i.state)))
     blocked.add("unknown_intent");
   const net=await store.netConfirmedLots(bot.id);
   if(Number.isSafeInteger(net))recordedLots=String(net);
   else blocked.add("risk_evidence_unavailable");
   if(validSnapshot&&snapshot&&account?.venueUserId){
     const orders=snapshot.orders.filter(r=>r.productId===bot.instrumentId);
     workingOrders=orders.length;if(workingOrders)blocked.add("working_orders");
     const rows=snapshot.positions.filter(r=>r.productId===bot.instrumentId);
     const position=rows[0];
     if(rows.length>1||position&&(!integer(position.size)||position.symbol!==bot.symbol))
       blocked.add("position_unverified");
     else positionLots=String(position?Number(position.size):0);
     const asOf=Date.parse(snapshot.lastVerifiedAt!);
     const day=new Date(asOf).toISOString().slice(0,10);
     if(day!==new Date(now()).toISOString().slice(0,10)||!await store.handoverRiskClear(bot,day))blocked.add("daily_risk_halted");
     const terms=snapshot.sync?.riskProducts?.[bot.instrumentId];
     if(same.length<=16){
       for(const peer of same){
         if(peer.state==="running"||peer.state==="paused")continue;
         try{
           if(peer.stopPending||await store.hasDisposition(peer.id)||await store.isQuarantined(peer.id)||
              await store.netConfirmedLots(peer.id)!==0)throw Error("peer");
           const peerJournal=await store.dailyLossJournal(peer);
           if(peerJournal.intents.length||peerJournal.fills.length){
             if(!terms||!validGeneration(peerJournal,account.generation))throw Error("peer");
             evaluateDailyLoss(journalInput(peerJournal,peer,account.venueUserId,terms,0,asOf,micros));
           }
         }catch{blocked.add("peer_inventory_unverified");}
       }
     }
     if(positionLots!==null&&recordedLots!==null){
       const size=Number(positionLots);
       if(size!==Number(recordedLots))blocked.add("position_mismatch");
       // A brand new zero-journal configuration has no prior ownership to
       // prove. Any nonempty historical journal needs full terminal risk
       // evidence. Never interpret a flat venue alone as complete history.
       if(journal.intents.length||journal.fills.length||size!==0){
         if(size===Number(recordedLots)){
           try{
             if(!terms||!validGeneration(journal,account.generation))throw Error("generation/terms");
             const input=journalInput(journal,bot,account.venueUserId,terms,size,asOf,micros,position?.markPrice??null,position?.entryPrice??null);
             const loss=evaluateDailyLoss(input),replay=replayProtectiveLosses(input);
             if(replay.unavailable)throw Error("risk history");
             if(!loss.flatGenesis&&(!verifiedResumeSnapshot(snapshot,account.venueUserId)?.fillHistoryComplete||!verifyBotHistory(journal,bot.instrumentId,snapshot.fills,micros,asOf)))throw Error("venue history");
             if(loss.breached||replay.breached)blocked.add("daily_risk_halted");
             if(size!==0&&(!(Math.abs(size)<=Number(bot.maxPositionSize))||
                !(move(Number(position?.entryPrice),Number(position?.markPrice),size)>-Number(bot.stopLossPct)&&
                  move(Number(position?.entryPrice),Number(position?.markPrice),size)<Number(bot.takeProfitPct))))
               blocked.add("protective_threshold");
           }catch{blocked.add("risk_evidence_unavailable");}
         }
       }
       if(!previouslyRun&&size!==0)blocked.add("position_mismatch");
     }
   }
   const final=await store.getBroker(scope);
   if(before!==await store.watermark(scope)||final?.generation!==account?.generation||
      final?.venueUserId!==account?.venueUserId||final?.lastVerifiedAt!==account?.lastVerifiedAt||
      validSnapshot&&!fresh(final?.snapshot))
      blocked.add("account_changed");
   if(validSnapshot&&snapshot){
      const day=new Date(Date.parse(snapshot.lastVerifiedAt!)).toISOString().slice(0,10);
      if(day!==new Date(now()).toISOString().slice(0,10)||!await store.handoverRiskClear(bot,day))blocked.add("daily_risk_halted");
   }
 }catch{blocked.add("risk_evidence_unavailable");}
 if(previouslyRun&&!validResumeIdentity(identity))blocked.add("identity_unverified");
 result.previouslyRun=previouslyRun;result.positionLots=positionLots;result.recordedLots=recordedLots;
 result.workingOrders=workingOrders;result.blockers=[...blocked];
 if(blocked.size){
   result.eligibility=blocked.has("not_stopped")||blocked.has("retirement_or_quarantine")?"ineligible":
     !validSnapshot?"unavailable":"reconciliation_required";
   return result;
 }
 result.eligibility=!previouslyRun?"new_flat":positionLots==="0"?"flat":"attributed_open";
 result.action=previouslyRun?"resume":"start";
 if(previouslyRun&&validResumeIdentity(identity)&&before!==undefined&&account?.venueUserId&&journal){
    // SQL fill retrieval is an unordered set. Sort a copy so an equivalent
    // committed journal cannot lose its proof solely due to a query plan.
    const stableJournal={...journal,fills:[...journal.fills].sort((a,b)=>a.venueId===b.venueId?0:a.venueId<b.venueId?-1:1)};
    result.proof=createHmac("sha256",key).update(canonical({version:"testnet-resume.1",scope,identity,
      bot:{id:bot.id,revision:bot.revision,state:bot.state,instrumentId:bot.instrumentId},venue:account.venueUserId,
      generation:account.generation,observedAt:account.lastVerifiedAt,snapshot:hash(snapshot),journal:hash(stableJournal),watermark:before})).digest("hex");
 }
 return result;
}
