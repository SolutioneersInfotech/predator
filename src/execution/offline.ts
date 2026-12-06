import {createExecutionStore,createRiskStore,type AccountScope,type SimulationMode} from "../storage/operationalStore.js";
import {prepareRiskCommand} from "../risk/admission.js";
import type {Facts,Policy,Target} from "../risk/types.js";
import type {DecisionStore} from "../strategy/runner.js";
import type {RunScope} from "../strategy/types.js";
import type {ExecutionPort,ExecutionStore,Lease,Observation,Terms} from "./types.js";

// Stable client ID binds every observation to one persisted order. Missing fake
// history is inconclusive after restart. It never proves that submission failed.
class RecordingAdapter implements ExecutionPort {
    readonly sent:Terms[]=[];
    constructor(private readonly reply:"ack"|"reject"|"lost-ack") {}
    async submit(terms:Terms):Promise<Observation> {
        this.sent.push(Object.freeze({...terms}));
        if (this.reply==="lost-ack") throw Error("synthetic reply lost");
        return observation(terms,this.reply==="ack"?"ack":"definitive_rejection","submit");
    }
    async lookup(terms:Terms):Promise<Observation> {
        return observation(terms,"inconclusive","lookup");
    }
}
function observation(terms:Terms,kind:"ack"|"definitive_rejection"|"inconclusive",eventId:string):Observation {
    return {clientId:terms.clientId,mode:terms.mode,specId:terms.specId,kind,eventId};
}

export async function fencedDecisionStore(db:ExecutionStore,principal:AccountScope,scope:RunScope,holder:string):Promise<DecisionStore> {
    const actor=Object.freeze({...principal});
    const pinned=Object.freeze({...scope});
    const epoch=await db.transaction(actor,tx=>tx.strategyClaim(pinned,holder));
    if (!epoch) throw Error("Strategy lease unavailable");
    const {botId,runId}=pinned;
    function verify(s:RunScope) {
        if (s.botId!==botId || s.runId!==runId) throw Error("Strategy lease mismatch");
    }
    return {
        read:(s,cut)=>{verify(s);return db.transaction(actor,tx=>tx.strategyRead(s,holder,epoch,cut));},
        reportConflict:(s,cut,input,config)=>{verify(s);return db.transaction(actor,tx=>tx.strategyConflict(s,holder,epoch,cut,input,config));},
        append:(s,expected,d,c)=>{verify(s);return db.transaction(actor,tx=>tx.strategyAppend(s,holder,epoch,expected,d,c));},
    };
}

function offline(mode:SimulationMode,env:NodeJS.ProcessEnv,gate:"recording-fixture",reply:"ack"|"reject"|"lost-ack") {
    if (gate!=="recording-fixture" || !["ack","reject","lost-ack"].includes(reply))
        throw Error("Explicit recording fixture required");
    const db=createExecutionStore(mode,env);
    const adapter=new RecordingAdapter(reply);
    async function dispatch(principal:AccountScope,lease:Lease,cut:number) {
        const actor=Object.freeze({...principal});
        const fence=Object.freeze({...lease});
        const {orderId}=fence;
        const ticket=await db.transaction(actor,tx=>tx.prepare(fence,cut));
        if (ticket.action==="none") return ticket.state;
        let fact:Observation;
        try {
            fact=ticket.action==="send"?await adapter.submit(ticket.terms):await adapter.lookup(ticket.terms);
        } catch {
            fact=observation(ticket.terms,"inconclusive","missing-reply");
        }
        return db.transaction(actor,tx=>tx.observe(orderId,fact));
    }
    return {db,dispatch,close:()=>db.close(),recordedSubmissions:()=>adapter.sent.slice()};
}

// A dispatcher needs only its execution-role password. The admission process
// owns the risk role and cannot advance an order to submitting.
export function createFixtureAdmission(mode:SimulationMode,env:NodeJS.ProcessEnv,gate:"recording-fixture") {
    if (gate!=="recording-fixture") throw Error("Explicit recording fixture required");
    const admission=createRiskStore(mode,env);
    async function admit(principal:AccountScope,key:string,facts:Facts,policy:Policy,target:Target,cut:number) {
        if (target.kind!=="protective" && (target.decision.outcome.kind!=="TARGET" ||
            target.decision.outcome.reason!=="entry")) throw Error("Unsupported offline intent");
        const command=prepareRiskCommand(mode,principal,key,facts,policy,[target],cut);
        const actor={...principal};
        for (let attempt=0;;attempt++) {
            try {
                return await admission.transaction(actor,async tx=>{
                    const risk=await command(tx.risk);
                    const orderId=risk.status==="approved" || risk.status==="reduced"?await tx.bind(risk.riskDecisionId,cut):null;
                    return {risk,orderId};
                });
            } catch (error) {
                const code=(error as {code?:string}).code;
                if (attempt>=3 || (code!=="40001" && code!=="40P01")) throw error;
            }
        }
    }
    return {admit,close:()=>admission.close()};
}
export const createPaperFixture=(env:NodeJS.ProcessEnv,gate:"recording-fixture",reply:"ack"|"reject"|"lost-ack")=>
    offline("PAPER",env,gate,reply);
export const createBacktestFixture=(env:NodeJS.ProcessEnv,gate:"recording-fixture",reply:"ack"|"reject"|"lost-ack")=>
    offline("BACKTEST",env,gate,reply);
