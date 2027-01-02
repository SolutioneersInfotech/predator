import {dailyExpiry,retailReadAllowed,type RetailReadFlags} from "../brokers/india/retail.js";
import {createHmac,hkdfSync,randomBytes,randomUUID,createHash} from "node:crypto";
import {isIP} from "node:net";
import express from "express";
import {cookie,cookieOptions} from "../session/login.js";
import type {Session,createSessionAuthority} from "../session/authority.js";
import {createCredentialCipher} from "../utils/crypto.js";
import {Unavailable} from "../brokers/upstox/read.js";
import type {identityDirectory} from "./directory.js";

const inviteCookie="__Host-ta_invite";
const invitePattern=/^[a-zA-Z0-9_-]{43}$/;
// Carry an invitation across OIDC without putting it in state, redirect URLs or web storage.
// This endpoint cannot join a workspace. Acceptance still requires a session and CSRF.
export function pendingInvitation(origin:string){
 return [express.json({limit:"256b"}),(req:express.Request,res:express.Response)=>{
   if(req.headers.origin!==origin||req.headers["sec-fetch-site"]==="cross-site"||
     typeof req.body?.token!=="string"||!invitePattern.test(req.body.token))return res.sendStatus(403);
   res.cookie(inviteCookie,req.body.token,{...cookieOptions,maxAge:900000}).sendStatus(204);
 }];
}
type Auth=ReturnType<typeof createSessionAuthority>;
type Directory=ReturnType<typeof identityDirectory>;
type Sealed={environment:string;revision:string;sealed:string};
type Credentials={accountId:string;clientId?:string;secret?:string;token?:string;feedToken?:string;localIp?:string;publicIp?:string;mac?:string;expires:number};
export type Personal=Credentials & {revision:string};
const fields:Record<string,string[]>={
 "upstox-read":["clientId","secret"],"kite-read":["clientId","secret"],"fyers-read":["clientId","secret"],
 "dhan-read":["token"],"dhan-sandbox":["token"],"angel-read":["clientId","token","feedToken","localIp","publicIp","mac"],
 "groww-read":["token"],"breeze-read":["clientId","secret","token"],
 "india-production":["token","feedToken"],
 "bybit-testnet":["token","feedToken"],"binance-spot-testnet":["token","feedToken"],"binance-usdm-demo":["token","feedToken"]
};
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const invalid=():never=>{throw new Unavailable(422,"invalid_workspace_request");};
const digest=(v:string)=>createHash("sha256").update(v).digest("hex");
function check(b:Record<string,unknown>,keys:string[]){
 if(Object.keys(b).sort().join()!==[...keys].sort().join())invalid();
}
function credentials(b:Record<string,unknown>,environment:string):Credentials{
 const names=fields[environment]!;
 check(b,["action","previous","environment","accountId","expires","consent",...names]);
 const delta=environment==="india-production";
 const crypto=delta||environment.includes("testnet")||environment.endsWith("-demo");
 const {expires,accountId}=b;
 if(b.consent!==true||typeof expires!=="number"||!Number.isSafeInteger(expires)||expires<=Date.now()||
    expires>Date.now()+90*86400000||typeof accountId!=="string"||!(crypto?/^[A-Za-z0-9_-]{1,48}$/:/^[A-Z0-9_-]{1,32}$/).test(accountId))return invalid();
 if(delta&&(!/^[1-9][0-9]{0,19}$/.test(accountId)||typeof b.feedToken!=="string"||
     !/^[A-Za-z0-9_+=/-]{24,256}$/.test(b.feedToken)))return invalid();
 const retail=environment==="groww-read"||environment==="breeze-read";
 const data:Credentials={accountId,expires:retail?Math.min(expires,dailyExpiry(environment,Date.now())):expires};
 for(const name of names){
   const v=b[name];
   if(typeof v!=="string"||!v||v.length>(name==="token"||name==="feedToken"?6000:256))return invalid();
   if(environment==="breeze-read"&&name==="clientId"){if(!/^[!-~]{8,256}$/.test(v))invalid();}
   else if(environment==="breeze-read"&&name==="token"){if(!/^[!-~]{6,512}$/.test(v))invalid();}
   else if(name==="localIp"||name==="publicIp"){if(!isIP(v))invalid();}
   else if(name==="mac"){if(!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(v))invalid();}
   else if(name==="clientId"){if(!/^[A-Za-z0-9._-]{3,128}$/.test(v))invalid();}
   else if(name==="secret"){if(!/^[!-~]{8,256}$/.test(v))invalid();}
   else if(!(crypto&&name==="token"?/^[A-Za-z0-9_-]{16,128}$/:/^[-.A-Za-z0-9_+=/]{16,6000}$/).test(v))invalid();
   Object.assign(data,{[name]:v});
 }
 return data;
}

