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
export function picksRouter(env:NodeJS.ProcessEnv,auth:ReturnType<typeof createSessionAuthority>){
    const store=createFuturesStore("PAPER",env),router=express.Router();
    let plans:Plan[]|undefined;
    router.all("/",async(req,res)=>{
        const session=res.locals.session as Session,token=res.locals.token as string;
        const scope={mode:"PAPER",tenantId:session.tenantId,accountId:anchor(session,"PAPER")};
        const actor={...scope,memberId:session.userId};
        const fail=(status:number)=>res.status(status).json({code:"picks_unavailable"});
        const proof=Buffer.from(req.get("X-CSRF-Token")??""),expected=Buffer.from(session.csrfToken);
        if(proof.length!==expected.length||!timingSafeEqual(proof,expected)||!session.permissions.includes("picks.read")||
            !await auth.authorize(token,scope))return fail(403);
        try{
            const work=async()=>{
                let preview:unknown;
                if(req.method==="POST"){
                    if(!session.permissions.includes("notifications.manageOwn"))return fail(403);
                    const body=req.body;
                    if(!futuresValid("ExpertPickCommand",body)||!req.is("application/json"))return fail(422);
                    if(body.action==="publish"&&Object.keys(body).length===1){
                        plans??=simulatedPlans();
                        await store.picks(actor,"publish",plans);
                    }else if(body.action==="subscribe"&&typeof body.enabled==="boolean"){
                        if(body.events&&(!body.events.length||body.events.length>eventKinds.length||body.events.some((event:string)=>!eventKinds.includes(event as typeof eventKinds[number]))))return fail(422);
                        await store.picks(actor,"subscribe",{enabled:body.enabled,...(body.events?{events:body.events}:{}),...(body.filters?{filters:body.filters}:{})});
                    }else if(body.action==="read"&&Object.keys(body).length===2&&/^[a-f0-9-]{36}:[a-zA-Z0-9:_-]{1,120}$/.test(body.id)){
                        await store.picks(actor,"read",{id:body.id});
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
                    }else return fail(422);
                }else if(req.method!=="GET")return fail(405);
                const board=await store.picks<Board>(actor,"list");
                const allowed=["category","strategyId","direction","id","cursor","noticeCursor"];
                if(Object.keys(req.query).some(k=>!allowed.includes(k)||typeof req.query[k]!=="string"))return fail(422);

                const items=board.items.filter(item=>(!req.query.category||item.category===req.query.category)&&
                    (!req.query.strategyId||item.strategyId===req.query.strategyId)&&(!req.query.direction||item.direction===req.query.direction)&&
                    (!req.query.id||item.pickId===req.query.id));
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
                if(req.query.noticeCursor){
                    if(!/^[0-9]{1,6}$/.test(req.query.noticeCursor as string))return fail(422);
                    noticeOffset=Number(req.query.noticeCursor);
                }
                const notifications=orderedNotices.slice(noticeOffset,noticeOffset+20);
                const notificationNextCursor=noticeOffset+20<orderedNotices.length?String(noticeOffset+20):null;
                const result={...board,notifications,notificationNextCursor,items:page,nextCursor:next,
                    origin:"SIMULATED",facets:{categories:[...new Set(board.items.map(item=>item.category))],strategies:[...new Set(board.items.map(item=>item.strategyId))]},asOf:board.items.map(item=>item.asOf).sort().at(-1)??null,capabilities:{preview:true,externalDelivery:false},count:items.length,...(preview?{preview}: {})};
                return futuresValid("ExpertPickBoard",result)?res.json(result):fail(503);
            };
            return await auth.withSession(token,session,work,scope.accountId);
        }catch(error){return fail((error as {code?:string}).code==="42501"?404:503);}
    });
    return {router,close:store.close};
}
