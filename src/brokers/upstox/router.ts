import {retailProfiles,retailReads,breezeGet,retailReadFlags,retailReadAllowed} from "../india/retail.js";
import type {Personal,WorkspaceAccess} from "../../runtime/workspaceAccess.js";
import {deltaIndia,deltaIndiaReads} from "../crypto/deltaIndia.js";
import {cryptoProfiles,venues,type Venue as CryptoVenue} from "../crypto/profiles.js";
import {transport} from "../crypto/transport.js";
import {privateReads} from "../crypto/read.js";
import {market} from "../crypto/market.js";
import {isIP} from "node:net";
import {fyLogin} from "../india/smart-fyers.js";
import {additional,frames} from "../india/profiles.js";
import {indiaReads,login,type Access} from "../india/read.js";
import {master,type Venue} from "../india/master.js";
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
const registry=capabilityRegistry([...profiles,...additional,...cryptoProfiles,deltaIndia,...retailProfiles]);
type Grant={tenantId:string;memberId:string;accountId:string;expiresAt:number;display:boolean;retention:boolean};
type Inventory=Awaited<ReturnType<ReturnType<ReturnType<typeof upstoxReads>["reader"]>["account"]>>;
type CryptoAccount=ReturnType<ReturnType<typeof privateReads>["reader"]>["account"];
type RetailAccount=ReturnType<ReturnType<typeof retailReads>["account"]>;
type DeltaAccount=ReturnType<ReturnType<typeof deltaIndiaReads>["account"]>;
type Slot={owner:string;accountOnly?:{until:number;read:DeltaAccount|RetailAccount};publicData?:ReturnType<typeof market>;recent?:{key:string;until:number;read:ReturnType<CryptoAccount>};account:string;inventory?:{until:number;revision:number;read:Promise<{observedAt:number;data:Inventory}>};state?:string;until:number;sealed?:string;generation:string;market:ReturnType<typeof hints>;portfolio:ReturnType<typeof hints>};
const digest=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const deny=():never=>{throw new Unavailable(403,"broker_grant_required");};
function runtimeReadAllowed(env:NodeJS.ProcessEnv){
    const retail=retailReadFlags(env),delta=env.TA_DELTA_INDIA_PRODUCTION_READ==="1";
    return (environment:string)=>environment==="india-production"?delta:retailReadAllowed(environment,retail);
}

export function brokerConnections(env:NodeJS.ProcessEnv,origin:string,auth:ReturnType<typeof createSessionAuthority>,
    request:typeof fetch=fetch,now=Date.now,connect?:Parameters<typeof hints>[0],access?:WorkspaceAccess,sendBreeze=breezeGet,fenceDirectory=false){
    const router=express.Router(),runtimeAllowed=runtimeReadAllowed(env);
    let cache:ReturnType<typeof scopedCache>|undefined;
    const seenTokens=new Set<string>();
    const adapters:ReturnType<typeof mount>[]=[];
    try{for(const profile of [profiles[0]!,...additional,...cryptoProfiles,deltaIndia,...retailProfiles])adapters.push(
        mount(profile,env,origin,auth,request,now,connect,router,seenTokens,()=>cache??=scopedCache(env,"broker-read",now),access,sendBreeze,fenceDirectory));}
    catch(error){for(const a of adapters)a.close();cache?.close();throw error;}
    router.get("/",async(_req,res)=>{
        if(!res.locals.session.permissions.includes("catalog.read"))return res.status(403).json({code:"broker_grant_required"});
        const read=async()=>{
            const personal=await access?.load(res.locals.session,runtimeAllowed);
            const items=adapters.flatMap(a=>a.directory(res.locals.session,res.locals.token,personal));
            valid(futuresValid("BrokerDirectory",{items}));return {items};
        };
        try{res.json(fenceDirectory?await auth.withSession(res.locals.token,res.locals.session,read):await read());}
        catch(error){if(fenceDirectory&&error instanceof Error&&error.message==="unauthorized")return res.status(403).json({code:"broker_grant_required"});throw error;}
    });
    const finishFor=(provider:string)=>adapters.find(a=>a.provider===provider)!.finish;
    return {router,callback,finish:finishFor("upstox"),kiteFinish:finishFor("kite"),fyersFinish:finishFor("fyers"),
        close(){for(const a of adapters)a.close();cache?.close();}};
}

