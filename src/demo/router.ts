import express from "express";
import type {Request,Response} from "express";
import {randomUUID} from "node:crypto";
import {validateContract} from "../contracts/validation.js";
import type {createSessionAuthority,Session} from "../session/authority.js";
import {syntheticSpot} from "../marketData/syntheticSpot.js";
import {createBacktest} from "../backtest/engine.js";
import {replayStore} from "../backtest/store.js";
import {syntheticExperiment} from "../backtest/synthetic.js";
import {hash} from "../backtest/manifest.js";
import {paperOperator,paperWorker} from "../paper/store.js";
import {forwardEngine} from "../paper/engine.js";
import {configHash,strategy,policy} from "../paper/config.js";
import {anchor,capabilityId,events,experiment,draftTerms,iso,isMode,matchingDraft,measured,strategyProfile,type Mode} from "./profile.js";
import {demoStore,type CommandRow,type PaperRead} from "./store.js";
import {demoCursors} from "./cursors.js";
import {bot,operation,portfolio,protection,runResult,type Scope} from "./projections.js";

export const permissions=["picks.read","notifications.manageOwn","operation.read","strategy.read","research.run","research.read","bot.manage","audit.read"];
class DemoError extends Error { constructor(public status:number) {super("demo_request_rejected");} }
const fail=(status:number):never=>{throw new DemoError(status);};
const json=(res:Response,schema:string,body:unknown,status=200)=>{
    if(!validateContract(schema,body)) fail(503);
    res.status(status).json(body);
};
const validLimit=(value:unknown)=>typeof value==="string"&&/^\d{1,3}$/.test(value)&&Number(value)>=1&&Number(value)<=200;
const id=(input:unknown)=>typeof input==="string"&&validateContract("Id",input)?input.toLowerCase():fail(422);
const body=(req:Request,schema:string)=>{
    if(!req.is("application/json")||!validateContract(schema,req.body)) fail(422);
    return req.body as Record<string,unknown>;
};
function version(req:Request) {
    const value=req.get("If-Match");
    if(!value) return fail(428);
    if(!/^"\d{1,19}"$/.test(value)) return fail(422);
    return value.slice(1,-1);
}
function scopedId(scope:Scope,user:string,key:string,command:string) {
    const h=hash([scope,user,key,command]);
    return h.slice(0,8)+"-"+h.slice(8,12)+"-4"+h.slice(13,16)+"-8"+h.slice(17,20)+"-"+h.slice(20,32);
}
type RunHeader={state:"queued"|"running"|"complete"|"failed"|"canceled";cursor:number;runHash:string;updatedAt:string};

