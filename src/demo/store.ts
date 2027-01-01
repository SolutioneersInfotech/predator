import {syntheticTransaction} from "../storage/syntheticTransaction.js";
import type {AccountScope} from "../storage/operationalStore.js";
import type {ReplayStore} from "../backtest/store.js";
import type {PaperStatus} from "../paper/store.js";
import type {Mode} from "./profile.js";

export type CommandRow={command_id:string;kind:string;resource_id:string;document:unknown;version:number;expires_at:string;created_at:string;digest:string};
export type PaperRead={status:PaperStatus;quoteAt:number|null;clock:number;sequence:string;draft:unknown};
export function demoStore(env:NodeJS.ProcessEnv,mode:Mode) {
    const password=mode==="BACKTEST"?env.B09_BACKTEST_PASSWORD:env.B10_OPERATOR_PASSWORD;
    const port=Number(env.B03_PORT);
    if(env.B03_HOST!=="127.0.0.1"||!Number.isInteger(port)||port<1||port>65535||!password||password.length<32)
        throw Error("Offline database binding required");
    return demoStoreFromTransaction(syntheticTransaction(env.B03_HOST,port,password,mode,
        mode==="BACKTEST"?"ta_backtest_replay":"ta_paper_operator"));
}
export function demoStoreFromTransaction({transaction,close}:ReturnType<typeof syntheticTransaction>){
    return {
        close,
        enrollment(anchor:string,experiment:unknown,digest:string):ReplayStore["create"]{
            return (actor,id,_bot,manifest,events,config,code,policy)=>transaction(actor,q=>
                q("select ta.b11_backtest($1,$2,$3,$4,$5,$6,$7,$8,$9) as value",
                    [id,anchor,manifest,events,config,code,policy,experiment,digest]));
        },
        command:(actor:AccountScope,op:string,id:string,digest:string,body:unknown)=>transaction(actor,q=>
            q<CommandRow>("select ta.b11_paper($1,$2,$3,$4) as value",[op,id,digest,body])),
        read:<T>(actor:AccountScope,op:string,id:string|null=null,at:string|null=null,count=1)=>transaction(actor,q=>
            q<T>("select ta.b11_read($1,$2,$3,$4,$5) as value",[op,op==="operation"||op==="run"?id:null,at,id,count]))
    };
}
