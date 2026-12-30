import express from "express";
import {timingSafeEqual} from "node:crypto";
import type {Session,createSessionAuthority} from "../../session/authority.js";
import {intelligenceStore} from "./store.js";
import {readIntelligence} from "./scheduler.js";
export function intelligenceRouter(env:NodeJS.ProcessEnv,auth:ReturnType<typeof createSessionAuthority>,store=intelligenceStore(env)){
 const router=express.Router();
 router.all("/",async(req,res)=>{
  res.set("Cache-Control","private, no-store");
  const session=res.locals.session as Session|undefined,token=res.locals.token as string|undefined;
  const fail=(status:number)=>res.status(status).json({code:"intelligence_unavailable"});
  if(!session||!token)return fail(401);
  const proof=Buffer.from(req.get("X-CSRF-Token")??""),expected=Buffer.from(session.csrfToken);
  if(!proof.length||proof.length!==expected.length||!timingSafeEqual(proof,expected))return fail(403);
  if(req.method!=="GET")return fail(405);
  if(Object.keys(req.query).length)return fail(422);
  try{
    // Shared licensed board for any active identity, not a broker connection,
    // PAPER anchor, private legacy picks or trading permission.
    const result=await auth.withSession(token,session,()=>readIntelligence(env,store));
    return res.json(result);
  }catch(error){
   if((error as {code?:string}).code==="42501"||error instanceof Error&&error.message==="unauthorized")return fail(403);
   return fail(503);
  }
 });
 return {router,close:store.close};
}
