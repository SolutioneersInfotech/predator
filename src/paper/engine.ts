import {dataset,type Event} from "../backtest/manifest.js";
import {initial,processCut,type State} from "../backtest/processCut.js";
import type {RunRead} from "../backtest/store.js";
import type {AccountScope} from "../storage/operationalStore.js";
import {openingUSD,profile,strategy,configHash} from "./config.js";
import type {paperWorker} from "./store.js";

export type ForwardObservation=Event|Readonly<{kind:"disconnect"|"timer";id:string;availableAt:number}>;
type PaperCheckpoint=State & {freshAfterGap?:boolean;barEnd?:number};
type Read=Omit<RunRead,"state"|"run">&{state:"running"|"stopped"|"paused";run:RunRead["run"]&{
    config_hash:string;clock_ms:number;gap:boolean;cancel_entries:boolean;checkpoint:Partial<PaperCheckpoint>}};
function validate(input:ForwardObservation) {
    if (input.kind==="bar"||input.kind==="quote") {
        const prices=input.kind==="quote"?[input.bid,input.ask]:[input.open,input.high,input.low,input.close];
        if (prices.some(value=>typeof value!=="string"||!/^([1-9]\d{0,11}|0)(\.\d{1,2})?$/.test(value)))
            throw Error("Price outside synthetic PAPER profile");
        return dataset([input])[0]!;
    }
    if (!["timer","disconnect"].includes(input.kind)||Object.keys(input).sort().join()!=="availableAt,id,kind"||
        !/^[a-zA-Z0-9_.:-]{1,100}$/.test(input.id)||!Number.isSafeInteger(input.availableAt)||input.availableAt<=0)
        throw Error("Invalid PAPER observation");
    return Object.freeze({...input});
}

// One receipt and its financial effects commit together. The upstream sender
// retains each envelope until acknowledgement and can retry identical receipts.
export function forwardEngine(db:ReturnType<typeof paperWorker>,principal:AccountScope,clock:()=>number) {
    const actor=Object.freeze({...principal});
    return {advance(holder:string,epoch:string,seq:number,input:ForwardObservation) {
        const event=validate(input);
        if (!Number.isSafeInteger(seq)||seq<1||seq>2147483647) throw Error("Invalid PAPER sequence");
        return db.step(actor,holder,epoch,async gate=>{
            const read=await gate<Read>("read");
            if (read.run.config_hash!==configHash) throw Error("PAPER configuration mismatch");
            if (await gate<string>("receipt",{seq,event})==="duplicate") return "duplicate";
            const now=clock(),r=read.run;
            if (!Number.isSafeInteger(now)||now<r.clock_ms||now<event.availableAt||now>=99999999999999||seq<=r.cursor)
                throw Error("PAPER clock or sequence out of order");
            const state:PaperCheckpoint=r.checkpoint.features===undefined?initial(openingUSD):r.checkpoint as PaperCheckpoint;
            const q=state.quote;
            const late=now-event.availableAt>=profile.quoteTtlMs||("effectiveAt" in event&&now-event.effectiveAt>=profile.quoteTtlMs);
            const obsolete=event.kind==="quote"&&q!==null&&(event.effectiveAt<q.effectiveAt||
                (event.effectiveAt===q.effectiveAt&&event.id<=q.id));
            const missingBar=event.kind==="bar"&&state.barEnd!==undefined&&event.opensAt!==state.barEnd;
            const interruption=seq!==r.cursor+1||late||missingBar||event.kind==="disconnect"||
                (!!q&&now-q.effectiveAt>=profile.quoteTtlMs);
            const gap=r.gap||interruption;
            const eligible=!late&&!obsolete&&(event.kind==="quote"||event.kind==="bar")&&
                !(event.kind==="bar"&&state.barEnd!==undefined&&event.closesAt<=state.barEnd);
            if (interruption) state.freshAfterGap=false;
            if (event.kind==="quote"&&eligible) state.freshAfterGap=gap;
            if (!gap) state.freshAfterGap=false;
            if (eligible&&event.kind==="bar") {
                if (missingBar) state.features=null;
                state.barEnd=event.closesAt;
            }
            const scope={tenantId:actor.tenantId,accountId:actor.accountId,botId:r.bot_id,runId:r.bot_id,mode:"PAPER" as const};
            // Admission is evaluated at processing time. Late market facts remain
            // evidence only. A fresh executable quote can supervise existing lots.
            const cut=eligible&&("effectiveAt" in event)?{...event,availableAt:now}:null;
            if (cut?.kind==="quote"&&q&&cut.effectiveAt>q.effectiveAt) state.liquidity={};
            await processCut(gate,read,scope,actor,{openingUSD,profile},strategy,state,cut,now,{
                entries:read.state==="running"&&!gap,cancelEntries:read.state!=="running"||gap||r.cancel_entries});
            // B08 owns history; retain only the latest confirmed exit needed by B06.
            const last=state.fills.findLast(fill=>fill.side==="sell");
            state.fills=last?[last]:[];state.decisions=[];
            await gate("commit",{seq,event,clock:now,gap,checkpoint:state});
            return "committed";
        });
    }};
}
