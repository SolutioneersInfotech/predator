import express from "express";
import {createHash,randomUUID,randomBytes} from "node:crypto";
import {cookie} from "../../session/login.js";
import type {createSessionAuthority,Session} from "../../session/authority.js";
import {createCredentialCipher} from "../../utils/crypto.js";
import {scopedCache} from "../../infrastructure/scopedCache.js";
import {futuresValid} from "../../derivatives/api/validation.js";
import {capabilityRegistry,type BrokerOffering,type BrokerOperation} from "../registry.js";
import {authorize,callback,Unavailable,upstoxReads} from "./read.js";
import {day,key,valid} from "./india.js";
import {hints} from "./hints.js";

const supported:BrokerOperation[]=["search","calendar","quotes","history","balances","holdings","positions","orders","fills"];
const profiles:BrokerOffering[]=[
    {provider:"upstox",label:"Upstox",environment:"upstox-read",mode:"READ_ONLY",synthetic:false,execution:false,
        markets:["NSE","BSE","MCX"],instruments:[],access:"production-read",authentication:"oauth-code",
        documented:[...supported,"marketStream","portfolioStream"],enabled:[],
        restriction:"Read only. Streaming hints require REST verification. No execution or PAPER data enrollment."},
    {provider:"upstox",label:"Upstox Sandbox",environment:"upstox-sandbox",mode:"SANDBOX",synthetic:false,execution:false,
        markets:[],instruments:[],access:"sandbox",authentication:"sandbox-token",documented:["place","modify","cancel"],enabled:[],
        restriction:"Order API testing only. No verified sandbox account, position or fill reconciliation. Execution blocked."}
];
const registry=capabilityRegistry(profiles);
type Grant={tenantId:string;memberId:string;accountId:string;expiresAt:number;display:boolean;retention:boolean};
type Inventory=Awaited<ReturnType<ReturnType<ReturnType<typeof upstoxReads>["reader"]>["account"]>>;
type Slot={account:string;inventory?:{until:number;revision:number;read:Promise<{observedAt:number;data:Inventory}>};state?:string;until:number;sealed?:string;generation:string;market:ReturnType<typeof hints>;portfolio:ReturnType<typeof hints>};
const digest=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const deny=():never=>{throw new Unavailable(403,"broker_grant_required");};

