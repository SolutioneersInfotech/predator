import {intervals,type Candle,type Notice,type Observation,type Quote,type Resolution} from "../public/provider.js";
import type {Listed} from "../public/catalogue.js";
import type {deltaPublic,PerpetualObservation} from "./public.js";

export type PublicQualification=Readonly<{productKey:string;productRevision:string;indexKey:string;indexRevision:string;
    environment:"india-testnet"|"india-production";resolution:Resolution;validUntil:number;rights:"local-observation-only"}>;

export type DeltaObservation={kind:"bar";value:Candle;warmup:boolean}|{kind:"quote";value:Quote}|PerpetualObservation|Notice;

export function continuousDelta(provider:ReturnType<typeof deltaPublic>,qualification:PublicQualification,
    now=Date.now, warmupBars:96|192=96) {
    // Deliberately separated from execution. The qualification authorizes
    // observation only, including its exact product and index pair.
    if(qualification.environment!==provider.environment||qualification.rights!=="local-observation-only"||
        !Object.hasOwn(intervals,qualification.resolution)||!Number.isSafeInteger(qualification.validUntil)||
        qualification.validUntil<=now())throw Error("Delta data authorization required");
    const stops:(()=>void)[]=[];
    let retry:ReturnType<typeof setTimeout>|undefined;
    let stopped=false, generation=0, next:number|undefined, repaired=false, repairing=false;
    const listeners=new Set<(fact:DeltaObservation)=>void>();
    const emit=(fact:DeltaObservation)=>{
        if(stopped)return;
        if(now()>=qualification.validUntil){
            for(const listener of listeners){try{listener({kind:"stale",at:now(),reason:"qualification_expired"});}catch{/* isolated */}}
            close();return;
        }
        for(const listener of listeners){try{listener(fact);}catch{/* isolated */}}
    };
    function close(){clearTimeout(retry);stopped=true;generation++;stops.splice(0).forEach(stop=>stop());listeners.clear();}
    const step=intervals[qualification.resolution];
    async function recover(product:Listed){
        if(repairing||stopped)return;
        repairing=true;
        const epoch=generation;
        try{
            const end=Math.floor((now()-2000)/step)*step, start=end-warmupBars*step;
            const history=await provider.history(product,qualification.resolution,start,end);
            if(stopped||epoch!==generation)return;
            if(history.missing.length||history.candles.length!==warmupBars){
                emit({kind:"gap",at:now(),reason:"warmup_incomplete"});return;
            }
            const candles=history.candles;
            for(let i=0;i<candles.length;i++)if(candles[i].opensAt!==start+i*step){
                emit({kind:"gap",at:now(),reason:"warmup_sequence_invalid"});return;
            }
            for(const value of candles)emit({kind:"bar",value,warmup:true});
            next=end;
            repaired=true;
        }catch{if(epoch===generation)emit({kind:"stale",at:now(),reason:"warmup_unavailable"});}
        finally{repairing=false;if(!stopped&&!repaired)schedule(product);}
    }
    function schedule(product:Listed){
        clearTimeout(retry);
        retry=setTimeout(()=>{void recover(product);},5000);
        retry.unref();
    }
    function invalidate(notice:Notice){
        generation++;repaired=false;next=undefined;emit(notice);
    }
    let started=false;
    return {subscribe(receive:(fact:DeltaObservation)=>void){
        if(stopped||listeners.size>=32)throw Error("Continuous market subscriber denied");
        listeners.add(receive);return ()=>listeners.delete(receive);
    },async start(){
        if(stopped||started)throw Error("Continuous market lifecycle");
        started=true;
        try{
            await provider.discover();
            if(stopped)throw Error("Continuous market lifecycle");
            const product=provider.resolve(qualification.productKey,qualification.productRevision);
            const index=provider.resolve(qualification.indexKey,qualification.indexRevision);
            stops.push(provider.closedBars(product,qualification.resolution,event=>{
                if(event.kind!=="data"){invalidate(event);schedule(product);return;}
                const value=event.value;
                if(!repaired||next===undefined||value.opensAt>next){
                    if(repaired)invalidate({kind:"gap",at:now(),reason:"noncontiguous_closed_bar"});
                    void recover(product);return;
                }
                if(value.opensAt<next)return;
                next=value.closesAt;emit({kind:"bar",value,warmup:false});
            }));
            const relay=<T>(event:Observation<T>,map:(value:T)=>DeltaObservation)=>
                event.kind==="data"?emit(map(event.value)):emit(event);
            stops.push(provider.quotes(product,event=>relay(event,value=>({kind:"quote",value}))));
            stops.push(provider.perpetualObservations(product,index,event=>relay(event,value=>value)));
            await recover(product);
        }catch(error){close();throw error;}
    },close};
}
