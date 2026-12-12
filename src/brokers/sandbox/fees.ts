import {decimal,SCALE} from "../../quantitative/decimal.js";

import {deltaIndiaTradingFeePolicy} from "../../marketData/delta/feePolicy.js";
export {deltaIndiaTradingFeePolicy};
type FeePolicy=typeof deltaIndiaTradingFeePolicy;
type FeeTerms={multiplier:string;maxFeeRate:string;feePolicy?:FeePolicy};

const roundedUp=(numerator:bigint,denominator:bigint)=>(numerator+denominator-1n)/denominator;

export function commissionAllowed(price:string,size:number,fee:string,terms:FeeTerms){
    const amount=decimal(fee);
    const gross=decimal(price)*decimal(terms.multiplier)*BigInt(size);
    const base=gross*decimal(terms.maxFeeRate);
    if(terms.feePolicy===undefined)return amount*SCALE*SCALE<=base;
    if(terms.feePolicy!==deltaIndiaTradingFeePolicy)return false;
    return amount>=0n&&amount<=roundedUp(base*118n,100n*SCALE*SCALE);
}

export function openingReservation(price:string,multiplier:string,size:number,maxFeeRate:string){
    const lotNotional=decimal(price)*decimal(multiplier);
    const lots=BigInt(size);
    // Every lot may be confirmed as a distinct fill with its own rounding.
    const oneLotFee=roundedUp(lotNotional*decimal(maxFeeRate)*118n,100n*SCALE*SCALE);
    return roundedUp(lotNotional*lots,SCALE)+2n*lots*oneLotFee;
}
