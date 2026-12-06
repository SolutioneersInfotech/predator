import type {PoolClient} from "pg";
import type {RiskTransaction} from "../risk/admission.js";
import type {Result} from "../risk/types.js";

export function riskQueries(client:PoolClient,run:<T>(work:()=>Promise<T>)=>Promise<T>):RiskTransaction {
    function read<T>(sql:string,parameters:unknown[]=[]):Promise<T> {
        return run(async()=>{
            const result=await client.query<{value:T}>(sql,parameters);
            return result.rows[0]!.value;
        });
    }
    return {
        ledger:()=>read("select ta.b07_ledger() as value"),
        find:(key,hash)=>read("select ta.b07_find($1,$2) as value",[key,hash]),
        record:(key,hash,result:Result)=>read("select ta.b07_record($1,$2,$3::jsonb) as value",
            [key,hash,JSON.stringify(result)]),
    };
}
