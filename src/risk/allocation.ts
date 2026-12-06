// All candidates share the same per-lot bound for each spot resource.
// Preserve the exact limiting ratio until rounding individual grants.
export function allocateLots(requests: readonly {botId:string;lots:bigint}[],
    resources: readonly (readonly [available:bigint,perLot:bigint])[]): bigint[] {
    const total=requests.reduce((sum,item)=>sum+item.lots,0n);
    if (!total) return requests.map(()=>0n);
    let numerator=1n,denominator=1n;
    for (const [available,perLot] of resources) {
        const required=total*perLot;
        if (available*denominator<numerator*required) {
            numerator=available;
            denominator=required;
        }
    }
    if (numerator===denominator) return requests.map(item=>item.lots);
    const grants=requests.map(item=>item.lots*numerator/denominator);
    const order=requests.map((item,index)=>({index,botId:item.botId,remainder:item.lots*numerator%denominator}));
    order.sort((a,b)=>a.remainder===b.remainder ? (a.botId<b.botId ? -1 : a.botId>b.botId ? 1 : 0) :
        a.remainder>b.remainder ? -1 : 1);
    let residual=total*numerator/denominator-grants.reduce((a,b)=>a+b,0n);
    for (const {index} of order) {
        if (!residual) break;
        if (grants[index]!<requests[index]!.lots) {
            grants[index]!++;
            residual--;
        }
    }
    return grants;
}
