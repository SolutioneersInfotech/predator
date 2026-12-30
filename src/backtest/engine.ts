import {initial,mark,closeSimOrder,processCut,type State,type Projection,type Curve,type Fill} from "./processCut.js";
import {decimal,format,round,SCALE} from "../quantitative/decimal.js";
import {day} from "../marketData/syntheticSpot.js";
import type {Policy} from "../risk/types.js";
import type {AccountScope} from "../storage/operationalStore.js";
import {canonical,dataset,hash,validate,type Event,type Manifest} from "./manifest.js";
import {replayCodeHash} from "./codeHash.js";
import type {ReplayStore,RunRead} from "./store.js";

export type Result={version:"b09-result.1";runHash:string;datasetHash:string;origin:"synthetic";executions:"simulated";
    status:"complete"|"canceled";curve:Curve[];history:Fill[];decisions:State["decisions"];
    metrics:{return:string|null;maxDrawdown:string;realizedGrossUSD:string;unrealizedUSD:string|null;
        feesUSD:string;equityUSD:string|null;endingLots:string;remainingHoldsUSD:string}};
const ratio=(n:bigint,d:bigint)=>format(round(n*SCALE,d));

function result(manifest:Manifest,state:State,status:Result["status"]):Result {
    let peak=decimal(manifest.openingUSD),drawdown=0n;
    for (const row of state.curve) if (row.equityUSD!==null) {
        const equity=decimal(row.equityUSD);
        if (equity>peak) peak=equity;
        const current=peak>0n?round((peak-equity)*SCALE,peak):0n;
        if (current>drawdown) drawdown=current;
    }
    const last=state.curve.at(-1)!;
    return {version:"b09-result.1",runHash:hash(manifest),datasetHash:manifest.datasetHash,origin:"synthetic",executions:"simulated",
        status,curve:state.curve,history:state.fills,decisions:state.decisions,
        metrics:{return:last.equityUSD===null?null:ratio(decimal(last.equityUSD)-decimal(manifest.openingUSD),decimal(manifest.openingUSD)),
            maxDrawdown:format(drawdown),realizedGrossUSD:last.realizedGrossUSD,unrealizedUSD:last.unrealizedUSD,
            feesUSD:last.feesUSD,equityUSD:last.equityUSD,endingLots:last.lots,remainingHoldsUSD:last.reservedUSD}};
}

export async function createBacktest(db:ReplayStore,principal:AccountScope,runId:string,botId:string,manifest:Manifest,inputs:readonly Event[], enroll:ReplayStore["create"]=db.create) {
    principal=Object.freeze({...principal});
    manifest=structuredClone(manifest);
    const events=dataset(inputs);
    const code=await replayCodeHash();
    const compiled=validate(manifest,events,code);
    const scope={tenantId:principal.tenantId,accountId:principal.accountId,botId,runId,mode:"BACKTEST" as const};
    const config=hash([compiled.key,compiled.params,compiled.featurePlan]);
    const start=events[0]!.availableAt,end=events.at(-1)!.availableAt+day;
    const policy:Policy={id:"b0900000-0000-4000-8000-000000000001",revision:"1",
        stamp:{availableAt:start,validUntil:end},maxGross:"500",maxLots:"10",concentration:"0.5",
        maxTradeLoss:"100",maxTradeFraction:"0.02",dailyLossLimit:"200",drawdownLimit:"0.5",
        maxSignalAgeMs:60000,allowProtectiveReduction:true};
    await enroll(principal,runId,botId,canonical(manifest),canonical(events),config,code,policy);
    return {
        async advance(holder:string,epoch:string) {
            return db.step(principal,runId,holder,epoch,async gate=>{
                const read=await gate<RunRead>("read");
                if (read.run.manifest!==canonical(manifest)||read.run.bot_id!==botId) throw Error("Immutable replay binding changed");
                const cursor=read.run.cursor;
                const state=read.run.checkpoint.features===undefined?initial(manifest.openingUSD):structuredClone(read.run.checkpoint) as unknown as State;
                const event=events[cursor];
                const now=read.run.cancel_requested?(state.curve.at(-1)?.asOf??events[0]!.availableAt):event?.availableAt??events.at(-1)!.availableAt;
                const project=async()=>{
                    const value=await gate<Projection>("projection",{mark:mark(state.quote,manifest.profile.quoteTtlMs),cut:now});
                    return state.quote&&state.quote.availableAt>=state.quote.effectiveAt+manifest.profile.quoteTtlMs?
                        {...value,valuation:"stale" as const,unrealizedUSD:null,equityUSD:null}:value;
                };
                async function finish(status:Result["status"]) {
                    for (const order of [...state.orders]) await closeSimOrder(gate,"BACKTEST",state,order);
                    const projection=await project();
                    if (!state.curve.length) {
                        const {accountVersion,mode,...values}=projection;
                        state.curve.push({...values,event:"canceled-before-replay"});
                    } else {
                        const {accountVersion,mode,...values}=projection;
                        state.curve[state.curve.length-1]={...values,event:state.curve.at(-1)!.event};
                    }
                    const output=result(manifest,state,status);
                    const resultHash=hash(output);
                    await gate("finish",{result:output,canonical:canonical(output),resultHash});
                    return {done:true,result:output,resultHash} as const;
                }
                if (read.run.cancel_requested) return finish("canceled");
                if (!event) return finish("complete");

                const values=await processCut(gate,read,scope,principal,manifest,compiled,state,event,now,{entries:true,cancelEntries:false});
                await gate("commit",{expectedCursor:cursor,eventHash:hash(event),eventCanonical:canonical(event),
                    checkpoint:state,economic:{projection:values,fillCount:state.fills.length,decisionCount:state.decisions.length}});
                return {done:false,cursor:cursor+1} as const;
            });
        },
    };
}
