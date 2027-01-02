// One bounded, same-origin gateway per HTTP server. No producers register by default.
import {createHash,randomUUID} from "node:crypto";
import {openWatch,validWatch,withinBudget,type Watch,type DeliverySource} from "./delivery.js";
import type {IncomingMessage,Server} from "node:http";
import type {Session} from "./authority.js";
import {WebSocketServer} from "ws";
import {validateContract} from "../contracts/validation.js";

import {readCookie} from "./cookies.js";

type Scope = {tenantId:string; mode:"PAPER"|"BACKTEST"; accountId:string};
type Subscription = {topic:"risk.decision"; scope:Scope};
type JournalEvent = {scope:Scope; sequence:string; eventId:string; correlationId:string; occurredAt:string; recordedAt:string; payload:unknown};
// Adapter must pin the scoped snapshot and commit watermark atomically. Return null
// for a retention gap; never recover it by treating an incomplete batch as current.
export interface RiskStreamSource {
    snapshot(scope:Scope):Promise<{scope:Scope; highWater:string; asOf:string; items:unknown[]}>;
    after(scope:Scope,sequence:string):Promise<JournalEvent[]|null>;
}
export class StreamError extends Error {
    constructor(public status:number, public code:string) {super(code);}
}
type Options={
    delivery?:DeliverySource; operational?:()=>boolean; ingress?:(req:IncomingMessage)=>boolean; maxClients?:number;
    origin:string; readSession:(token:string)=>Promise<unknown>;
    authorize:(token:string,scope:Scope)=>Promise<boolean>; source?:RiskStreamSource;
};
const ttl=120_000;
const sameScope=(a:Scope,b:Scope)=>a?.tenantId===b.tenantId && a?.accountId===b.accountId && a?.mode===b.mode;
const fail=(status:number,code:string):never=>{throw new StreamError(status,code);};

