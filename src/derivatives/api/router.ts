import {syntheticClassification} from "../../marketData/public/classification.js";
import express from "express";
import type { Request,Response,NextFunction } from "express";
import { validateContract } from "../../contracts/validation.js";
import { anchor,isMode } from "../../demo/profile.js";
import { demoCursors } from "../../demo/cursors.js";
import type { createSessionAuthority,Session } from "../../session/authority.js";
import { abs,decimal,format,SCALE } from "../../quantitative/decimal.js";
import { catalogue,references,resolveProfile,variants } from "../futuresProfiles.js";
import { policy } from "../futuresSignals.js";
import { createFuturesRunner,digest,type FuturesEvent } from "../futuresRunner.js";
import { createFuturesStore,type FuturesMode,type Projection } from "../store.js";
import { advanceLimit,labels,scenario,scenarios,supported,type Selection } from "./scenario.js";
import { futuresValid } from "./validation.js";

type Status={id:string;mode:FuturesMode;state:string;revision:string;cursor:number;total:number;cut:number;contractId:string;selection:Selection};
type Plan=Status&{events:FuturesEvent[]};
type Preview={previewId:string;revision:string;selection:Selection};
type Portfolio={state:"empty"|"ready";id?:string;mark?:string;projection:Projection|null;
    protection:{side:number;atr:string;stop:string;extreme:string;triggered:boolean}|null};

class HttpError extends Error { constructor(public status:number){super("futures_request_rejected");} }
const fail=(code:number):never=>{throw new HttpError(code);};
const identifier=(x:unknown)=>typeof x==="string"&&validateContract("Id",x)?x.toLowerCase():fail(422);
const input=<T>(req:Request,name:string):T=>{
    if(!req.is("application/json")||!futuresValid(name,req.body)||Object.keys(req.query).length) fail(422);
    return req.body as T;
};
const result=(res:Response,name:string,body:unknown,status=200)=>{
    if(!futuresValid(name,body)) fail(503);
    res.status(status).json(body);
};
const ifMatch=(req:Request)=>{
    const v=req.get("If-Match");
    if(!v) fail(428);
    if(!/^"\d{1,19}"$/.test(v)) fail(422);
    return v.slice(1,-1);
};
const mode=(req:Request):FuturesMode=>isMode(req.params.mode)?req.params.mode:fail(404);
const progress=(s:Status)=>({...s,progressPct:Math.floor(100*Math.min(s.total,s.cursor)/s.total)});
const familyLabels=["Trend Rider","Channel Breaker","Volatility Shield","Range Master"];

export function catalog(m:FuturesMode,classified=false) {
    return {mode:m,origin:"synthetic",autoAdvance:false,advanceLimit,
        references,contracts:catalogue.filter(p=>p.revision.endsWith(".1")).map(p=>({
            ...(classified?{classification:syntheticClassification(p)}:{}),
            contractId:p.revision,market:p.market,label:labels[p.product],kind:p.kind,settlementCurrency:p.settlementCurrency,
            tick:p.tick,lot:p.lot,multiplier:p.multiplier,priceDomain:p.priceDomain,leverage:[1],
            expiry:p.kind==="future"?p.expiry:null,strategies:variants.flatMap((v,i)=>supported(v,p)?[{
                version:v,label:familyLabels[i],directions:i===2?["long","flat"]:["long","short","flat"],
                parameters:Object.entries(policy).filter(([k])=>!["version","featureVersion"].includes(k))
                    .filter(([k])=>k!=="exitWindow"||i===1)
                    .filter(([k])=>!["entryZ","convergenceZ"].includes(k)||i===3)
                    .filter(([k])=>k!=="targetVol"||i===0||i===2)
                    .map(([key,value])=>({key,value:String(value),editable:false})),
            }]:[]),
        }))};
}

function display(p:Portfolio) {
    if(p.state==="empty") return {state:"empty",projection:null,protection:null};
    const v=p.projection!, q=v.perpetualRisk, spec=resolveProfile(v.revision);
    const mark=v.valuation==="fresh"?p.mark??null:null;
    const gross=mark===null?null:format(abs(decimal(mark)*decimal(spec.lot)*decimal(spec.multiplier))*BigInt(Math.abs(v.signedLots))/SCALE**2n);
    return {state:"ready",projection:{resourceId:p.id,contractId:v.revision,cut:v.cut,valuation:v.valuation,signedLots:v.signedLots,
        availableUSD:v.balance.available??"0",reservedUSD:v.balance.reserved??"0",collateralUSD:v.balance.collateral??"0",
        initialMarginUSD:q?.initialMarginUSD??v.balance.collateral??"0",maintenanceUSD:v.maintenanceUSD,
        stressExposureUSD:v.grossStressExposureUSD,markedGrossUSD:q?.grossUSD??gross,mark,index:q?.valuation==="fresh"?q.index:null,
        equityUSD:v.equityUSD,realizedUSD:v.realizedUSD,unrealizedUSD:v.unrealizedUSD,feeUSD:v.balance.fees??"0",
        fundingUSD:q?.fundingUSD??"0",liquidationEstimateUSD:q?.liquidationEstimateUSD??null,
        liquidationEstimateMethod:q?.liquidationEstimateMethod??null,liquidationState:q?.liquidationState??null,
        flatDeficitUSD:q?.flatDeficitUSD??null,stressedHeadroomUSD:q?.stressedHeadroomUSD??null,
        effectiveLeverage:q?.effectiveLeverage??null,marginUtilization:q?.marginUtilization??null,
        fundingStatus:q?.fundingStatus??null,nextFundingCut:q?.nextFundingCut??null},
        protection:p.protection?{...p.protection,side:p.protection.side===1?"long":"short"}:null};
}

