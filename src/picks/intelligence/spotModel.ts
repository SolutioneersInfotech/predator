// Independent research model for finalized traded on-chain spot data only.
import {createHash} from "node:crypto";
import {decimal,format} from "../../quantitative/decimal.js";
import {createTrendFeatures,dailyCrypto} from "../../quantitative/trendFeatures.js";
import {HOUR,spotSourceIdentity,type SpotBar} from "../../marketData/onchain/uniswapV3.js";

export const spotModel="tradeastra-spot-consensus.1";
export const spotWindow=192;
const hash=/^[0-9a-f]{64}$/;
function must(ok:unknown):asserts ok {if(!ok)throw Error("Unqualified spot research window");}
const integer=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0;
export type SpotResearchPolicy=Readonly<{
 identity:string;termsEvidenceHash:string;poolEvidenceHash:string;qualityEvidenceHash:string;reviewedAt:number;validUntil:number;
 minTradesPerHour:number;minQuoteVolume:string;maxHourlyRangeRatio:string;maxNonpriceBps?:number;
}>;
export type SpotConsensus=Readonly<{
 model:typeof spotModel;identity:string;termsEvidenceHash:string;poolEvidenceHash:string;qualityEvidenceHash:string;cut:number;asOf:number;
 market:"on-chain-spot";base:"WETH";quote:"USDC";direction:"bullish"|"bearish"|"neutral";
 votes:Readonly<{trend:number;momentum:number;channel:number}>;referencePrice:string;
 confidencePct:null;confidenceReason:"prospective_calibration_required";
 takeProfit:null;stopLoss:null;levelsReason:"reviewed_spot_cost_and_liquidity_model_required";
 leverageSuggestion:null;executionAuthority:"NONE";hypothetical:true;receipt:string;
}>;

export function evaluateSpotConsensus(bars:readonly SpotBar[],policy:SpotResearchPolicy,now:number):SpotConsensus {
 must(policy&&hash.test(policy.identity)&&hash.test(policy.termsEvidenceHash)&&hash.test(policy.poolEvidenceHash)&&hash.test(policy.qualityEvidenceHash)&&
  integer(now)&&integer(policy.reviewedAt)&&integer(policy.validUntil)&&policy.reviewedAt<=now&&
  now-policy.reviewedAt<86400000&&policy.validUntil>now&&integer(policy.minTradesPerHour)&&policy.minTradesPerHour>0&&
  decimal(policy.minQuoteVolume)>0n&&decimal(policy.maxHourlyRangeRatio)>0n&&
  (!Object.hasOwn(policy,"maxNonpriceBps")||integer(policy.maxNonpriceBps)&&policy.maxNonpriceBps<=10000));
 must(bars.length===spotWindow);
 const cut=bars.at(-1)!.closesAt;
 // Finalization can lag; stale windows never yield a current observation.
 must(integer(cut)&&cut%HOUR===0&&cut<=now&&now<cut+HOUR);
 const features=createTrendFeatures(policy.identity,HOUR,{...dailyCrypto,annualObservations:"8760"});
 let latest:ReturnType<typeof features.advance>|undefined;
 const first=bars[0]!;
 must(spotSourceIdentity(first.chainId,first.pool)===policy.identity);
 for(const [i,b] of bars.entries()){
  must(b.identity===policy.identity&&spotSourceIdentity(b.chainId,b.pool)===policy.identity&&b.termsEvidenceHash===policy.termsEvidenceHash&&b.poolEvidenceHash===policy.poolEvidenceHash&&b.chainId===first.chainId&&b.pool===first.pool&&
   b.base==="WETH"&&b.quote==="USDC"&&b.basis==="finalized_pool_swap_average"&&b.executionAuthority==="NONE"&&
   hash.test(b.receipt)&&b.opensAt===cut-(spotWindow-i)*HOUR&&b.closesAt===b.opensAt+HOUR&&integer(b.availableAt)&&b.availableAt>=b.closesAt&&b.availableAt<=now&&
   integer(b.trades)&&b.trades>=policy.minTradesPerHour&&decimal(b.quoteVolume)>=decimal(policy.minQuoteVolume)&&decimal(b.volume)>0n);
  const low=decimal(b.low),high=decimal(b.high),open=decimal(b.open),close=decimal(b.close);
  must(low>0n&&low<=open&&low<=close&&high>=open&&high>=close&&
   (high-low)*10n**18n<=low*decimal(policy.maxHourlyRangeRatio));
  latest=features.advance(b,now);
 }
 must(latest);
 const {emaFast,emaSlow,momentumLog}=latest.features;
 must(emaFast.kind==="known"&&emaSlow.kind==="known"&&momentumLog.kind==="known"&&latest.regime.breakout!==null);
 const sign=(a:bigint)=>a>0n?1:a<0n?-1:0;
 const votes={trend:sign(decimal(emaFast.value)-decimal(emaSlow.value)),momentum:sign(decimal(momentumLog.value)),channel:latest.regime.breakout};
 // Directional observations, not a short-selling suggestion. Abstain on disagreement.
 const values=Object.values(votes),bull=values.filter(v=>v>0).length,bear=values.filter(v=>v<0).length;
 const direction=bull>=2&&bear===0?"bullish":bear>=2&&bull===0?"bearish":"neutral";
 return {model:spotModel,identity:policy.identity,termsEvidenceHash:policy.termsEvidenceHash,poolEvidenceHash:policy.poolEvidenceHash,qualityEvidenceHash:policy.qualityEvidenceHash,
  cut,asOf:now,market:"on-chain-spot",base:"WETH",quote:"USDC",direction,votes,referencePrice:format(decimal(bars.at(-1)!.close)),
  confidencePct:null,confidenceReason:"prospective_calibration_required",takeProfit:null,stopLoss:null,levelsReason:"reviewed_spot_cost_and_liquidity_model_required",
  leverageSuggestion:null,executionAuthority:"NONE",hypothetical:true,
  receipt:createHash("sha256").update(JSON.stringify([spotModel,
   [policy.identity,policy.termsEvidenceHash,policy.poolEvidenceHash,policy.qualityEvidenceHash,policy.reviewedAt,policy.validUntil,
    policy.minTradesPerHour,format(decimal(policy.minQuoteVolume)),format(decimal(policy.maxHourlyRangeRatio)),...(Object.hasOwn(policy,"maxNonpriceBps")?["spot-hour-event-audit.1",policy.maxNonpriceBps]:[])],cut,now,
   bars.map(b=>[b.identity,b.chainId,b.pool,b.termsEvidenceHash,b.poolEvidenceHash,b.opensAt,b.closesAt,b.availableAt,
    format(decimal(b.open)),format(decimal(b.high)),format(decimal(b.low)),format(decimal(b.close)),
    format(decimal(b.volume)),format(decimal(b.quoteVolume)),b.trades,b.base,b.quote,b.basis,b.executionAuthority,b.receipt]),votes])).digest("hex")};
}
