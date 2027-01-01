import express from "express";
import {timingSafeEqual} from "node:crypto";
import type {Session,createSessionAuthority} from "../../session/authority.js";
import {intelligenceStore} from "./store.js";
import {HistoryBusy,historyRequest,readHistory} from "./history.js";
import {readIntelligence} from "./scheduler.js";
export function intelligenceRouter(env:NodeJS.ProcessEnv,auth:ReturnType<typeof createSessionAuthority>,store:Pick<ReturnType<typeof intelligenceStore>,"read"|"history"|"close">=intelligenceStore(env)){
 const router=express.Router();
 router.all(["/","/history"],async(req,res)=>{
  res.set("Cache-Control","private, no-store");
  const session=res.locals.session as Session|undefined,token=res.locals.token as string|undefined;
  const fail=(status:number)=>res.status(status).json({code:"intelligence_unavailable"});
  if(!session||!token)return fail(401);
  const proof=Buffer.from(req.get("X-CSRF-Token")??""),expected=Buffer.from(session.csrfToken);
  if(!proof.length||proof.length!==expected.length||!timingSafeEqual(proof,expected))return fail(403);
  if(req.method!=="GET")return fail(405);
  const history=/^\/history\/?$/i.test(req.path);
  if(!history&&Object.keys(req.query).length)return fail(422);
  let query;
  if(history){try{query=historyRequest(req.query,Date.now());}catch{return fail(422);}}
  try{
    // Shared licensed board for any active identity, not a broker connection,
    // PAPER anchor, private legacy picks or trading permission.
    const result=query?await auth.withSession(token,session,()=>readHistory(env,query,store)):await auth.withSession(token,session,()=>readIntelligence(env,store));
    return res.json(result);
  }catch(error){
   if(history&&error instanceof HistoryBusy)return res.set("Retry-After","1").status(503).json({code:"intelligence_history_busy",retryable:true});
   if(history&&(error as {code?:string}).code==="22023")return fail(422);
   if((error as {code?:string}).code==="42501"||error instanceof Error&&error.message==="unauthorized")return fail(403);
   return fail(503);
  }
 });
 return {router,close:store.close};
}
