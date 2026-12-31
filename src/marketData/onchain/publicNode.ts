import type {ReadRpc} from "./uniswapV3.js";

export const basePublicNodeEndpoint="https://base-rpc.publicnode.com";
const allowed=new Set(["eth_chainId","eth_getBlockByNumber","eth_getLogs","eth_call","eth_getTransactionReceipt"]);
const MAX_BYTES=1024*1024;
// Fixed categories only. The message remains compatible with existing
// behavior, including the scheduler's special 429 cooldown.
export type SpotRpcFailure="request_unavailable"|"request_timeout"|"rate_limited"|"access_denied"|"http_unavailable"|"response_size"|"response_invalid"|"response_unavailable";
export class SpotRpcError extends Error {
 constructor(readonly category:SpotRpcFailure,message:string){super(message);}
}

/**
 * Fixed keyless Base read transport, not an activated source. Caller must
 * gate each read with the durable authorization/lease and quota mechanism.
 * No retry or redirect. Returns only RPC result; errors never echo payload.
 */
export function basePublicNodeRpc(signal:AbortSignal,request:typeof fetch=fetch):ReadRpc {
 let id=0;
 return async(method,params)=>{
  if(!allowed.has(method)||signal.aborted)throw new SpotRpcError("request_unavailable","Spot RPC read unavailable");
  const requestId=++id;
  const timeout=AbortSignal.timeout(8000);
  const response=await request(basePublicNodeEndpoint,{method:"POST",headers:{"Content-Type":"application/json"},
   body:JSON.stringify({jsonrpc:"2.0",id:requestId,method,params}),redirect:"error",credentials:"omit",cache:"no-store",
   signal:AbortSignal.any([signal,timeout])}).catch(()=>{throw new SpotRpcError(timeout.aborted&&!signal.aborted?"request_timeout":"request_unavailable","Spot RPC read unavailable");});
  if(!response.ok||!response.body){
   void response.body?.cancel().catch(()=>{});
   throw new SpotRpcError(response.status===429?"rate_limited":response.status===403||response.status===401?"access_denied":"http_unavailable",response.status===429?"Spot RPC rate limited":"Spot RPC read unavailable");
  }
  const reader=response.body.getReader(),parts:Uint8Array[]=[];
  try{
   let length=0;
   for(;;){const {done,value}=await reader.read();if(done)break;
    length+=value.byteLength;if(length>MAX_BYTES)throw new SpotRpcError("response_size","Spot RPC response unavailable");parts.push(value);
   }
   let raw:unknown;
   try{raw=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(parts)));}
   catch{throw new SpotRpcError("response_invalid","Spot RPC response unavailable");}
   if(!raw||typeof raw!=="object"||Array.isArray(raw))throw new SpotRpcError("response_invalid","Spot RPC response unavailable");
   const value=raw as Record<string,unknown>;
   if(value.jsonrpc!=="2.0"||value.id!==requestId||Object.hasOwn(value,"error")||!Object.hasOwn(value,"result"))
    throw new SpotRpcError("response_invalid","Spot RPC response unavailable");
   return value.result;
  }catch(error){if(error instanceof SpotRpcError)throw error;throw new SpotRpcError(timeout.aborted&&!signal.aborted?"request_timeout":"response_unavailable","Spot RPC response unavailable");}
  finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
 };
}
