import {createFuturesStore} from "../derivatives/store.js";
import {deltaPublic,deltaPublicTransport} from "../marketData/delta/public.js";
import {advance,expire,qualify,type Job} from "./market.js";

import type {Candle,MarketDataProvider,Resolution} from "../marketData/public/provider.js";
import {retrySeconds} from "../testnet/quota.js";

// The shared feed uses socket events as hints and confirms the closed bar by REST.
// Hold a subscription only inside an authorized lease. Never consume display ticks.
export async function closedWindow(source:MarketDataProvider,product:Candle["product"],resolution:Resolution,
 cut:number,step:number,window:number,previous?:readonly Candle[]){
 if(previous?.length===window&&previous.at(-1)?.closesAt===cut-step&&
    previous.every(c=>c.product.revision===product.revision&&c.resolution===resolution)){
  let release:(()=>void)|undefined,timer:ReturnType<typeof setTimeout>|undefined;
  try{
   const bar=await new Promise<Candle|undefined>(resolve=>{
    timer=setTimeout(()=>resolve(undefined),1500);
    release=source.closedBars(product,resolution,event=>{
     if(event.kind==="data"&&event.value.closesAt===cut)resolve(event.value);
    });
   });
   if(bar)return [...previous.slice(1),bar];
  }finally{clearTimeout(timer);release?.();}
 }
 const history=await source.history(product,resolution,cut-window*step,cut);
 if(history.missing.length)throw Error("Missing closed bars");
 return history.candles;
}

type Scope={tenantId:string;memberId:string;accountId:string};
export function marketScanner(env:NodeJS.ProcessEnv,signal:AbortSignal,authorized:(s:Scope)=>Promise<boolean>,budget:(cooldown:number)=>Promise<boolean>,transport=deltaPublicTransport(),db:Pick<ReturnType<typeof createFuturesStore>,"marketPicks"|"close">=createFuturesStore("PAPER",env,1)){
 let check:(()=>Promise<void>)|undefined;
 const now=transport.clock.now;
 const source=deltaPublic("india-testnet",{...transport,fetch:async(url,options)=>{
  const fence=check;
  if(!fence||!await budget(0))throw Error("Scan deferred");
  await fence();
  const response=await transport.fetch(url,options);
  if(response.status===429)await budget(retrySeconds(response.headers.get("retry-after"),now()));
  return response;
 }});
 const windows=new Map<string,readonly Candle[]>();
 let pending:Promise<void>|undefined,next=0,index=0;
 async function run(scope:Scope){
  const job=await db.marketPicks<Job>(scope,"claim");
  if(!job.id)return false;
  const {id,lease}=job,token={id,lease};
  check=async()=>{
   if(signal.aborted||!await authorized(scope)||!await db.marketPicks(scope,"valid",token))throw Error("Scan revoked");
  };
  let payload;
  try{
   const {step,window}=qualify(job,now());
   await check();
   await source.discover();
   const product=source.resolve(job.terms.instrumentKey,job.terms.revision);
   const resolution=job.terms.resolution;
   const cut=Math.floor((now()-2000)/step)*step;
   if(now()-cut>30000){
    payload={...expire(job,now()),health:"degraded",reason:"stale_window",next:cut+step+2000};
   }else{
    await check();
    const bars=await closedWindow(source,product,resolution,cut,step,window,windows.get(id));
    payload={...advance(job,bars,now()),health:"ready",next:cut+step+2000};
    windows.delete(id);
    windows.set(id,bars);
    if(windows.size>8)windows.delete(windows.keys().next().value!);
   }
  }catch{
   payload={...expire(job,now()),health:"degraded",reason:"data_unavailable",next:now()+10000};
  }
  await check();
  await db.marketPicks(scope,"commit",{...payload,...token});
  return true;
 }
 return {
  poll(scopes:Scope[]){
   if(signal.aborted||pending||next>now()||!scopes.length)return;
   next=now()+1000;
   return pending=(async()=>{
    // Skip a bounded batch of empty anchors without starving enrolled scopes.
    for(let n=0;n<Math.min(scopes.length,8)&&!signal.aborted;n++){
     if(await run(scopes[index++%scopes.length]!))break;
    }
   })().catch(()=>{/* Lease expiry permits recovery. */})
    .finally(()=>{pending=undefined;check=undefined;});
  },
  async close(){source.close();await pending;windows.clear();await db.close();}
 };
}
