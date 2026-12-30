import {syntheticSpot} from "../marketData/syntheticSpot.js";
import {strategy,policy,openingUSD} from "../paper/config.js";
import {syntheticObservations} from "../backtest/synthetic.js";
import {hash} from "../backtest/manifest.js";
import type {Session} from "../session/authority.js";

export const iso=(time:number)=>new Date(time).toISOString();
export const events=syntheticObservations();
const fixtureId=(group:number,index:number)=>"b11"+group+"0000-0000-4000-8000-00000000000"+index;
export const isMode=(value:unknown):value is Mode=>value==="PAPER"||value==="BACKTEST";
export type Mode="PAPER"|"BACKTEST";
export const capabilityId=(mode:Mode)=>fixtureId(mode==="PAPER"?2:3,1);
const scopedAccounts=new WeakMap<Session,Readonly<Record<Mode,string>>>();
export function bindSessionAccounts(session:Session,accounts:Readonly<Record<Mode,string>>){scopedAccounts.set(session,Object.freeze({...accounts}));}
export function anchor(session:Session,mode:Mode) {
    const bound=scopedAccounts.get(session);if(bound)return bound[mode];
    const suffix=session.userId==="00000000-0000-4000-8000-000000000002"?1:
        session.userId==="00000000-0000-4000-8000-000000000006"?2:null;
    if(!suffix) throw Error("forbidden");
    return fixtureId(mode==="PAPER"?0:1,suffix);
}
export const money=(amount:string)=>({amount,currency:"USD"});
export const measured=(amount:string|null,asOf:string)=>amount===null?
    {state:"unavailable",reason:"Eligible valuation unavailable"}:{state:"known",value:money(amount),asOf};
const parameters=Object.fromEntries(Object.entries(strategy.params).map(([key,value])=>[key,String(value)]));
export const strategyProfile={familyId:"TrendRider",label:"Trend Rider (synthetic)",strategyVersionId:fixtureId(4,1),
    version:"CR-01@1",schemaRevision:"1",parameters:Object.entries(parameters).map(([key,value])=>({key,label:key,
        kind:value.includes(".")?"decimal":"integer",required:true,min:value,max:value})),researchStatus:"specified",evidence:[]};
export const experiment={datasetManifestId:fixtureId(4,2),specId:syntheticSpot.specId,strategyVersionId:strategyProfile.strategyVersionId,
    parameters,timeframe:"1d",fromTime:iso(events[0]!.availableAt),toTime:iso(events.at(-1)!.availableAt),seed:"1",
    simulatorVersion:"b09.quote.1",costModelId:"synthetic-quote.1",benchmarkId:"unavailable",initialCapital:money(openingUSD)};
export const draftTerms={specId:syntheticSpot.specId,strategyVersionId:strategyProfile.strategyVersionId,schemaRevision:"1",
    parameters,timeframe:"1d",targetLots:policy.maxLots,risk:{policyId:policy.id,maxAllocation:money(policy.maxGross),maxLoss:money(policy.maxTradeLoss)},
    capabilityId:capabilityId("PAPER")};
export function matchingDraft(body:Record<string,unknown>) {
    const {name,...terms}=body;
    return typeof name==="string"&&hash(terms)===hash(draftTerms);
}
