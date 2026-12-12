import type {Listed} from "../../marketData/public/catalogue.js";
import {intervals,type Resolution} from "../../marketData/public/provider.js";
import {digest} from "../futuresRunner.js";
import {decimal,format,SCALE} from "../../quantitative/decimal.js";
import {object,numeric} from "../../marketData/delta/wire.js";
import {deltaIndiaTradingFeePolicy} from "../../marketData/delta/feePolicy.js";

export type DataGrant=Readonly<{
    productKey:string;productRevision:string;indexKey:string;indexRevision:string;
    environment:"india-testnet"|"india-production";resolution:Resolution;
    strategyUse:true;retainUntil:number;validFrom:number;validUntil:number;reference:string;
}>;

export function grantActive(grant:DataGrant,now:number){
    return grant.strategyUse===true&&[now,grant.validFrom,grant.validUntil,grant.retainUntil].every(Number.isSafeInteger)&&
        grant.validFrom<=now&&now<grant.validUntil&&now<grant.retainUntil&&
        typeof grant.reference==="string"&&grant.reference.length<=128&&grant.reference.trim().length>0&&
        Object.hasOwn(intervals,grant.resolution)&&[grant.productKey,grant.productRevision,grant.indexKey,grant.indexRevision]
            .every(value=>typeof value==="string"&&/^[a-f0-9]{64}$/.test(value));
}

export function discoverDeltaTerms(product:Listed,raw:Record<string,unknown>){
    if(product.provider!=="delta-india"||product.symbol!=="BTCUSD"||product.kind!=="perpetual"||
        raw.id!==product.venueId||raw.symbol!==product.symbol||raw.state!=="live"||raw.contract_type!=="perpetual_futures"||
        raw.notional_type!=="vanilla"||raw.is_inverse===true||raw.is_quanto===true||
        product.underlying!==raw.contract_unit_currency||
        !product.settlementCurrency||product.quoteCurrency!==product.settlementCurrency||
        object(raw.settling_asset).symbol!==product.settlementCurrency||
        object(raw.quoting_asset).symbol!==product.quoteCurrency)throw Error("Unsupported Delta BTCUSD terms");
    const read=(field:string)=>raw[field]==null?null:numeric(raw[field]);
    const tick=read("tick_size"),multiplier=read("contract_value"),lot=read("lot_size"),minimum=read("min_order_size");
    const maker=read("maker_commission_rate"),taker=read("taker_commission_rate");
    const initial=read("initial_margin"),maintenance=read("maintenance_margin");
    if(tick!==product.tick||multiplier!==product.multiplier||tick===null||multiplier===null)
        throw Error("Delta product revision changed");
    if([lot,minimum,initial,maintenance].some(v=>v!==null&&decimal(v)<=0n)||
        [maker,taker].some(v=>v!==null&&decimal(v)<0n)||
        initial!==null&&maintenance!==null&&decimal(maintenance)>decimal(initial))
        throw Error("Invalid Delta BTCUSD terms");
    const specs=raw.product_specs==null?null:object(raw.product_specs);
    const fundingSeconds=specs?.rate_exchange_interval==null?null:numeric(specs.rate_exchange_interval);
    if(fundingSeconds!==null&&(decimal(fundingSeconds)<=0n||decimal(fundingSeconds)%SCALE!==0n))
        throw Error("Invalid Delta funding interval");
    return Object.freeze({product:product.instrumentKey,revision:product.revision,environment:product.environment,
        currency:product.settlementCurrency,tick,multiplier,lot,minimum,maker,taker,initial,maintenance,fundingSeconds,
        fundingMethod:typeof raw.funding_method==="string"?raw.funding_method:null,
        feePolicy:deltaIndiaTradingFeePolicy});
}

export type DeltaTerms=ReturnType<typeof discoverDeltaTerms>;
export type AdmissionIssue="rights_unverified"|"terms_incomplete"|"settlement_unsupported"|"subcent_ledger_incompatible"|
    "funding_fixing_unqualified"|"execution_profile_unreleased";

export function paperAdmission(terms:DeltaTerms,rights:DataGrant|null,now:number){
    const reasons:AdmissionIssue[]=[];
    if(!rights||!grantActive(rights,now)||rights.productKey!==terms.product||
        rights.productRevision!==terms.revision||rights.environment!==terms.environment)reasons.push("rights_unverified");
    if([terms.lot,terms.minimum,terms.maker,terms.taker,terms.initial,terms.maintenance].some(v=>v===null))
        reasons.push("terms_incomplete");
    if(terms.currency!=="USD")reasons.push("settlement_unsupported");
    const oneContractTick=decimal(terms.tick)*decimal(terms.multiplier);
    const tickNotional=format(oneContractTick/SCALE);
    // Whole-contract lots can use the current ledger only if the per-traded-lot
    // P&L increment is a whole cent. Unknown venue lot terms do not qualify.
    const lot=terms.lot===null?null:decimal(terms.lot);
    if(lot===null?oneContractTick%(SCALE*SCALE/100n)!==0n:
        oneContractTick*lot%(SCALE**3n/100n)!==0n)reasons.push("subcent_ledger_incompatible");
    // The public stream supplies indications. A final fixing and compatible
    // financial profile require separately approved release evidence.
    reasons.push("funding_fixing_unqualified","execution_profile_unreleased");
    return {eligible:false as const,termsDigest:digest(terms),tickNotional,reasons};
}
