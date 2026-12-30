import {baseCut,resolveProfile} from "../futuresProfiles.js";
import type {FuturesEvent,Manifest} from "../futuresRunner.js";
import {intervals} from "../../marketData/public/provider.js";

export function syntheticEvent(run:Manifest,cursor:number):FuturesEvent {
    if(!run.cadence||!Number.isSafeInteger(cursor)||cursor<0)throw Error("Invalid forward cursor");
    const initial=resolveProfile(run.initialRevision);
    const dated=initial.kind==="future";
    const {step}=run.cadence, daily=intervals["1d"]/step, perDay=daily*5+(dated?2:1);
    const day=Math.floor(cursor/perDay), slot=cursor%perDay;
    const local=slot>=daily*5?daily-1:Math.floor(slot/5);
    const stage=slot>=daily*5?5+(slot-daily*5):slot%5, n=day*daily+local;
    const closeAt=baseCut+(n+1)*step;
    const dayBoundary=(n+1)%daily===0;
    // At the last bar of a UTC day, settle scheduled funding after the
    // fresh mark and before a new bar can admit an opening.
    const kind=!dated&&dayBoundary&&stage===1?"funding":!dated&&dayBoundary&&stage>1?stage-1:stage;
    const i=n%232;
    const oscillation=[0,1,0,-1,0,1,0,-1,1,0][i%10]!;
    const center=i<106?120+Math.floor(i*0.7)+(i%4===0?1:0):100+oscillation;
    const px=String(i===92?center-20:i===89?center+5:i===218?98:center);
    const revision=dated&&initial.successor&&(closeAt>initial.expiry||closeAt===initial.expiry&&stage>2)?initial.successor:initial.revision;
    const current=resolveProfile(revision);
    const base={source:"synthetic-raw.1",revision,id:"continuous:"+cursor} as const;
    if(dated&&current.kind==="future"&&closeAt===current.expiry&&stage===1)
        return {...base,kind:"expiry",at:closeAt,settle:px};
    if(dated&&current.kind==="future"&&closeAt===current.expiry&&stage===2&&current.successor)
        return {...base,kind:"roll",at:closeAt+1,successor:current.successor};
    if(dated&&current.kind==="future"&&!current.successor&&
        (closeAt>current.expiry||closeAt===current.expiry&&stage>1))
        return {...base,kind:"halt",at:stage===0?closeAt-1:closeAt+stage};
    if(kind==="funding")return {...base,kind,at:closeAt,cutoff:closeAt,index:px,rate:"0.0001"};
    const shift=!dated&&dayBoundary?1:0;
    if(kind===1)return {...base,kind:"bar",at:closeAt+shift,opensAt:closeAt-step,closesAt:closeAt,
        close:px,high:String(Number(px)+1),low:String(Number(px)-1)};
    const at=kind===0?closeAt-1:closeAt+kind-1+shift+(dated&&kind>=5?1:0);
    return {...base,kind:"quote",at,effectiveAt:at,bid:px,ask:px,mark:px,...(!dated?{index:px}:{}),
        bidLots:kind>=3?3:0,askLots:kind>=3?3:0};
}
