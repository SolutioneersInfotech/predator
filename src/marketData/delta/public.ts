import {boundedText} from "../public/http.js";
import type {Agent} from "node:https";
import WebSocket from "ws";
import {catalogue,type Listed,type Product} from "../public/catalogue.js";
import {intervals,type Candle,type History,type MarketDataProvider,type Notice,type Observation,type Quote,type Resolution} from "../public/provider.js";
import {sharedFeed,systemClock,type Clock,type Connect,type Scheduled} from "./feed.js";
import {candle,listing,numeric,object,provider,quote,readJSON} from "./wire.js";

export const endpoints=Object.freeze({
    "india-production":Object.freeze({http:"https://api.india.delta.exchange",ws:"wss://public-socket.india.delta.exchange"}),
    "india-testnet":Object.freeze({http:"https://cdn-ind.testnet.deltaex.org",ws:"wss://socket-ind-pub.testnet.deltaex.org"})
});
type DeltaEnvironment=keyof typeof endpoints;
type Transport={fetch:typeof fetch;connect:Connect;clock:Clock};
export function deltaPublicTransport(agent?:Agent):Transport {
    const connect:Connect=(url,events)=>{
        const socket=new WebSocket(url,{agent,handshakeTimeout:7000,maxPayload:262_144,followRedirects:false,perMessageDeflate:false});
        socket.on("open",events.open);
        socket.on("message",(bytes,binary)=>{if(!binary) events.message(bytes.toString());});
        socket.on("close",()=>events.disconnect());
        socket.on("error",()=>events.disconnect());
        socket.on("unexpected-response",(_req,res)=>{events.disconnect(res.statusCode===429);res.destroy();});
        return {send(message){if(socket.readyState===WebSocket.OPEN) socket.send(message);},close(){socket.terminate();}};
    };
    return {fetch,connect,clock:systemClock};
}
const notice=(clock:Clock,kind:Notice["kind"],reason:string):Notice=>Object.freeze({kind,reason,at:clock.now()});

export type PerpetualObservation=Readonly<{product:Listed;sourceMicros:string;receivedAt:number}> &
    ({kind:"mark"|"index";price:string}|{kind:"funding_indication";venueRate:string;intervalSeconds:number;nextMicros:string});
