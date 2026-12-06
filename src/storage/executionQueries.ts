import type {PoolClient} from "pg";
import type {ExecutionTransaction} from "../execution/types.js";
import type {RunScope} from "../strategy/types.js";

export function executionQueries(client:PoolClient,run:<T>(work:()=>Promise<T>)=>Promise<T>,
    principal:{tenantId:string;accountId:string},mode:string):ExecutionTransaction {
    function query<T>(sql:string,args:unknown[]):Promise<T> {
        return run(async()=> (await client.query<{value:T}>(sql,args)).rows[0]!.value);
    }
    function strategy<T>(op:string,scope:RunScope,holder:string,epoch:string|null,cut:number|null,
        expected:string|null=null,decision:unknown=null,checkpoint:unknown=null):Promise<T> {
        if (scope.tenantId!==principal.tenantId || scope.accountId!==principal.accountId || scope.mode!==mode)
            throw Error("Strategy worker scope mismatch");
        return query("select ta.b08_strategy($1,$2,$3,$4,$5,$6,$7,$8,$9) as value",
            [op,scope.botId,scope.runId,holder,epoch,cut,expected,decision,checkpoint]);
    }
    return {
        strategyClaim:(s,h)=>strategy("claim",s,h,null,null),
        strategyRead:(s,h,e,c)=>strategy("read",s,h,e,c),
        strategyConflict:(s,h,e,cut,inputHash,configHash)=>strategy("conflict",s,h,e,cut,null,{inputHash,configHash}),
        strategyAppend:(s,h,e,expected,d,c)=>strategy("append",s,h,e,d.closesAt,expected,d,c),
        claim:(id,h)=>query("select ta.b08_claim($1,$2) as value",[id,h]),
        prepare:(l,cut)=>query("select ta.b08_prepare($1,$2,$3,$4) as value",[l.orderId,l.holder,l.epoch,cut]),
        projection:(mark,cut)=>query("select ta.b08b_projection($1,$2) as value",[mark,cut]),
        observe:(id,event)=>query("select ta.b08_observe($1,$2) as value",[id,event]),
    };
}
