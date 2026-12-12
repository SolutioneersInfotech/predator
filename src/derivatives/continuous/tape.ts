import {baseCut} from "../futuresProfiles.js";
import type {FuturesEvent,Manifest} from "../futuresRunner.js";
import {intervals} from "../../marketData/public/provider.js";

export function syntheticEvent(run:Manifest,cursor:number):FuturesEvent {
    if(!run.cadence||!Number.isSafeInteger(cursor)||cursor<0)throw Error("Invalid forward cursor");
    const {step}=run.cadence, daily=intervals["1d"]/step, perDay=daily*5+1;
    const day=Math.floor(cursor/perDay), slot=cursor%perDay;
    const local=slot===perDay-1?daily-1:Math.floor(slot/5);
    const stage=slot===perDay-1?5:slot%5, n=day*daily+local;
    const closeAt=baseCut+(n+1)*step;
    const dayBoundary=(n+1)%daily===0;
    // At the last bar of a UTC day, settle scheduled funding after the
    // fresh mark and before a new bar can admit an opening.
    const kind=dayBoundary&&stage===1?"funding":dayBoundary&&stage>1?stage-1:stage;
    const i=n%232;
    const oscillation=[0,1,0,-1,0,1,0,-1,1,0][i%10]!;
    const center=i<106?120+Math.floor(i*0.7)+(i%4===0?1:0):100+oscillation;
    const px=String(i===92?center-20:i===89?center+5:i===218?98:center);
    const base={source:"synthetic-raw.1",revision:run.initialRevision,id:"continuous:"+cursor} as const;
    if(kind==="funding")return {...base,kind,at:closeAt,cutoff:closeAt,index:px,rate:"0.0001"};
    const shift=dayBoundary?1:0;
    if(kind===1)return {...base,kind:"bar",at:closeAt+shift,opensAt:closeAt-step,closesAt:closeAt,
        close:px,high:String(Number(px)+1),low:String(Number(px)-1)};
    const at=kind===0?closeAt-1:closeAt+kind-1+shift;
    return {...base,kind:"quote",at,effectiveAt:at,bid:px,ask:px,mark:px,index:px,
        bidLots:kind>=3?3:0,askLots:kind>=3?3:0};
}
