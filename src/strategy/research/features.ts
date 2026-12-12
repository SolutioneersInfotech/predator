import {createHash} from "node:crypto";
import {abs,decimal,format,round,SCALE,sqrt} from "../../quantitative/decimal.js";
import {createTrendFeatures,dailyCrypto,midrank,type ClosedInput} from "../../quantitative/trendFeatures.js";
import type {Family,Params} from "./profiles.js";

export const interval=86_400_000;
export const featureVersion="TA.std.1.research.1";
export const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value,(_key,item)=>
    item&&typeof item==="object"&&!Array.isArray(item)?
        Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])):item)).digest("hex");
export type Regime=Readonly<{direction:"trend"|"range"|"uncertain";volatility:"low"|"normal"|"high"|"uncertain";
    quality:"eligible"|"transition"|"warming"|"missing";breakout:-1|0|1|null;streak:number}>;
type Channel=Readonly<{high:string;low:string}>;
export type Frame=Readonly<{close:string;previousClose:string|null;entry:Channel|null;previousEntry:Channel|null;
    exit:Channel|null;mean:string|null;sd:string|null;atr:string|null;laggedVol:string|null;regime:Regime;completed:number;
    ancestry:Readonly<{start:number;prior:string|null;current:string}>;
    regimeInputs:Readonly<{adx:string|null;efficiency:string|null;percentile:string|null;rankBasis:"atr"|"realized_vol"}>}>;
type Bar=Readonly<ClosedInput>;
type Price={high:bigint;low:bigint;close:bigint};
const channel=(prices:readonly Price[],length:number):Channel|null=>{
    const window=prices.slice(-length);
    if(window.length!==length)return null;
    return {high:format(window.reduce((max,p)=>p.high>max?p.high:max,window[0]!.high)),
        low:format(window.reduce((min,p)=>p.low<min?p.low:min,window[0]!.low))};
};
type Smoother={count:number;total:bigint;value:bigint|null};
const initial=():Smoother=>({count:0,total:0n,value:null});
function wilder(state:Smoother,input:bigint,span:number){
    const n=BigInt(span);
    if(state.value!==null) state.value=round((n-1n)*state.value+input,n);
    else {state.total+=input;if(++state.count===span)state.value=round(state.total,n);}
    return state.value;
}
const signedSeed=()=>({atr:initial(),signalATR:initial(),plus:initial(),minus:initial(),adx:initial(),priorATR:[] as bigint[],
    direction:"uncertain" as Regime["direction"],volatility:"uncertain" as Regime["volatility"],vote:"uncertain" as Regime["direction"],streak:0});
type Signed=ReturnType<typeof signedSeed>;

// Signed-linear regime works entirely in raw differences. ATR rank is
// explicitly independent of the selected protection ATR period.
function signedRegime(state:Signed,prior:readonly Price[],price:Price,atrPeriod:number) {
    const prev=prior.at(-1),recent=prior.slice(-10);
    let tr=price.high-price.low,plus=0n,minus=0n;
    if(prev) {
        for(const dist of [abs(price.high-prev.close),abs(price.low-prev.close)])if(dist>tr)tr=dist;
        const up=price.high-prev.high,down=prev.low-price.low;
        if(up>0n&&up>down)plus=up;
        if(down>0n&&down>up)minus=down;
    }
    const signalATR=wilder(state.signalATR,tr,atrPeriod),atr=wilder(state.atr,tr,14);
    const up=wilder(state.plus,plus,14),down=wilder(state.minus,minus,14);
    const adx=up===null||down===null?null:wilder(state.adx,up+down===0n?0n:round(100n*SCALE*abs(up-down),up+down),14);
    const rank=atr!==null&&state.priorATR.length===60?midrank(state.priorATR,atr):null;
    if(atr!==null){state.priorATR.push(atr);if(state.priorATR.length>60)state.priorATR.shift();}
    const bounds=channel(prior,20);
    const breakout=bounds===null?null:price.close>decimal(bounds.high)?1:price.close<decimal(bounds.low)?-1:0;
    const er=recent.length===10?efficiency(recent,price):null;
    const inputs={adx:adx===null?null:format(adx),efficiency:er===null?null:format(er),
        percentile:rank===null?null:format(rank),rankBasis:"atr" as const};
    if(adx===null||rank===null||er===null||!bounds)
        return {atr:signalATR,inputs,regime:{direction:"uncertain",volatility:"uncertain",quality:"warming",breakout,streak:0} as Regime};
    const above=(a:string,e:string)=>adx>=decimal(a)&&er>=decimal(e);
    const below=(a:string,e:string)=>adx<=decimal(a)&&er<=decimal(e);
    const vote=above("25","0.4")?"trend":below("20","0.3")?"range":"uncertain";
    state.streak=vote==="uncertain"?0:vote===state.vote?Math.min(state.streak+1,2):1;
    state.vote=vote;
    const keep=state.direction==="trend"?above("22","0.35"):state.direction==="range"&&below("23","0.35");
    state.direction=state.streak===2?vote:keep?state.direction:"uncertain";
    if(rank>=decimal("0.8"))state.volatility="high";
    else if(rank<=decimal("0.2"))state.volatility="low";
    else if(!(state.volatility==="high"&&rank>decimal("0.7"))&&!(state.volatility==="low"&&rank<decimal("0.3")))state.volatility="normal";
    return {atr:signalATR,inputs,regime:{direction:state.direction,volatility:state.volatility,breakout,streak:state.streak,
        quality:state.direction==="uncertain"?"transition":"eligible"} as Regime};
}

