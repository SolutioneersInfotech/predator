import {readJSON,object} from "./wire.js";
import {symbolPattern} from "../public/catalogue.js";

export type Scheduled=()=>void;
export type Clock={now():number;later(ms:number,call:()=>void):Scheduled};
export const systemClock:Clock={now:Date.now,later(ms,call){const timer=setTimeout(call,ms);return ()=>clearTimeout(timer);}};
export type Socket={send(message:string):void;close():void};
export type SocketEvents={open():void;message(data:string):void;disconnect(throttled?:boolean):void};
export type Connect=(url:string,events:SocketEvents)=>Socket;

type Listener=(data:Record<string,unknown>|null)=>void;
type Channel="ticker"|"ob_l1"|"mark_price"|"spot_price"|"funding_rate"|`candlestick_${string}`;
type Demand={name:Channel;symbol:string;listeners:Set<Listener>};
const notify=(listener:Listener,data:Record<string,unknown>|null)=>{try{listener(data);}catch{/* Isolate subscriber failures. */}};

export function sharedFeed(url:string,connect:Connect,clock:Clock) {
    const demands=new Map<string,Demand>();
    let socket:Socket|undefined,epoch=0,open=false,attempt=0,disposed=false,total=0;
    let throttledUntil=0;
    let reconnect:Scheduled|undefined,watchdog:Scheduled|undefined;

    function send(type:"subscribe"|"unsubscribe",channel:Pick<Demand,"name"|"symbol">) {
        socket?.send(JSON.stringify({type,payload:{channels:[{name:channel.name,symbols:[channel.symbol]}]}}));
    }
    function stop() {
        ++epoch;
        reconnect?.();reconnect=undefined;watchdog?.();watchdog=undefined;
        open=false;const previous=socket;socket=undefined;previous?.close();
    }
    function start() {
        if(disposed||demands.size===0||socket||reconnect) return;
        // An idle unsubscribe must not reset a venue-imposed reconnect cooldown.
        const remaining=throttledUntil-clock.now();
        if(remaining>0){
            reconnect=clock.later(remaining,()=>{reconnect=undefined;start();});
            return;
        }
        const current=++epoch;
        let receivedHeartbeat=false;
        function disconnect(throttled=false) {
            if(current!==epoch) return;
            if(throttled)throttledUntil=clock.now()+300_000;
            stop();
            for(const row of demands.values()) for(const listener of row.listeners) notify(listener,null);
            if(disposed||demands.size===0) return;
            const delay=throttled?300_000:Math.min(30_000,1000*2**Math.min(attempt++,5));
            reconnect=clock.later(delay,()=>{reconnect=undefined;start();});
        }
        function monitor() {
            watchdog?.();
            watchdog=clock.later(35_000,()=>disconnect());
        }
        try {
            socket=connect(url,{
                open(){
                    if(current!==epoch) return;
                    open=true;socket?.send(JSON.stringify({type:"enable_heartbeat"}));monitor();
                    for(const row of demands.values()) send("subscribe",row);
                },
                message(data){
                    if(current!==epoch||data.length>262_144) return;
                    let row:Record<string,unknown>;
                    try {row=object(readJSON(data));} catch {return;}
                    if(row.type==="heartbeat") {
                        if(!receivedHeartbeat) {receivedHeartbeat=true;attempt=0;}
                        monitor();return;
                    }
                    if(typeof row.type!=="string"||typeof row.sy!=="string") return;
                    const demand=demands.get(row.type+"|"+row.sy);
                    if(demand) for(const listener of demand.listeners) notify(listener,row);
                },
                disconnect
            });
            if(current===epoch) monitor();
        } catch {disconnect();}
    }
    return {
        state(){return open?"connected" as const:reconnect?"backoff" as const:socket?"connecting" as const:"idle" as const;},
        subscribe(name:Channel,symbol:string,listener:Listener) {
            const symbolOK=name==="mark_price"?symbol.startsWith("MARK:")&&symbolPattern.test(symbol.slice(5)):
                name==="spot_price"?/^\.[A-Za-z0-9][A-Za-z0-9_-]{1,40}$/.test(symbol):symbolPattern.test(symbol);
            if(disposed||!symbolOK||!["ticker","ob_l1","mark_price","spot_price","funding_rate"].includes(name)&&
                !/^candlestick_(1m|5m|15m|30m|1h|1d)$/.test(name))
                throw Error("Unsupported public Delta subscription");
            const key=name+"|"+symbol;
            if(total>=128||(!demands.has(key)&&demands.size>=32)) throw Error("Delta subscription limit");
            let row=demands.get(key);
            const isNew=!row;
            if(!row) {row={name,symbol,listeners:new Set()};demands.set(key,row);}
            // Wrap the callback so repeated registrations have independent ownership.
            const receive:Listener=data=>listener(data);
            row.listeners.add(receive);total++;
            if(isNew&&open) send("subscribe",row);
            start();
            return ()=>{
                if(!row.listeners.delete(receive)) return;
                total--;
                if(!row.listeners.size){
                    demands.delete(key);
                    if(open) send("unsubscribe",row);
                    if(!demands.size) {attempt=0;stop();}
                }
            };
        },
        close(){disposed=true;demands.clear();total=0;stop();}
    };
}