type StagedDemoPorts={replay:ReturnType<typeof replayStore>;stores:Record<Mode,ReturnType<typeof demoStore>>;authorizePortfolio?:(token:string,session:Session)=>Promise<boolean>};
export async function demoRouter(env:NodeJS.ProcessEnv,auth:ReturnType<typeof createSessionAuthority>,staged?:StagedDemoPorts) {
    const router=express.Router(),replay=staged?staged.replay:replayStore(env,true),operator=staged?undefined:paperOperator(env,true),worker=staged?undefined:paperWorker(env,true);
    const stores=staged?staged.stores:{PAPER:demoStore(env,"PAPER"),BACKTEST:demoStore(env,"BACKTEST")};
    const fixture=await syntheticExperiment(),holder=randomUUID(),active=new Set<string>(),cursors=demoCursors();
    const feed=[...events,{kind:"disconnect",id:"demo-feed-exhausted",availableAt:events.at(-1)!.availableAt+1} as const];
    const binding=(ctx:{token:string;scope:Scope},operation:string)=>hash([ctx.token,ctx.scope,operation]);
    function principal(res:Response,permission:string):Session {
        const session=res.locals.session as Session;
        if(!session.permissions.includes(permission)||!session.permissions.includes("research.read")) fail(403);
        return session;
    }
    function signed<T>(res:Response,work:()=>Promise<T>) {
        return auth.withSession(res.locals.token,res.locals.session,work);
    }
    async function command(res:Response,actor:Parameters<typeof stores.PAPER.command>[0],op:string,id:string,digest:string,body:unknown) {
        for(let attempt=0;;attempt++){
            try {return await signed(res,()=>stores.PAPER.command(actor,op,id,digest,body));}
            catch(error){
                if(attempt>=2||!["40001","40P01"].includes((error as {code?:string}).code??"")) throw error;
            }
        }
    }
    function mode(req:Request):Mode {return isMode(req.params.mode)?req.params.mode:fail(404);}
    async function authorize(res:Response,permission:string,mode:Mode,accountId?:string) {
        const session=principal(res,permission);
        const scope={tenantId:session.tenantId,accountId:accountId??anchor(session,mode),mode};
        const token=res.locals.token as string;
        if(!await auth.authorize(token,scope)) fail(404);
        return {scope,actor:{tenantId:scope.tenantId,accountId:scope.accountId,memberId:session.userId},token};
    }
    async function paper(req:Request,res:Response,permission="account.read") {
        if(mode(req)!=="PAPER") fail(404);
        const actor=await authorize(res,permission,"PAPER",id(req.params.accountId));
        if(actor.scope.accountId!==anchor(res.locals.session,"PAPER")) fail(404);
        return actor;
    }
    async function capability(context:Awaited<ReturnType<typeof authorize>>) {
        const page=await auth.capabilities(context.token,context.scope.mode,context.scope.accountId);
        if(!page.items.some(item=>item.capabilityId===capabilityId(context.scope.mode)&&item.revision==="1"&&item.dataEligible)) fail(404);
    }
    async function replayHeader(res:Response,permission:string,runId:string) {
        const ctx=await authorize(res,permission,"BACKTEST",runId);
        const row=await stores.BACKTEST.read<RunHeader|null>(ctx.actor,"run",runId);
        if(!row) return fail(404);
        return {...ctx,row};
    }
    function accepted(res:Response,row:CommandRow,scope:Scope,state?:string) {
        const value=operation(row,scope,state);
        res.location("/api/v1/operations/"+value.operationId);
        json(res,"Operation",value,202);
    }
    router.get("/demo/profile",async(_req,res)=>{
        const ctx=await authorize(res,"research.read","BACKTEST");
        await capability(ctx);
        res.json({experiment,paperAccountId:anchor(res.locals.session,"PAPER"),paperDraft:{name:"Synthetic Trend Rider",...draftTerms}});
    });
    router.get("/modes/:mode/instruments",async(req,res)=>{
        const ctx=await authorize(res,"catalog.read",mode(req));
        await capability(ctx);
        const {q,market,providerId,cursor,limit}=req.query;
        if(cursor!==undefined) fail(410);
        if((limit!==undefined&&!validLimit(limit))||Object.keys(req.query).some(k=>!["q","market","providerId","limit"].includes(k))||
            [q,market,providerId].some(value=>value!==undefined&&typeof value!=="string")) fail(422);
        json(res,"InstrumentPage",{items:(!q||syntheticSpot.label.toLowerCase().includes(String(q).toLowerCase()))&&
            (!market||market==="crypto")&&(!providerId||providerId==="fixture")?[syntheticSpot]:[]});
    });
    router.get("/modes/:mode/strategies{/:strategyVersionId}",async(req,res)=>{
        const ctx=await authorize(res,"strategy.read",mode(req));
        await capability(ctx);
        if(req.query.cursor!==undefined) fail(410);
        if(Object.keys(req.query).some(k=>k!=="limit")||req.query.limit!==undefined&&!validLimit(req.query.limit)) fail(422);
        if(req.params.strategyVersionId!==undefined) {
            if(id(req.params.strategyVersionId)!==strategyProfile.strategyVersionId) fail(404);
            return json(res,"Strategy",strategyProfile);
        }
        json(res,"StrategyPage",{items:[strategyProfile]});
    });
    router.get("/modes/:mode/accounts/:accountId/strategies/:strategyVersionId/eligibility",async(req,res)=>{
        const ctx=await authorize(res,"account.read",mode(req),id(req.params.accountId));
        await capability(ctx);
        const eligible=req.params.strategyVersionId===strategyProfile.strategyVersionId&&
            req.query.specId===syntheticSpot.specId&&req.query.timeframe==="1d";
        json(res,"Eligibility",{eligible,issues:eligible?[]:[{pointer:"",code:"unsupported_profile",message:"Synthetic CR-01 daily profile required"}],
            capabilityRevision:"1",checkedAt:iso(Date.now())});
    });
    router.post("/backtests",async(req,res)=>{
        const ctx=await authorize(res,"research.run","BACKTEST");
        await capability(ctx);
        const input=body(req,"Experiment");
        const requestHash=hash(input);
        const rid=scopedId(ctx.scope,ctx.actor.memberId,id(req.get("Idempotency-Key")),"submitBacktest");
        const actor={...ctx.actor,accountId:rid};
        const runScope={...ctx.scope,accountId:rid};
        const exists=await auth.authorize(ctx.token,runScope);
        if(!exists&&requestHash!==hash(experiment)) fail(422);
        if(!exists) {
            try {
                await signed(res,()=>createBacktest(replay,actor,rid,rid,fixture.manifest,fixture.events,
                    stores.BACKTEST.enrollment(ctx.scope.accountId,input,requestHash)));
            } catch(error) {
                const code=(error as {code?:string}).code;
                if(!["23505","40001"].includes(code??"")||!await auth.authorize(ctx.token,runScope)) throw error;
            }
        }
        const row=await stores.BACKTEST.read<CommandRow|null>(actor,"operation",rid);
        if(!row) return fail(404);
        if(row.digest!==requestHash) fail(409);
        accepted(res,row,{...ctx.scope,accountId:rid},"accepted");
    });
    router.get("/operations/:operationId",async(req,res)=>{
        const oid=id(req.params.operationId),session=principal(res,"operation.read"),token=res.locals.token;
        const backScope={tenantId:session.tenantId,mode:"BACKTEST" as const,accountId:oid};
        if(await auth.authorize(token,backScope)){
            const {scope,actor,row}=await replayHeader(res,"operation.read",oid);
            const cmd=await stores.BACKTEST.read<CommandRow|null>(actor,"operation",oid);
            if(!cmd) return fail(404);
            const state={queued:"accepted",running:"running",complete:"succeeded",failed:"failed",canceled:"failed"}[row.state];
            return json(res,"Operation",{...operation(cmd,scope,state),updatedAt:iso(Date.parse(row.updatedAt))});
        }
        const ctx=await authorize(res,"operation.read","PAPER");
        const row=await stores.PAPER.read<CommandRow|null>(ctx.actor,"operation",oid);
        if(!row) return fail(404);
        json(res,"Operation",operation(row,ctx.scope));
    });
    router.get("/backtests/:runId",async(req,res)=>{
        const runId=id(req.params.runId),{scope,row}=await replayHeader(res,"research.read",runId);
        json(res,"Run",{runId,scope,state:row.state,progressPct:row.state==="complete"?100:Math.floor(100*row.cursor/events.length),
            experiment,runHash:row.runHash,asOf:iso(Date.parse(row.updatedAt))});
    });
    router.get("/backtests/:runId/result",async(req,res)=>{
        const runId=id(req.params.runId),ctx=await replayHeader(res,"research.read",runId);
        const cursorBinding=binding(ctx,"result");
        const raw=req.query.cursor===undefined?"0":cursors.read(req.query.cursor,cursorBinding);
        if(raw===null||!/^\d{1,4}$/.test(raw)||Number(raw)>=events.length) fail(410);
        if(Object.keys(req.query).some(k=>k!=="cursor"&&k!=="limit")||
            req.query.limit!==undefined&&!validLimit(req.query.limit)) fail(422);
        const limit=Number(req.query.limit??50),offset=Number(raw);
        const value=await replay.result(ctx.actor,runId);
        if(!value?.result||!value.resultHash) return fail(409);
        const next=offset+limit;
        json(res,"RunResult",{...runResult(ctx.scope,value.result,value.resultHash,offset,limit),
            ...(next<value.result.curve.length?{nextCursor:cursors.issue(String(next),cursorBinding)}:{})});
    });
    router.post("/modes/:mode/accounts/:accountId/bot-previews",async(req,res)=>{
        const ctx=await paper(req,res,"bot.manage");
        await capability(ctx);
        const input=body(req,"BotDraft");
        if(!matchingDraft(input)) fail(422);
        if(Object.keys(req.query).length) fail(422);
        const cid=randomUUID();
        const draftHash=hash(input),row=await command(res,ctx.actor,"previewBot",cid,draftHash,input);
        json(res,"Preview",{scope:ctx.scope,eligible:true,issues:[],estimate:measured(null,iso(Date.now())),accountVersion:String(row.version),
            policyRevision:"1",capabilityRevision:"1",draftHash,expiresAt:iso(Date.parse(row.expires_at)),previewId:cid});
    });
    router.post("/modes/:mode/accounts/:accountId/bots",async(req,res)=>{
        const ctx=await paper(req,res,"bot.manage");
        await capability(ctx);
        const input=body(req,"Confirm"),revision=version(req);
        const cid=scopedId(ctx.scope,ctx.actor.memberId,id(req.get("Idempotency-Key")),"confirmBot");
        const row=await command(res,ctx.actor,"confirmBot",cid,hash([input,revision]),
            {...input,revision,configHash,params:strategy.params,policy});
        accepted(res,row,ctx.scope);
    });
    router.post("/modes/:mode/accounts/:accountId/bots/:botId/lifecycle",async(req,res)=>{
        const ctx=await paper(req,res,"bot.manage");
        const input={desired:body(req,"Lifecycle").desired,botId:id(req.params.botId),revision:version(req)};
        if(input.desired==="running") await capability(ctx);
        const cid=scopedId(ctx.scope,ctx.actor.memberId,id(req.get("Idempotency-Key")),"setBotState");
        accepted(res,await command(res,ctx.actor,"setBotState",cid,hash(input),input),ctx.scope);
    });
    async function projection(ctx:Awaited<ReturnType<typeof paper>>) {
        return stores.PAPER.read<PaperRead|null>(ctx.actor,"paper");
    }
    router.get("/modes/:mode/accounts/:accountId/bots{/:botId}",async(req,res)=>{
        const ctx=await paper(req,res),data=await projection(ctx);
        if(req.query.cursor!==undefined) fail(410);
        if(Object.keys(req.query).some(k=>k!=="limit")||req.query.limit!==undefined&&!validLimit(req.query.limit)) fail(422);
        if(req.params.botId!==undefined){
            if(!data||id(req.params.botId)!==data.status.botId) return fail(404);
            res.set("ETag",'"'+data.status.revision+'"');
            return json(res,"Bot",bot(data,ctx.scope));
        }
        json(res,"BotPage",{items:data?[bot(data,ctx.scope)]:[]});
    });
    router.get("/modes/:mode/accounts/:accountId/portfolio",async(req,res)=>{
        const ctx=await paper(req,res),data=await projection(ctx);
        // Read only; the staged API rechecks current authority after the
        // dedicated scoped database read, without holding a session lock
        // through that read. Revocation must not disclose a stale projection.
        if(staged?.authorizePortfolio&&!await staged.authorizePortfolio(ctx.token,res.locals.session)) return fail(403);
        if(!data) return fail(404);
        json(res,"Portfolio",portfolio(data,ctx.scope));
    });
    router.get("/modes/:mode/accounts/:accountId/risk/protection",async(req,res)=>{
        const ctx=await paper(req,res),data=await projection(ctx);
        if(!data) return fail(404);
        json(res,"Protection",protection(data));
    });
    async function page(req:Request,res:Response,ctx:Awaited<ReturnType<typeof authorize>>,
        op:"fills"|"reservations"|"audit",schema:string,key:string,dateKey?:string) {
        const {cursor,limit}=req.query,n=limit===undefined?50:Number(limit);
        if(limit!==undefined&&!validLimit(limit)||Object.keys(req.query).some(k=>k!=="limit"&&k!=="cursor")) fail(422);
        const cursorBinding=binding(ctx,op);
        let at:string|null=null,after:string|null=null;
        if(cursor!==undefined){
            const value=cursors.read(cursor,cursorBinding);
            if(value===null) return fail(410);
            const parts=value.split("|");
            if(parts.length!==(dateKey?2:1)||!validateContract("Id",parts[0])||dateKey&&!validateContract("Utc",parts[1])) return fail(410);
            after=parts[0]!;at=parts[1]??null;
        }
        const items=await stores[ctx.scope.mode].read<Record<string,string>[]>(ctx.actor,op,after,at,n+1);
        const last=items[n-1];
        json(res,schema,{items:items.slice(0,n),...(items.length>n&&last?{nextCursor:cursors.issue(last[key]+(dateKey?"|"+last[dateKey]:""),cursorBinding)}:{} )});
    }
    router.get("/backtests/:runId/fills",async(req,res)=>
        page(req,res,await replayHeader(res,"research.read",id(req.params.runId)),"fills","FillPage","fillId","recordedAt"));
    router.get("/modes/:mode/accounts/:accountId/fills",async(req,res)=>
        page(req,res,await paper(req,res),"fills","FillPage","fillId","recordedAt"));
    async function ledger(req:Request,res:Response,permission:string) {
        return mode(req)==="PAPER"?paper(req,res,permission):replayHeader(res,permission,id(req.params.accountId));
    }
    router.get("/modes/:mode/accounts/:accountId/risk/reservations",async(req,res)=>
        page(req,res,await ledger(req,res,"account.read"),"reservations","ReservationPage","reserveId"));
    router.get("/modes/:mode/accounts/:accountId/audit",async(req,res)=>
        page(req,res,await ledger(req,res,"audit.read"),"audit","AuditPage","auditId","at"));

    // Explicit demo pump. The durable cursor is authoritative. The HTTP request
    // supplies a bounded amount of worker time and cannot select market facts.
    async function bounded(ctx:Awaited<ReturnType<typeof authorize>>,req:Request,work:(count:number,ack:boolean,deadline:number)=>Promise<unknown>) {
        if(!req.is("application/json")) return fail(422);
        const {count,acknowledgeGaps=false}=req.body??{};
        if(!Number.isInteger(count)||count<1||count>64||typeof acknowledgeGaps!=="boolean"||
            Object.keys(req.body).some(k=>k!=="count"&&k!=="acknowledgeGaps")) return fail(422);
        const key=ctx.scope.mode+":"+ctx.scope.accountId;
        if(active.size>=2||active.has(key)) return fail(429);
        active.add(key);
        try {return await work(count,acknowledgeGaps,performance.now()+8000);} finally {active.delete(key);}
    }
    router.post("/demo/backtests/:runId/advance",async(req,res)=>{
        const rid=id(req.params.runId),ctx=await replayHeader(res,"research.run",rid);
        const result=await bounded(ctx,req,async(count,_ack,deadline)=>{
            if(!["queued","running"].includes(ctx.row.state)) return {state:ctx.row.state,cursor:ctx.row.cursor};
            const engine=await createBacktest(replay,ctx.actor,rid,rid,fixture.manifest,fixture.events,async()=>{});
            const epoch=await signed(res,()=>replay.claim(ctx.actor,rid,holder));
            if(!epoch) return fail(409);
            let cursor=ctx.row.cursor;
            for(let i=0;i<count&&performance.now()<deadline;i++){
                if(!await auth.authorize(ctx.token,ctx.scope)) return fail(404);
                const step=await signed(res,()=>engine.advance(holder,epoch));
                if(step.done===true) return {state:step.result.status,cursor};
                cursor=step.cursor;
            }
            return {state:"running",cursor};
        });
        res.json(result);
    });
    router.post("/demo/paper/:accountId/advance",async(req,res)=>{
        const ctx=await authorize(res,"bot.manage","PAPER",id(req.params.accountId));
        if(ctx.scope.accountId!==anchor(res.locals.session,"PAPER")) fail(404);
        if(!worker||!operator)return fail(503); // staged API never owns the forward worker
        await capability(ctx);
        const result=await bounded(ctx,req,async(count,ack,deadline)=>{
            let data=await projection(ctx);
            if(!data) return fail(404);
            const epoch=await signed(res,()=>worker.claim(ctx.actor,holder));
            if(!epoch) return fail(409);
            let now=data.clock;
            const engine=forwardEngine(worker,ctx.actor,()=>now);
            for(let i=0;i<count&&performance.now()<deadline;i++){
                if(!await auth.authorize(ctx.token,ctx.scope)) return fail(404);
                const event=feed[data!.status.cursor];
                if(!event) break;
                now=event.availableAt;
                await signed(res,()=>engine.advance(holder,epoch,data!.status.cursor+1,event));
                data=await projection(ctx);
                if(ack&&data!.status.gap&&data!.status.lifecycle==="running"&&event.kind==="quote")
                    await signed(res,()=>operator.command(ctx.actor,"resume",data!.status.revision,now));
            }
            return {cursor:data!.status.cursor,exhausted:data!.status.cursor===feed.length};
        });
        res.json(result);
    });
    router.use((err:unknown,_req:Request,_res:Response,next:express.NextFunction)=>{
        const code=(err as {code?:string})?.code;
        const status=code?({P0412:412,P0404:404,"42501":404,"23505":409,"40001":409,"40P01":409} as Record<string,number>)[code]:undefined;
        next(status?new DemoError(status):err);
    });
    return {router,close:()=>Promise.all([replay.close(),worker?.close(),operator?.close(),stores.PAPER.close(),stores.BACKTEST.close()])};
}
