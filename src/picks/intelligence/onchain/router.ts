import express from "express";
import {timingSafeEqual} from "node:crypto";
import type {Session,createSessionAuthority} from "../../../session/authority.js";
import {readSpotEnvelope,finalizeSpotBoard} from "./board.js";
import {spotEvaluationStore,SpotBoardBusy} from "./evaluationStore.js";
export function spotBoardRouter(env:NodeJS.ProcessEnv,auth:ReturnType<typeof createSessionAuthority>,store:Pick<ReturnType<typeof spotEvaluationStore>,"read"|"close">=spotEvaluationStore(env)){
 const router=express.Router();
 router.all("/",async(req,res)=>{
  res.set("Cache-Control","private, no-store");
  const session=res.locals.session as Session|undefined,token=res.locals.token as string|undefined;
  const fail=(status:number)=>res.status(status).json({code:"spot_research_unavailable"});
  if(!session||!token)return fail(401);
  const proof=Buffer.from(req.get("X-CSRF-Token")??""),expected=Buffer.from(session.csrfToken);
  if(!proof.length||proof.length!==expected.length||!timingSafeEqual(proof,expected))return fail(403);
  if(req.method!=="GET")return fail(405);if(Object.keys(req.query).length)return fail(422);
  try{const e=await auth.withSession(token,session,()=>readSpotEnvelope(env,store));return res.json(finalizeSpotBoard(e));}
  catch(error){if(error instanceof SpotBoardBusy)return res.set("Retry-After","1").status(503).json({code:"spot_research_busy",retryable:true});return fail((error as {code?:string}).code==="42501"||error instanceof Error&&error.message==="unauthorized"?403:503);}
 });
 return {router,close:store.close};
}
