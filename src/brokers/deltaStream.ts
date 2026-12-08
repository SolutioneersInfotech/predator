import {object,readJSON} from "../marketData/delta/wire.js";
import type {PrivateObservation} from "./registry.js";

export type SocketTransport=(url:string,callbacks:{open():void;message(text:string):void;gap():void})=>{
    send(message:string):void;close():void;
};

export function deltaPrivateFeed(p:{connect:SocketTransport;url:string;clock:()=>string;auth:(time:string)=>object;
    decode:(raw:unknown)=>PrivateObservation|null;now:()=>number;reconnectMs?:number}) {
    let socket:ReturnType<SocketTransport>|undefined, retry:ReturnType<typeof setTimeout>|undefined,
        watchdog:ReturnType<typeof setInterval>|undefined, receiver:((e:PrivateObservation)=>void)|undefined;
    let epoch=0, failures=0, started=0, last=0, authenticated=false;
    const sequences=new Map<string,bigint>();
    const send=(value:object)=>socket?.send(JSON.stringify(value));
    function reset(){
        epoch++;
        clearTimeout(retry);clearInterval(watchdog);
        retry=undefined;watchdog=undefined;
        const current=socket;socket=undefined;current?.close();
        sequences.clear();authenticated=false;
    }
    function failed(){
        reset();
        if(!receiver)return;
        receiver({channel:"orders",kind:"gap",sequence:null,symbol:null});
        const delay=Math.min(8000,(p.reconnectMs??250)*2**Math.min(failures++,6));
        retry=setTimeout(connect,delay);retry.unref?.();
    }
    function connect(){
        if(!receiver)return;
        const generation=++epoch;
        started=last=p.now();
        try{
            socket=p.connect(p.url,{
                open(){if(generation===epoch){last=p.now();send(p.auth(p.clock()));}},
                message(text){
                    if(generation!==epoch||text.length>262144)return;
                    try{
                        const r=object(readJSON(text));
                        last=p.now();
                        if(!authenticated){
                            if(r.type!=="key-auth"&&r.type!=="auth")return;
                            if(r.success!==true){failed();return;}
                            authenticated=true;
                            receiver?.({channel:"orders",kind:"connected",sequence:null,symbol:null});
                            send({type:"enable_heartbeat"});
                            send({type:"subscribe",payload:{channels:[{name:"orders",symbols:["all"]},
                                {name:"positions",symbols:["all"]},{name:"user_trades",symbols:["all"]},{name:"margins"}]}});
                            return;
                        }
                        if(r.type==="heartbeat")return;
                        const event=p.decode(r);
                        if(!event)return;
                        if(event.channel==="orders"&&event.sequence!==null){
                            const key=event.symbol??"*", sequence=BigInt(event.sequence), prior=sequences.get(key);
                            if(prior!==undefined&&sequence<=prior)return;
                            if(event.kind!=="snapshot"&&prior!==undefined&&sequence!==prior+1n){failed();return;}
                            if(sequences.size>=256&&!sequences.has(key)){failed();return;}
                            sequences.set(key,sequence);
                        }
                        failures=0;
                        receiver?.(event);
                    } catch {failed();}
                },
                gap(){if(generation===epoch)failed();}
            });
            watchdog=setInterval(()=>{if(generation===epoch&&(authenticated?p.now()-last>38000:p.now()-started>8000))failed();},1000);
            watchdog.unref?.();
        }catch{failed();}
    }
    return {
        stream(onEvent:(event:PrivateObservation)=>void){
            if(receiver)throw Error("broker_stream_busy");
            receiver=onEvent;failures=0;connect();
            return ()=>{if(receiver===onEvent){receiver=undefined;reset();}};
        },
        close(){receiver=undefined;reset();}
    };
}
