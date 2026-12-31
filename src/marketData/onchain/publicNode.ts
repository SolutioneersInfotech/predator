import type {ReadRpc} from "./uniswapV3.js";

export const basePublicNodeEndpoint="https://base-rpc.publicnode.com";
const allowed=new Set(["eth_chainId","eth_getBlockByNumber","eth_getLogs","eth_call","eth_getTransactionReceipt"]);
const MAX_BYTES=1024*1024;

/**
 * Fixed keyless Base read transport, not an activated source. Caller must
 * gate each read with the durable authorization/lease and quota mechanism.
 * No retry or redirect. Returns only RPC result; errors never echo payload.
 */
export function basePublicNodeRpc(signal:AbortSignal,request:typeof fetch=fetch):ReadRpc {
 let id=0;
 return async(method,params)=>{
  if(!allowed.has(method)||signal.aborted)throw Error("Spot RPC read unavailable");
  const requestId=++id;
  const response=await request(basePublicNodeEndpoint,{method:"POST",headers:{"Content-Type":"application/json"},
   body:JSON.stringify({jsonrpc:"2.0",id:requestId,method,params}),redirect:"error",credentials:"omit",cache:"no-store",
   signal:AbortSignal.any([signal,AbortSignal.timeout(8000)])}).catch(()=>{throw Error("Spot RPC read unavailable");});
  if(!response.ok||!response.body){
   void response.body?.cancel().catch(()=>{});
   throw Error(response.status===429?"Spot RPC rate limited":"Spot RPC read unavailable");
  }
  const reader=response.body.getReader(),parts:Uint8Array[]=[];
  try{
   let length=0;
   for(;;){const {done,value}=await reader.read();if(done)break;
    length+=value.byteLength;if(length>MAX_BYTES)throw Error("Spot RPC size bound");parts.push(value);
   }
   const raw:unknown=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(parts)));
   if(!raw||typeof raw!=="object"||Array.isArray(raw))throw Error("Spot RPC malformed");
   const value=raw as Record<string,unknown>;
   if(value.jsonrpc!=="2.0"||value.id!==requestId||Object.hasOwn(value,"error")||!Object.hasOwn(value,"result"))
    throw Error("Spot RPC malformed");
   return value.result;
  }catch{throw Error("Spot RPC response unavailable");}
  finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
 };
}
