import express from "express";
import type {Session,createSessionAuthority} from "../session/authority.js";
import type {identityDirectory} from "./directory.js";

type Auth=ReturnType<typeof createSessionAuthority>;
type Directory=ReturnType<typeof identityDirectory>;
export function validDisplayName(name:unknown):name is string|null{
 return name===null||typeof name==="string"&&name===name.trim()&&Array.from(name).length>=1&&Array.from(name).length<=80&&!/[\p{Cc}\p{Cf}\p{Cs}]/u.test(name);
}
// Mounted only after the session router's origin, session and CSRF checks.
// Neither endpoint accepts identifiers. Even workspace administrators cannot
// enumerate or change another user's locally chosen profile label.
export function selfProfile(directory:Directory,auth:Auth){
 const router=express.Router();
 router.use((_req,res,next)=>{res.set("Cache-Control","private, no-store");next();});
 router.get("/",async(req,res)=>{
   if(Object.keys(req.query).length)throw Error("invalid_schema");
   const s:Session=res.locals.session;
   const displayName=await auth.withSession(res.locals.token,s,()=>directory.selfDisplayName(s.tenantId,s.userId));
   res.json({displayName});
 });
 router.post("/",async(req,res)=>{
   const b=req.body;
   if(Object.keys(req.query).length||!req.is("application/json")||!b||typeof b!=="object"||Array.isArray(b)||
      Object.keys(b).length!==1||!Object.hasOwn(b,"displayName")||!validDisplayName(b.displayName))throw Error("invalid_schema");
   const s:Session=res.locals.session;
   const displayName=await auth.withSession(res.locals.token,s,()=>directory.selfDisplayName(s.tenantId,s.userId,b.displayName));
   res.json({displayName});
 });
 router.use((error:unknown,_req:express.Request,_res:express.Response,next:express.NextFunction)=>{
   const code=(error as {code?:string})?.code;
   next(code==="42501"?Error("forbidden"):code==="22023"?Error("invalid_schema"):error);
 });
 return router;
}
