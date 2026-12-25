import {createHmac} from "node:crypto";
import {WebSocket} from "ws";
import {deltaPublic} from "../marketData/delta/public.js";
import {object,readJSON} from "../marketData/delta/wire.js";
import type {MarketDataProvider} from "../marketData/public/provider.js";
import type {TestnetCredential} from "./credentials.js";
import {balance,fill,identifier,order,position,privateObservation,productTerms,rows} from "./deltaWire.js";
import {deltaPrivateFeed, type SocketTransport} from "./deltaStream.js";
import type {Capability,ReadBroker,Snapshot} from "./registry.js";

export const deltaTestnetProfile:Capability=Object.freeze({provider:"delta-india",label:"Delta Exchange India",
    environment:"india-testnet",privateRead:true,publicDiscovery:true,privateStream:true,execution:false,leverageChanges:false});
export const deltaTestnetRest="https://cdn-ind.testnet.deltaex.org";
export const deltaTestnetSocket="wss://socket-ind.testnet.deltaex.org";
const fixed=new Set(["/v2/wallet/balances","/v2/positions/margined","/v2/orders","/v2/fills","/v2/users/trading_preferences"]);
const lookup=/^\/v2\/(orders\/\d{1,20}|products\/\d{1,20}(?:\/orders\/leverage)?)$/;
const allowedPath=(path:string)=>fixed.has(path)||lookup.test(path);
export type Transport={request(url:URL,init:RequestInit):Promise<Response>;socket:SocketTransport;now():number};

export function deltaHmac(secret:string,timestamp:string,path:string,query="") {
    if(!/^\d{10}$/.test(timestamp)||!(/^\/[A-Za-z0-9_/-]+$/.test(path))||
        query!==""&&!/^\?[A-Za-z0-9_+%=&.-]+$/.test(query))throw Error("broker_signature_input");
    return createHmac("sha256",secret).update("GET"+timestamp+path+query).digest("hex");
}

export async function boundedDeltaResponse(response:Response) {
    const reader=response.body?.getReader();
    if(!reader)throw Error("broker_wire_invalid");
    const decoder=new TextDecoder("utf-8",{fatal:true});
    let total=0,text="";
    try{
        while(true) {
            const {value,done}=await reader.read();
            if(done)break;
            total+=value.length;
            if(total>524288)throw Error("broker_wire_invalid");
            text+=decoder.decode(value,{stream:true});
        }
        return object(readJSON(text+decoder.decode()));
    } finally {await reader.cancel().catch(()=>{});}
}

const deltaCodes = new Map([
    ["UnauthorizedApiAccess","permission_denied"],
    ["invalid_api_key","authentication_denied"],
    ["ip_not_whitelisted_for_api_key","permission_denied"],
    ["SignatureExpired","clock_skew"],
    ["signature_expired","clock_skew"],
    ["Signature Mismatch","signature_mismatch"],
    ["signature_mismatch","signature_mismatch"],
    ["SignatureMismatch","signature_mismatch"],
    ["invalid_signature","signature_mismatch"],
]);

type SnapshotDiagnostic = Readonly<{
    stage:string; endpoint:string; httpStatus:number|null; deltaCode:string|null;
    reason:string; completed:readonly string[];
}>;

