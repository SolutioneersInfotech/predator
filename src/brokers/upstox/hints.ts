import {randomUUID} from "node:crypto";
import WebSocket from "ws";

// Same invalidation-only policy as TESTNET privateHints. Neither protobuf nor
// portfolio frames are accepted as financial facts. A bounded REST read verifies them.
export function hints(connect=(url:string)=>new WebSocket(url,{followRedirects:false,handshakeTimeout:5000,maxPayload:262144}),
    now=Date.now){
    let next=0,attempt=0,dirty=0,opened=false,until=0,busy=false,watch="",closed=false;
    let socket:WebSocket|undefined;
    function reset(){
        const prior=socket;socket=undefined;opened=false;
        prior?.terminate();
    }
    const timer=setInterval(()=>{if(until<=now())reset();},5000);
    timer.unref();
    function demand(authorize:()=>Promise<string>,id="",subscribe?:()=>unknown[]){
        if(closed)return;
        until=now()+30000;
        if(opened&&socket&&watch!==id){
            reset();next=now()+1000;dirty++;
        }
        if(!socket&&!busy&&now()>=next){
            busy=true;
            next=now()+Math.min(60000,2000*2**Math.min(5,attempt++));
            void authorize().then(url=>{
                if(closed||now()>=until)return;
                const ws=connect(url);socket=ws;
                ws.on("error",()=>ws.terminate());
                ws.on("close",()=>{if(socket===ws){socket=undefined;opened=false;dirty++;}});
                ws.once("open",()=>{
                    if(socket!==ws)return;
                    watch=id;opened=true;dirty++;
                    try{
                        if(subscribe){for(const frame of subscribe())ws.send(JSON.stringify(frame));}
                        else if(id)ws.send(Buffer.from(JSON.stringify({guid:randomUUID(),method:"sub",data:{mode:"ltpc",instrumentKeys:[id]}})));
                    }catch{reset();}
                });
                ws.on("message",()=>{if(socket===ws){attempt=0;dirty++;}});
            }).catch(()=>{}).finally(()=>{busy=false;});
        }
        return dirty;
    }
    return {demand,connected:()=>opened,close(){closed=true;clearInterval(timer);reset();}};
}
