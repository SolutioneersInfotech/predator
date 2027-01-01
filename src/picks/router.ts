import {spotBoardRouter} from "./intelligence/onchain/router.js";
import {intelligenceRouter} from "./intelligence/router.js";
import {discoveryRouter} from "./discovery.js";
import {labBoard,type LabCheckpoint} from "./labBoard.js";
import type {identityDirectory} from "../runtime/directory.js";
import {notificationRouter} from "./notifications.js";
import {intervals,type Resolution} from "../marketData/public/provider.js";
import {catalogue,variants} from "../derivatives/futuresProfiles.js";
import {pickChartFrame} from "./chart.js";
import {digest} from "../derivatives/futuresRunner.js";
import express from "express";
import {timingSafeEqual} from "node:crypto";
import type {createSessionAuthority,Session} from "../session/authority.js";
import {createFuturesStore} from "../derivatives/store.js";
import {anchor} from "../demo/profile.js";
import {futuresValid} from "../derivatives/api/validation.js";
import {eventKinds,simulatedPlans} from "./plans.js";

type Plan=ReturnType<typeof simulatedPlans>[number];
type Board={items:Plan[];notifications:Array<{id:string;read:boolean}>;subscribed:boolean};
export function picksRouter(env:NodeJS.ProcessEnv,auth:ReturnType<typeof createSessionAuthority>,directory?:ReturnType<typeof identityDirectory>,staged?:{
    store:ReturnType<typeof createFuturesStore>;spot:NonNullable<Parameters<typeof spotBoardRouter>[2]>;intelligence:NonNullable<Parameters<typeof intelligenceRouter>[2]>;
}){
    if(staged&&(!staged.store||!staged.spot||!staged.intelligence))throw Error("Staged picks unavailable");
    const store=staged?staged.store:createFuturesStore("PAPER",env),router=express.Router();
    let plans:Plan[]|undefined;
    const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const exact=(b:unknown,keys:string[])=>!!b&&typeof b==="object"&&!Array.isArray(b)&&Object.keys(b).sort().join(",")===[...keys].sort().join(",");
    const fail=(res:express.Response,status:number)=>res.status(status).json({code:"picks_unavailable"});
    const status=(error:unknown)=>{const code=(error as {code?:string})?.code;return code==="42501"?403:code==="22023"||code==="22P02"?422:code==="55P03"?409:503;};
    const spot=spotBoardRouter(env,auth,staged?.spot);
    router.use("/intelligence/spot",spot.router);
    const intelligence=intelligenceRouter(env,auth,staged?.intelligence);
    router.use("/intelligence",intelligence.router);
    router.use("/discovery",discoveryRouter(auth));
    router.all("/lab",async(req,res)=>{
        const session=res.locals.session as Session,token=res.locals.token as string;
        const scope={mode:"PAPER" as const,tenantId:session.tenantId,accountId:anchor(session,"PAPER")};
        const actor={...scope,memberId:session.userId};
        const proof=Buffer.from(req.get("X-CSRF-Token")??""),expected=Buffer.from(session.csrfToken);
        if(!session.permissions.includes("picks.read")||proof.length!==expected.length||!timingSafeEqual(proof,expected)||!await auth.authorize(token,scope))return fail(res,403);
        if(req.method!=="GET")return fail(res,405);
        const {view="current",cursor}=req.query;
        if(Object.keys(req.query).some(k=>!["view","cursor"].includes(k))||typeof view!=="string"||!['current','history'].includes(view)||
           cursor!==undefined&&(typeof cursor!=="string"||!/^\d{1,3}:\d{1,3}$/.test(cursor)))return fail(res,422);
        const enabled=env.TA_SYNTHETIC_PICKS==="1";
        try{
            const checkpoint=enabled?await auth.withSession(token,session,()=>store.labReplay<LabCheckpoint>(actor,"read"),scope.accountId):undefined;
            const result=labBoard(enabled,checkpoint,view as "current"|"history",cursor as string|undefined);
            return futuresValid("LabReplayBoard",result)?res.json(result):fail(res,503);
        }catch(error){
            if(error instanceof Error&&error.message==="lab_cursor_changed")return fail(res,410);
            if(error instanceof Error&&error.message==="invalid_lab_cursor")return fail(res,422);
            if((error as {code?:string}).code==="42501")return res.status(403).json({code:"lab_primary_workspace_required"});
            return fail(res,status(error));
        }
    });
    router.all("/settings",async(req,res)=>{
        const session=res.locals.session as Session,token=res.locals.token as string;
        const scope={mode:"PAPER" as const,tenantId:session.tenantId,accountId:anchor(session,"PAPER")};
        const actor={...scope,memberId:session.userId};
        const proof=Buffer.from(req.get("X-CSRF-Token")??""),expected=Buffer.from(session.csrfToken);
        if(!session.permissions.includes("picks.read")||proof.length!==expected.length||!timingSafeEqual(proof,expected)||!await auth.authorize(token,scope))return fail(res,403);
        const body=req.body;
        let action:"list"|"enable"|"pause"|"disable"="list";
        if(req.method==="POST"){
            if(!req.is("application/json")||!exact(body,["action","scanIds"])||
                !["enable","pause","disable"].includes(body.action)||!Array.isArray(body.scanIds)||body.scanIds.length<1||
                body.scanIds.length>16||new Set(body.scanIds).size!==body.scanIds.length||body.scanIds.some((id:unknown)=>typeof id!=="string"||!uuid.test(id)))return fail(res,422);
            action=body.action;
            if(action==="enable"&&env.TA_MARKET_PICKS!=="1")return fail(res,409);
        }else if(req.method!=="GET")return fail(res,405);
        if(Object.keys(req.query).length)return fail(res,422);
        try{
            const scans=await auth.withSession(token,session,()=>store.marketSettings<unknown[]>(actor,action,action==="list"?{}:{scanIds:body.scanIds}),scope.accountId);
            const result={featureEnabled:env.TA_MARKET_PICKS==="1",reason:!scans.length?"no_approved_rights":env.TA_MARKET_PICKS!=="1"?"scanner_disabled":null,scans};
            return futuresValid("MarketPickSettings",result)?res.json(result):fail(res,503);
        }catch(error){return fail(res,status(error));}
    });
    router.all("/permissions",async(req,res)=>{
        const session=res.locals.session as Session,token=res.locals.token as string;
        if(!directory)return fail(res,503);
        const proof=Buffer.from(req.get("X-CSRF-Token")??""),expected=Buffer.from(session.csrfToken);
        if(proof.length!==expected.length||!timingSafeEqual(proof,expected))return fail(res,403);
        const body=req.body;
        if(Object.keys(req.query).length)return fail(res,422);
        if(req.method==="POST"){
            if(!req.is("application/json")||!exact(body,["action","memberId","profileId"])||
                !["preview","assign","revoke"].includes(body.action)||typeof body.memberId!=="string"||!uuid.test(body.memberId)||
                typeof body.profileId!=="string"||!/^[a-z0-9-]{1,40}$/.test(body.profileId))return fail(res,422);
            if(body.memberId.toLowerCase()===session.userId.toLowerCase())return fail(res,403);
        }else if(req.method!=="GET")return fail(res,405);
        try{
            const result=await auth.withSession(token,session,()=>directory.profileControl(session.tenantId,session.userId,req.method==="GET"?"status":body.action,req.method==="GET"?{}:{memberId:body.memberId,profileId:body.profileId}));
            return futuresValid(req.method==="GET"?"WorkspaceProfileSettings":"WorkspaceProfileResult",result)?res.json(result):fail(res,503);
        }catch(error){return fail(res,status(error));}
    });
    router.all(["/","/market-data"],async(req,res)=>{
        const session=res.locals.session as Session,token=res.locals.token as string;
        const scope={mode:"PAPER",tenantId:session.tenantId,accountId:anchor(session,"PAPER")};
        const actor={...scope,memberId:session.userId};
        const fail=(status:number)=>res.status(status).json({code:"picks_unavailable"});
        const proof=Buffer.from(req.get("X-CSRF-Token")??""),expected=Buffer.from(session.csrfToken);
        if(proof.length!==expected.length||!timingSafeEqual(proof,expected)||!session.permissions.includes("picks.read")||
            !await auth.authorize(token,scope))return fail(403);
        try{
            const work=async()=>{
                if(req.path!=="/"){
                    const {view="current",id,revision,cursor}=req.query;
                    if(req.method!=="GET"||!["current","history"].includes(String(view))||typeof view!=="string"||
                        Object.keys(req.query).some(key=>!["view","id","revision","cursor"].includes(key))||
                        (cursor!==undefined&&(view!=="history"||typeof cursor!=="string"||!/^\d{1,15}:[a-f0-9]{64}$/.test(cursor)))||
                        ((id!==undefined||revision!==undefined)&&(typeof id!=="string"||!/^[a-f0-9]{64}$/.test(id)||
                        typeof revision!=="string"||!/^[1-9]\d{0,9}$/.test(revision)||Number(revision)>2147483647)))return fail(422);
                    const [before,key]=typeof cursor==="string"?cursor.split(":"):[];
                    type Projection={scans:{scanId:string;health:string;cut:number|null;timeframe:Resolution;until:string}[];
                        items:{scanId:string;expiresAt:number;at:number;pickId:string}[];chart:unknown};
                    const board:Projection=env.TA_MARKET_PICKS==="1"
                        ?await store.marketPicks(actor,"read",{view,id,revision,before,key}):{scans:[],items:[],chart:null};
                    const asOf=Date.now();
                    if(board.scans.some(x=>!(Date.parse(x.until)>asOf)))return fail(503);
                    const scans=board.scans.map(x=>({...x,fresh:x.health==="ready"&&x.cut!==null&&
                        x.cut<=asOf&&asOf<x.cut+intervals[x.timeframe]+2000}));
                    const items=view==="history"?board.items:board.items.filter(p=>p.expiresAt>asOf&&
                        scans.some(s=>s.scanId===p.scanId&&s.fresh));
                    const tail=items[49];
                    const nextCursor=items.length>50&&tail?tail.at+":"+tail.pickId:null;
                    const result={available:scans.length>0,asOf,scans,items:items.slice(0,50),nextCursor,chart:board.chart};
                    return futuresValid("MarketPickBoard",result)?res.json(result):fail(503);
                }
                let preview:unknown;
                const commandId=req.get("Idempotency-Key")??"";
                const command=(op:string,payload:unknown)=>store.pickCommand(actor,commandId,op,payload);
                if(req.method==="POST"){
                    if(!/^[a-f0-9-]{36}$/.test(commandId))return fail(422);
                    if(!session.permissions.includes("notifications.manageOwn"))return fail(403);
                    const body=req.body;
                    if(!futuresValid("ExpertPickCommand",body)||!req.is("application/json"))return fail(422);
                    if(body.action==="publish"&&Object.keys(body).length===1){
                        plans??=simulatedPlans();
                        await command("publish",plans);
                    }else if(body.action==="subscribe"&&typeof body.enabled==="boolean"){
                        if(body.events&&(!body.events.length||body.events.length>eventKinds.length||body.events.some((event:string)=>!eventKinds.includes(event as typeof eventKinds[number]))))return fail(422);
                        await command("subscribe",{enabled:body.enabled,...(body.events?{events:body.events}:{}),...(body.filters?{filters:body.filters}:{})});
                    }else if(body.action==="read"&&Object.keys(body).length===2&&/^[a-f0-9-]{36}:[a-zA-Z0-9:_-]{1,120}$/.test(body.id)){
                        await command("read",{id:body.id});
                    }else if(body.action==="preview"&&typeof body.id==="string"&&typeof body.revision==="string"){
                        const data=await store.picks<Board>(actor,"list");
                        const pick=data.items.find(row=>row.pickId===body.id);
                        if(!pick)return fail(404);
                        if(pick.revision!==body.revision)return fail(412);
                        preview={mode:"PAPER",eligible:false,revision:pick.revision,
                            parameters:{instrumentId:pick.instrumentId,strategyId:pick.strategyId,timeframe:pick.timeframe,
                                direction:pick.direction,entryRange:pick.entryRange,stop:pick.stop,targets:pick.targets},
                            riskReasons:[pick.status!=="ACTIVE"?"Historical pick is terminal":"Current wallet and market risk qualification required"],
                            executionAuthority:"NONE",reservations:false};
                        preview=await command("preview",preview);
                    }else return fail(422);
                }else if(req.method!=="GET")return fail(405);
                const board=await store.picks<Board>(actor,"list");
                if(req.query.revision){
                    if(!req.query.id||!/^[1-9][0-9]*$/.test(req.query.revision as string))return fail(422);
                    board.items=[await store.picks<Plan>(actor,"detail",{id:req.query.id,revision:req.query.revision})];
                }
                const allowed=["category","strategyId","direction","id","revision","status","instrumentId","timeframe","cursor","noticeCursor","chart"];
                if(req.query.chart!==undefined&&(req.query.chart!=="true"||!req.query.id||!req.query.revision||req.method!=="GET"))return fail(422);
                if(Object.keys(req.query).some(k=>!allowed.includes(k)||typeof req.query[k]!=="string"))return fail(422);

                const items=board.items.filter(item=>(!req.query.category||item.category===req.query.category)&&
                    (!req.query.strategyId||item.strategyId===req.query.strategyId)&&(!req.query.direction||item.direction===req.query.direction)&&
                    (!req.query.id||item.pickId===req.query.id)&&(!req.query.status||item.status===req.query.status)&&(!req.query.instrumentId||item.instrumentId===req.query.instrumentId)&&(!req.query.timeframe||item.timeframe===req.query.timeframe));
                if(req.query.id&&!items.length)return fail(404);
                items.sort((a,b)=>b.score.points-a.score.points||b.effectiveAt.localeCompare(a.effectiveAt)||a.pickId.localeCompare(b.pickId));
                const snapshot=digest([items.map(item=>[item.pickId,item.revision,item.score.points]),req.query.category,req.query.strategyId,req.query.direction,req.query.id]);
                let offset=0;
                if(req.query.cursor){
                    try{
                        const cursor=JSON.parse(Buffer.from(req.query.cursor as string,"base64url").toString("utf8"));
                        if(cursor.snapshot!==snapshot||!Number.isSafeInteger(cursor.offset)||cursor.offset<0)return fail(410);
                        offset=cursor.offset;
                    }catch{return fail(422);}
                }
                const page=items.slice(offset,offset+20);
                const next=offset+20<items.length?Buffer.from(JSON.stringify({snapshot,offset:offset+20})).toString("base64url"):null;
                const orderedNotices=[...board.notifications].sort((a,b)=>a.id.localeCompare(b.id));
                let noticeOffset=0;
                const noticeSnapshot=digest(orderedNotices.map(n=>n.id));
                if(req.query.noticeCursor){
                    try{
                        const cursor=JSON.parse(Buffer.from(req.query.noticeCursor as string,"base64url").toString("utf8"));
                        if(cursor.snapshot!==noticeSnapshot)return fail(410);
                        if(!Number.isSafeInteger(cursor.offset)||cursor.offset<0)return fail(422);
                        noticeOffset=cursor.offset;
                    }catch{return fail(422);}
                }
                const notifications=orderedNotices.slice(noticeOffset,noticeOffset+20);
                const notificationNextCursor=noticeOffset+20<orderedNotices.length?Buffer.from(JSON.stringify({snapshot:noticeSnapshot,offset:noticeOffset+20})).toString("base64url"):null;
                const result={...board,notifications,notificationNextCursor,items:page,nextCursor:next,
                    ...(req.query.chart?{chartFrame:pickChartFrame(items[0]!)}:{}),origin:"SIMULATED",facets:{categories:[...new Set(catalogue.map(item=>item.market))],strategies:[...variants]},asOf:board.items.map(item=>item.asOf).sort().at(-1)??null,capabilities:{preview:true,externalDelivery:false},count:items.length,...(preview?{preview}: {})};
                return futuresValid("ExpertPickBoard",result)?res.json(result):fail(503);
            };
            return await auth.withSession(token,session,work,scope.accountId);
        }catch(error){return fail((error as {code?:string}).code==="42501"?404:(error as {code?:string}).code==="P0409"?409:503);}
    });
    return {router,notifications:notificationRouter(env,auth,store),close:()=>Promise.all([store.close(),intelligence.close(),spot.close()]).then(()=>{})};
}
