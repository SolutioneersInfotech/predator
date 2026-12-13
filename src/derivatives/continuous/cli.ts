import {operations} from "../../demo/operations.js";
import {randomUUID} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import {continuousRuntime} from "./runtime.js";
import type {Scenario} from "../marketPaper/fixture.js";
import type {Variant} from "../futuresProfiles.js";
import type {Resolution} from "../../marketData/public/provider.js";

const prefix="00000000-0000-4000-8000-00000000000";
function anchor(profile:string|undefined){
    if(profile!==undefined&&profile!=="1"&&profile!=="2")throw Error("Unknown local fixture authority");
    const second=profile==="2";
    return {tenantId:prefix+(second?"5":"1"),memberId:prefix+(second?"6":"2"),
        accountId:"b1100000-0000-4000-8000-00000000000"+(second?"2":"1")};
}

const print=(value:unknown)=>{process.stdout.write(JSON.stringify(value)+"\n");};

async function main(){
    if(process.env.B132B_OFFLINE_PAPER!=="1")throw Error("Continuous PAPER harness disabled");
    const runtime=continuousRuntime(process.env),scope=anchor(process.env.B132B_FIXTURE);
    try{
        const [op,arg,frame,capital,instrument]=process.argv.slice(2);
        if(op==="fixture-enroll"){
            print(await runtime.enrollFixture(scope,randomUUID(),arg as Variant,frame as Resolution,instrument as Scenario,capital??"3200"));
        }else if(op==="compare"||op==="advance"){
            const ids=arg?.split(",")??[];
            if(!ids.length||ids.length>4||new Set(ids).size!==ids.length)throw Error("Expected one to four wallets");
            print(await Promise.all(ids.map(async id=>{
                const status=await runtime.status(scope,id);
                if(status.manifest.version!=="fixture-market.1")throw Error("Expected fixture wallet");
                if(op==="advance")return {id,advanced:await runtime.pass(scope,id,Number(frame))};
                return {id,origin:"MOCK BTCUSD / simulated PAPER",...await runtime.compare(scope,id) as object};
            })));
        }else if(op==="enroll"){
            print(await runtime.enroll(scope,randomUUID(),arg as Variant,frame as Resolution,
                capital??"3200",instrument));
        }else if(op==="list"){
            print(await runtime.list(scope));
        }else if(op==="metrics"||op==="status"){
            print(await runtime[op](scope,arg));
        }else if(op==="start"||op==="pause"||op==="resume"||op==="stop"){
            print(await runtime.control(scope,arg,op));
        }else if(op==="worker"||op==="dashboard-worker"){
            let stopping=false;
            process.once("SIGINT",()=>{stopping=true;});
            process.once("SIGTERM",()=>{stopping=true;});
            const ops=operations(process.env,"worker");
            while(!stopping&&!await ops.stopped()){
                await ops.pulse("ready");
                const jobs=(await runtime.list(scope)).filter(job=>job.started);
                for(let offset=0;offset<jobs.length&&!stopping;offset+=2){
                    await Promise.all(jobs.slice(offset,offset+2).map(async job=>{
                        try{await runtime.pass(scope,job.id,op==="dashboard-worker"?1:8);}catch{console.error("Continuous PAPER batch unavailable");}
                    }));
                }
                if(!stopping)await delay(op==="dashboard-worker"?1000:250);
            }
        await ops.pulse("stopped");
        }else throw Error("Unknown local operation");
    }finally{await runtime.close();}
}
main().catch(()=>{console.error("Continuous PAPER command unavailable");process.exitCode=1;});
