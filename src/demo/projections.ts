import {decimal,format} from "../quantitative/decimal.js";
import type {PaperRead,CommandRow} from "./store.js";
import {iso,measured,experiment,type Mode} from "./profile.js";
import type {Result} from "../backtest/engine.js";

export type Scope={tenantId:string;accountId:string;mode:Mode};
export function operation(row:CommandRow,scope:Scope,state="succeeded") {
    const at=iso(Date.parse(row.created_at));
    return {operationId:row.command_id,tenantId:scope.tenantId,scope,state,command:row.kind,submittedAt:at,updatedAt:at,
        resource:{kind:scope.mode==="BACKTEST"?"backtest":"bot",id:row.resource_id}};
}
export function bot(data:PaperRead,scope:Scope) {
    const {status,draft}=data;
    return {scope,botId:status.botId,revision:String(status.revision),desired:status.lifecycle,
        runtime:status.unresolved?"blocked":status.lifecycle,draft,asOf:iso(status.asOf)};
}
export function portfolio(data:PaperRead,scope:Scope) {
    const {portfolio:p}=data.status;
    const at=iso(p.asOf), m=(value:string|null)=>measured(value,at);
    const net=p.unrealizedUSD===null?null:format(decimal(p.realizedGrossUSD)+decimal(p.unrealizedUSD)-decimal(p.feesUSD));
    return {scope,asOf:at,sequence:data.sequence,equity:m(p.equityUSD),
        balances:[{currency:"USD",available:m(p.cashUSD),reserved:m(p.reservedUSD),collateral:m("0")}],
        pnl:{realized:m(p.realizedGrossUSD),unrealized:m(p.unrealizedUSD),fees:m(p.feesUSD),funding:m("0"),financing:m("0"),net:m(net),asOf:at}};
}
export function protection(data:PaperRead) {
    const {status,quoteAt}=data;
    const stale=quoteAt!==null&&status.asOf-quoteAt>=10000;
    const coverage={reconciliation_required:"unknown",degraded:"degraded",flat:"unprotected",uncovered:"unprotected",
        exit_pending:"partial",conditional_local:"protected"}[status.coverage];
    return {status:coverage,asOf:iso(quoteAt??status.asOf),freshness:status.unresolved||quoteAt===null?"unavailable":stale?"stale":"fresh",
        reason:`Synthetic local coverage: ${status.coverage}. Stop: ${status.stop??"unavailable"}. Pending exit lots: ${status.pendingExitLots}.`};
}
export function runResult(scope:Scope,value:Result,resultHash:string,offset:number,limit:number) {
    const end=iso(value.curve.at(-1)!.asOf);
    const net=value.metrics.equityUSD===null?null:
        format(decimal(value.metrics.equityUSD)-decimal(experiment.initialCapital.amount));
    let peak=decimal(experiment.initialCapital.amount);
    const points=value.curve.slice(0,offset+limit).map(p=>{
        const at=iso(p.asOf),equity=p.equityUSD===null?null:decimal(p.equityUSD);
        if(equity!==null&&equity>peak) peak=equity;
        return {at,equity:measured(p.equityUSD,at),benchmark:measured(null,at),
            drawdown:measured(equity===null?null:format(peak-equity),at)};
    }).slice(offset);
    return {scope,runId:scope.accountId,resultHash,manifestHash:value.datasetHash,runHash:value.runHash,datasetOrigin:"simulated",
        costs:measured(value.metrics.feesUSD,end),netPnl:measured(net,end),limitations:["Synthetic market observations and simulated fills","Benchmark unavailable"],
        points};
}