function mount(profile:BrokerOffering,env:NodeJS.ProcessEnv,origin:string,auth:ReturnType<typeof createSessionAuthority>,
    request:typeof fetch,now:()=>number,connect:Parameters<typeof hints>[0],router:express.Router,seenTokens:Set<string>,
    sharedCache:()=>ReturnType<typeof scopedCache>,access?:WorkspaceAccess,sendBreeze=breezeGet,fenceDirectory=false){
    const {provider,environment}=profile,upstox=provider==="upstox",dhan=provider==="dhan",sandbox=environment==="dhan-sandbox";
    const angel=provider==="angel",fyers=provider==="fyers";
    const crypto=Object.hasOwn(venues,environment)?environment as CryptoVenue:undefined;
    const delta=profile===deltaIndia,retail=retailProfiles.includes(profile),accountOnly=delta||retail;
    const runtimeAllowed=runtimeReadAllowed(env);
    const deltaEnabled=delta&&runtimeAllowed(environment)&&access?.deltaProductionRead===true&&access.ready;
    const retailEnabled=retail&&runtimeAllowed(environment)&&access?.ready===true&&retailReadAllowed(environment,access.retailProductionRead);
    const dormant=(delta&&!deltaEnabled)||(retail&&!retailEnabled);
    // Vault and router must agree; refuse save and decrypt too if either
    // production activation boundary is missing/off. This method only denies.
    if(dormant)access?.disableProductionProfile(environment);
    const load=(session:Session)=>access?.load(session,runtimeAllowed);
    const provisioned=accountOnly||dhan||angel||!!crypto;
    const route=crypto??(sandbox?"dhan-sandbox":provider);
    const prefix="TA_"+route.toUpperCase().replaceAll("-","_")+"_";
    const setting=(key:string)=>env[prefix+key];
    const enabled=!accountOnly&&setting("READ")==="1";
    const schema=retail?(provider==="groww"?"Groww":"Breeze"):delta?"DeltaIndia":crypto?venues[crypto].schema:angel?"Angel":fyers?"Fyers":upstox?"Broker":sandbox?"DhanSandbox":dhan?"Dhan":"Kite";
    const personalEnabled=access?.ready===true&&!dormant;
    const unavailable=():never=>{throw new Unavailable(503,"security_master_expired");};
    const catalogue=!upstox&&!crypto&&!accountOnly?(enabled||setting("MASTER")?master(environment as Venue,setting("MASTER")!,now):
        {available:()=>false,current:unavailable,search:unavailable,calendar:unavailable,resolve:unavailable,history:unavailable}):undefined;
    let grants:Grant[]=[];
    try{if(enabled)grants=JSON.parse(setting("GRANTS")??"[]");}
    catch{throw Error("Invalid broker grants");}
    const configuredApp={origin,clientId:setting("CLIENT_ID")??"",secret:setting("CLIENT_SECRET")??""};
    let angelHeaders:Record<string,string>|undefined;
    if(angel&&enabled){
        const local=setting("LOCAL_IP")??"",external=setting("PUBLIC_IP")??"",mac=setting("MAC")??"";
        valid(configuredApp.clientId&&isIP(local)&&isIP(external)&&/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(mac));
        angelHeaders={"X-ClientLocalIP":local,"X-ClientPublicIP":external,"X-MACAddress":mac};
    }
    if(enabled){
        valid(origin.startsWith("https://")&&(provisioned||configuredApp.clientId&&configuredApp.secret)&&Array.isArray(grants)&&grants.length>0&&grants.length<=32);
        for(const g of grants)valid(typeof g.accountId==="string"&&(crypto?/^[a-zA-Z0-9_-]{1,48}$/:/^[A-Z0-9_-]{1,32}$/).test(g.accountId)&&
            typeof g.memberId==="string"&&typeof g.tenantId==="string"&&Number.isSafeInteger(g.expiresAt)&&
            g.display===true&&g.retention===true&&grants.filter(x=>x.accountId===g.accountId||
            x.tenantId===g.tenantId&&x.memberId===g.memberId).length===1);
    }
    const vault=enabled?createCredentialCipher(setting("VAULT_KEY")):personalEnabled?createCredentialCipher(access!.sessionKey()):undefined;
    const tokens=new Map<string,string>();
    if(provisioned&&enabled){
        try{
            const supplied=JSON.parse(setting("TOKENS")??"{}");
            for(const g of grants){
                const row=supplied[g.accountId];
                const {token,expires,feedToken}=crypto?{token:row.apiKey,expires:row.expires,feedToken:row.secret}:row;
                if(crypto)valid(row.environment===environment&&typeof token==="string"&&/^[A-Za-z0-9_-]{16,128}$/.test(token));
                if(angel||crypto){
                    valid(typeof feedToken==="string"&&feedToken.length>=16&&!seenTokens.has(digest(feedToken)));
                    seenTokens.add(digest(feedToken));
                }
                valid(typeof token==="string"&&token.length>=16&&Number.isSafeInteger(expires)&&!seenTokens.has(digest(token)));
                seenTokens.add(digest(token));
                tokens.set(g.accountId,vault!.encryptText(JSON.stringify({token,expires,...(angel||crypto?{feedToken}:{})})));
            }
        }catch{throw Error(crypto?"Invalid or reused testnet keys":angel?"Invalid or reused Angel account token configuration":"Invalid or reused Dhan account token configuration");}
    }
    const cache=enabled||personalEnabled?sharedCache():undefined;
    const slots=new Map<string,Slot>(),blocked=new Map<string,number>();
    function drop(id:string){
        const slot=slots.get(id);slot?.publicData?.close();slot?.market.close();slot?.portfolio.close();slots.delete(id);
    }
    const owner=(s:Session)=>digest([s.tenantId,s.userId]);
    const invalidate=(s:Session,env:string)=>{
        if(env===environment||env==="*")for(const [id,slot] of slots)if(slot.owner===owner(s))drop(id);
    };
    access?.slots.add(invalidate);
    access?.conflicts.set(environment,(s,c)=>grants.some(g=>g.expiresAt>now()&&
        (g.accountId===c.accountId||g.tenantId===s.tenantId&&g.memberId===s.userId))||
        [c.token,c.feedToken,provider==="breeze"?c.secret:undefined].some(v=>v&&seenTokens.has(digest(v))));
    function dropExpired(){
        const at=now();
        if(accountOnly)for(const [key,until] of blocked)if(until<=at)blocked.delete(key);
        for(const [id,slot] of slots)if(slot.until<=at)drop(id);
    }
    const prune=setInterval(dropExpired,5000);
    prune.unref();
    function context(session:Session,token:string,settings?:Map<string,Personal>){
        if(dormant)return;
        // Expired grants disappear from lookup, so their slot IDs may no longer be derivable.
        dropExpired();
        const configured=grants.find(g=>g.expiresAt>now()&&g.tenantId===session.tenantId&&g.memberId===session.userId);
        const personal=configured?undefined:settings?.get(environment);
        if(personal&&access!.conflicts.get(environment)!(session,personal))return;
        const grant=configured??(personal?{tenantId:session.tenantId,memberId:session.userId,accountId:personal.accountId,
             expiresAt:personal.expires,display:true,retention:true}:undefined);
        const app=personal?{origin,clientId:personal.clientId??"",secret:personal.secret??""}:configuredApp;
        const headers=personal&&angel?{"X-ClientLocalIP":personal.localIp!,"X-ClientPublicIP":personal.publicIp!,"X-MACAddress":personal.mac!}:angelHeaders;
        if(!grant)return;
        const id=digest([provider,environment,grant.tenantId,grant.memberId,grant.accountId,token,session.sessionRevision,personal?.revision]);
        if(grant.expiresAt<=now()||!session.permissions.includes("account.read")||!session.permissions.includes("catalog.read")){
            drop(id);return;
        }
        if((slots.get(id)?.until??Infinity)<=now())drop(id);
        const slot=slots.get(id);
        const current=()=>slots.get(id)===slot&&!!slot&&slot.until>now()&&grant.expiresAt>now()&&Date.parse(session.expiresAt)>now();
        const fresh=async()=>current()&&(!personal||await access!.current(session,environment,personal.revision))&&current();
        // Production UID, app ID, token and credential revision are
        // user-controlled until verification. Use the authenticated member's
        // stable tenant-scoped identity for both attempts and cooldown, so
        // rotating credentials or claiming a victim UID cannot bypass or
        // transfer a member's limits. No credential material enters quota keys.
        const member=owner(session);
        const cooldown=accountOnly?member:grant.accountId;
        const budget={
            async take(category="account"){
                if(!await fresh())deny();
                const quotas=[ [1000,10,"all"],[60000,240,"all"],[1800000,950,"all"] ] as [number,number,string][];
                if(crypto||delta){
                    // Per environment across sessions and accounts. Conservative ceiling even for 20-weight reads.
                    quotas.splice(0,quotas.length,[1000,8,"all"],[60000,crypto==="bybit-testnet"?120:45,"all"]);
                }
                if(retail){
                    quotas.splice(0,quotas.length,[1000,8,"all"],[60000,60,"all"]);
                    if(provider==="breeze")quotas.push([86400000,4500,"daily"]);
                }
                if(angel||fyers){
                    quotas.push([86400000,angel?5000:20000,"daily"]);
                    if(category==="account")quotas.push([1000,6,"portfolio"]);
                }
                if(category==="quote")quotas.unshift([1000,1,category]);
                if(category==="history")quotas.unshift([1000,dhan?5:fyers?2:3,category]);
                if(angel&&category==="history")quotas.push([60000,120,category],[3600000,450,category]);
                if(dhan&&category==="history")quotas.push([86400000,100000,category]);
                const limited=()=>new Unavailable(429,"broker_rate_limited");
                if((blocked.get(cooldown)??0)>now())throw limited();
                if(accountOnly){
                    // Check member limits before using the aggregate provider
                    // budget. Failed pre-verification attempts have a smaller
                    // allowance, independent of saved keys, account claims,
                    // reconnects and sessions. Preserve headroom for another
                    // member's connect/read within the aggregate ceiling.
                    const memberQuotas:[number,number,string][]=[
                        [1000,6,"member"],[60000,20,"member"]
                    ];
                    if(!slot?.sealed)memberQuotas.unshift([1000,4,"verify"],[60000,10,"verify"]);
                    for(const [ms,limit,group] of memberQuotas){
                        if(!await cache!.allow([provider,environment,member,group,ms],limit,ms))throw limited();
                    }
                }
                for(const [ms,limit,group] of quotas){
                    const key=accountOnly?[provider,environment,"aggregate",group,ms]:
                        upstox?["upstox",grant.accountId,ms]:[provider,environment,app.clientId,group,ms];
                    if((blocked.get(cooldown)??0)>now()||!await cache!.allow(key,limit,ms))throw limited();
                }
                if(!await fresh())deny();
            },block:(seconds:number)=>blocked.set(cooldown,now()+seconds*1000)
        };
        const accountApi=retail?retailReads(provider,grant.accountId,app,request,now,budget,sendBreeze):
            delta?deltaIndiaReads(grant.accountId,request,now,budget):undefined;
        const api=crypto||accountOnly?undefined:upstox?upstoxReads(request,now,budget):indiaReads(environment as Venue,app,grant.accountId,catalogue!,request,now,budget,headers);
        const cryptoApi=crypto?privateReads(transport(crypto,request,now,budget),grant.accountId,now):undefined;
        return {grant,id,slot,current,api,cryptoApi,accountApi,budget,personal,app,fresh,owner:owner(session)};
    }
    const handler=(fn:(req:express.Request,res:express.Response)=>Promise<void>):express.RequestHandler=>async(req,res)=>{
        try{if(dormant)throw new Unavailable(403,"broker_profile_unavailable");await fn(req,res);}catch(e){
            if(e instanceof Unavailable)res.status(e.status).json({code:e.reason});
            else if(fenceDirectory&&e instanceof Error&&e.message==="unauthorized")res.status(403).json({code:"broker_grant_required"});
            else res.status(503).json({code:"broker_unavailable"});
        }
    };
    function directory(session:Session,token:string,personal?:Map<string,Personal>){
        if(dormant)return [];
        const ctx=context(session,token,personal);
        return (upstox?profiles:[profile]).map(p=>{
            const allowed=p.environment===environment&&!!ctx;
            const available=!catalogue||catalogue.available();
            const operations=crypto||accountOnly?[...profile.documented]:supported.filter(op=>(!sandbox||op!=="quotes")&&
                (available||!["search","calendar","quotes","history"].includes(op)));
            if(!sandbox&&!upstox&&!crypto&&!accountOnly){
                operations.push("portfolioStream");
                if(available)operations.push("marketStream");
            }
            return {...p,...registry.profile(p.provider,p.environment),enabled:allowed?operations:[],
                connection:!allowed?"unavailable":ctx?.slot?.sealed?"connected":"disconnected",
                expiresAt:allowed&&ctx?.slot?.sealed?ctx.slot.until:null};
        });
    }
    router.post("/"+route+"/connect",handler(async(req,res)=>{
        const ctx=context(res.locals.session,res.locals.token,await load(res.locals.session))??deny();
        if(!req.is("application/json")||!futuresValid(schema+"Connect",req.body))throw new Unavailable(422,"unsupported_profile");

        const state=randomBytes(32).toString("base64url");
        await auth.withSession(res.locals.token,res.locals.session,async()=>{
            for(const [id,slot] of slots)if(slot.owner===ctx.owner&&slot.account===ctx.grant.accountId)drop(id);
            if(slots.size>=32)throw new Unavailable(429,"connection_limit");
            slots.set(ctx.id,{owner:ctx.owner,account:ctx.grant.accountId,state,generation:randomUUID(),until:Math.min(now()+300000,ctx.grant.expiresAt,Date.parse(res.locals.session.expiresAt)),
                market:hints(connect,now),portfolio:hints(connect,now)});
        });
        if(provisioned){
            const pending=context(res.locals.session,res.locals.token,await load(res.locals.session))??deny();
            const verifier=pending.accountApi??pending.cryptoApi??pending.api;
            if(pending.slot?.state!==state||!verifier||!("verify" in verifier))return deny();
            try{
                const input=pending.personal?{token:pending.personal.token!,feedToken:pending.personal.feedToken,expires:pending.personal.expires}:JSON.parse(vault!.decryptText(tokens.get(pending.grant.accountId)!)) as Access;
                const access=await verifier.verify(input);
                await seal(pending,access,res);
            }catch(error){if(pending.current())drop(pending.id);throw error;}
            res.sendStatus(204);return;
        }
        res.json({authorizationUrl:fyers?fyLogin(ctx.app,state):upstox?authorize(ctx.app,state):login(ctx.app,state)});
    }));
    async function seal(ctx:NonNullable<ReturnType<typeof context>>,verified:Access,res:express.Response){
        await auth.withSession(res.locals.token,res.locals.session,async()=>{
            if(!await ctx.fresh())deny();
            if(ctx.personal)await access!.confirm(res.locals.session,environment,ctx.personal);
            if(!ctx.current())deny();
            const slot=ctx.slot!;
            slot.until=Math.min(ctx.grant.expiresAt,verified.expires,Date.parse(res.locals.session.expiresAt));
            slot.sealed=vault!.encryptText(JSON.stringify({id:ctx.id,...verified}));
            slot.state=undefined;
        });
    }
    if(environment==="dhan-read")router.post("/dhan/renew",handler(async(req,res)=>{
        const ctx=context(res.locals.session,res.locals.token,await load(res.locals.session))??deny(),slot=ctx.slot;
        if(ctx.personal||!slot?.sealed||!ctx.api||!("renew" in ctx.api)||setting("WEB_RENEWAL")!=="1")return deny();
        if(!req.is("application/json")||!futuresValid(schema+"Connect",req.body))throw new Unavailable(422,"unsupported_profile");
        const credential=JSON.parse(vault!.decryptText(slot.sealed));
        if(credential.id!==ctx.id||credential.expires<=now())return deny();
        slot.market.close();slot.portfolio.close();
        slots.set(ctx.id,{...slot,sealed:undefined,generation:randomUUID(),inventory:undefined,market:hints(connect,now),portfolio:hints(connect,now)});
        const next=context(res.locals.session,res.locals.token,await load(res.locals.session))??deny();
        try{
            if(!next.api||!("renew" in next.api))return deny();
            const refreshed=await next.api.renew(credential);
            if(!next.current())return deny();
            tokens.set(next.grant.accountId,vault!.encryptText(JSON.stringify(refreshed)));
            await seal(next,refreshed,res);
        }catch(error){if(next.current())drop(next.id);throw error;}
        res.sendStatus(204);
    }));
    router.post("/"+route+"/disconnect",handler(async(req,res)=>{
        const ctx=context(res.locals.session,res.locals.token,await load(res.locals.session))??deny();
        if(!req.is("application/json")||!futuresValid(schema+"Connect",req.body))throw new Unavailable(422,"unsupported_profile");
        if(fenceDirectory)await auth.withSession(res.locals.token,res.locals.session,async()=>{drop(ctx.id);});
        else drop(ctx.id);
        res.sendStatus(204);
    }));
    // This exact cross-site OAuth return checks the original TradeAstra session and
    // a one-use state. It never issues a TradeAstra session or follows a supplied URL.
    const finish=handler(async(req,res)=>{
        res.set({"Referrer-Policy":"no-referrer","Cache-Control":"private, no-store"});
        const token=cookie(req,"__Host-ta_session"),session=token&&await auth.readPassive(token);
        if(!session)return deny();
        const ctx=context(session,token,await load(session))??deny(),slot=ctx.slot;
        const {state}=req.query,code=fyers?req.query.auth_code:upstox?req.query.code:req.query.request_token;
        if(req.method!=="GET"||!slot?.state||slot.state!==state||typeof code!=="string"||!code||code.length>2048)return deny();
        slot.state=undefined;
        try{
            if(!ctx.api)return deny();
            const grant=await ctx.api.exchange(ctx.app,code,ctx.grant.accountId);
            await auth.withSession(token,session,async()=>{
                if(!await ctx.fresh())deny();
                if(ctx.personal)await access!.confirm(session,environment,ctx.personal);
                if(!ctx.current())deny();
                slot.until=Math.min(ctx.grant.expiresAt,grant.expires,Date.parse(session.expiresAt));
                slot.sealed=vault!.encryptText(JSON.stringify({id:ctx.id,...grant}));
            });
        }catch{if(ctx.current())drop(ctx.id);return deny();}
        res.redirect(303,"/integrations");
    });
    router.get("/"+route+"/read",handler(async(req,res)=>{
        const ctx=context(res.locals.session,res.locals.token,await load(res.locals.session))??deny(),slot=ctx.slot;
        if(!slot?.sealed)return deny();
        if(!futuresValid(crypto?"CryptoRead":schema+"Read",req.query))throw new Unavailable(422,"invalid_broker_query");
        const {resource,instrumentId,query,page="1",minutes="5",date=day(now())}=req.query as Record<string,string>;
        if(resource!=="account")catalogue?.current();
        const credential=JSON.parse(vault!.decryptText(slot.sealed));
        if(credential.id!==ctx.id||credential.expires<=now())deny();
        if(ctx.accountApi){
            res.set("Cache-Control","private, no-store");
            const prior=slot.accountOnly;
            const entry=prior&&prior.until>now()?prior:{until:Infinity,read:ctx.accountApi.account(credential)};
            slot.accountOnly=entry;
            try{
                const result=await entry.read;
                if(entry.until===Infinity)entry.until=now()+3000;
                await auth.withSession(res.locals.token,res.locals.session,async()=>{
                    if(!await ctx.fresh())deny();
                    const age=now()-result.observedAt;
                    const payload={...result,provider,environment,resource,stream:false,
                        freshness:age>=0&&age<15000?"fresh":"stale"};
                    valid(futuresValid(schema+"Observation",payload));
                    res.json(payload);
                });
            }catch(error){
                entry.until=0;
                if(error instanceof Unavailable&&error.reason==="reauthorization_required"&&ctx.current())drop(ctx.id);
                throw error;
            }
            return;
        }
        if(crypto){
            const symbol=(resource==="search"?query:instrumentId)!;
            const scope=[provider,environment,ctx.id,slot.generation];
            const publicData=slot.publicData??=market(crypto,request,now,ctx.budget);
            const load=(kind:string,ttl:number,item?:{key:string;revision:string})=>cache!.get(
                [...scope,kind,symbol,item?.revision,kind==="history"?minutes:""],
                Math.min(slot.until,now()+ttl),()=>publicData.load(kind,symbol,minutes,item));
            try{
                const listing=await load("search",120000);
                if(resource!=="search"&&(!Array.isArray(listing.data)||listing.data.length!==1))
                    throw new Unavailable(422,"unsupported_profile");
                if(!ctx.current())return deny();
                const account=async()=>{
                    const reader=ctx.cryptoApi!.reader(credential.token,credential.feedToken);
                    const revision=slot.portfolio.demand(reader.feed);
                    const key=digest([symbol,revision,listing.observedAt]);
                    const prior=slot.recent;
                    if(prior?.key===key&&prior.until>now())return prior.read;
                    if(prior?.until===Infinity)throw new Unavailable(429,"broker_rate_limited");
                    const entry={key,until:Infinity,read:reader.account(symbol,credential.expires)};
                    slot.recent=entry;
                    try{const result=await entry.read;entry.until=now()+3000;return result;}
                    catch(error){entry.until=0;throw error;}
                };
                const result=resource==="account"?await account():resource==="search"?listing:
                    await load(resource!,resource==="quote"?6000:30000,Array.isArray(listing.data)?listing.data[0]:undefined);
                await auth.withSession(res.locals.token,res.locals.session,async()=>{
                    if(!await ctx.fresh())deny();
                    const age=now()-result.observedAt;
                    const payload={...result,provider,environment,resource,stream:resource==="account"&&slot.portfolio.connected(),
                        freshness:resource==="account"||resource==="quote"?age>=0&&age<15000?"fresh":"stale":"historical"};
                    valid(futuresValid("CryptoObservation",payload));res.json(payload);
                });
            }catch(error){
                if(error instanceof Unavailable&&error.reason==="reauthorization_required"&&ctx.current())drop(ctx.id);
                throw error;
            }
            return;
        }
        const subscribe=(id:string)=>upstox||angel||fyers?undefined:()=>ctx.current()?
            frames(environment as Venue,id,ctx.grant.accountId,credential.token):[];
        if(!ctx.api)return deny();
        const api=ctx.api.reader(credential.token,credential.feedToken);
        const feed=async(channel:"market"|"portfolio")=>{
            try{return await api.feed(channel,instrumentId);}
            catch(e){
                if(e instanceof Unavailable&&e.reason==="reauthorization_required"&&ctx.current())drop(ctx.id);
                throw e;
            }
        };
        const scope=[provider,environment,ctx.id,slot.generation,resource];
        const cached=<T>(ttl:number,parts:unknown[],load:()=>Promise<T>)=>cache!.get([...scope,...parts],
            Math.min(slot.until,now()+ttl),async()=>({observedAt:now(),data:await load()}));
        async function read(){
            if(resource==="search")return cached(3600000,[query,page],async()=>api.search(query!,Number(page)));
            if(resource==="account"){
                // Keep financial data process-local, coalescing even slow reads.
                const revision=sandbox?0:slot!.portfolio.demand(()=>feed("portfolio"),"",subscribe(""))!;
                const prior=slot!.inventory;
                if(prior&&(prior.until===Infinity||prior.revision===revision&&prior.until>now()))return prior.read;
                const read=api.account().then(data=>({observedAt:data.observedAt,data}));
                const entry={revision,until:Infinity,read};
                slot!.inventory=entry;
                try{const result=await read;entry.until=now()+3000;return result;}
                catch(error){entry.until=0;throw error;}
            }
            const id=upstox?key(instrumentId):catalogue!.resolve(instrumentId!).item.id;
            if(resource==="quote"){
                const rev=slot!.market.demand(()=>feed("market"),id,subscribe(id));
                return cached(6000,[id,rev],()=>api.quote(id));
            }
            if(resource==="calendar")return cached(60000,[id,date],async()=>api.calendar(id,date));
            if(resource==="history"){
                // Full minute sessions can exceed the shared 64 KiB entry ceiling.
                if(minutes==="1")return {observedAt:now(),data:await api.history(id,date,1)};
                return cached(30000,[id,date,minutes],()=>api.history(id,date,Number(minutes)));
            }
            return deny();
        }
        try{
            const result=await read();
            if(resource!=="account")catalogue?.current();
            // Calendar windows can cross a boundary while metadata is cached.
            if(resource==="calendar"){
                const calendar=result.data as ReturnType<typeof import("./india.js").timing>;
                if(calendar.windows.length)calendar.state=calendar.windows.some(w=>w.start<=now()&&now()<w.end)?"open":"closed";
            }
            await auth.withSession(res.locals.token,res.locals.session,async()=>{
                if(!await ctx.fresh())deny();
                const at=resource==="quote"?(result.data as {at:number}).at:result.observedAt;
                const payload={...result,provider,environment,resource,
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
    return {provider,directory,finish,close(){access?.slots.delete(invalidate);access?.conflicts.delete(environment);clearInterval(prune);for(const id of slots.keys())drop(id);tokens.clear();}};
}