export function createStreamFoundation(options:Options) {
    const maxClients=options.maxClients??128;
    if(!Number.isSafeInteger(maxClients)||maxClients<1||maxClients>128)throw Error("Invalid stream client limit");
    type Bound={token:string; revision:string; until:number};
    type Cursor=Bound & {scope:Scope;sequence:string};
    type Snapshot=Cursor & {items:unknown[]};
    const tickets=new Map<string,Bound>(), cursors=new Map<string,Cursor>(), snapshots=new Map<string,Snapshot>();
    const sockets=new Map<object,{token:string;stop:()=>void}>();
    let detach:(()=>void)|undefined;
    const operational=()=>{try{return options.operational?options.operational()===true:true;}catch{return false;}};
    const gate=()=>{if(!operational())fail(503,"unavailable");};
    function store<T extends Bound>(map:Map<string,T>,key:string,value:T,limit:number) {
        for(const [id,entry] of map) if(entry.until<=Date.now()) map.delete(id);
        if(map.size>=limit) fail(429,"quota_exceeded");
        map.set(key,value);
    }
    async function session(token:string) {
        gate();const value=await options.readSession(token);gate();
        if(!validateContract("Session",value)) fail(401,"session_expired");
        const p=value as Session;
        if(Date.parse(p.expiresAt)<=Date.now()) fail(401,"session_expired");
        return p;
    }
    async function allowed(token:string,scope:Scope,revision?:string) {
        const p=await session(token);gate();
        if(p.tenantId!==scope.tenantId || (revision && p.sessionRevision!==revision) ||
             !p.permissions.includes("stream.read") || !p.permissions.includes("account.read"))fail(403,"permission_denied");
        const permitted=await options.authorize(token,scope);gate();if(!permitted)fail(403,"permission_denied");
        return p;
    }
    function bound<T extends Bound>(map:Map<string,T>,id:string,token:string) {
        const row=map.get(id);
        if(!row || row.until<=Date.now() || row.token!==token) fail(410,"cursor_expired");
        return row!;
    }
    function cursor(row:Cursor) {
        const key=randomUUID();
        store(cursors,key,{...row,until:Date.now()+ttl},4096);
        return key;
    }
    async function issueTicket(token:string) {
        const p=await session(token);
        if((!options.source && !options.delivery) || !p.permissions.includes("stream.read") || !p.permissions.includes("account.read")) fail(403,"permission_denied");
        const ticket=randomUUID(), until=Math.min(Date.now()+30_000,Date.parse(p.expiresAt));
        store(tickets,ticket,{token,revision:p.sessionRevision,until},256);
        return {ticket,path:"/ws/v1",expiresAt:new Date(until).toISOString()};
    }
    async function createSnapshot(token:string,body:unknown) {
        if(!validateContract("SnapshotRequest",body)) fail(422,"invalid_schema");
        const {subscription} = body as {subscription:Subscription};
        const p=await allowed(token,subscription.scope);
        if(!options.source || subscription.topic!=="risk.decision") fail(403,"unsupported_combination");
        const data=await options.source.snapshot(subscription.scope), snapshotId=randomUUID();
        if(!sameScope(data.scope,subscription.scope) || data.items.length>100 ||
           Buffer.byteLength(JSON.stringify(data.items))>128*1024 ||
           !validateContract("SnapshotPage",{snapshotId,topic:subscription.topic,items:data.items})) fail(503,"invalid_projection");
        await allowed(token,subscription.scope,p.sessionRevision);
        const row={token,revision:p.sessionRevision,scope:subscription.scope,sequence:data.highWater,until:Date.now()+ttl};
        const snapshot={snapshotId,subscription,cursor:cursor(row),highWater:data.highWater,asOf:data.asOf};
        if(!validateContract("Snapshot",snapshot)) fail(503,"invalid_projection");
        store(snapshots,snapshotId,{...row,items:structuredClone(data.items)},128);
        return snapshot;
    }
    async function getSnapshotPage(token:string,snapshotId:string,pageCursor?:unknown) {
        if(pageCursor!==undefined) fail(410,"cursor_expired");
        const row=bound(snapshots,snapshotId,token);
        await allowed(token,row.scope,row.revision);
        return {snapshotId,topic:"risk.decision",items:structuredClone(row.items)};
    }
    function revoke(token:string) {
        for(const map of [tickets,cursors,snapshots]) for(const [id,v] of map) if(v.token===token) map.delete(id);
        for(const v of sockets.values()) if(v.token===token) v.stop();
    }
    function attach(server:Server) {
        if(detach) throw Error("Stream gateway already attached");
        const wss=new WebSocketServer({noServer:true,maxPayload:8192,perMessageDeflate:false});
        const upgrade=(req,socket,head)=>{
            const fetchSite=req.headers["sec-fetch-site"];
            if(!operational()||(options.ingress&&!options.ingress(req)) || req.url!=="/ws/v1" || req.headers.origin!==options.origin ||
                Array.isArray(fetchSite)||fetchSite==="cross-site"||req.headers["sec-websocket-protocol"]!=="tradeastra.v1" || wss.clients.size>=maxClients) return socket.destroy();
            const browserToken=readCookie(req.headers.cookie,"__Host-ta_session");
            if(!browserToken) return socket.destroy();
            wss.handleUpgrade(req,socket,head,ws=>wss.emit("connection",ws,browserToken,fetchSite??null));
        };
        server.on("upgrade",upgrade);
        wss.on("connection",(ws,browserToken,fetchSite:string|null)=>{
            let token="",revision="",busy=false,nonce="",pingAt=Date.now(),pending=0;
            const subs=new Map<string,{scope:Scope;sequence:string;cursor:string;seen:Map<string,string>}>();
            let chain=Promise.resolve();
            const watches=new Map<string,Awaited<ReturnType<typeof openWatch>>>();
            function clear(){
                subs.clear();
                for(const w of watches.values())w.release();
                watches.clear();
            }
            const stop=()=>{clear();ws.terminate();};
            const transient=()=>{clear();tickets.clear();cursors.clear();snapshots.clear();if(ws.readyState===1){ws.close(1013,"Service temporarily unavailable");const timer=setTimeout(()=>ws.terminate(),250);timer.unref?.();}else if(ws.readyState!==3)ws.terminate();};
            const failure=(error:unknown)=>{if(!operational()||(error instanceof StreamError&&error.status===503&&error.code==="unavailable"))transient();else stop();};
            async function permit(w:Watch){
                const p=await allowed(token,w.scope,revision);
                if(w.topic!=="market.tickers"&&!(w.topic==="notifications.changed"&&p.permissions.includes("picks.read"))&&(!p.permissions.includes("bot.manage")||!p.permissions.includes("audit.read")))
                    fail(403,"permission_denied");
                return p;
            }
            const send=(frame:unknown)=>{
                if(!operational())return transient();if(ws.readyState!==1) return;
                const data=JSON.stringify(frame);
                if(!withinBudget(ws.bufferedAmount,Buffer.byteLength(data)) || !validateContract("ServerFrame",frame)) return stop();
                ws.send(data);
            };
            const deadline=setTimeout(()=>{if(!token) stop();},5000);
            const poll=setInterval(async()=>{
                if(!operational())return transient();if(!token || busy || ws.readyState!==1) return;
                busy=true;
                try {
                    if((await session(token)).sessionRevision!==revision) return stop();
                    if(nonce && Date.now()-pingAt>40_000) return stop();
                    if(!nonce && Date.now()-pingAt>20_000) {nonce=randomUUID();pingAt=Date.now();send({type:"ping",nonce});}
                    for(const [id,w] of watches){
                        const principal=await permit(w.request);
                        if(watches.get(id)!==w)continue;
                        const frame=await w.next(principal.permissions,{token,session:principal,origin:options.origin,fetchSite});
                        if(!frame||watches.get(id)!==w)continue;
                        const current=await permit(w.request);
                        if(current.userId!==principal.userId||principal.permissions.some(right=>!current.permissions.includes(right)))return stop();
                        if(watches.get(id)!==w||ws.readyState!==1)continue;
                        send(frame);
                    }
                    for(const [subscriptionId,s] of subs) {
                        await allowed(token,s.scope,revision);
                        const rows=await options.source!.after(s.scope,s.sequence);
                        if(!rows || rows.length>100) {
                            subs.delete(subscriptionId);
                            send({type:"resync_required",subscriptionId,reason:rows?"overflow":"retention"});continue;
                        }
                        for(const e of rows) {
                            await allowed(token,s.scope,revision);
                            if(subs.get(subscriptionId)!==s || ws.readyState!==1) break;
                            const serialized=JSON.stringify(e);
                            if(Buffer.byteLength(serialized)>32768) return stop();
                            const fingerprint=createHash("sha256").update(serialized).digest("hex");
                            if(s.seen.has(e.eventId)) {
                                if(s.seen.get(e.eventId)!==fingerprint) return stop();
                                continue;
                            }
                            if(!sameScope(e.scope,s.scope) || !validateContract("Seq",e.sequence) || BigInt(e.sequence)<=BigInt(s.sequence)) return stop();
                            const next=cursor({scope:s.scope,sequence:e.sequence,token,revision,until:Date.now()+ttl});
                            send({...e,type:"event",schemaVersion:"1.0",topic:"risk.decision",subscriptionId,previousCursor:s.cursor,cursor:next});
                            s.seen.set(e.eventId,fingerprint);
                            if(s.seen.size>100) s.seen.delete(s.seen.keys().next().value);
                            s.cursor=next;s.sequence=e.sequence;
                        }
                    }
                } catch(error){failure(error);} finally {busy=false;}
            },1000);
            ws.on("message",(data,isBinary)=>{
                if(isBinary || ++pending>16) return stop();
                chain=chain.then(async()=>{
                    if(!operational())return transient();if(ws.readyState!==1) return;
                    const frame=JSON.parse(String(data));
                    if(!validateContract("ClientFrame",frame)) return stop();
                    if(frame.type==="watch.v1"){
                        if(!token||!options.delivery||!validWatch(frame))return stop();
                        if([...watches.values()].some(w=>w.request.topic===frame.topic))return stop();
                        const member=(await permit(frame)).userId;
                        if(ws.readyState!==1)return;
                        gate();const watch=await openWatch(frame,options.delivery,member);
                        if(!operational()){watch.release();return transient();}
                        if(ws.readyState!==1){watch.release();return;}
                        watches.set(watch.subscriptionId,watch);
                        return;
                    }
                    if(!token) {
                        if(frame.type!=="authenticate") return stop();
                        const ticket=tickets.get(frame.ticket);tickets.delete(frame.ticket);
                        if(!ticket || ticket.until<=Date.now() || browserToken!==ticket.token) return stop();
                        const p=await session(ticket.token);
                        if(p.sessionRevision!==ticket.revision || ws.readyState!==1) return stop();
                        token=ticket.token;revision=p.sessionRevision;sockets.set(ws,{token,stop});
                        send({type:"authenticated",expiresAt:p.expiresAt});return;
                    }
                    if(frame.type==="pong" && nonce && nonce===frame.nonce){nonce="";pingAt=Date.now();return;}
                    if(frame.type==="unsubscribe"&&watches.has(frame.subscriptionId)){
                        watches.get(frame.subscriptionId)!.release();
                        watches.delete(frame.subscriptionId);
                        send({type:"unsubscribed",subscriptionId:frame.subscriptionId});return;
                    }
                    if(frame.type==="unsubscribe" && subs.delete(frame.subscriptionId)){send({type:"unsubscribed",subscriptionId:frame.subscriptionId});return;}
                    if(frame.type!=="subscribe" || subs.size>=16) return stop();
                    try {
                        const sub=frame.subscription as Subscription;
                        await allowed(token,sub.scope,revision);
                        const row=bound(cursors,frame.afterCursor,token);
                        if(!options.source || row.revision!==revision || sub.topic!=="risk.decision" || !sameScope(row.scope,sub.scope)) fail(410,"cursor_expired");
                        const subscriptionId=randomUUID();
                        if(ws.readyState!==1) return;
                        subs.set(subscriptionId,{scope:sub.scope,sequence:row.sequence,cursor:frame.afterCursor,seen:new Map()});
                        send({type:"subscribed",requestId:frame.requestId,subscriptionId,cursor:frame.afterCursor});
                    } catch(error) {
                        if(!operational()||(error instanceof StreamError&&error.status===503&&error.code==="unavailable"))return transient();
                        if(!(error instanceof StreamError)) return stop();
                        send({type:"error",requestId:frame.requestId,problem:{code:error.code,status:error.status,message:"Subscription unavailable",correlationId:randomUUID(),retryable:false,issues:[]}});
                    }
                }).catch(failure).finally(()=>{pending--;});
            });
            ws.on("error",stop);
            ws.on("close",()=>{clearTimeout(deadline);clearInterval(poll);clear();sockets.delete(ws);});
        });
        detach=()=>{server.off("upgrade",upgrade); for(const ws of wss.clients) ws.terminate(); wss.close();};
    }
    function close(){detach?.();detach=undefined;tickets.clear();cursors.clear();snapshots.clear();}
    return {issueTicket,createSnapshot,getSnapshotPage,attach,revoke,close};
}
