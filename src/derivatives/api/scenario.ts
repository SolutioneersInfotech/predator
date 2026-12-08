import { baseCut, resolveProfile, requireVariant, type Variant } from "../futuresProfiles.js";
import { interval } from "../../strategy/research/features.js";
import { policy } from "../futuresSignals.js";
import { manifest, type FuturesEvent } from "../futuresRunner.js";
import type { FuturesMode } from "../store.js";

export type Selection = { contractId: string; strategy: Variant; scenario: "up" | "down" };
export const labels: Record<string,string> = { crypto:"Crypto perpetual",gold:"Gold futures",silver:"Silver futures",
    wti:"WTI futures",brent:"Brent futures",sp500:"S&P 500 futures",sensex:"SENSEX futures",stock:"Individual stock futures" };
export const scenarios = [
    {id:"up",label:"Rising signal fixture"},
    {id:"down",label:"Falling signal fixture"},
] as const;
export const advanceLimit = 16;
export const openingUSD = "3200";
export const clock = (session:number,ms=0) => baseCut+session*interval+ms;
export const supported = (variant:Variant, contract:ReturnType<typeof resolveProfile>) => {
    try {requireVariant(variant,contract); return true;} catch {return false;}
};

export function scenario(mode:FuturesMode, choice:Selection) {
    const spec=resolveProfile(choice.contractId);
    requireVariant(choice.strategy,spec);
    if(spec.revision.endsWith(".2")||!scenarios.some(s=>s.id===choice.scenario)) throw Error("unsupported_query");
    const dir=choice.scenario==="up"?1:-1, strategy=choice.strategy;
    const center=spec.priceDomain==="signed"?-30:100;
    const drafted:FuturesEvent[]=[];
    const raw={source:"synthetic-raw.1",revision:spec.revision} as const;
    const end=90, price=(i:number)=>{
        if(strategy==="TA-001.futures@1"||strategy==="TA-003.futures@1")
            return 120+dir*(Math.floor(i*0.7)+(i%4===0?1:0));
        if(i===end-1) return center+dir*(strategy==="TA-004.futures@1"?-2:8);
        return center+(strategy==="TA-004.futures@1"?-dir:dir)*[0,1,0,-1,0,1,0,-1,1,0][i%10]!;
    };
    const quote=(id:string, at:number, p:number, lots:number)=>drafted.push({...raw,kind:"quote",id,at,effectiveAt:at,
        mark:String(p),bid:String(p),ask:String(p),bidLots:lots,askLots:lots,
        ...(spec.kind==="perpetual"?{index:String(p)}:{})});
    for(let i=0;i<end;i++){
        const c=price(i), band=strategy==="TA-004.futures@1"?3:1, session=i+1;
        if(session===end) quote("signal-mark",clock(end,-1),c,0);
        drafted.push({...raw,kind:"bar",id:"bar-"+session,at:clock(session),opensAt:clock(i),closesAt:clock(session),
            low:String(c-band),high:String(c+band),close:String(c)});
    }
    const entry=price(end-1), side=strategy==="TA-003.futures@1"?1:dir;
    quote("activate",clock(end,1),entry,0);
    quote("partial",clock(end,2),entry,1);
    quote("complete-entry",clock(end,3),entry,6);
    if(spec.kind==="perpetual") drafted.push({...raw,kind:"funding",id:"funding",at:clock(100,2),
        cutoff:clock(100),index:String(entry),rate:"0.01"});
    const exit=entry-side*16, t=spec.kind==="perpetual"?100:end;
    quote("protect",clock(t,4),exit,0);
    quote("partial-exit",clock(t,5),exit,1);
    quote("complete-exit",clock(t,6),exit,6);
    return {terms:spec,manifest:manifest(mode,choice.strategy,spec.revision,mode==="BACKTEST"?drafted:undefined),
        events:drafted,openingUSD,fundingStart:spec.kind==="perpetual"?clock(100):null,parameters:policy};
}