export function futuresRouter(env:NodeJS.ProcessEnv,auth:ReturnType<typeof createSessionAuthority>) {
    const router=express.Router(), cursors=demoCursors();
    const stores={PAPER:createFuturesStore("PAPER",env),BACKTEST:createFuturesStore("BACKTEST",env)};
    async function context(res:Response,m:FuturesMode,permission:string) {
        const session=res.locals.session as Session, token=res.locals.token as string;
        if(!session.permissions.includes(permission)||!session.permissions.includes("research.read")) fail(403);
        const scope={tenantId:session.tenantId,accountId:anchor(session,m),mode:m};
        if(!await auth.authorize(token,scope)) fail(404);
        const actor={...scope,memberId:session.userId};
        const store=stores[m];
        return {m,actor,token,store,locked:<T>(work:()=>Promise<T>)=>auth.withSession(token,session,work)};
    }
    type Context=Awaited<ReturnType<typeof context>>;
    const key=(req:Request,c:Context,op:string)=>{
        const h=digest([c.actor,op,identifier(req.get("Idempotency-Key"))]);
        return h.slice(0,8)+"-"+h.slice(8,12)+"-4"+h.slice(13,16)+"-8"+h.slice(17,20)+"-"+h.slice(20,32);
    };
    const status=(c:Context,id:string)=>c.store.api<Status>(c.actor,"status",null,{id});
    const plan=(c:Context,id:string)=>c.store.api<Plan>(c.actor,"plan",null,{id});
    function profile(m:FuturesMode,selection:Selection) {
        try {return scenario(m,selection);} catch {return fail(422);}
    }
    function pages(req:Request,c:Context,id:string,type:string) {
        const limit=req.query.limit===undefined?25:typeof req.query.limit==="string"&&/^\d{1,2}$/.test(req.query.limit)?Number(req.query.limit):0;
        if(limit<1||limit>50||Object.keys(req.query).some(k=>k!=="cursor"&&k!=="limit")) fail(422);
        const binding=digest([c.token,c.actor,id,type]);
        const decoded=req.query.cursor===undefined?"0":cursors.read(req.query.cursor,binding);
        if(decoded===null||!/^\d{1,4}$/.test(decoded)||Number(decoded)>4000) fail(410);
        const offset=Number(decoded);
        return {offset,limit,next:(count:number)=>count>limit?cursors.issue(String(offset+limit),binding):null};
    }
    router.get("/:mode/catalogue",async(req,res)=>{
        const c=await context(res,mode(req),"catalog.read");
        result(res,"Catalogue",catalog(c.m,req.query.classification==="v1"));
    });
    router.get("/:mode/scenarios",async(req,res)=>{
        await context(res,mode(req),"catalog.read");
        result(res,"ScenarioPage",{items:scenarios});
    });
    router.get("/:mode/market-data",async(req,res)=>{
        const c=await context(res,mode(req),"catalog.read");
        const granted=await c.locked(()=>c.store.api<boolean>(c.actor,"entitlement",null));
        result(res,"Metadata",{items:granted?[{provider:"delta-india",environments:["production-public","testnet-public"],
            state:"metadata_only",redistribution:false,strategyEnrollment:false}]:[]});
    });
    router.get("/:mode/resources",async(req,res)=>{
        const c=await context(res,mode(req),"account.read");
        result(res,"Resources",{items:await c.locked(()=>c.store.api(c.actor,"list",null))});
    });
    router.post("/backtests",async(req,res)=>{
        const c=await context(res,"BACKTEST","research.run"), selection=input<Selection>(req,"Selection");
        const body=await c.locked(()=>c.store.api(c.actor,"submit",key(req,c,"submit"),{...profile(c.m,selection),selection}));
        result(res,"Receipt",body,202);
    });
    router.post("/paper/previews",async(req,res)=>{
        const c=await context(res,"PAPER","bot.manage"),selection=input<Selection>(req,"Selection");
        profile(c.m,selection);
        result(res,"Preview",await c.locked(()=>c.store.api(c.actor,"preview",key(req,c,"preview"),{selection})));
    });
    router.post("/paper/bots",async(req,res)=>{
        const c=await context(res,"PAPER","bot.manage"),previewId=identifier(input<{previewId:string}>(req,"Confirm").previewId),revision=ifMatch(req);
        const body=await c.locked(async()=>{
            const preview=await c.store.api<Preview|null>(c.actor,"previewRead",null,{previewId});
            if(!preview) return fail(404);
            const selection=preview.selection;
            return c.store.api(c.actor,"confirm",key(req,c,"confirm"),{...profile(c.m,selection),selection,previewId,revision});
        });
        result(res,"Receipt",body,202);
    });
    router.post("/paper/bots/:id/lifecycle",async(req,res)=>{
        const c=await context(res,"PAPER","bot.manage"),id=identifier(req.params.id);
        const {action}=input<{action:string}>(req,"Lifecycle");
        result(res,"Receipt",await c.locked(()=>c.store.api(c.actor,"lifecycle",key(req,c,"lifecycle"),{id,action,revision:ifMatch(req)})));
    });
    router.get("/:mode/resources/:id",async(req,res)=>{
        const c=await context(res,mode(req),"account.read"),body=await c.locked(()=>status(c,identifier(req.params.id)));
        res.set("ETag",'"'+body.revision+'"');
        result(res,"Status",progress(body));
    });
    const portfolio=(c:Context,id?:string)=>c.store.api<Portfolio>(c.actor,"portfolio",null,id?{id}:{});
    router.get("/paper/portfolio",async(_req,res)=>{
        const c=await context(res,"PAPER","account.read");
        result(res,"Portfolio",display(await c.locked(()=>portfolio(c))));
    });
    router.get("/:mode/resources/:id/portfolio",async(req,res)=>{
        const c=await context(res,mode(req),"account.read");
        result(res,"Portfolio",display(await c.locked(()=>portfolio(c,identifier(req.params.id)))));
    });
    router.post("/:mode/resources/:id/advance",async(req,res)=>{
        const m=mode(req),c=await context(res,m,m==="PAPER"?"bot.manage":"research.run"),id=identifier(req.params.id);
        const {fromCursor:from,count}=input<{fromCursor:number;count:number}>(req,"Advance");
        result(res,"Status",progress(await c.locked(async()=>{
            const window=await c.store.api<{from:number;through:number}>(c.actor,"advance",key(req,c,"advance"),{id,from,count});
            const current=await plan(c,id);
            const runner=createFuturesRunner(m,env,m==="BACKTEST"?current.events:undefined,c.store);
            const child={...c.actor,accountId:id};
            const deadline=performance.now()+5000;
            for(let cursor=Math.max(window.from,current.cursor);cursor<window.through&&performance.now()<deadline;cursor++)
                await runner.consume(child,current.events[cursor],cursor);
            return status(c,id);
        })));
    });
    router.post("/backtests/:id/cancel",async(req,res)=>{
        const c=await context(res,"BACKTEST","research.run"),id=identifier(req.params.id);
        input(req,"Empty");
        const final=await c.locked(async()=>{
            await c.store.api(c.actor,"cancel",key(req,c,"cancel"),{id});
            const p=await plan(c,id);
            if(p.state==="canceled") return p;
            const run=createFuturesRunner(c.m,env,p.events,c.store);
            await run.consume({...c.actor,accountId:id},{id:"api-cancel",source:"synthetic-raw.1",at:p.cut+1,
                revision:p.contractId,kind:"halt"},p.cursor);
            return status(c,id);
        });
        const {events:_events,...body}=final as Plan;
        result(res,"Status",progress(body));
    });
    router.get("/backtests/:id/result",async(req,res)=>{
        const c=await context(res,"BACKTEST","research.read"),id=identifier(req.params.id),page=pages(req,c,id,"equity");
        const {s,p,rows}=await c.locked(async()=>{
            const s=await status(c,id);
            if(s.state!=="complete"&&s.state!=="canceled") return fail(409);
            const p=await portfolio(c,id);
            const rows=await c.store.api<unknown[]>(c.actor,"equity",null,{id,offset:page.offset,limit:page.limit+1});
            return {s,p,rows};
        });
        result(res,"Result",{status:progress(s),portfolio:display(p),points:rows.slice(0,page.limit),nextCursor:page.next(rows.length)});
    });
    for(const op of ["fills","audit"] as const) router.get("/:mode/resources/:id/"+op,async(req,res)=>{
        const c=await context(res,mode(req),op==="audit"?"audit.read":"account.read"),id=identifier(req.params.id),page=pages(req,c,id,op);
        const rows=await c.locked(()=>c.store.api<unknown[]>(c.actor,op,null,{id,offset:page.offset,limit:page.limit+1}));
        result(res,op==="fills"?"FillPage":"AuditPage",{items:rows.slice(0,page.limit),nextCursor:page.next(rows.length)});
    });
    router.use((err:unknown,_req:Request,_res:Response,next:NextFunction)=>{
        const code=(err as {code?:string})?.code;
        const status=({P0404:404,P0409:409,P0412:412,P0429:429,"42501":404,"23505":409,"40001":409,"40P01":409} as Record<string,number>)[code??""];
        next(status?new HttpError(status):err);
    });
    return {router,close:()=>Promise.all(Object.values(stores).map(store=>store.close()))};
}
