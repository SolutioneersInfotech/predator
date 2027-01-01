import express from "express";
import type {createSessionAuthority,Session} from "../session/authority.js";
import {futuresValid} from "../derivatives/api/validation.js";
import {strategyDailyStore} from "./store.js";
import {disabledBoard,readStrategyBoard} from "./schedule.js";
export function strategyDailyRouter(env:NodeJS.ProcessEnv,auth:ReturnType<typeof createSessionAuthority>,staged?:Pick<ReturnType<typeof strategyDailyStore>,"read"|"close">){
 const router=express.Router(),enabled=env.TA_STRATEGY_SIMULATION==="1",store=enabled?(staged??strategyDailyStore(env)):undefined;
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
 return {router,close:async()=>{await store?.close();}};
}
