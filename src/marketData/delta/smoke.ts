import {pathToFileURL} from "node:url";
import {Agent} from "node:https";
import {deltaPublic,deltaPublicTransport} from "./public.js";
import {entitledMarketData} from "../public/access.js";

export async function smoke(env:NodeJS.ProcessEnv) {
    const environment=env.B12_DELTA_ENV;
    if(env.B12_LOCAL_PUBLIC_SMOKE!=="1"||(environment!=="india-production"&&environment!=="india-testnet"))
        throw Error("Explicit public data smoke configuration required");
    const options={keepAlive:true,proxyEnv:{
        HTTPS_PROXY:env.HTTPS_PROXY,https_proxy:env.https_proxy,NO_PROXY:env.NO_PROXY,no_proxy:env.no_proxy
    }};
    const agent=env.NODE_USE_ENV_PROXY==="1"?new Agent(options):undefined;
    const provider=deltaPublic(environment,deltaPublicTransport(agent)),scope={tenant:"local-smoke",partition:environment};
    const deadline=Date.now()+45_000;
    const access=entitledMarketData(provider,scope,Date.now,(actor,product,use)=>use==="local_smoke"?{
        ...actor,use,instrumentKey:product.instrumentKey,revision:product.revision,validUntil:deadline,
        rightsEvidence:"operator-local-transient-smoke",qualificationEvidence:null
    }:null);
    try {
        const entries=await access.discover("local_smoke");
        const candidates=entries.filter(row=>row.quoteEligible);
        const selected=env.B12_DATA_SYMBOL;
        const product=selected?candidates.find(row=>row.symbol===selected):
            candidates.find(row=>row.market==="crypto"&&row.underlying==="BTC"&&row.kind==="perpetual");
        if(!product) throw Error("No supported discovered product");
        process.stdout.write(JSON.stringify({environment,discovered:entries.length,profile:product,
            examples:entries.slice(0,5).map(({symbol,kind,executionEligible})=>({symbol,kind,executionEligible}))})+"\n");
        if(product.historyEligible) {
            const end=Math.floor((Date.now()-3000)/60_000)*60_000;
            const history=await access.history(product,"1m",end-4*60_000,end,"local_smoke");
            process.stdout.write(JSON.stringify({candles:history.candles.map(({product:_product,...bar})=>bar),missing:history.missing})+"\n");
            if(!history.candles.length) throw Error("No closed candles returned");
        } else {
            process.stdout.write("Candle history unavailable for this product schedule\n");
        }
        const first=await new Promise((resolve,reject)=>{
            const timer=setTimeout(()=>{unsubscribe();reject(Error("Public quote unavailable"));},15_000);
            const unsubscribe=access.quotes(product,"local_smoke",event=>{
                if(event.kind==="data"){clearTimeout(timer);unsubscribe();resolve(event.value);}
            });
        });
        process.stdout.write(JSON.stringify({quote:first})+"\n");
    }finally{provider.close();agent?.destroy();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
    smoke(process.env).catch(()=>{console.error("Delta public smoke did not complete");process.exitCode=1;});
