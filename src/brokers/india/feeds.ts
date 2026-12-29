import {valid} from "../upstox/india.js";
import {angelSegments,fySegments} from "./scrip.js";
import type {master} from "./master.js";
import type {HintEndpoint} from "../upstox/hints.js";

type Listing=ReturnType<ReturnType<typeof master>["resolve"]>;
export function smartFeed(account:string,key:string,token:string,feed:string,entry?:Listing):HintEndpoint{
    const headers={Authorization:"Bearer "+token,"x-api-key":key,"x-client-code":account,"x-feed-token":feed};
    if(!entry)return {url:"wss://tns.angelone.in/smart-order-update",headers};
    return {url:"wss://smartapisocket.angelone.in/smart-stream",headers,
        start:send=>send(JSON.stringify({correlationID:"market",action:1,params:{mode:1,
            tokenList:[{exchangeType:angelSegments[entry.exchange],tokens:[entry.token]}]}}))};
}

// FYERS v3 HSM framing. Only the auth result and acknowledgement sequence are
// interpreted. Payloads invalidate the cached quote and cannot supply prices.
function packet(type:number,...fields:Buffer[]){
    const size=2+fields.reduce((n,f)=>n+3+f.length,0);
    const out=Buffer.alloc(size+2);
    out.writeUInt16BE(size);out[2]=type;out[3]=fields.length;
    let i=4;
    for(const [index,field] of fields.entries()){
        out[i++]=index+1;out.writeUInt16BE(field.length,i);i+=2;field.copy(out,i);i+=field.length;
    }
    return out;
}
export function fyFeed(auth:string,entry?:Listing):HintEndpoint{
    if(!entry)return {url:"wss://socket.fyers.in/trade/v3",headers:{authorization:auth},
        start:send=>send(JSON.stringify({T:"SUB_ORD",SLIST:["orders","positions","trades"],SUB_T:1}))};
    valid(entry.item.classification.contractType!=="index");
    const topic=Buffer.from("sf|"+fySegments[entry.token.slice(0,4)]!.toLowerCase()+"|"+entry.token.slice(10));
    const source=Buffer.from("TradeAstra"),channel=11;
    let interval=0,count=0,authorized=false;
    return {url:"wss://socket.fyers.in/hsm/v1-5/prod",
        start:send=>send(packet(1,Buffer.from(auth),Buffer.from("P"),Buffer.of(1),source)),
        receive:(data,send)=>{
            valid(Buffer.isBuffer(data)&&data.length>=3);
            if(data[2]===1){
                valid(!authorized&&data.length>=15&&data.readUInt16BE(5)===1&&data[7]===75&&data.readUInt16BE(9)===4);
                interval=data.readUInt32BE(11);authorized=true;
                const bits=Buffer.alloc(8);bits.writeBigUInt64BE(1n<<BigInt(channel));
                const mode=packet(12,bits,Buffer.from("L"));mode.writeUInt16BE(0);send(mode);
                const symbols=Buffer.concat([Buffer.of(0,1,topic.length),topic]);
                const subscribe=packet(4,symbols,Buffer.of(channel));
                // SDK subscription length includes the auth context even though it isn't resent.
                subscribe.writeUInt16BE(18+symbols.length+Buffer.byteLength(auth)+source.length);
                send(subscribe);
            }
            if(data[2]===4){
                valid(authorized&&data.length>=8&&data[7]===75);
                return true;
            }
            if(data[2]!==6)return false;
            valid(authorized&&data.length>=7);
            if(interval&&++count===interval){send(packet(3,data.subarray(3,7)));count=0;}
            return true;
        }};
}
