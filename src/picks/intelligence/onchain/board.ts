import type {SpotConsensus} from "../spotModel.js";
import {futuresValid} from "../../../derivatives/api/validation.js";
import {spotSourceIdentity} from "../../../marketData/onchain/uniswapV3.js";
import {decimal} from "../../../quantitative/decimal.js";
export type SpotObservation=Omit<SpotConsensus,"identity"|"termsEvidenceHash"|"poolEvidenceHash"|"qualityEvidenceHash"|"receipt">;
export type SpotBoard={
 source:"tradeastra-spot";status:"disabled"|"unconfigured"|"warming"|"ready"|"healthy-empty"|"degraded"|"stale";
 reason:"feature_disabled"|"source_unconfigured"|"source_degraded"|"minimum_chunk_budget_insufficient"|"source_capacity_insufficient"|"waiting_for_complete_hours"|
  "quality_policy_required"|"insufficient_quality"|"awaiting_evaluation"|"finalized_data_stale"|"evaluation_failed"|null;
 sourceCount:0|1;instrument:{chainId:8453;pool:string;identity:string;base:"WETH";quote:"USDC";basis:"finalized_pool_swap_average";timeframe:"1h";evidence:"finalized-hour-range-all-events"|"finalized-hour-range-sampled-hashes"|"finalized-per-swap-block-headers"}|null;
 observation:SpotObservation|null;historyAvailable:false;validUntil:number|null;
 coverage:{completeHours:number;missingHours:number;unscannedHours:number;qualifiedHours:number|null;requiredHours:192;lastSealedCut:number|null;lastIngestionAt:number|null};
};
export function disabledSpotBoard():SpotBoard{return {source:"tradeastra-spot",status:"disabled",reason:"feature_disabled",
 sourceCount:0,instrument:null,observation:null,historyAvailable:false,validUntil:null,
 coverage:{completeHours:0,missingHours:0,unscannedHours:192,qualifiedHours:null,requiredHours:192,lastSealedCut:null,lastIngestionAt:null}};}
export type StoredSpotBoard=SpotBoard&{sourceValidUntil:number|null;qualityValidUntil:number|null};
export type SpotEnvelope={board:SpotBoard;sourceValidUntil:number|null;qualityValidUntil:number|null};
const unconfigured=():SpotBoard=>({...disabledSpotBoard(),status:"unconfigured",reason:"source_unconfigured"});
export function finalizeSpotBoard(e:SpotEnvelope,now=Date.now):SpotBoard{
 const b=e.board,stamp=now();
 if(e.sourceValidUntil!==null&&e.sourceValidUntil<=stamp)return unconfigured();
 if(e.qualityValidUntil!==null&&e.qualityValidUntil<=stamp){
  const reason=b.coverage.completeHours===192&&b.status!=="stale"&&b.reason!=="source_degraded"&&b.reason!=="minimum_chunk_budget_insufficient"&&b.reason!=="source_capacity_insufficient"?"quality_policy_required":b.reason;
  return {...b,status:reason==="quality_policy_required"?"warming":b.status,reason,
   observation:null,validUntil:null,coverage:{...b.coverage,qualifiedHours:null}};
 }
 if(b.observation&&(b.observation.cut!==Math.floor(stamp/3600000)*3600000||b.validUntil!<=stamp))
  return {...b,status:"stale",reason:"finalized_data_stale",observation:null,validUntil:null};
 return b;
}
export async function readSpotEnvelope(env:NodeJS.ProcessEnv,store:{read:()=>Promise<StoredSpotBoard>},now=Date.now):Promise<SpotEnvelope>{
 if(env.TA_ONCHAIN_SPOT_PICKS!=="1")return {board:disabledSpotBoard(),sourceValidUntil:null,qualityValidUntil:null};
 const {sourceValidUntil,qualityValidUntil,...b}=await store.read(),stamp=now(),target=Math.floor(stamp/3600000)*3600000;
 const valid=(x:unknown)=>typeof x==="number"&&Number.isSafeInteger(x)&&x>0;
 if((sourceValidUntil!==null&&!valid(sourceValidUntil))||(qualityValidUntil!==null&&!valid(qualityValidUntil))||
   (b.sourceCount===0)!==(sourceValidUntil===null)||(qualityValidUntil!==null&&(sourceValidUntil===null||qualityValidUntil>sourceValidUntil))||
   (b.coverage.qualifiedHours===null)!==(qualityValidUntil===null)||b.validUntil!==null&&(qualityValidUntil===null||b.validUntil>qualityValidUntil))
   throw Error("Invalid spot authorization deadline");
 if(!futuresValid("TradeAstraSpotBoard",b))throw Error("Invalid spot board");
 const c=b.coverage,o=b.observation,i=b.instrument,shown=b.status==="ready"||b.status==="healthy-empty";
 const reasons:Record<SpotBoard["status"],readonly SpotBoard["reason"][]>={disabled:["feature_disabled"],unconfigured:["source_unconfigured"],
  warming:["waiting_for_complete_hours","quality_policy_required","awaiting_evaluation"],
  degraded:["source_degraded","minimum_chunk_budget_insufficient","source_capacity_insufficient","insufficient_quality","evaluation_failed"],stale:["finalized_data_stale"],
  "healthy-empty":[null],ready:[null]};
 if(!reasons[b.status].includes(b.reason)||c.completeHours+c.missingHours+c.unscannedHours!==192||c.qualifiedHours!==null&&c.qualifiedHours>c.completeHours||
    c.lastSealedCut===null&&c.completeHours+c.missingHours!==0||
    c.lastSealedCut!==null&&(c.lastSealedCut%3600000!==0||c.lastSealedCut>target||c.lastIngestionAt===null||c.lastSealedCut>c.lastIngestionAt)||
    c.lastIngestionAt!==null&&c.lastIngestionAt>stamp||
    (b.sourceCount===0)!==(i===null)||b.sourceCount===0&&(b.status!=="unconfigured"||c.unscannedHours!==192||c.lastIngestionAt!==null||c.qualifiedHours!==null)||
    b.sourceCount===1&&(b.status==="unconfigured"||b.status==="disabled"||i!.pool!=="0xd0b53d9277642d899df5c87a3966a349a798f224"||
      i!.identity!==spotSourceIdentity(i!.chainId,i!.pool))||
    shown!==(o!==null)||shown!==(b.reason===null)||shown!==(b.validUntil!==null))throw Error("Invalid spot board projection");
 if(o){
  const votes=Object.values(o.votes),bull=votes.filter(v=>v===1).length,bear=votes.filter(v=>v===-1).length;
  const direction=bull>=2&&bear===0?"bullish":bear>=2&&bull===0?"bearish":"neutral";
  if(o.direction!==direction||(direction==="neutral")!==(b.status==="healthy-empty")||decimal(o.referencePrice)<=0n||
   c.completeHours!==192||c.qualifiedHours!==192||c.lastSealedCut!==o.cut||o.asOf<o.cut||o.asOf>stamp||
   b.validUntil!>o.cut+3600000)throw Error("Invalid spot observation");
  // The read can cross an hourly or licence boundary. Suppress; no stale candidate.
  // Finalize again after the membership callback, not only at this read.
  if(o.cut>target)throw Error("Invalid spot observation cut");
 }
 const e={board:b,sourceValidUntil,qualityValidUntil};
 return {...e,board:finalizeSpotBoard(e,now)};
}
export async function readSpotBoard(env:NodeJS.ProcessEnv,store:{read:()=>Promise<StoredSpotBoard>},now=Date.now):Promise<SpotBoard>{
 return (await readSpotEnvelope(env,store,now)).board;
}