export function workspaceAccess(directory:Directory,auth:Auth,material:string|undefined,deltaProductionRead=false,retailFlags:RetailReadFlags={},fenceReads=false){
 const retailProductionRead=Object.freeze({groww:retailFlags.groww===true,breeze:retailFlags.breeze===true});
 // A missing or mismatched runtime adapter is an additional deny-only fence.
 // It cannot turn a flag on; enabling requires a new, consistently configured
 // runtime. Register before serving the directory or accepting credentials.
 const unavailableProduction=new Set<string>();
 const productionReadAllowed=(environment:string)=>!unavailableProduction.has(environment)&&
   (environment==="india-production"?deltaProductionRead===true:retailReadAllowed(environment,retailProductionRead));
 const router=express.Router();
 const derive=(context:string)=>{
   if(!material||material.length<32)throw new Unavailable(503,"protected_storage_required");
   return Buffer.from(hkdfSync("sha256",material,"tradeastra/workspace/v1",context,32));
 };
 const cipher=(s:Session,environment:string,revision:string)=>createCredentialCipher(
   derive(JSON.stringify([s.tenantId,s.userId,environment,revision])).toString("hex"));
 const fingerprint=(value:string)=>createHmac("sha256",derive("dedup")).update(value).digest("hex");
 const call=(s:Session,op:string,p:object={})=>directory.control(s.tenantId,s.userId,op,p);
 const records=async(s:Session):Promise<Sealed[]>=>await call(s,"load");
 const conflicts=new Map<string,(s:Session,c:Credentials)=>boolean>();
 const slots=new Set<(s:Session,env:string)=>void>();
 const canRead=(s:Session)=>s.permissions.includes("account.read")&&s.permissions.includes("catalog.read");
 const ready=!!material&&material.length>=32;
 router.use((_req,res,next)=>{res.set("Cache-Control","private, no-store");next();});
 router.get("/",async(req,res)=>{
   const s:Session=res.locals.session;
   if(!canRead(s))return res.sendStatus(403);
   const read=async()=>{
     const status=await call(s,"status");
     const saved=(await records(s)).map(({environment,revision})=>({environment,revision}));
     return {...status,saved,canRenameWorkspace:status.role==="owner",protectedStorage:ready,invited:invitePattern.test(cookie(req,inviteCookie))};
   };
   res.json(fenceReads?await auth.withSession(res.locals.token,s,read):await read());
 });
 router.post("/",async(req,res)=>{
   const s:Session=res.locals.session;
   if(!canRead(s)||!req.is("application/json")||!req.body||Array.isArray(req.body)||typeof req.body!=="object")return res.sendStatus(403);
   const b:Record<string,unknown>=req.body;
   const result=await auth.withSession(res.locals.token,s,async()=>{
     const {action,role,id,environment,previous}=b;
     if(action==="rename"){
       check(b,["action","name"]);
       if(typeof b.name!=="string"||b.name!==b.name.trim()||Array.from(b.name).length<1||Array.from(b.name).length>80||/[\p{Cc}\p{Cf}\p{Cs}]/u.test(b.name))return invalid();
       await directory.renameWorkspace(s.tenantId,s.userId,b.name);
       return {};
     }
     if(action==="invite"){
       check(b,["action","role"]);
       if(role!=="viewer"&&role!=="analyst")return invalid();
       const token=randomBytes(32).toString("base64url");
       await call(s,action,{role,digest:digest(token)});
       return {token};
     }
     if(action==="dismiss"){
       check(b,["action"]);res.clearCookie(inviteCookie,cookieOptions);return {};
     }
     if(action==="join"){
       check(b,["action","token"]);
       const token=b.token===null?cookie(req,inviteCookie):b.token;
       if(typeof token!=="string"||!invitePattern.test(token))return invalid();
       const g=await call(s,"join",{digest:digest(token)});
       await directory.activate(g);
       res.clearCookie(inviteCookie,cookieOptions);
       return {tenantId:g.tenant_id};
     }
     if(action==="cancel"||action==="remove"||action==="role"){
       check(b,action==="role"?["action","id","role"]:["action","id"]);
       if(typeof id!=="string"||!uuid.test(id)||action==="role"&&role!=="viewer"&&role!=="analyst"&&role!=="admin")return invalid();
       await call(s,action,{id,role});
       if(action!=="cancel")slots.forEach(drop=>drop({...s,userId:id},"*"));
       return {};
     }
     if(typeof environment!=="string"||!Object.hasOwn(fields,environment)||
        !(previous===null||typeof previous==="string"&&uuid.test(previous)))return invalid();
     if(action==="save"){
       if(!productionReadAllowed(environment))throw new Unavailable(403,"broker_profile_unavailable");
       const data=credentials(b,environment),revision=randomUUID();
       if(conflicts.get(environment)?.(s,data)!==false)throw new Unavailable(409,"workspace_conflict");
       const sealed=cipher(s,environment,revision).encryptText(JSON.stringify(data));
       await call(s,action,{environment,previous,revision,sealed,
         fingerprint:fingerprint(data.token??data.secret!),secondary:environment==="breeze-read"?fingerprint(data.secret!):data.feedToken?fingerprint(data.feedToken):null});
     }else if(action==="forget"){
       check(b,["action","previous","environment"]);
       await call(s,action,{environment,previous});
     }else return invalid();
     slots.forEach(drop=>drop(s,environment));
     return {};
   });
   res.json(result);
 });
 router.use((e:unknown,_req:express.Request,res:express.Response,_next:express.NextFunction)=>{
   const code=(e as {code?:string})?.code;
   const status=e instanceof Unavailable?e.status:code==="42501"||code==="P0002"||fenceReads&&e instanceof Error&&e.message==="unauthorized"?403:code==="40001"||code==="23505"||code==="55P03"?409:503;
   res.status(status).json({code:e instanceof Unavailable&&e.reason==="broker_profile_unavailable"?"broker_profile_unavailable":status===403?"workspace_access_denied":status===409?"workspace_conflict":status===422?"invalid_workspace_request":"workspace_unavailable"});
 });
 return {router,ready,deltaProductionRead,retailProductionRead,slots,conflicts,
   disableProductionProfile(environment:string){
     if(["india-production","groww-read","breeze-read"].includes(environment))unavailableProduction.add(environment);
   },
   sessionKey:()=>derive("session").toString("hex"),
   async load(s:Session,permitted:(environment:string)=>boolean=()=>true){
     const values=new Map<string,Personal>();
     if(ready&&canRead(s))for(const {environment,revision,sealed} of await records(s)){
       // Opaque disabled records are still listed by metadata-only GET and
       // removable via explicit forget, but are never decrypted for discovery.
       if(!productionReadAllowed(environment)||!permitted(environment))continue;
       const data:Credentials=JSON.parse(cipher(s,environment,revision).decryptText(sealed));
       if(data.expires>Date.now())values.set(environment,{...data,revision});
     }
     return values;
   },
   async current(s:Session,environment:string,revision:string){
     if(!productionReadAllowed(environment))return false;
     return (await records(s)).some(row=>row.environment===environment&&row.revision===revision);
   },
   async confirm(s:Session,environment:string,p:Personal){
     if(!productionReadAllowed(environment))throw new Unavailable(403,"broker_profile_unavailable");
     await call(s,"confirm",{environment,previous:p.revision,account:fingerprint(JSON.stringify([environment,p.accountId]))});
   }
 };
}
export type WorkspaceAccess=ReturnType<typeof workspaceAccess>;
