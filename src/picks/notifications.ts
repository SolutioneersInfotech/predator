import {createHash} from "node:crypto";
import {Router} from "express";
import {createFuturesStore} from "../derivatives/store.js";
import {futuresValid} from "../derivatives/api/validation.js";
import {anchor} from "../demo/profile.js";
import type {createSessionAuthority,Session} from "../session/authority.js";
import type {Binding} from "../runtime/config.js";
import type {AccountScope} from "../storage/operationalStore.js";

export type NoticeCapabilities=Readonly<{marketPicks:boolean;testnetConfigured:boolean}>;
export function noticeAccessForCapabilities(capabilities:NoticeCapabilities,permissions:readonly string[]){
    const sources:string[]=[];
    if(permissions.includes("picks.read")){
        sources.push("picks");
        if(capabilities.marketPicks)sources.push("market");
    }
    if(permissions.includes("bot.manage")&&permissions.includes("audit.read")){
        sources.push("paper");
        if(capabilities.testnetConfigured)sources.push("testnet");
    }
    return sources;
}

export function noticeAccess(env:NodeJS.ProcessEnv,permissions:readonly string[]){
 return noticeAccessForCapabilities({marketPicks:env.TA_MARKET_PICKS==="1",testnetConfigured:(env.TA_TESTNET_SECRET_KEY?.length??0)>=32},permissions);
}

export function notificationRouter(env:NodeJS.ProcessEnv,auth:ReturnType<typeof createSessionAuthority>,
    store:ReturnType<typeof createFuturesStore>){
    const router=Router();
    router.all("/",async(req,res)=>{
        const session=res.locals.session as Session,token=res.locals.token as string;
        const scope={tenantId:session.tenantId,accountId:anchor(session,"PAPER"),mode:"PAPER" as const};
        const access=noticeAccess(env,session.permissions);
        const fail=(status:number)=>res.status(status).json({code:"notifications_unavailable"});
        res.set("Cache-Control","private, no-store");
        if(!access.length||!session.permissions.includes("account.read")||!await auth.authorize(token,scope))return fail(403);
        const post=req.method==="POST";
        // Session router validates origin and CSRF before any mutation.
        if(post&&!session.permissions.includes("notifications.manageOwn"))return fail(403);
        if(post?(!req.is("application/json")||!futuresValid("NotificationCommand",req.body)):
            (req.method!=="GET"||!futuresValid("NotificationFilter",req.query)))return fail(422);
        try{
            return await auth.withSession(token,session,async()=>{
                const result=await store.inbox({...scope,memberId:session.userId},access,post?req.body:req.query);
                return futuresValid("NotificationPage",result)?res.json(result):fail(503);
            },scope.accountId);
        }catch(error){return fail((error as {code?:string}).code==="42501"?404:503);}
    });
    async function changes(scope:AccountScope,permissions:readonly string[]){
        const access=noticeAccess(env,permissions);
        if(!access.length)throw Error("permission_denied");
        const marker=await store.inbox(scope,access,{action:"watermark"});
        return createHash("sha256").update(JSON.stringify([access,marker])).digest("hex");
    }
    return {router,changes};
}

// One independent connection and at most one outstanding batch. Never queue trading work behind it.
export type NoticeStore=Pick<ReturnType<typeof createFuturesStore>,"projectNotices"|"close">;
function projectNotices(store:NoticeStore,accessFor:(permissions:readonly string[])=>string[],now:()=>number){
    let pending:Promise<void>|undefined,index=0,due=0;
    const backoff=new Map<string,{until:number;failures:number}>();
    return {
        poll(bindings:Binding[]){
            if(pending||!bindings.length||now()<due)return;
            const b=bindings[index++%bindings.length]!;
            due=now()+Math.max(250,Math.floor(3000/bindings.length));
            const key=JSON.stringify([b.tenantId,b.memberId,b.accounts.PAPER]);
            const prior=backoff.get(key);
            if(prior&&prior.until>now())return;
            const access=accessFor(b.permissions);
            if(!access.length)return;
            pending=store.projectNotices({tenantId:b.tenantId,accountId:b.accounts.PAPER,memberId:b.memberId},access)
                .then(()=>{backoff.delete(key);},()=>{
                    const failures=Math.min(5,(prior?.failures??0)+1);
                    if(backoff.size>=1024)backoff.delete(backoff.keys().next().value!);
                    backoff.set(key,{failures,until:now()+1000*2**failures});
                }).finally(()=>{pending=undefined;});
        },
        async close(){await pending;await store.close();}
    };
}

export function configuredNoticeProjector(store:NoticeStore,capabilities:NoticeCapabilities,now=Date.now){
 const fixed=Object.freeze({...capabilities});
 return projectNotices(store,permissions=>noticeAccessForCapabilities(fixed,permissions),now);
}
export function noticeProjector(env:NodeJS.ProcessEnv,now=Date.now){
 return projectNotices(createFuturesStore("PAPER",env,1),permissions=>noticeAccess(env,permissions),now);
}
