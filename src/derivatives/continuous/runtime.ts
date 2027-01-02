import {paperRegistry} from "../../brokers/paper.js";
import {syntheticEvent} from "./tape.js";
export {syntheticEvent} from "./tape.js";
import {randomUUID} from "node:crypto";
import {baseCut, resolveProfile, type Variant} from "../futuresProfiles.js";
import {continuousManifest,createFuturesRunner,type FuturesEvent,type Manifest} from "../futuresRunner.js";
import {createFuturesStore,type Projection} from "../store.js";
import type {AccountScope} from "../../storage/operationalStore.js";
import {prepareMarketPaper} from "../marketPaper/preflight.js";
import {intervals,type Resolution} from "../../marketData/public/provider.js";

import {fixtureManifest,fixtureBatch,type Scenario} from "../marketPaper/fixture.js";
export type Lease={cursor:number;manifest:Manifest|ReturnType<typeof fixtureManifest>;epoch:string};
type Job={id:string;state:"stopped"|"running"|"paused";started:boolean};
export type Metrics=Readonly<{netPnlUSD:string|null;feesUSD:string;fundingUSD:string;drawdown:string|null;
    winRate:string|null;profitFactor:string|null;closedOrderCount:number;averageAdverseSlippage:string|null}>;
export interface PaperEventPort { advance(scope:AccountScope,event:FuturesEvent,cursor:number,fence:{worker:string;epoch:string}):Promise<unknown>; }
export function recordingSandboxPort(){
    const events:FuturesEvent[]=[];
    return {get events(){return structuredClone(events);},
        async advance(event:FuturesEvent){events.push(structuredClone(event));return {state:"recorded_only"} as const;}};
}

export function continuousRuntime(env:NodeJS.ProcessEnv){
    const store=createFuturesStore("PAPER",env,4);
    return continuousRuntimeFromStore(env,store,(scope,_lease)=>store.paperBroker(scope));
}
// Trusted store/leased broker injection for the staged synthetic worker. The
// legacy construction above keeps its existing broker read and lifecycle.
export function continuousRuntimeFromStore(env:NodeJS.ProcessEnv,store:ReturnType<typeof createFuturesStore>,
    brokerRead:(scope:AccountScope,lease:{worker:string;epoch:string})=>Promise<{provider:string;environment:string}>){
    const runner=createFuturesRunner("PAPER",env,undefined,store);
    const paper:PaperEventPort={advance:runner.consume};
    const worker=randomUUID();
    function child(anchor:AccountScope,id:string){return {...anchor,accountId:id};}
    return {
        close:store.close,
        prepareMarket:prepareMarketPaper,
        enrollFixture(anchor:AccountScope,id:string,variant:Variant,resolution:Resolution,scenario:Scenario,capital="3200"){
            return store.continuous(anchor,"enrollFixture",id,null,{manifest:fixtureManifest(variant,resolution,scenario),capital});
        },
        compare:(anchor:AccountScope,id:string)=>store.continuous(child(anchor,id),"compare",id,null),
        enroll(anchor:AccountScope,id:string,variant:Variant,resolution:Resolution,capital:string,revision="synthetic.crypto.1"){
            return store.continuous(anchor,"enroll",id,null,continuousEnrollment(variant,resolution,capital,revision));
        },
        control:(anchor:AccountScope,id:string,action:"start"|"pause"|"resume"|"stop")=>
            store.continuous(anchor,action,id,null),
        list:(anchor:AccountScope)=>store.continuous<Job[]>(anchor,"list",null,null),
        status:(anchor:AccountScope,id:string)=>store.continuous<{cursor:number;manifest:Lease["manifest"];state:Job["state"];projection:Projection}>(child(anchor,id),"status",id,null),
        metrics:(anchor:AccountScope,id:string)=>store.continuous<Metrics>(child(anchor,id),"metrics",id,null),
        async pass(anchor:AccountScope,id:string,batch=8,trigger?:{
            cursor:number;event:FuturesEvent;current:()=>boolean;
        }){
            if(trigger&&(batch!==1||!trigger.current()))return 0;
            if(!Number.isInteger(batch)||batch<1||batch>12)throw Error("Invalid worker batch");
            const scope=child(anchor,id);
            const lease=await store.continuous<Lease|null>(scope,"claim",id,worker);
            if(!lease)return 0;
            const m=lease.manifest;
            let source:ReturnType<typeof fixtureBatch>|undefined;
            let processed=0,failed=true;
            try{
                if(trigger&&(trigger.cursor!==lease.cursor||!trigger.current())){
                    failed=false;
                    return 0;
                }
                const binding=await brokerRead(scope,{worker,epoch:lease.epoch});
                const profile=paperRegistry.profile(binding.provider,binding.environment);
                if(!profile.synthetic||!profile.execution||!profile.instruments.includes(m.initialRevision))
                    throw Error("broker_profile_denied");
                if(!trigger&&m.version==="fixture-market.1")source=fixtureBatch(m.cadence.resolution,m.scenario,lease.cursor,batch);
                for(let i=0;i<batch;i++){
                    if(i>0&&i%4===0)await store.continuous(scope,"heartbeat",id,worker,{epoch:lease.epoch});
                    const cursor=lease.cursor+i;
                    // consume verifies the entire observation against the leased manifest and cursor.
                    if(trigger&&!trigger.current()){failed=false;return 0;}
                    const event=trigger?trigger.event:m.version==="fixture-market.1"?await source!.next():syntheticEvent(m,cursor);
                    if(!event)break;
                    await paper.advance(scope,event,cursor,{worker,epoch:lease.epoch});
                    processed++;
                }
                failed=false;
                return processed;
            } finally {source?.close();await store.continuous(scope,"done",id,worker,{epoch:lease.epoch,failed});}
        }
    };
}

export function continuousEnrollment(variant:Variant,resolution:Resolution,capital:string,revision:string){
    const manifest=continuousManifest(variant,revision,resolution),profile=resolveProfile(revision);
    return {terms:profile,manifest,openingUSD:"3200",capital,
        fundingStart:profile.kind==="perpetual"?baseCut+intervals["1d"]:null,
        events:[syntheticEvent(manifest,0)],selection:{}};
}