function efficiency(recent:readonly Price[],price:Price) {
    const path=[...recent.slice(1),price].reduce((sum,p,i)=>sum+abs(p.close-recent[i]!.close),0n);
    return path===0n?0n:round(abs(price.close-recent[0]!.close)*SCALE,path);
}
export function researchFeatures(identity:string,family:Family,params:Params,annual:number,domain:"positive"|"signed",tick:string,step=interval){
    const key=digest(step===interval?[featureVersion,identity,family,params,annual,domain,tick]:
        [featureVersion,identity,family,params,annual,domain,tick,step]);
    const quantum=decimal(tick);
    if(quantum<=0n||domain==="signed"&&family!=="TA-002")throw Error("Invalid research feature domain");
    const positive=()=>createTrendFeatures(key,step,{...dailyCrypto,annualObservations:String(annual)});
    const sizingVol=()=>createTrendFeatures(key+"/sizing",step,{...dailyCrypto,annualObservations:String(annual),volatility:params.entryWindow});
    // Resume by bounded deterministic replay of normalized cuts. Keep the ledger's
    // immutable cut stream separate from these ephemeral calculations.
    function project(bars:readonly Bar[],asOf:number):Frame {
        if(!bars.length||bars.length>2048||!Number.isSafeInteger(asOf))throw Error("Invalid research feature batch");
        const reference=domain==="positive"?positive():null;
        const sizing=family==="TA-003"&&params.entryWindow!==20?sizingVol():null;
        const atr=initial(),signed=signedSeed(),prices:Price[]=[];
        const start=bars[0]!.opensAt;
        let last=start,previousDigest:string|null=null,frame:Frame|null=null;
        const text=(value:{kind:string;value?:string}|undefined)=>value?.kind==="known"?value.value!:null;
        for(const bar of bars){
            if(![bar.opensAt,bar.closesAt,bar.availableAt].every(Number.isSafeInteger)||
                bar.opensAt!==last||bar.closesAt-last!==step||last%step||bar.availableAt<bar.closesAt||bar.availableAt>asOf)
                throw Error("Discontinuous or unavailable research bars");
            const price={high:decimal(bar.high),low:decimal(bar.low),close:decimal(bar.close)};
            if(price.low>price.close||price.close>price.high||domain==="positive"&&price.low<=0n||
                [price.high,price.low,price.close].some(value=>value%quantum!==0n))
                throw Error("Invalid research OHLC");
            const known=reference?.advance(bar,asOf);
            const current=family==="TA-003"?(sizing?.advance(bar,asOf)??known)?.features.laggedVol:undefined;
            const signedCut=known?null:signedRegime(signed,prices,price,params.atrPeriod);
            const tr=known?.features.trueRange;
            const protection=tr?.kind==="known"?wilder(atr,decimal(tr.value),params.atrPeriod):signedCut?.atr??null;
            const range=family==="TA-004"?prices.slice(-params.entryWindow):[];
            const n=BigInt(range.length);
            let mean:string|null=null,sd:string|null=null;
            if(range.length===params.entryWindow){
                const sum=range.reduce((s,p)=>s+p.close,0n);
                const squares=range.reduce((s,p)=>s+p.close*p.close,0n);
                mean=format(round(sum,n));
                sd=format(sqrt(n*squares-sum*sum,n*n));
            }
            const currentDigest=digest([key,previousDigest,bar]);
            frame={ancestry:{start,prior:previousDigest,current:currentDigest},close:bar.close,previousClose:prices.length?format(prices.at(-1)!.close):null,
                entry:family==="TA-002"?channel(prices,params.entryWindow):null,
                previousEntry:family==="TA-002"&&frame?frame.entry:null,
                exit:params.exitWindow?channel(prices,params.exitWindow):null,mean,sd,atr:protection===null?null:format(protection),
                laggedVol:current?.kind==="known"?current.value:null,regime:known?known.regime as Regime:signedCut!.regime,completed:prices.length+1,
                regimeInputs:signedCut?.inputs??{adx:text(known?.features.adx),efficiency:text(known?.features.efficiency),
                    percentile:text(known?.features.volPercentile),rankBasis:"realized_vol"}};
            previousDigest=currentDigest;
            prices.push(price);last=bar.closesAt;
        }
        return frame!;
    }
    return {key,project};
}
