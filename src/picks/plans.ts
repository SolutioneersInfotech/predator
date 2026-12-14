import {catalogue,variants,requireVariant,type Profile,type Variant} from "../derivatives/futuresProfiles.js";
import {futureFeatures,evaluateFutures,type SignalFrame} from "../derivatives/futuresSignals.js";
import {decimal,format,round,SCALE} from "../quantitative/decimal.js";
import {digest} from "../derivatives/futuresRunner.js";
import {interval} from "../strategy/research/features.js";
import type {ClosedInput} from "../quantitative/trendFeatures.js";

const iso=(at:number)=>new Date(at).toISOString();
const uuid=(value:unknown)=>{const h=digest(value);return `${h.slice(0,8)}-${h.slice(8,12)}-5${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;};
export const eventKinds=["PICK_NEW","PICK_UPDATED","CONFIDENCE_CHANGED","ENTRY_ZONE","TARGET_OBSERVED","STOP_OBSERVED","INVALIDATED","EXPIRED","RISK_WARNING","BOT_LIFECYCLE"] as const;
export type EventKind=typeof eventKinds[number];
export type PickObservation={id:string;kind:EventKind;observedAt:string;basis:"finalized-synthetic-close";quality:"HYPOTHETICAL"|"AMBIGUOUS";governingRevision:string;levelId?:string};
export type PickPlan={pickId:string;revision:string;status:"ACTIVE"|"COMPLETED"|"INVALIDATED"|"EXPIRED";instrumentId:string;symbol:string;
    category:Profile["market"];strategyId:Variant;timeframe:"1d";direction:"BUY"|"SELL";entryRange:{low:string;high:string};stop:string;
    targets:Array<{id:string;price:string;rewardPerRisk:string}>;effectiveAt:string;availableAt:string;expiresAt:string;asOf:string;
    origin:"SIMULATED";basis:"finalized-synthetic-close";score:{kind:"HEURISTIC";points:number;policyVersion:"EP1.synthetic.1";corroborators:readonly string[]};
    probability:null;expectedRoePct:null;leverageSuggestion:null;reason:string;manifestHash:string;featureVersion:"TA.std.1";previewAuthority:"NONE";
    historicalOutcomes:PickObservation[];revisions:Array<{revision:string;at:string;event:EventKind;reason:string;score:number;status:PickPlan["status"]}>};

function score(corroborators:readonly boolean[],age:number){
    const a=BigInt(corroborators.filter(Boolean).length)*SCALE/BigInt(corroborators.length);
    const fresh=BigInt(Math.max(0,5-age))*SCALE/5n;
    return Number(round(100n*(50n*a+30n*SCALE+20n*fresh),100n*SCALE));
}
function known(frame:SignalFrame,variant:Variant){
    if(!["eligible","transition"].includes(frame.regime.quality)||frame.regime.volatility==="uncertain"||frame.atr===null)return false;
    if(variant==="TA-001.futures@1")return frame.trendVol!==null;
    if(variant==="TA-002.futures@1")return frame.entry!==null&&frame.previousEntry!==null&&frame.previousClose!==null;
    if(variant==="TA-003.futures@1")return frame.laggedVol!==null&&frame.completed>=60;
    return frame.mean!==null&&frame.sd!==null&&decimal(frame.sd)>0n;
}
function revise(plan:PickPlan,at:number,event:EventKind,reason:string){
    plan.revision=String(BigInt(plan.revision)+1n);
    plan.asOf=iso(at);
    plan.reason=reason;
    plan.revisions.push({revision:plan.revision,at:iso(at),event,reason,score:plan.score.points,status:plan.status});
}
export function observePlan(plan:PickPlan,at:number,price:string){
    if(plan.status!=="ACTIVE")return;
    if(at>=Date.parse(plan.expiresAt)){
        plan.score.points=plan.revisions[0]!.score-20;
        plan.status="EXPIRED";revise(plan,at,"EXPIRED","validity_window_elapsed");return;
    }
    if(at<=Date.parse(plan.effectiveAt))return;
    const age=Math.floor((at-Date.parse(plan.effectiveAt))/interval);
    const initialScore=plan.revisions[0]!.score;
    const nextScore=initialScore-Number(round(BigInt(Math.min(age,5))*20n,5n));
    const notified=plan.revisions.filter(r=>r.event==="CONFIDENCE_CHANGED"||r.event==="PICK_NEW").at(-1)!;
    plan.score.points=nextScore;
    if(Math.abs(nextScore-notified.score)>=10)revise(plan,at,"CONFIDENCE_CHANGED","EP1_freshness_at_closed_cut");
    const px=decimal(price),entered=plan.historicalOutcomes.some(x=>x.kind==="ENTRY_ZONE");
    const observation=(kind:EventKind,levelId?:string)=>{
        const id=uuid([plan.pickId,kind,levelId??"",at]);
        plan.historicalOutcomes.push({id,kind,observedAt:iso(at),basis:"finalized-synthetic-close",quality:"HYPOTHETICAL",governingRevision:String(BigInt(plan.revision)+1n),...(levelId?{levelId}:{})});
        revise(plan,at,kind,"observed_close_only_no_execution");
    };
    if(!entered){
        if(px>=decimal(plan.entryRange.low)&&px<=decimal(plan.entryRange.high))observation("ENTRY_ZONE");
        return;
    }
    const buy=plan.direction==="BUY";
    if(buy?px<=decimal(plan.stop):px>=decimal(plan.stop)){
        plan.status="COMPLETED";observation("STOP_OBSERVED","stop");return;
    }
    for(const target of plan.targets){
        if(plan.historicalOutcomes.some(x=>x.kind==="TARGET_OBSERVED"&&x.levelId===target.id))continue;
        if(buy?px>=decimal(target.price):px<=decimal(target.price))observation("TARGET_OBSERVED",target.id);
    }
    if(plan.targets.every(t=>plan.historicalOutcomes.some(x=>x.levelId===t.id&&x.kind==="TARGET_OBSERVED"))){
        plan.status="COMPLETED";revise(plan,at,"PICK_UPDATED","all_targets_observed");
    }
}

/** Finite, explicitly synthetic close tape. `cut` pins the knowledge horizon. */
export function simulatedPlans(cut=230):PickPlan[]{
    if(!Number.isInteger(cut)||cut<61||cut>230)throw Error("Invalid synthetic cut");
    const plans:PickPlan[]=[];
    const compatibleFeatures=new Map<string,SignalFrame>();
    for(const spec of catalogue.filter(s=>s.revision.endsWith(".1"))){
        for(const variant of variants){
            try{requireVariant(variant,spec);}catch{continue;}
            const bars:ClosedInput[]=[];
            let armed=true;
            let active:PickPlan|undefined;
            let observedDirection=0;
            for(let n=0;n<cut;n++){
                const closesAt=(1000+n+1)*interval;
                const center=n<110?100+Math.floor(n*0.7):100+[0,1,0,-1,0,1,0,-1,1,0][n%10]!;
                const price=n===90?center+8:n===150||n===229?center+8:n===218?98:center;
                bars.push({opensAt:closesAt-interval,closesAt,availableAt:closesAt,high:String(price+1),low:String(price-1),close:String(price)});
                if(n<60)continue;
                if(active?.status==="ACTIVE")observePlan(active,closesAt,String(price));
                // This finite demonstration publishes only at pinned research checkpoints.
                // Every intervening close still observes the frozen plan and its expiry.
                if(![60,90,109,150,190,217,218,219,229].includes(n))continue;
                const featureKey=[variant,spec.annual,spec.priceDomain,spec.tick,n].join("/");
                let features=compatibleFeatures.get(featureKey);
                if(!features){features=futureFeatures(variant,spec,bars,closesAt);compatibleFeatures.set(featureKey,features);}
                // Only scalar indicator values are reused. Every published manifest pins its own instrument and full input bars.
                if(active?.status==="ACTIVE"){
                    if(active.status==="ACTIVE"){
                        const held=evaluateFutures(variant,spec,features,{held:observedDirection,age:n-(Date.parse(active.effectiveAt)/interval-1001),rearm:0},"3200").target;
                        if(held.kind==="target"&&held.lots===0){active.status="INVALIDATED";revise(active,closesAt,"INVALIDATED",held.reason);}
                    }
                }
                if(!known(features,variant))continue;
                const decision=evaluateFutures(variant,spec,features,{held:0,age:0,rearm:0},"3200").target;
                const entry=decision.kind==="target"&&decision.lots!==0&&decision.atr!==null;
                if(!entry){armed=true;continue;}
                if(!armed||active?.status==="ACTIVE")continue;
                armed=false;
                if(decision.kind!=="target"||!decision.atr)continue;
                const side=decision.lots>0?1n:-1n;
                observedDirection=Number(side);
                const tick=decimal(spec.tick),reference=decimal(features.close);
                // All protective and target levels lie beyond the full entry zone.
                const distance=(decimal(decision.atr)*2n+tick-1n)/tick*tick+2n*tick;
                const corroborators=[features.regime.quality==="eligible",features.regime.volatility!=="high"];
                active={pickId:uuid([spec.revision,variant,closesAt,side.toString(),"pick-plan.1"]),revision:"1",status:"ACTIVE",instrumentId:spec.revision,
                    symbol:spec.product,category:spec.market,strategyId:variant,timeframe:"1d",
                    direction:side===1n?"BUY":"SELL",entryRange:{low:format(reference-tick),high:format(reference+tick)},
                    stop:format(reference-side*distance),targets:[1n,2n,3n].map(r=>({id:"tp"+r,price:format(reference+side*distance*r),rewardPerRisk:r.toString()})),
                    effectiveAt:iso(closesAt),availableAt:iso(closesAt),expiresAt:iso(closesAt+5*interval),asOf:iso(closesAt),origin:"SIMULATED",basis:"finalized-synthetic-close",
                    score:{kind:"HEURISTIC",points:score(corroborators,0),policyVersion:"EP1.synthetic.1",corroborators:["regime_quality_eligible","volatility_not_high"]},
                    probability:null,expectedRoePct:null,leverageSuggestion:null,reason:decision.reason,manifestHash:digest([spec,variant,bars]),featureVersion:"TA.std.1",
                    previewAuthority:"NONE",historicalOutcomes:[],revisions:[]};
                active.revisions.push({revision:"1",at:iso(closesAt),event:"PICK_NEW",reason:decision.reason,score:active.score.points,status:"ACTIVE"});
                plans.push(active);
            }
        }
    }
    return plans.sort((a,b)=>b.score.points-a.score.points||b.effectiveAt.localeCompare(a.effectiveAt)||a.pickId.localeCompare(b.pickId));
}
