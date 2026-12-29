import {randomUUID} from "node:crypto";
import WebSocket from "ws";

type Send=(frame:string|Buffer)=>void;
export type HintEndpoint={url:string;heartbeat?:(send:Send)=>void;maxAge?:number;headers?:Record<string,string>;start?:(send:Send)=>void;receive?:(data:unknown,send:Send)=>boolean};

// Same invalidation-only policy as TESTNET privateHints. Neither protobuf nor
// portfolio frames are accepted as financial facts. A bounded REST read verifies them.
export function hints(connect=(url:string,headers?:Record<string,string>)=>new WebSocket(url,{headers,followRedirects:false,handshakeTimeout:5000,maxPayload:262144}),
    now=Date.now){
    let next=0,attempt=0,dirty=0,opened=false,until=0,busy=false,watch="",closed=false;
    let socket:WebSocket|undefined,ready=false;
    let pulse:NodeJS.Timeout|undefined,rotate:NodeJS.Timeout|undefined;
    function cleanup(){clearInterval(pulse);clearTimeout(rotate);}
    function reset(){
        cleanup();const prior=socket;socket=undefined;opened=false;ready=false;
        prior?.terminate();
    }
    const timer=setInterval(()=>{if(until<=now())reset();},5000);
    timer.unref();
    function demand(authorize:()=>Promise<string|HintEndpoint>,id="",subscribe?:()=>unknown[]){
        if(closed)return;
        until=now()+30000;
        if(opened&&socket&&watch!==id){
            reset();next=now()+1000;dirty++;
        }
        if(!socket&&!busy&&now()>=next){
            busy=true;
            next=now()+Math.min(60000,2000*2**Math.min(5,attempt++));
            void authorize().then(endpoint=>{
                if(closed||now()>=until)return;
                const protocol=typeof endpoint==="string"?{url:endpoint}:endpoint;
                const ws=connect(protocol.url,protocol.headers);socket=ws;
                const send:Send=frame=>ws.send(frame);
                ws.on("error",()=>ws.terminate());
                ws.on("close",()=>{if(socket===ws){cleanup();socket=undefined;opened=false;ready=false;dirty++;}});
                ws.once("open",()=>{
                    if(socket!==ws)return;
                    watch=id;opened=true;ready=!protocol.receive;dirty++;
                    try{
                        if(protocol.maxAge)rotate=setTimeout(()=>{reset();dirty++;},protocol.maxAge).unref();
                        if(protocol.heartbeat)pulse=setInterval(()=>{
                            try{protocol.heartbeat!(send);}catch{reset();dirty++;}
                        },20000).unref();
                        if(protocol.start)protocol.start(send);
                        else if(subscribe){for(const frame of subscribe())ws.send(JSON.stringify(frame));}
                        else if(id)ws.send(Buffer.from(JSON.stringify({guid:randomUUID(),method:"sub",data:{mode:"ltpc",instrumentKeys:[id]}})));
                    }catch{reset();}
                });
                ws.on("message",data=>{
                    if(socket!==ws)return;
                    try{
                        if(protocol.receive&&!protocol.receive(data,send))return;
                        ready=true;attempt=0;dirty++;
                    }catch{reset();dirty++;}
                });
            }).catch(()=>{}).finally(()=>{busy=false;});
        }
        return dirty;
    }
    return {demand,connected:()=>ready,close(){closed=true;clearInterval(timer);reset();}};
}
