import {interval} from "../strategy/research/features.js";
import type {ClosedInput} from "../quantitative/trendFeatures.js";

/** Original Expert Picks fixture, with no inferred open or volume. */
export function syntheticBars(count:number):ClosedInput[] {
    if(!Number.isInteger(count)||count<0||count>230)throw Error("Invalid synthetic bar count");
    return Array.from({length:count},(_,n)=>{
        const closesAt=(1000+n+1)*interval;
        const center=n<110?100+Math.floor(n*0.7):100+[0,1,0,-1,0,1,0,-1,1,0][n%10]!;
        const price=n===90?center+8:n===150||n===229?center+8:n===218?98:center;
        return {opensAt:closesAt-interval,closesAt,availableAt:closesAt,high:String(price+1),low:String(price-1),close:String(price)};
    });
}