export function brokerConnections(env:NodeJS.ProcessEnv,origin:string,auth:ReturnType<typeof createSessionAuthority>,
    request:typeof fetch=fetch,now=Date.now,connect?:Parameters<typeof hints>[0]){
    const router=express.Router(),enabled=env.TA_UPSTOX_READ==="1";
    let grants:Grant[]=[];
    try{if(enabled)grants=JSON.parse(env.TA_UPSTOX_GRANTS??"[]");}
    catch{throw Error("Invalid Upstox grants");}
    const app={origin,clientId:env.TA_UPSTOX_CLIENT_ID??"",secret:env.TA_UPSTOX_CLIENT_SECRET??""};
    if(enabled){
        valid(origin.startsWith("https://")&&app.clientId&&app.secret&&Array.isArray(grants)&&grants.length>0&&grants.length<=32);
        for(const g of grants)valid(typeof g.accountId==="string"&&/^[A-Z0-9_-]{1,32}$/.test(g.accountId)&&
            typeof g.memberId==="string"&&typeof g.tenantId==="string"&&Number.isSafeInteger(g.expiresAt)&&
            g.display===true&&g.retention===true&&grants.filter(x=>x.accountId===g.accountId||
            x.tenantId===g.tenantId&&x.memberId===g.memberId).length===1);
    }
    const vault=enabled?createCredentialCipher(env.TA_UPSTOX_VAULT_KEY):undefined;
    const cache=enabled?scopedCache(env,"broker-read",now):undefined;
    const slots=new Map<string,Slot>(),blocked=new Map<string,number>();
    function drop(id:string){
        const slot=slots.get(id);slot?.market.close();slot?.portfolio.close();slots.delete(id);
    }
    const prune=setInterval(()=>{for(const [id,s] of slots)if(s.until<=now())drop(id);},5000);
    prune.unref();
    function context(session:Session,token:string){
        const grant=grants.find(g=>g.tenantId===session.tenantId&&g.memberId===session.userId&&g.expiresAt>now());
        if(!grant||!session.permissions.includes("account.read")||!session.permissions.includes("catalog.read"))return;
        const id=digest(["upstox","upstox-read",grant.tenantId,grant.memberId,grant.accountId,token,session.sessionRevision]);
        if((slots.get(id)?.until??Infinity)<=now())drop(id);
        const slot=slots.get(id);
        const current=()=>slots.get(id)===slot&&!!slot&&slot.until>now()&&grant.expiresAt>now();
        const api=upstoxReads(request,now,{
            async take(){
                if(!current())deny();
                for(const [ms,limit] of [[1000,10],[60000,240],[1800000,950]] as const){
                    if((blocked.get(grant.accountId)??0)>now()||!await cache!.allow(["upstox",grant.accountId,ms],limit,ms))
                        throw new Unavailable(429,"broker_rate_limited");
                }
                if(!current())deny();
            },block:seconds=>blocked.set(grant.accountId,now()+seconds*1000)
        });
        return {grant,id,slot,current,api};
    }
    const handler=(fn:(req:express.Request,res:express.Response)=>Promise<void>):express.RequestHandler=>async(req,res)=>{
        try{await fn(req,res);}catch(e){
            if(e instanceof Unavailable)res.status(e.status).json({code:e.reason});
            else res.status(503).json({code:"broker_unavailable"});
        }
    };
    router.get("/",handler(async(_req,res)=>{
        const session=res.locals.session;
        if(!session.permissions.includes("catalog.read"))deny();
        const ctx=context(session,res.locals.token);
        const items=profiles.map(p=>{
            const allowed=p.access==="production-read"&&!!ctx;
            return {...p,...registry.profile(p.provider,p.environment),enabled:allowed?supported:[],
                connection:!allowed?"unavailable":ctx?.slot?.sealed?"connected":"disconnected",
                expiresAt:allowed&&ctx?.slot?.sealed?ctx.slot.until:null};
        });
        valid(futuresValid("BrokerDirectory",{items}));res.json({items});
    }));
    router.post("/upstox/connect",handler(async(req,res)=>{
        const ctx=context(res.locals.session,res.locals.token)??deny();
        if(!req.is("application/json")||!futuresValid("BrokerConnect",req.body))throw new Unavailable(422,"unsupported_profile");

        const state=randomBytes(32).toString("base64url");
        await auth.withSession(res.locals.token,res.locals.session,async()=>{
            for(const [id,slot] of slots)if(slot.account===ctx.grant.accountId)drop(id);
            if(slots.size>=32)throw new Unavailable(429,"connection_limit");
            slots.set(ctx.id,{account:ctx.grant.accountId,state,generation:randomUUID(),until:Math.min(now()+300000,ctx.grant.expiresAt),
                market:hints(connect,now),portfolio:hints(connect,now)});
        });
        res.json({authorizationUrl:authorize(app,state)});
    }));
    router.post("/upstox/disconnect",handler(async(req,res)=>{
        const ctx=context(res.locals.session,res.locals.token)??deny();
        if(!req.is("application/json")||!futuresValid("BrokerConnect",req.body))throw new Unavailable(422,"unsupported_profile");
        drop(ctx.id);res.sendStatus(204);
    }));
    // This exact cross-site OAuth return checks the original TradeAstra session and
    // a one-use state. It never issues a TradeAstra session or follows a supplied URL.
    const finish=handler(async(req,res)=>{
        res.set({"Referrer-Policy":"no-referrer","Cache-Control":"private, no-store"});
        const token=cookie(req,"__Host-ta_session"),session=token&&await auth.readPassive(token);
        if(!session)return deny();
        const ctx=context(session,token)??deny(),slot=ctx.slot;
        const {code,state}=req.query;
        if(req.method!=="GET"||!slot?.state||slot.state!==state||typeof code!=="string"||!code||code.length>2048)return deny();
        slot.state=undefined;
        try{
            const grant=await ctx.api.exchange(app,code,ctx.grant.accountId);
            await auth.withSession(token,session,async()=>{
                if(!ctx.current())deny();
                slot.until=Math.min(ctx.grant.expiresAt,grant.expires,Date.parse(session.expiresAt));
                slot.sealed=vault!.encryptText(JSON.stringify({id:ctx.id,...grant}));
            });
        }catch{if(ctx.current())drop(ctx.id);return deny();}
        res.redirect(303,"/integrations");
    });
    router.get("/upstox/read",handler(async(req,res)=>{
        const ctx=context(res.locals.session,res.locals.token)??deny(),slot=ctx.slot;
        if(!slot?.sealed)return deny();
        if(!futuresValid("BrokerRead",req.query))throw new Unavailable(422,"invalid_broker_query");
        const {resource,instrumentId,query,page="1",minutes="5",date=day(now())}=req.query as Record<string,string>;
        const credential=JSON.parse(vault!.decryptText(slot.sealed));
        if(credential.id!==ctx.id||credential.expires<=now())deny();
        const api=ctx.api.reader(credential.token);
        const feed=async(channel:"market"|"portfolio")=>{
            try{return await api.feed(channel);}
            catch(e){
                if(e instanceof Unavailable&&e.reason==="reauthorization_required"&&ctx.current())drop(ctx.id);
                throw e;
            }
        };
        const scope=["upstox","upstox-read",ctx.id,slot.generation,resource];
        const cached=<T>(ttl:number,parts:unknown[],load:()=>Promise<T>)=>cache!.get([...scope,...parts],
            Math.min(slot.until,now()+ttl),async()=>({observedAt:now(),data:await load()}));
        async function read(){
            if(resource==="search")return cached(3600000,[query,page],()=>api.search(query!,Number(page)));
            if(resource==="account"){
                // Keep financial data process-local, coalescing even slow reads.
                const revision=slot!.portfolio.demand(()=>feed("portfolio"))!;
                const prior=slot!.inventory;
                if(prior&&(prior.until===Infinity||prior.revision===revision&&prior.until>now()))return prior.read;
                const read=api.account().then(data=>({observedAt:data.observedAt,data}));
                const entry={revision,until:Infinity,read};
                slot!.inventory=entry;
                try{const result=await read;entry.until=now()+3000;return result;}
                catch(error){entry.until=0;throw error;}
            }
            const id=key(instrumentId);
            if(resource==="quote"){
                const rev=slot!.market.demand(()=>feed("market"),id);
                return cached(6000,[id,rev],()=>api.quote(id));
            }
            if(resource==="calendar")return cached(60000,[id,date],()=>api.calendar(id,date));
            if(resource==="history"){
                // Full minute sessions can exceed the shared 64 KiB entry ceiling.
                if(minutes==="1")return {observedAt:now(),data:await api.history(id,date,1)};
                return cached(30000,[id,date,minutes],()=>api.history(id,date,Number(minutes)));
            }
            return deny();
        }
        try{
            const result=await read();
            // Calendar windows can cross a boundary while metadata is cached.
            if(resource==="calendar"){
                const calendar=result.data as ReturnType<typeof import("./india.js").timing>;
                if(calendar.windows.length)calendar.state=calendar.windows.some(w=>w.start<=now()&&now()<w.end)?"open":"closed";
            }
            await auth.withSession(res.locals.token,res.locals.session,async()=>{
                if(!ctx.current())deny();
                const at=resource==="quote"?(result.data as {at:number}).at:result.observedAt;
                const payload={...result,provider:"upstox",environment:"upstox-read",resource,
                    freshness:resource==="account"||resource==="quote"?now()>=at&&now()-at<15000?"fresh":"stale":"historical",
                    stream:resource==="account"?slot.portfolio.connected():resource==="quote"?slot.market.connected():false};
                valid(futuresValid("BrokerObservation",payload));
                res.json(payload);
            });
        }catch(e){
            if(e instanceof Unavailable&&e.reason==="reauthorization_required"&&ctx.current())drop(ctx.id);
            throw e;
        }
    }));
    return {router,callback,finish,close(){clearInterval(prune);for(const id of slots.keys())drop(id);cache?.close();}};
}
