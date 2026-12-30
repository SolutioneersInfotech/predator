import {digest} from "../risk/guardian.js";
import {compileStrategy} from "../strategy/registry.js";
import {decimal,SCALE} from "../quantitative/decimal.js";
import {day,syntheticSpot} from "../marketData/syntheticSpot.js";

export type Quote = Readonly<{kind:"quote";id:string;replenishment:string;effectiveAt:number;availableAt:number;
    bid:string;ask:string;bidLots:string;askLots:string}>;
export type Bar = Readonly<{kind:"bar";id:string;effectiveAt:number;availableAt:number;
    opensAt:number;closesAt:number;open:string;high:string;low:string;close:string}>;
export type Event = Quote|Bar;
export type Profile = Readonly<{version:"b09.quote.1";latencyMs:number;slippageTicks:number;impactTicks:number;
    participation:string;feeRate:string;fixedFeeUSD:string;quoteTtlMs:number;priceBufferTicks:number}>;
export type Manifest = Readonly<{version:"b09.1";origin:"synthetic";clock:"historical-replay";mode:"BACKTEST";
    datasetHash:string;codeHash:string;strategy:"CR-01@1";params:unknown;openingUSD:string;
    profile:Profile;spec:typeof syntheticSpot;tiePolicy:"quote-before-bar-id.1";seed:string}>;

export const hash=digest;
export function canonical(value:unknown):string {
    return JSON.stringify(value,(_,v)=>v&&typeof v==="object"&&!Array.isArray(v)?
        Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
}
const id=(s:unknown):s is string=>typeof s==="string"&&/^[a-zA-Z0-9_.:-]{1,100}$/.test(s);
const time=(n:unknown):n is number=>Number.isSafeInteger(n)&&Number(n)>0;
const lots=(s:unknown)=>typeof s==="string"&&/^(0|[1-9][0-9]{0,5})$/.test(s);
function keys(value:object,names:string) {
    if (Object.keys(value).sort().join()!==names.split(" ").sort().join()) throw Error("Unexpected backtest fields");
}
export function dataset(input:readonly Event[]) {
    if (!Array.isArray(input)||input.length<1||input.length>2000) throw Error("Bounded synthetic dataset required");
    const unique=new Map<string,Event>();
    const liquidity=new Map<string,string>();
    for (const event of input) {
        if (!event||!id(event.id)||!time(event.effectiveAt)||!time(event.availableAt)||event.availableAt<event.effectiveAt)
            throw Error("Invalid replay timestamps");
        if (event.kind==="quote") {
            keys(event,"kind id replenishment effectiveAt availableAt bid ask bidLots askLots");
            if (!id(event.replenishment)||!lots(event.bidLots)||!lots(event.askLots)||
                decimal(event.bid)<=0n||decimal(event.ask)<decimal(event.bid)||
                decimal(event.bid)%decimal(syntheticSpot.tick)||decimal(event.ask)%decimal(syntheticSpot.tick))
                throw Error("Invalid quote units");
            const shape=hash([event.bid,event.ask,event.bidLots,event.askLots,event.effectiveAt]);
            if (liquidity.has(event.replenishment)&&liquidity.get(event.replenishment)!==shape)
                throw Error("Conflicting liquidity identity");
            liquidity.set(event.replenishment,shape);
        } else if (event.kind==="bar") {
            keys(event,"kind id effectiveAt availableAt opensAt closesAt open high low close");
            if (!time(event.closesAt)||!Number.isSafeInteger(event.opensAt)||event.opensAt%day||
                event.closesAt-event.opensAt!==day||event.effectiveAt!==event.closesAt||
                [event.open,event.high,event.low,event.close].some(p=>decimal(p)<=0n||decimal(p)%decimal(syntheticSpot.tick))||
                decimal(event.low)>decimal(event.open)||decimal(event.open)>decimal(event.high)||
                decimal(event.low)>decimal(event.close)||decimal(event.close)>decimal(event.high))
                throw Error("Invalid closed bar");
        } else throw Error("Unsupported replay event");
        if (unique.has(event.id)&&canonical(unique.get(event.id))!==canonical(event)) throw Error("Conflicting source identity");
        unique.set(event.id,structuredClone(event));
    }
    const events=[...unique.values()].sort((a,b)=>a.availableAt-b.availableAt||
        (a.kind===b.kind?0:a.kind==="quote"?-1:1)||(a.id<b.id?-1:1));
    let previous:number|null=null;
    for (const event of events) if (event.kind==="bar") {
        if (previous!==null&&event.opensAt!==previous) throw Error("Noncontiguous or revised bars unsupported");
        previous=event.closesAt;
    }
    return Object.freeze(events.map(e=>Object.freeze(e)));
}
export function validate(manifest:Manifest,events:readonly Event[],codeHash:string) {
    keys(manifest,"version origin clock mode datasetHash codeHash strategy params openingUSD profile spec tiePolicy seed");
    if (manifest.version!=="b09.1"||manifest.origin!=="synthetic"||manifest.clock!=="historical-replay"||
        manifest.mode!=="BACKTEST"||manifest.strategy!=="CR-01@1"||manifest.tiePolicy!=="quote-before-bar-id.1"||
        !id(manifest.seed)||manifest.datasetHash!==hash(events)||manifest.codeHash!==codeHash||
        hash(manifest.spec)!==hash(syntheticSpot)||decimal(manifest.openingUSD)<decimal("100")||
        decimal(manifest.openingUSD)>decimal("1000000")||decimal(manifest.openingUSD)%decimal("0.01"))
        throw Error("Unsupported or unpinned experiment");
    const p=manifest.profile;
    keys(p,"version latencyMs slippageTicks impactTicks participation feeRate fixedFeeUSD quoteTtlMs priceBufferTicks");
    if (p.version!=="b09.quote.1"||![p.latencyMs,p.slippageTicks,p.impactTicks,p.quoteTtlMs,p.priceBufferTicks].every(Number.isSafeInteger)||
        p.latencyMs<0||p.latencyMs>10000||p.slippageTicks<0||p.slippageTicks>100||p.impactTicks<0||p.impactTicks>100||
        p.priceBufferTicks<0||p.priceBufferTicks>1000||p.quoteTtlMs<1000||p.quoteTtlMs>60000||
        decimal(p.participation)<=0n||decimal(p.participation)>SCALE||decimal(p.feeRate)<0n||decimal(p.feeRate)>decimal("0.01")||
        decimal(p.fixedFeeUSD)<0n||decimal(p.fixedFeeUSD)>decimal("1")||decimal(p.fixedFeeUSD)%decimal("0.01"))
        throw Error("Unsupported simulator profile");
    return compileStrategy(manifest.strategy,manifest.params);
}
