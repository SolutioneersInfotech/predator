import {syntheticTransaction} from "../storage/syntheticTransaction.js";
import type {AccountScope} from "../storage/operationalStore.js";
import type {ExecutionTransaction} from "../execution/types.js";
import type {Gate} from "../backtest/store.js";
import {configHash,strategy,policy} from "./config.js";

export type Command="start"|"pause"|"resume"|"stop";
export type PaperStatus={mode:"PAPER";origin:"synthetic";execution:"simulated";botId:string;lifecycle:"stopped"|"paused"|"running";
    revision:number;cursor:number;asOf:number;gap:boolean;unresolved:boolean;stop:string|null;pendingExitLots:string;
    coverage:"reconciliation_required"|"degraded"|"flat"|"exit_pending"|"uncovered"|"conditional_local";
    portfolio:Awaited<ReturnType<ExecutionTransaction["projection"]>>};
function connection(env:NodeJS.ProcessEnv,role:"operator"|"forward") {
    const password=role==="operator"?env.B10_OPERATOR_PASSWORD:env.B10_FORWARD_PASSWORD;
    const port=Number(env.B03_PORT);
    if (env.B03_HOST!=="127.0.0.1"||!Number.isSafeInteger(port)||port<1||port>65535||!password||password.length<32)
        throw Error("Explicit loopback PAPER configuration required");
    return syntheticTransaction("127.0.0.1",port,password,"PAPER",role==="operator"?"ta_paper_operator":"ta_paper_forward");
}
export function paperOperator(env:NodeJS.ProcessEnv,lockDemoGrant=false) {
    const {transaction,close}=connection(env,"operator");
    return {close,create:(actor:AccountScope,bot:string)=>transaction(actor,q=>
        q<void>("select ta.b10_create($1,$2,$3,$4) as value",[bot,configHash,strategy.params,policy])),
        command:(actor:AccountScope,cmd:Command,revision:number,now:number)=>transaction(actor,async q=>{
            if(lockDemoGrant) await q("select ta.b11_fence() as value",[]);
            return q<void>("select ta.b10_control($1,$2,$3) as value",[cmd,revision,now]);
        }),
        status:(actor:AccountScope,now:number)=>transaction(actor,q=>q<PaperStatus>("select ta.b10_status($1) as value",[now]))};
}
export function paperWorker(env:NodeJS.ProcessEnv,lockDemoGrant=false) {
    const {transaction,close}=connection(env,"forward");
    return {close,claim:(actor:AccountScope,holder:string)=>transaction(actor,async q=>{
        if(lockDemoGrant) await q("select ta.b11_fence() as value",[]);
        return q<string|null>("select ta.b10_claim($1) as value",[holder]);
    }),
        step:<T>(actor:AccountScope,holder:string,epoch:string,work:(gate:Gate)=>Promise<T>)=>transaction(actor,async q=>{
            if(lockDemoGrant) await q("select ta.b11_fence() as value",[]);
            return work((op,p={})=>q("select ta.b10_call($1,$2,$3,$4) as value",[holder,epoch,op,p]));
        })};
}