export function openDeltaReadBroker(credential:TestnetCredential,publicData:MarketDataProvider,transport:Transport,diagnose?:(event:SnapshotDiagnostic)=>void):ReadBroker {
    if(publicData.provider!=="delta-india"||publicData.environment!=="india-testnet")throw Error("broker_profile_denied");
    const lifetime=new AbortController();
    let adjustment=0,readyAgain=0,used=0,windowStart=0,busy=false,identityVerified=false;
    const clock=()=>Math.floor((transport.now()+adjustment)/1000).toString();
    let httpStatus:number|null=null, deltaCode:string|null=null, timedOut=false;
    async function read(path:string,query:Record<string,string>,signal:AbortSignal,allowSkewRetry=true) {
        httpStatus=null;deltaCode=null;
        if(!allowedPath(path))throw Error("broker_path_denied");
        signal.throwIfAborted();
        const start=transport.now();
        if(start<readyAgain)throw Error("broker_throttled");
        if(start-windowStart>=60_000){windowStart=start;used=0;}
        if(++used>75)throw Error("broker_throttled");
        const url=new URL(path,deltaTestnetRest);
        url.search=new URLSearchParams(query).toString();
        const timestamp=clock(),isPublic=/^\/v2\/products\/\d+$/.test(path);
        const headers:Record<string,string>={"Accept":"application/json","User-Agent":"TradeAstra-Testnet-Read/1"};
        if(!isPublic)Object.assign(headers,{"api-key":credential.key,timestamp,signature:deltaHmac(credential.secret,timestamp,path,url.search)});
        let response:Response;
        const timeout=AbortSignal.timeout(4500);
        try {response=await transport.request(url,{method:"GET",headers,redirect:"error",
            signal:AbortSignal.any([signal,timeout])});}
        catch{timedOut=timeout.aborted;throw Error("broker_transport_unavailable");}
        httpStatus=response.status;
        if(response.status===429){
            const delay=Number(response.headers.get("x-rate-limit-reset"));
            readyAgain=start+(delay>0&&Number.isFinite(delay)?Math.min(delay,300_000):30_000);
            await response.body?.cancel().catch(()=>{});
            throw Error("broker_throttled");
        }
        const doc=await boundedDeltaResponse(response).catch(()=>{timedOut=timeout.aborted;throw Error("broker_wire_invalid");});
        const code=typeof doc.error==="string"?doc.error:
            doc.error&&typeof doc.error==="object"?(doc.error as Record<string,unknown>).code:null;
        if(typeof code==="string"&&deltaCodes.has(code))deltaCode=code;
        if((code==="SignatureExpired"||code==="signature_expired")&&allowSkewRetry){
            const venue=Date.parse(response.headers.get("date")??"");
            const end=transport.now(),offset=venue-Math.floor((start+end)/2);
            if(Number.isFinite(offset)&&Math.abs(offset)<=30_000&&end-start<=2_000){
                adjustment=offset;
                return read(path,query,signal,false);
            }
        }
        if(!response.ok||doc.success!==true)throw Error(response.status===401||response.status===403?"broker_access_denied":"broker_read_failed");
        return {result:doc.result,meta:doc.meta?object(doc.meta):{}};
    }
    const previous=new Map<string,ReturnType<typeof order>>();
    const unresolved=new Set<string>();
    async function snapshot(signal?:AbortSignal):Promise<Snapshot> {
        if(busy)throw Error("broker_snapshot_busy");
        busy=true;
        const deadline=AbortSignal.timeout(22_000);
        const stop=AbortSignal.any([lifetime.signal,signal??lifetime.signal,deadline]);
        const completed:string[]=[];
        async function step<T>(stage:string,endpoint:string,work:()=>Promise<T>):Promise<T> {
            httpStatus=null;deltaCode=null;timedOut=false;
            try{
                stop.throwIfAborted();
                const result=await work();
                stop.throwIfAborted();
                if(diagnose&&!completed.includes(stage))completed.push(stage);
                return result;
            }catch(error){
                const label=error instanceof Error?error.message:"";
                const reason=timedOut||deadline.aborted?"timeout":stop.aborted?"aborted":
                    (deltaCode&&deltaCodes.get(deltaCode))||
                    (label==="broker_account_mismatch"?"account_mismatch":
                        httpStatus===403?"permission_denied":httpStatus===401?"authentication_denied":
                        label==="broker_throttled"?"rate_limited":
                        label==="broker_wire_invalid"||(httpStatus!==null&&httpStatus>=200&&httpStatus<300)?"response_schema_failure":
                        httpStatus!==null?"http_failure":"transport_failure");
                diagnose?.({stage,endpoint,httpStatus,deltaCode,reason,completed:[...completed]});
                throw error;
            }
        }
        try {
            const preferences=await step("identity","/v2/users/trading_preferences",async()=>{
                const result=object((await read("/v2/users/trading_preferences",{},stop)).result);
                const account=identifier(result.user_id);
                if(account===null)throw Error("broker_wire_invalid");
                if(account!==credential.account)throw Error("broker_account_mismatch");
                return result;
            });
            const balances=await step("wallet","/v2/wallet/balances",async()=>
                rows((await read("/v2/wallet/balances",{},stop)).result).map(balance));
            const positions=await step("positions","/v2/positions/margined",async()=>{
                const result=await read("/v2/positions/margined",{},stop);
                return {...result,items:rows(result.result).map(position)};
            });
            const orders=await step("orders","/v2/orders",async()=>{
                const result=await read("/v2/orders",{page_size:"50",state:"open,pending"},stop);
                const items=rows(result.result).map(order);
                const ids=new Set<string>();
                for(const item of items){
                    const prior=previous.get(item.id);
                    if(ids.has(item.id)||prior&&prior.productId!==item.productId||
                        !["open","pending","unknown"].includes(item.state))throw Error("broker_wire_invalid");
                    ids.add(item.id);
                }
                return {...result,items,ids};
            });
            const confirmedFills=await step("fills","/v2/fills",async()=>
                rows((await read("/v2/fills",{page_size:"50"},stop)).result).map(fill));
            const shownOrders=orders.items, current=orders.ids;
            for(const id of previous.keys()) if(!current.has(id)) unresolved.add(id);
            for(const id of current) unresolved.delete(id);
            for(const id of [...unresolved].slice(0,3)){
                try{
                    const known=await step("order_reconciliation","/v2/orders/{id}",async()=>
                        order((await read("/v2/orders/"+id,{},stop)).result));
                    if(known.id===id&&known.productId===previous.get(id)?.productId&&
                        ["filled","canceled","rejected"].includes(known.state)) {unresolved.delete(id);previous.delete(id);}
                }catch{/* Absence or transport failure cannot settle an order. */}
            }
            for(const o of shownOrders)previous.set(o.id,o);
            if(previous.size>250||unresolved.size>250)throw Error("broker_snapshot_limit");
            const openPositions=positions.items;
            const publicProducts=await step("public_discovery","/v2/products",()=>publicData.discover());
            const candidates=[...new Set([...openPositions,...shownOrders,...confirmedFills].map(x=>x.productId)
                .concat(publicProducts.filter(x=>x.kind==="perpetual"||x.kind==="future").slice(0,3).map(x=>x.venueId)))].slice(0,3);
            const terms=[];
            for(const id of candidates){
                const record=await step("product_terms","/v2/products/{id}",async()=>{
                    const result=(await read("/v2/products/"+id,{},stop)).result;
                    if(productTerms(result,null).productId!==id)throw Error("broker_wire_invalid");
                    return result;
                });
                const item=await step("product_leverage","/v2/products/{id}/orders/leverage",async()=>
                    productTerms(record,(await read("/v2/products/"+id+"/orders/leverage",{},stop)).result));
                terms.push(item);
            }
            stop.throwIfAborted();
            identityVerified=true;
            return {asOf:transport.now(),state:unresolved.size||orders.meta.after||positions.meta.after||
                shownOrders.some(o=>o.state==="unknown")?"unknown":"ready",
                balances,positions:openPositions,orders:shownOrders,fills:confirmedFills,terms,
                preferences:{marginMode:typeof preferences.margin_mode==="string"&&/^[a-z_]{1,24}$/.test(preferences.margin_mode)?preferences.margin_mode:null,
                    autoTopup:typeof preferences.default_auto_topup==="boolean"?preferences.default_auto_topup:null},
                unknownOrderIds:[...unresolved],boundedHistory:true,qualification:"read-only-evidence"};
        } finally {busy=false;}
    }
    const feed=deltaPrivateFeed({connect:transport.socket,url:deltaTestnetSocket,clock,
        auth:(timestamp)=>({type:"key-auth",payload:{"api-key":credential.key,timestamp:Number(timestamp),signature:deltaHmac(credential.secret,timestamp,"/live")}}),
        decode:privateObservation,now:transport.now});
    return {capability:deltaTestnetProfile,publicMarketData:publicData,snapshot,
        stream(receive){
            if(!identityVerified||lifetime.signal.aborted)throw Error("broker_identity_unverified");
            return feed.stream(event=>{
                if(event.order){
                    if(previous.size>=250&&!previous.has(event.order.id)){
                        receive({channel:"orders",kind:"gap",symbol:null,sequence:null});return;
                    }
                    if(!previous.has(event.order.id))previous.set(event.order.id,event.order);
                }
                receive(event);
            });
        },
        close(){lifetime.abort();feed.close();publicData.close();}};
}

