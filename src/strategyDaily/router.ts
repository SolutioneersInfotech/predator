import {datasets,coverage,available,validWindow} from "./history.js";
import {historyStore} from "./history-store.js";
import express from "express";
import type {createSessionAuthority,Session} from "../session/authority.js";
import {futuresValid} from "../derivatives/api/validation.js";
import {strategyDailyStore} from "./store.js";
import {disabledBoard,readStrategyBoard} from "./schedule.js";
export function strategyDailyRouter(env:NodeJS.ProcessEnv,auth:ReturnType<typeof createSessionAuthority>,staged?:Pick<ReturnType<typeof strategyDailyStore>,"read"|"close">){
 const router=express.Router(),enabled=env.TA_STRATEGY_SIMULATION==="1",store=enabled?(staged??strategyDailyStore(env)):undefined;
 const policies=datasets(env);
 // Staged split API has no historical data role. Reject unexpected configured
 // history instead of silently falling back to the legacy role.
 if(staged&&policies.length)throw Error("Staged historical strategy role unavailable");
 const history=policies.length?historyStore(env):undefined;
 router.all("/history",async(req,res)=>{
  const fail=(status:number)=>res.status(status).json({code:"strategy_history_unavailable",status,message:"History request unavailable",retryable:status===503,correlationId:res.get("X-Correlation-Id"),issues:[]});
  const session=res.locals.session as Session;
  res.set("Cache-Control","private, no-store");
  if(!session.permissions.includes("catalog.read")||!session.permissions.includes("research.read"))return fail(403);
  if(Object.keys(req.query).length)return fail(422);
  if(req.method!=="GET"&&req.method!=="POST")return fail(405);
  const post=req.method==="POST";
  if(post&&!session.permissions.includes("research.run"))return fail(403);
  if(post&&(!req.is("application/json")||!futuresValid("HistoryWindow",req.body)))return fail(422);
  try{
   const scoped=policies.filter(d=>d.tenantId===session.tenantId&&available(d,Date.now()));
   const selected=post?scoped.find(d=>d.id===req.body.id):undefined;
   if(post&&!selected)return fail(403);
   if(selected&&!validWindow(selected,req.body))return fail(422);
   const result=await auth.withSession(res.locals.token,session,async()=>selected?
    history!.request(selected,req.body):{datasets:scoped.map(coverage)});
   if((selected?[selected]:scoped).some(d=>!available(d,Date.now())))return fail(403);
   if(!futuresValid(post?"HistoryResponse":"HistoryCatalogue",result))return fail(503);
   return res.json(result);
  }catch(error){return fail(error instanceof Error&&error.message==="unauthorized"?403:503);}
 });
 router.all("/",async(req,res)=>{
  const fail=(status:number)=>res.status(status).json({code:"strategy_simulation_unavailable",status,message:"Strategy simulation request could not be completed",retryable:status===503,correlationId:res.get("X-Correlation-Id"),issues:[]});
  const session=res.locals.session as Session,token=res.locals.token as string;
  if(!session.permissions.includes("catalog.read"))return fail(403);
  if(req.method!=="GET")return fail(405);
  if(Object.keys(req.query).length)return fail(422);
  try{
   // Only global synthetic scenario evidence; no workspace/tenant/account input,
   // but live session binding and current membership still fenced.
   const board=await auth.withSession(token,session,async()=>store?readStrategyBoard(store):disabledBoard());
   return futuresValid("StrategyBacktestBoard",board)?res.json(board):fail(503);
  }catch(error){return fail(error instanceof Error&&error.message==="unauthorized"?403:503);}
 });
 return {router,close:async()=>{await store?.close();await history?.close();}};
}