type DeltaPublic=MarketDataProvider & {
    productTerms(input:Listed):Promise<Record<string,unknown>>;
    intelligenceTerms(input:Listed):Promise<Record<string,unknown>>;
    perpetualObservations(input:Listed,index:Listed,receive:(event:Observation<PerpetualObservation>)=>void):()=>void;
};
export function deltaPublic(environment:DeltaEnvironment,transport:Transport=deltaPublicTransport()):DeltaPublic {
    if(!Object.hasOwn(endpoints,environment)) throw Error("Explicit Delta India environment required");
    const {http,ws}=endpoints[environment],{clock}=transport;
    const feed=sharedFeed(ws,transport.connect,clock);
    const requests=new Set<AbortController>();
    const candles=new Map<string,{until:number;data:History}>();
    const inflight=new Map<string,Promise<History>>();
    const subscribers=new Set<()=>void>();
    let inventory:ReturnType<typeof catalogue>|undefined,inventoryUntil=0,discovery:Promise<readonly Listed[]>|undefined;
    let budget=0,windowStart=clock.now(),retryAt=0,closed=false;
    let refreshTimer:(()=>void)|undefined;

    async function request(path:"/v2/products"|"/v2/indices"|"/v2/history/candles"|`/v2/products/${string}`,params:Record<string,string>={}) {
        const now=clock.now();
        if(now-windowStart>=300_000) {windowStart=now;budget=0;}
        const weight=path==="/v2/indices"?1:3;
        if(closed||now<retryAt||budget+weight>120||requests.size>=4) throw Error("Delta request budget exhausted");
        budget+=weight;
        const url=new URL(path,http);url.search=new URLSearchParams(params).toString();
        const controller=new AbortController(),timer=clock.later(8000,()=>controller.abort());
        requests.add(controller);
        try {
            const result=await transport.fetch(url,{method:"GET",headers:{accept:"application/json"},redirect:"error",
                credentials:"omit",signal:controller.signal});
            if(result.status===429){
                const delay=Number(result.headers.get("x-rate-limit-reset"));
                retryAt=Math.max(retryAt,clock.now()+(Number.isFinite(delay)&&delay>0?Math.min(2_147_483_647,Math.ceil(delay)):60_000));
            }
            if(!result.ok){void result.body?.cancel().catch(()=>{});throw Error("Delta public data unavailable");}
            const body=object(readJSON(await boundedText(result,4*1024*1024,"Delta")));
            if(body.success!==true) throw Error("Invalid Delta response envelope");
            return {result:body.result,meta:body.meta};
        } finally {timer();requests.delete(controller);}
    }
    async function get(path:"/v2/products"|"/v2/indices"|"/v2/history/candles",params:Record<string,string>={}) {
        const {result,meta}=await request(path,params);
        if(!Array.isArray(result))throw Error("Invalid Delta response envelope");
        return {rows:result as unknown[],meta};
    }
    async function loadProducts() {
        const rows:Product[]=[],seen=new Set<string>();
        let cursor:string|undefined;
        for(let page=0;page<12;page++) {
            const batch=await get("/v2/products",{page_size:"100",states:"live",
                contract_types:"spot,perpetual_futures,futures",...(cursor?{after:cursor}:{})});
            if(batch.rows.length>100) throw Error("Delta page size exceeded");
            rows.push(...batch.rows.map(item=>listing(item,environment,"products")));
            const after=batch.meta==null?null:object(batch.meta).after;
            if(after==null){
                const refs=await get("/v2/indices");
                if(refs.rows.length>2000) throw Error("Delta indices limit");
                rows.push(...refs.rows.map(item=>listing(item,environment,"indices")));
                if(closed) throw Error("Delta provider closed");
                inventory=catalogue(rows,inventory?.entries); inventoryUntil=clock.now()+180_000;
                return inventory.entries;
            }
            if(typeof after!=="string"||after.length>1024||seen.has(after)) throw Error("Invalid Delta catalogue cursor");
            seen.add(after);cursor=after;
        }
        throw Error("Delta discovery page limit");
    }
    function resolve(instrumentKey:string,revision:string){
        if(closed||!inventory||clock.now()>=inventoryUntil) throw Error("Current Delta discovery required");
        return inventory.resolve(instrumentKey,revision);
    }
    function bound(input:Listed,kind:"history"|"quote"){
        if(input.provider!==provider||input.environment!==environment)
            throw Error("Current Delta discovery required");
        const product=resolve(input.instrumentKey,input.revision);
        if(!(kind==="quote"?product.quoteEligible:product.historyEligible)) throw Error("Unsupported Delta feed");
        return product;
    }
    async function history(input:Listed,resolution:Resolution,from:number,to:number):Promise<History>{
        const product=bound(input,"history"),step=intervals[resolution];
        if(!Object.hasOwn(intervals,resolution)||![from,to].every(Number.isSafeInteger)||from<=0||from%step||to%step||
            from>=to||to>clock.now()-2000||(to-from)/step>500)
            throw Error("Invalid Delta historical range");
        const key=[product.revision,resolution,from,to].join("/");
        const hit=candles.get(key);
        if(hit&&clock.now()<hit.until) {candles.delete(key);candles.set(key,hit);return hit.data;}
        const running=inflight.get(key);if(running)return running;
        const fetch=async()=>{
            const {rows}=await get("/v2/history/candles",{symbol:product.symbol,resolution,start:String(from/1000),end:String((to-1000)/1000)});
            const receivedAt=clock.now(),byTime=new Map<number,Candle>();
            if(rows.length>501) throw Error("Delta candle limit");
            for(const row of rows){
                const fact=candle(row,product,resolution,receivedAt);
                if(fact.opensAt<from||fact.opensAt>=to) throw Error("Delta candle outside requested range");
                const prior=byTime.get(fact.opensAt);
                if(prior&&JSON.stringify(prior)!==JSON.stringify(fact)) throw Error("Conflicting Delta candle");
                byTime.set(fact.opensAt,fact);
            }
            const missing:number[]=[];
            for(let t=from;t<to;t+=step) if(!byTime.has(t)) missing.push(t);
            const data=Object.freeze({candles:Object.freeze([...byTime.values()].sort((a,b)=>a.opensAt-b.opensAt)),missing:Object.freeze(missing)});
            if(!closed&&!missing.length){
                candles.delete(key);
                candles.set(key,{until:clock.now()+30_000,data});
                if(candles.size>24)candles.delete(candles.keys().next().value!);
            }
            return data;
        };
        const pending=fetch();inflight.set(key,pending);
        try{return await pending;} finally{inflight.delete(key);}
    }
    function watch<T>(receive:(event:Observation<T>)=>void) {
        return (event:Observation<T>)=>{try{receive(event);}catch{/* A consumer cannot interrupt market ingress. */}};
    }
    async function discover(refresh=false){
        if(closed) throw Error("Delta provider closed");
        if(!refresh&&inventory&&inventoryUntil>clock.now()) return inventory.entries;
        if(discovery) return discovery;
        discovery=loadProducts();
        try{return await discovery;} finally{discovery=undefined;}
    }
    function scheduleRefresh(delay=150_000) {
        refreshTimer?.();
        if(closed||!subscribers.size) {refreshTimer=undefined;return;}
        refreshTimer=clock.later(delay,()=>{
            refreshTimer=undefined;
            void discover(true).then(()=>scheduleRefresh(),()=>scheduleRefresh(15_000));
        });
    }
    function registered(stop:()=>void) {
        const release=()=>{subscribers.delete(release);stop();if(!subscribers.size)scheduleRefresh();};
        subscribers.add(release);
        if(subscribers.size===1) scheduleRefresh(Math.max(0,inventoryUntil-clock.now()-30_000));
        return release;
    }
    type QuoteDemand={listeners:Set<(event:Observation<Quote>)=>void>;stop:()=>void};
    type BarDemand={listeners:Set<(event:Observation<Candle>)=>void>;stop:()=>void};
    const quoteDemands=new Map<string,QuoteDemand>(),barDemands=new Map<string,BarDemand>();

    return {
        provider,environment,resolve,
        discover,
        history,
        async productTerms(input){
            const product=bound(input,"quote");
            if(product.symbol!=="BTCUSD"||product.kind!=="perpetual"||!/^[1-9]\d{0,13}$/.test(product.venueId))
                throw Error("Unsupported market PAPER discovery");
            const terms=object((await request(`/v2/products/${product.venueId}`)).result);
            if(terms.id!==product.venueId||terms.symbol!==product.symbol)throw Error("Delta funding or product identity mismatch");
            return terms;
        },
        // Additional read-only detail method for the rights-gated
        // intelligence registry. Never relax existing market PAPER scope.
        async intelligenceTerms(input){
            const product=bound(input,"history");
            if(product.kind!=="perpetual"||product.market!=="crypto"||!/^[1-9]\d{0,13}$/.test(product.venueId))
                throw Error("Unsupported intelligence product");
            const terms=object((await request(`/v2/products/${product.venueId}`)).result);
            if(terms.id!==product.venueId||terms.symbol!==product.symbol)throw Error("Delta intelligence identity mismatch");
            return terms;
        },
        quotes(input,receive){
            const product=bound(input,"quote"),key=product.revision;
            if(subscribers.size>=128) throw Error("Delta consumer limit");
            let demand=quoteDemands.get(key);
            if(!demand){
                const queue=new Set<(event:Observation<Quote>)=>void>();
                const publish=(event:Observation<Quote>)=>queue.forEach(listener=>listener(event));
                let latest:Quote|undefined,timer:(()=>void)|undefined,stale=false;
                function flush(){
                    timer?.();timer=clock.later(8000,()=>{
                        if(!stale){stale=true;publish(notice(clock,"stale","quote_timeout"));}
                    });
                }
                const stop=feed.subscribe("ob_l1",product.symbol,row=>{
                    if(!row){latest=undefined;stale=false;publish(notice(clock,"gap","public_socket_interrupted"));flush();return;}
                    try{bound(product,"quote");}catch{
                        if(!stale){stale=true;publish(notice(clock,"stale","catalogue_refresh_required"));}
                        return;
                    }
                    let fact:Quote;
                    try{fact=quote(row,product,clock.now());}
                    catch{
                        if(!stale){stale=true;publish(notice(clock,"stale","invalid_quote"));}
                        return;
                    }
                    if(BigInt(fact.sourceMicros)<BigInt(clock.now()-8000)*1000n||
                        BigInt(fact.bookMicros)<BigInt(clock.now()-15000)*1000n){
                        if(!stale){stale=true;publish(notice(clock,"stale","old_quote"));}
                        return;
                    }
                    if(latest&&BigInt(fact.sourceMicros)<=BigInt(latest.sourceMicros)){
                        if(fact.sourceMicros===latest.sourceMicros&&
                          [fact.bookMicros,fact.bid,fact.ask,fact.bidSize,fact.askSize].join()!==
                          [latest.bookMicros,latest.bid,latest.ask,latest.bidSize,latest.askSize].join())
                            publish(notice(clock,"gap","conflicting_quote_identity"));
                        return;
                    }
                    if(latest&&BigInt(fact.sourceMicros)-BigInt(latest.sourceMicros)>8_000_000n)
                        publish(notice(clock,"gap","quote_time_discontinuity"));
                    latest=fact;stale=false;flush();publish(Object.freeze({kind:"data",value:fact}));
                });
                flush();
                demand={listeners:queue,stop(){timer?.();stop();}};
                quoteDemands.set(key,demand);
            }
            const listener=watch(receive);demand.listeners.add(listener);
            const entry=demand;
            return registered(()=>{
                entry.listeners.delete(listener);
                if(!entry.listeners.size){quoteDemands.delete(key);entry.stop();}
            });
        },
        perpetualObservations(input,index,receive){
            const product=bound(input,"quote");
            const reference=resolve(index.instrumentKey,index.revision);
            if(product.kind!=="perpetual"||reference.kind!=="index"||
                !/^\.[A-Za-z0-9][A-Za-z0-9_-]{1,40}$/.test(reference.symbol)||subscribers.size>=128)
                throw Error("Unqualified Delta observations");
            const stops:(()=>void)[]=[];
            const listener=watch(receive);
            try{
                for(const [channel,symbol,kind] of [
                    ["mark_price","MARK:"+product.symbol,"mark"],
                    ["spot_price",reference.symbol,"index"],
                    ["funding_rate",product.symbol,"funding_indication"],
                ] as const){
                    let last:bigint|null=null,timer:Scheduled|undefined,stale=false;
                    const timeout=kind==="funding_indication"?60_000:8_000;
                    const arm=()=>{
                        timer?.();
                        timer=clock.later(timeout,()=>{
                            if(!stale){stale=true;listener(notice(clock,"stale",kind+"_timeout"));}
                        });
                    };
                    const stop=feed.subscribe(channel,symbol,row=>{
                        if(!row){last=null;stale=false;listener(notice(clock,"gap",kind+"_disconnected"));arm();return;}
                        const now=clock.now();
                        try{
                            bound(product,"quote");resolve(reference.instrumentKey,reference.revision);
                            if(typeof row.ts!=="string"||!/^\d{16}$/.test(row.ts))throw Error("Invalid Delta timestamp");
                            const current=BigInt(row.ts);
                            if(last!==null&&current<=last)return;
                            if(current<BigInt(now-timeout)*1000n||current>BigInt(now+2000)*1000n)throw Error("Stale Delta observation");
                            const base={product,sourceMicros:row.ts,receivedAt:now};
                            let value:PerpetualObservation;
                            if(kind==="funding_indication"){
                                const period=Number(row.fi);
                                if(typeof row.nfr!=="string"||!/^\d{16}$/.test(row.nfr)||BigInt(row.nfr)<=current||
                                    !Number.isSafeInteger(period)||period<60||period>86400)throw Error("Invalid Delta funding indication");
                                value={...base,kind,venueRate:numeric(row.fr),intervalSeconds:period,nextMicros:row.nfr};
                            }else{
                                const price=numeric(row.p);
                                if(price==="0"||price.startsWith("-"))throw Error("Invalid Delta price");
                                value={...base,kind,price};
                            }
                            last=current;stale=false;arm();listener({kind:"data",value});
                        }catch{
                            if(!stale){stale=true;listener(notice(clock,"stale",kind+"_unavailable"));}
                        }
                    });
                    arm();
                    stops.push(()=>{stop();timer?.();});
                }
            }catch(error){stops.forEach(stop=>stop());throw error;}
            return registered(()=>stops.forEach(stop=>stop()));
        },
        closedBars(input,resolution,receive){
            const product=bound(input,"history"),step=intervals[resolution],key=product.revision+"/"+resolution;
            if(!Object.hasOwn(intervals,resolution)||product.calendar!=="utc-24x7") throw Error("Unqualified Delta bar schedule");
            if(subscribers.size>=128) throw Error("Delta consumer limit");
            let demand=barDemands.get(key);
            if(!demand) {
                const queue=new Set<(event:Observation<Candle>)=>void>();
                const publish=(event:Observation<Candle>)=>queue.forEach(listener=>listener(event));
                let next:number|undefined,pending=false,stopped=false,generation=0,lastAttempt=-Infinity;
                let drought:(()=>void)|undefined;
                const monitor=()=>{
                    drought?.();
                    drought=clock.later(20_000,()=>publish(notice(clock,"stale","bar_updates_timeout")));
                };
                const stop=feed.subscribe(`candlestick_${resolution}`,product.symbol,row=>{
                    if(!row){generation++;publish(notice(clock,"gap","public_socket_interrupted"));return;}
                    if(row.res!==resolution||typeof row.ts!=="string"||!/^\d{16}$/.test(row.ts)) return;
                    const now=clock.now(),end=Math.floor((now-2000)/step)*step;
                    if(BigInt(row.ts)>BigInt(now+2000)*1000n||BigInt(row.ts)<BigInt(now-15_000)*1000n) return;
                    monitor();
                    if(pending||now-lastAttempt<5000||next!==undefined&&next>=end) return;
                    const first=Math.max(next??(end-step),end-step*16),current=generation;
                    if(next!==undefined&&first>next) publish(notice(clock,"gap","bar_repair_limit"));
                    if(next===undefined) next=first;
                    lastAttempt=now;pending=true;
                    void history(product,resolution,first,end).then(result=>{
                        if(stopped||current!==generation) return;
                        const facts=new Map(result.candles.map(c=>[c.opensAt,c]));
                        // Deliver in order and keep the cursor at a missing slot.
                        for(let t=first;t<end;t+=step){
                            const fact=facts.get(t);
                            if(!fact){publish(notice(clock,"gap","missing_closed_bar"));break;}
                            next=t+step;
                            publish(Object.freeze({kind:"data",value:fact}));
                        }
                    }).catch(()=>{if(!stopped&&current===generation)publish(notice(clock,"stale","closed_bar_unavailable"));})
                      .finally(()=>{pending=false;});
                });
                monitor();
                demand={listeners:queue,stop(){stopped=true;drought?.();stop();}};
                barDemands.set(key,demand);
            }
            const listener=watch(receive);demand.listeners.add(listener);
            const entry=demand;
            return registered(()=>{
                entry.listeners.delete(listener);
                if(!entry.listeners.size){barDemands.delete(key);entry.stop();}
            });
        },
        close(){
            closed=true;refreshTimer?.();
            for(const stop of [...subscribers])stop();
            feed.close();for(const request of requests)request.abort();candles.clear();
        }
    };
}