export function testnetTransport(expiresAt:number,ownerLease:AbortSignal):Transport {
    if(!Number.isSafeInteger(expiresAt)||expiresAt<=Date.now()||expiresAt-Date.now()>86_400_000)
        throw Error("owner_containment_unverified");
    const operational=AbortSignal.any([ownerLease,AbortSignal.timeout(expiresAt-Date.now())]);
    const gate=()=>{
        operational.throwIfAborted();
        if(!Number.isSafeInteger(expiresAt)||Date.now()>=expiresAt)throw Error("owner_containment_unverified");
    };
    return {
        now:Date.now,
        request:(url,init)=>{
            gate();
            if(url.origin!==deltaTestnetRest||!allowedPath(url.pathname)||init.method!=="GET"||init.body!==undefined||init.redirect!=="error")
                throw Error("broker_path_denied");
            return fetch(url,{...init,signal:AbortSignal.any([operational,init.signal??operational])});
        },
        socket:(url,events)=>{
            gate();
            if(url!==deltaTestnetSocket)throw Error("broker_profile_denied");
            const ws=new WebSocket(url,{followRedirects:false,handshakeTimeout:4500,maxPayload:262144,perMessageDeflate:false});
            const release=()=>ws.terminate();
            operational.addEventListener("abort",release,{once:true});
            ws.once("close",()=>operational.removeEventListener("abort",release));
            ws.on("open",events.open);
            ws.on("message",(chunk,binary)=>{if(!binary)events.message(chunk.toString());});
            ws.on("close",events.gap);
            ws.on("error",events.gap);
            ws.on("unexpected-response",(_req,res)=>{res.destroy();events.gap();});
            return {send(message){
                gate();
                const frame=object(readJSON(message));
                if(!["key-auth","enable_heartbeat","subscribe"].includes(String(frame.type)))throw Error("broker_path_denied");
                if(ws.readyState===WebSocket.OPEN)ws.send(message);
            },close:()=>ws.terminate()};
        }
    };
}
export const testnetPublicMarketData=()=>deltaPublic("india-testnet");

export function deltaFailure(doc: Record<string, unknown> | null, status: number): string {
    const error = doc?.error;
    const code = typeof error === "string" ? error : (error as {code?: unknown} | null)?.code;
    if (typeof code === "string" && deltaCodes.has(code)) return deltaCodes.get(code) + " code=" + code;
    return status === 403 ? "permission_denied" : status === 401 ? "authentication_denied" :
        status === 429 ? "rate_limited" : status === 200 ? "response_schema_failure" : "http_failure";
}
