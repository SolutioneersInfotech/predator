import {createTrendFeatures,type FeatureParameters} from "../../quantitative/trendFeatures.js";
import {createHash} from "node:crypto";
import {intervals,type Candle,type MarketDataProvider,type Observation,type Quote,type Resolution} from "./provider.js";
import type {Listed} from "./catalogue.js";

type ReadUse="local_smoke"|"display";
type Use=ReadUse|"retain"|"features";
export type ReadScope=Readonly<{tenant:string;partition:string}>;
export type Permission=Readonly<{
    use:Use;tenant:string;partition:string;instrumentKey:string;revision:string;validUntil:number;
    rightsEvidence:string;qualificationEvidence:string|null;
}>;
type Authorize=(scope:ReadScope,product:Listed,use:Use)=>Permission|null;
type Retain=(scope:ReadScope,candle:Candle,authority:Permission)=>Promise<void>;
const owners=new WeakMap<MarketDataProvider,ReadScope>();

/** Scope and decisions come from trusted authority. A provider instance owns
 * one tenant/entitlement partition, including its caches and public socket. */
export function entitledMarketData(provider:MarketDataProvider,scope:ReadScope,now:()=>number,
    authorize:Authorize=()=>null,retain?:Retain) {
    const actor=Object.freeze({...scope}),owner=owners.get(provider);
    if(!actor.tenant||!actor.partition||owner&&(actor.tenant!==owner.tenant||actor.partition!==owner.partition))
        throw Error("Market data scope partition mismatch");
    owners.set(provider,actor);
    function check(product:Listed,use:Use) {
        const canonical=provider.resolve(product.instrumentKey,product.revision);
        if(canonical!==product) throw Error("Unbound market data observation");
        const permit=authorize(actor,canonical,use);
        if(!permit||permit.use!==use||permit.tenant!==actor.tenant||permit.partition!==actor.partition||
            product.provider!==provider.provider||product.environment!==provider.environment||
            permit.instrumentKey!==product.instrumentKey||permit.revision!==product.revision||
            !Number.isSafeInteger(permit.validUntil)||permit.validUntil<=now()||!permit.rightsEvidence||
            (use!=="local_smoke"&&!permit.qualificationEvidence))
            throw Error("Market data rights or qualification unavailable");
        return permit;
    }
    function readUse(use:unknown):asserts use is ReadUse {
        if(use!=="display"&&use!=="local_smoke") throw Error("Market data output purpose denied");
    }
    function gated<T>(product:Listed,use:ReadUse,sink:(event:Observation<T>)=>void) {
        readUse(use);check(product,use);
        let denied=false;
        return (event:Observation<T>)=>{
            try{check(product,use);}
            catch{if(!denied)sink({kind:"stale",reason:"data_access_withdrawn",at:now()});denied=true;return;}
            denied=false;sink(event);
        };
    }
    async function load(product:Listed,resolution:Resolution,from:number,to:number,use:Use) {
        check(product,use);
        const data=await provider.history(product,resolution,from,to);
        const permit=check(product,use);
        for(const fact of data.candles) {
            if(fact.product!==product||fact.resolution!==resolution||fact.basis!=="traded"||
                fact.finality!=="closed_at_retrieval"||fact.availableAt<fact.receivedAt||fact.receivedAt<fact.closesAt)
                throw Error("Invalid qualified data observation");
        }
        return {data,permit};
    }
    return {
        async discover(use:ReadUse) {
            readUse(use);
            return Object.freeze((await provider.discover()).filter(product=>{
                try{check(product,use);return true;}catch{return false;}
            }));
        },
        async history(product:Listed,resolution:Resolution,from:number,to:number,use:ReadUse) {
            readUse(use);
            return (await load(product,resolution,from,to,use)).data;
        },
        quotes(product:Listed,use:ReadUse,sink:(event:Observation<Quote>)=>void) {
            return provider.quotes(product,gated(product,use,sink));
        },
        closedBars(product:Listed,resolution:Resolution,use:ReadUse,sink:(event:Observation<Candle>)=>void) {
            return provider.closedBars(product,resolution,gated(product,use,sink));
        },
        async retainHistory(product:Listed,resolution:Resolution,from:number,to:number){
            if(!retain) throw Error("Real data storage unavailable");
            const {data}=await load(product,resolution,from,to,"retain");
            for (const fact of data.candles) {
                // A durable sink must recheck this grant inside its write boundary.
                await retain(actor,fact,check(product,"retain"));
            }
            return data.candles.length;
        },
        async featureReplay(product:Listed,resolution:Resolution,from:number,to:number,decisionAsOf?:number,params?:FeatureParameters) {
            if(product.kind!=="spot"||product.market!=="crypto"||product.priceDomain!=="positive"||
               product.calendar!=="utc-24x7"||resolution!=="1d") throw Error("Unqualified B05 feature input");
            const step=intervals[resolution];
            if(![from,to].every(Number.isSafeInteger)||from<0||from%step||to%step||to<=from||(to-from)/step>500)
                throw Error("Invalid qualified feature range");
            const {data,permit}=await load(product,resolution,from,to,"features");
            const asOf=decisionAsOf??now();
            if(!Number.isSafeInteger(asOf)||asOf>now()||asOf<to||data.candles.some(row=>row.availableAt>asOf))
                throw Error("Invalid qualified feature cut");
            const key=createHash("sha256").update(JSON.stringify([actor.tenant,actor.partition,
                product.instrumentKey,product.revision,resolution,permit.qualificationEvidence])).digest("hex");
            const engine=createTrendFeatures(key,step,params);
            const slots=new Map(data.candles.map(row=>[row.opensAt,row]));
            const outputs=[];
            for(let open=from;open<to;open+=step){
                const row=slots.get(open);
                outputs.push(row?engine.advance(row,asOf):engine.gap(open+step));
            }
            return {key,outputs};
        }
    };
}
