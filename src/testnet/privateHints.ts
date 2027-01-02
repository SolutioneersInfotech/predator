import {deltaHmac,deltaTestnetSocket,testnetTransport} from "../brokers/deltaRead.js";
import {deltaPrivateFeed,guardedHintTransport,type HintAuthority} from "../brokers/deltaStream.js";
import {privateObservation} from "../brokers/deltaWire.js";
import type {StoredBrokerRecord} from "./store.js";

type Secret={apiKey:string;apiSecret:string};
export type Listen=(credential:Secret,notify:()=>void,gate?:HintAuthority)=>()=>void;

// Private observations are invalidations only. The worker still needs a
// generation-fenced authenticated REST snapshot before publishing any facts.
function listen(credential:Secret,notify:()=>void,gate?:HintAuthority){
    const lease=new AbortController();
    const transport=testnetTransport(Date.now()+3600000,lease.signal);
    const feed=deltaPrivateFeed({connect:gate?guardedHintTransport(transport.socket,gate):transport.socket,url:deltaTestnetSocket,
        clock:()=>String(Math.floor(Date.now()/1000)),now:Date.now,decode:privateObservation,
        auth:timestamp=>({type:"key-auth",payload:{"api-key":credential.apiKey,timestamp:Number(timestamp),
            signature:deltaHmac(credential.apiSecret,timestamp,"/live")}})});
    const stop=feed.stream(notify);
    return ()=>{try{stop();}finally{lease.abort();}};
}
export const listenDelta:Listen=(credential,notify)=>listen(credential,notify);
export const listenDeltaGuarded:Listen=(credential,notify,gate)=>{if(!gate)throw Error("private_hint_unavailable");return listen(credential,notify,gate);};

export function privateHints(listen:Listen|undefined,now:()=>number){
    const slots=new Map<string,{generation:string;expires:number;dirty:boolean;stop:()=>void}>();
    const key=(s:StoredBrokerRecord)=>JSON.stringify([s.tenantId,s.memberId,s.venueUserId]);
    function drop(id:string){const slot=slots.get(id);slots.delete(id);slot?.stop();}
    function prune(scopes:StoredBrokerRecord[]){
        const active=new Map(scopes.map(s=>[key(s),s.generation]));
        for(const [id,slot] of slots)if(active.get(id)!==slot.generation||slot.expires<=now())drop(id);
    }
    return {prune,close:()=>prune([]),release:(s:StoredBrokerRecord)=>drop(key(s)),
        demand(s:StoredBrokerRecord,secret:()=>Secret,gate?:Omit<HintAuthority,"denied">){
            if(!listen||!s.venueUserId)return false;
            const id=key(s);
            let slot=slots.get(id);
            if(gate&&(!gate.current()||slot&&slot.generation!==s.generation)){drop(id);slot=undefined;if(!gate.current())return false;}
            if(!slot&&slots.size<8&&s.state==="connected"){
                const next={generation:s.generation,expires:now()+3500000,dirty:true,stop:()=>{}};
                slots.set(id,next);
                try{next.stop=listen(secret(),()=>{next.dirty=true;},gate?{...gate,denied:()=>{if(slots.get(id)===next)drop(id);}}:undefined);}catch{drop(id);return false;}
                slot=next;
            }
            if(!slot?.dirty||now()-Date.parse(s.lastVerifiedAt??"")<2000)return false;
            slot.dirty=false;
            return true;
        }};
}
