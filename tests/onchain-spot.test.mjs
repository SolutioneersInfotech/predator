import test from "node:test";
import assert from "node:assert/strict";
import {SWAP_TOPIC,HOUR,spotIdentity,spotSourceIdentity,readFinalizedSwapChunk,hourlySpotBars,MAX_LOGS} from "../src/marketData/onchain/uniswapV3.ts";
import {basePublicNodeRpc,basePublicNodeEndpoint} from "../src/marketData/onchain/publicNode.ts";
import {evaluateSpotConsensus,spotWindow} from "../src/picks/intelligence/spotModel.ts";

const t=1_800_000_000_000,from=Math.floor(t/HOUR)*HOUR,to=from+2*HOUR,now=to+30_000;
const hash=n=>"0x"+BigInt(n).toString(16).padStart(64,"0");
const qty=n=>"0x"+BigInt(n).toString(16);
const word=n=>BigInt.asUintN(256,BigInt(n)).toString(16).padStart(64,"0");
const pool="0x"+"ab".repeat(20);
const auth=chainId=>({chainId,pool,termsEvidenceHash:"a".repeat(64),poolEvidenceHash:"b".repeat(64),reviewedAt:now-1,validUntil:now+HOUR,
 automatedRead:true,derivedDisplay:true,internalRetention:true,authenticatedAudience:true,completenessReviewed:true});
const guard=async()=>{},consume=async()=>true,clock=()=>now;
const timestamps=new Map([[1,from-1000],[2,from+1000],[3,from+2000],[4,to],[5,to+1000]]);
const block=(n)=>({number:qty(n),hash:hash(n),parentHash:hash(n-1),timestamp:qty(timestamps.get(n)/1000)});
function log(chainId,n,index,price,amount=1n){
 const base=amount*10n**18n,quote=-BigInt(price)*amount*10n**6n,
  amounts=chainId===1?[quote,base]:[base,quote];
 return {address:pool,removed:false,blockNumber:qty(n),blockHash:hash(n),transactionHash:hash(100+n),transactionIndex:qty(0),logIndex:qty(index),
  topics:[SWAP_TOPIC,hash(111),hash(112)],data:"0x"+[...amounts,2n**96n,123n,0n].map(word).join("")};
}
function fixture(chainId,logs=[log(chainId,3,1,2100),log(chainId,2,1,2000,2n),log(chainId,3,0,1900)]){
 const calls=[];
 const rpc=async(method,params)=>{
  calls.push({method,params});
  if(method==="eth_chainId")return qty(chainId);
  if(method==="eth_getBlockByNumber")return block(params[0]==="finalized"?5:Number(BigInt(params[0])));
  if(method==="eth_getLogs")return logs;
  if(method==="eth_call"){
   assert.deepEqual(params[1],{blockHash:hash(5),requireCanonical:true});
   const id=spotIdentity(chainId),{to,data}=params[0];
   if(to===id.factory){
    const [a,b]=[id.baseToken,id.quoteToken].sort();
    assert.equal(data,"0x1698ee82"+a.slice(2).padStart(64,"0")+b.slice(2).padStart(64,"0")+word(id.feeTier));
    return "0x"+pool.slice(2).padStart(64,"0");
   }
   assert.equal(data,"0x313ce567");assert.ok([id.baseToken,id.quoteToken].includes(to));
   return "0x"+word(to===id.baseToken?18:6);
  }
  throw Error("unexpected RPC method");
 };
 return {rpc,calls};
}

for(const chainId of [1,8453])test("finalized exact trade deltas normalize orientation on chain "+chainId,async()=>{
 const {rpc,calls}=fixture(chainId);
 let before=0,permits=0;
 const chunk=await readFinalizedSwapChunk(auth(chainId),1,4,rpc,async()=>{++before;},async()=>{++permits;return true;},clock);
 assert.equal(permits,calls.length);assert.ok(before>calls.length*2);
 assert.deepEqual(chunk.swaps.map(s=>s.price),["2000","1900","2100"]);
 assert.deepEqual(calls.find(c=>c.method==="eth_getLogs").params,[{address:pool,topics:[SWAP_TOPIC],fromBlock:"0x1",toBlock:"0x4"}]);
 const {candles,missing}=hourlySpotBars([chunk],from,to);
 assert.deepEqual(missing,[from+HOUR]);assert.equal(candles.length,1);
 assert.deepEqual(Object.fromEntries(["open","high","low","close","volume","quoteVolume","trades","base","quote","chainId","executionAuthority"].map(k=>[k,candles[0][k]])),
  {open:"2000",high:"2100",low:"1900",close:"2100",volume:"4",quoteVolume:"8000",trades:3,base:"WETH",quote:"USDC",chainId,executionAuthority:"NONE"});
});

test("wrong rights, revoked lease, budget and chain fail before source reads",async()=>{
 let n=0;const f=fixture(8453),rpc=async(...args)=>{++n;return f.rpc(...args);};
 await assert.rejects(readFinalizedSwapChunk({...auth(8453),automaticRead:false,automatedRead:false},1,4,rpc,guard,consume,clock));
 await assert.rejects(readFinalizedSwapChunk(auth(8453),1,4,rpc,async()=>{throw Error("revoked");},consume,clock));
 await assert.rejects(readFinalizedSwapChunk(auth(8453),1,4,rpc,guard,async()=>false,clock));
 assert.equal(n,0);
 await assert.rejects(readFinalizedSwapChunk(auth(1),1,4,rpc,guard,consume,clock));
 assert.equal(n,1);
});
test("malformed logs, removed, duplicate, wrong block, truncated and unfinalized data fail closed",async()=>{
 const valid=log(8453,2,1,2000);
 const bads=[[{...valid,removed:true}],[{...valid,blockHash:hash(9)}],[{...valid,data:valid.data.slice(0,-2)}],
  [{...valid,address:"0x"+"ff".repeat(20)}],[valid,valid],Array(MAX_LOGS).fill(valid),
  [{...valid,blockNumber:qty(6)}]];
 for(const logs of bads){
  await assert.rejects(readFinalizedSwapChunk(auth(8453),1,4,fixture(8453,logs).rpc,guard,consume,clock));
 }
 await assert.rejects(readFinalizedSwapChunk(auth(8453),1,6,fixture(8453).rpc,guard,consume,clock));
});
test("finalized head rollback, factory mismatch, expired review deny",async()=>{
 const f=fixture(8453);let finalCount=0;
 await assert.rejects(readFinalizedSwapChunk(auth(8453),1,4,async(method,params)=>{
  if(method==="eth_getBlockByNumber"&&params[0]==="finalized"&&++finalCount===2)return {...block(5),hash:hash(999)};
  return f.rpc(method,params);
 },guard,consume,clock));
 await assert.rejects(readFinalizedSwapChunk(auth(8453),1,4,async(method,params)=>method==="eth_call"?"0x"+word(0):f.rpc(method,params),guard,consume,clock));
 await assert.rejects(readFinalizedSwapChunk({...auth(8453),validUntil:now},1,4,f.rpc,guard,consume,clock));
});
test("empty trade range is not candle, adjacent coverage and terms enforced",async()=>{
 const empty=await readFinalizedSwapChunk(auth(8453),1,4,fixture(8453,[]).rpc,guard,consume,clock);
 assert.deepEqual(hourlySpotBars([empty],from,to),{candles:[],missing:[from,from+HOUR]});
 const a=await readFinalizedSwapChunk(auth(8453),1,2,fixture(8453,[]).rpc,guard,consume,clock);
 const b=await readFinalizedSwapChunk(auth(8453),3,4,fixture(8453,[]).rpc,guard,consume,clock);
 assert.equal(hourlySpotBars([a,b],from,to).missing.length,2);
 assert.throws(()=>hourlySpotBars([a,{...b,first:{...b.first,parentHash:hash(88)}}],from,to));
 assert.throws(()=>hourlySpotBars([a,{...b,termsEvidenceHash:"d".repeat(64)}],from,to));
 assert.throws(()=>hourlySpotBars([a,{...b,poolEvidenceHash:"d".repeat(64)}],from,to));
 assert.throws(()=>hourlySpotBars([{...empty,first:{...empty.first,timestamp:from}}],from,to));
});
test("Base transport fixed host, response ID, RPC allowlist, bounded failures",async()=>{
 let calls=0;
 const signal=new AbortController().signal;
 const rpc=basePublicNodeRpc(signal,async(url,options)=>{
  calls++;assert.equal(url,basePublicNodeEndpoint);assert.equal(options.redirect,"error");assert.equal(options.credentials,"omit");
  const req=JSON.parse(options.body);assert.equal(req.method,"eth_chainId");return new Response(JSON.stringify({jsonrpc:"2.0",id:req.id,result:"0x2105"}));
 });
 assert.equal(await rpc("eth_chainId",[]),"0x2105");
 await assert.rejects(rpc("eth_sendRawTransaction",[]));assert.equal(calls,1);
 for(const [response,category] of [[new Response("private-payload",{status:429}),"rate_limited"],[new Response("private-payload",{status:403}),"access_denied"],[new Response("private-payload",{status:503}),"http_unavailable"],[new Response(JSON.stringify({jsonrpc:"2.0",id:999,result:1})),"response_invalid"],[new Response("a".repeat(1024*1024+1)),"response_size"]]){
  await assert.rejects(basePublicNodeRpc(signal,async()=>response)("eth_chainId",[]),error=>error.category===category&&!error.message.includes("private-payload"));
 }
 await assert.rejects(basePublicNodeRpc(signal,async()=>{throw Error("private-payload");})("eth_chainId",[]),error=>error.category==="request_unavailable"&&!error.message.includes("private-payload"));
});
test("spot-only model emits a descriptive observation, no execution, leverage, target or fabricated confidence",()=>{
 const cut=to,identity=spotSourceIdentity(8453,pool),termsEvidenceHash="a".repeat(64),poolEvidenceHash="b".repeat(64);
 const policy={identity,termsEvidenceHash,poolEvidenceHash,qualityEvidenceHash:"c".repeat(64),reviewedAt:now-1,validUntil:now+HOUR,minTradesPerHour:3,minQuoteVolume:"100",maxHourlyRangeRatio:"0.2"};
 const bars=Array.from({length:spotWindow},(_,i)=>{
  const opensAt=cut-(spotWindow-i)*HOUR,price=1000+i;
  return {identity,termsEvidenceHash,poolEvidenceHash,chainId:8453,pool,opensAt,closesAt:opensAt+HOUR,availableAt:now,
   open:String(price),high:String(price+1),low:String(price-1),close:String(price),trades:3,volume:"1",quoteVolume:"1000",
   base:"WETH",quote:"USDC",basis:"finalized_pool_swap_average",receipt:(i+1).toString(16).padStart(64,"0"),executionAuthority:"NONE"};
 });
 const a=evaluateSpotConsensus(bars,policy,now);
 assert.equal(a.direction,"bullish");assert.equal(a.market,"on-chain-spot");assert.equal(a.quote,"USDC");
 assert.equal(a.executionAuthority,"NONE");assert.equal(a.confidencePct,null);assert.equal(a.leverageSuggestion,null);
 assert.equal(a.takeProfit,null);assert.equal(a.stopLoss,null);
 assert.deepEqual(a,evaluateSpotConsensus(bars,policy,now));
 // SQL fences the per-hour audit; model receipt also binds exact reviewed limit.
 assert.notEqual(evaluateSpotConsensus(bars,{...policy,maxNonpriceBps:100},now).receipt,evaluateSpotConsensus(bars,{...policy,maxNonpriceBps:200},now).receipt);
 assert.throws(()=>evaluateSpotConsensus(bars,{...policy,maxNonpriceBps:10001},now));
 const altered=[...bars.slice(0,-1),{...bars.at(-1),close:String(Number(bars.at(-1).close)-0.5)}];
 const b=evaluateSpotConsensus(altered,policy,now);
 assert.deepEqual(b.votes,a.votes);assert.notEqual(b.referencePrice,a.referencePrice);assert.notEqual(b.receipt,a.receipt);
 const alteredVolume=[...bars.slice(0,-1),{...bars.at(-1),quoteVolume:"1001"}];
 assert.notEqual(evaluateSpotConsensus(alteredVolume,policy,now).receipt,a.receipt);
 assert.throws(()=>evaluateSpotConsensus(bars.slice(1),policy,now));
 assert.throws(()=>evaluateSpotConsensus(bars,policy,cut+HOUR));
 assert.throws(()=>evaluateSpotConsensus([{...bars[0],trades:0},...bars.slice(1)],policy,now));
 assert.throws(()=>evaluateSpotConsensus([{...bars[0],quote:"USD"},...bars.slice(1)],policy,now));
 assert.throws(()=>evaluateSpotConsensus(bars.map(b=>({...b,chainId:1})),policy,now));
 assert.throws(()=>evaluateSpotConsensus(bars.map(b=>({...b,pool:"0x"+"dc".repeat(20)})),policy,now));
 assert.throws(()=>evaluateSpotConsensus(bars.map(b=>({...b,chainId:56})),policy,now));
 assert.throws(()=>evaluateSpotConsensus(bars.map(b=>({...b,pool:"0x"+"0".repeat(40)})),policy,now));
});

test("explicit canonical creation attestation qualifies latest metadata without downgrading pinned-state mode",async()=>{
 const {POOL_CREATED_TOPIC,poolCreationVersion,poolCreationLogVersion,poolCreationEventDigest,compoundPoolEvidence}=await import("../src/marketData/onchain/poolCreation.ts");
 const chainId=8453,id=spotIdentity(chainId),creationBlock=1,creationTimestamp=timestamps.get(1),creationHash=hash(1),transactionHash=hash(1000);
 const input={version:poolCreationVersion,creationBlock,creationTimestamp,creationHash,transactionHash,transactionIndex:3,logIndex:7};
 const proof={...input,creationEvidenceHash:poolCreationEventDigest(id,pool,input),tokenProvenanceHash:"b".repeat(64)};
 const qualified={...auth(chainId),poolCreation:proof,poolEvidenceHash:compoundPoolEvidence(id,pool,proof)};
 const log={address:id.factory,removed:false,topics:[POOL_CREATED_TOPIC,"0x"+id.baseToken.slice(2).padStart(64,"0"),"0x"+id.quoteToken.slice(2).padStart(64,"0"),"0x"+word(500)],
  data:"0x"+word(10)+pool.slice(2).padStart(64,"0"),blockNumber:qty(creationBlock),blockHash:creationHash,transactionHash,transactionIndex:qty(3),logIndex:qty(7)};
 const receipt={transactionHash,blockHash:creationHash,blockNumber:qty(creationBlock),transactionIndex:qty(3),status:"0x1",logs:[log]};
 const current=fixture(chainId,[globalLog()]);
 function globalLog(){return {address:pool,removed:false,blockNumber:qty(3),blockHash:hash(3),transactionHash:hash(103),transactionIndex:"0x0",logIndex:"0x0",
  topics:[SWAP_TOPIC,hash(111),hash(112)],data:"0x"+[10n**18n,-2000n*10n**6n,2n**96n,123n,0n].map(word).join("")};}
 const calls=[];
 const rpc=async(method,params)=>{
  calls.push({method,params});
  if(method==="eth_getLogs"&&params[0].address===id.factory){
   assert.deepEqual(params[0],{address:id.factory,topics:log.topics,fromBlock:"0x1",toBlock:"0x1"});return [log];
  }
  if(method==="eth_getTransactionReceipt"){assert.deepEqual(params,[transactionHash]);return receipt;}
  if(method==="eth_call"){
   assert.equal(params[1],"latest");return current.rpc(method,[params[0],{blockHash:hash(5),requireCanonical:true}]);
  }
  return current.rpc(method,params);
 };
 const chunk=await readFinalizedSwapChunk(qualified,2,4,rpc,guard,consume,clock);
 assert.equal(chunk.poolEvidenceHash,qualified.poolEvidenceHash);assert.equal(chunk.swaps[0].price,"2000");
 assert.equal(calls.filter(c=>c.method==="eth_getTransactionReceipt").length,1);
 const eventInput={...input,version:poolCreationLogVersion};
 const eventProof={...eventInput,creationEvidenceHash:poolCreationEventDigest(id,pool,eventInput),tokenProvenanceHash:proof.tokenProvenanceHash};
 const eventQualified={...qualified,poolCreation:eventProof,poolEvidenceHash:compoundPoolEvidence(id,pool,eventProof)};
 assert.notEqual(eventQualified.poolEvidenceHash,qualified.poolEvidenceHash);
 const eventHeader={...block(1),transactions:[hash(301),hash(302),hash(303),transactionHash]};
 let receiptCalls=0;
 const eventRpc=async(m,p)=>{
  if(m==="eth_getTransactionReceipt"){receiptCalls++;throw Error("receipt unavailable");}
  if(m==="eth_getBlockByNumber"&&p[0]==="0x1")return eventHeader;
  return rpc(m,p);
 };
 const checked=await readFinalizedSwapChunk(eventQualified,2,4,eventRpc,guard,consume,clock);
 assert.equal(checked.poolEvidenceHash,eventQualified.poolEvidenceHash);
 assert.equal(receiptCalls,0);
 const badHeaders=[{...eventHeader,transactions:[]},{...eventHeader,transactions:[transactionHash,hash(302),hash(303),hash(304)]},
  {...eventHeader,transactions:[hash(301),transactionHash,hash(303),transactionHash]},{...eventHeader,transactions:[hash(301),hash(302),hash(303),hash(304)]}];
 for(const bad of badHeaders)await assert.rejects(readFinalizedSwapChunk(eventQualified,2,4,
  (m,p)=>m==="eth_getBlockByNumber"&&p[0]==="0x1"?Promise.resolve(bad):eventRpc(m,p),guard,consume,clock));
 assert.equal(receiptCalls,0);
 // Explicit receipt mode never silently migrates to the event-only qualifier.
 await assert.rejects(readFinalizedSwapChunk(qualified,2,4,eventRpc,guard,consume,clock));
 assert.equal(receiptCalls,1);
 const bads=[
  {...qualified,poolEvidenceHash:"f".repeat(64)}, {...qualified,poolCreation:{...proof,version:"unknown"}},
  {...qualified,poolCreation:{...proof,creationEvidenceHash:"c".repeat(64)}},
  {...qualified,poolCreation:{...proof,tokenProvenanceHash:"c".repeat(64)}}
 ];
 for(const bad of bads)await assert.rejects(readFinalizedSwapChunk(bad,2,4,rpc,guard,consume,clock));
 await assert.rejects(readFinalizedSwapChunk(qualified,1,4,rpc,guard,consume,clock)); // must predate first range
 const badEvents=[{...log,removed:true},{...log,address:pool},{...log,topics:[...log.topics.slice(0,3),"0x"+word(3000)]},
  {...log,data:"0x"+word(60)+pool.slice(2).padStart(64,"0")},{...log,blockHash:hash(8)},{...log,transactionHash:hash(8)},
  {...log,logIndex:qty(8)},{...log,data:"0x"+word(10)+"0".repeat(64)}];
 for(const event of badEvents){
  await assert.rejects(readFinalizedSwapChunk(qualified,2,4,
   (m,p)=>m==="eth_getLogs"&&p[0].address===id.factory?Promise.resolve([event]):rpc(m,p),guard,consume,clock));
 }
 for(const broken of [{...receipt,status:"0x0"},{...receipt,blockHash:hash(9)},{...receipt,logs:[]},{...receipt,logs:[log,log]}]){
  await assert.rejects(readFinalizedSwapChunk(qualified,2,4,
   (m,p)=>m==="eth_getTransactionReceipt"?Promise.resolve(broken):rpc(m,p),guard,consume,clock));
 }
 const before=calls.length;
 await assert.rejects(readFinalizedSwapChunk(qualified,2,4,
  (m,p)=>m==="eth_getBlockByNumber"&&p[0]==="0x1"?Promise.resolve({...block(1),hash:hash(9)}):rpc(m,p),guard,consume,clock));
 assert.equal(calls.slice(before).filter(c=>c.method==="eth_call").length,0);
 // Pinned-state path is unchanged and won't retry a failed state call as latest.
 const original=fixture(chainId);let attempted=0;
 await assert.rejects(readFinalizedSwapChunk(auth(chainId),1,4,async(m,p)=>{
  if(m==="eth_call"){attempted++;assert.deepEqual(p[1],{blockHash:hash(5),requireCanonical:true});throw Error("archive unavailable");}
  return original.rpc(m,p);
 },guard,consume,clock));
 assert.equal(attempted,1);
});

test("prospective qualifier verifies EVM CREATE2, two-phase canonical proof, post-proof cursor and refreshed current metadata",async()=>{
 const {canonicalBasePool,observeProspectivePool,confirmProspectivePool,compoundProspectiveEvidence,prospectiveObservationDigest,prospectivePoolVersion}=await import("../src/marketData/onchain/prospectivePool.ts");
 const p=canonicalBasePool(),chainId=8453,id=spotIdentity(chainId);
 assert.equal(p,"0xd0b53d9277642d899df5c87a3966a349a798f224");
 const observationTime=from-2000,observationBlock={number:qty(10),hash:hash(10),parentHash:hash(9),timestamp:qty(observationTime/1000)};
 const latestBlock={number:qty(16),hash:hash(16),parentHash:hash(15),timestamp:qty((now-1000)/1000)};
 const finalBlock={number:qty(15),hash:hash(15),parentHash:hash(14),timestamp:qty((to+1000)/1000)};
 const first={number:qty(11),hash:hash(11),parentHash:hash(10),timestamp:qty((from-1000)/1000)};
 const last={number:qty(14),hash:hash(14),parentHash:hash(13),timestamp:qty(to/1000)};
 const phaseA=async(m,params)=>{
  if(m==="eth_getBlockByNumber")return observationBlock;
  assert.equal(m,"eth_call");assert.deepEqual(params[1],{blockHash:hash(10),requireCanonical:true});
  return params[0].to===id.factory?"0x"+p.slice(2).padStart(64,"0"):"0x"+word(params[0].to===id.baseToken?18:6);
 };
 const observed=await observeProspectivePool(id,p,phaseA,()=>observationTime+1000);
 assert.equal(observed.version,prospectivePoolVersion);assert.equal(observed.block.hash,hash(10));
 await assert.rejects(observeProspectivePool(id,pool,phaseA,()=>observationTime+1000));
 let phaseBCalls=0;
 const phaseB=async(m,params)=>{phaseBCalls++;assert.equal(m,"eth_getBlockByNumber");return params[0]==="finalized"?finalBlock:observationBlock;};
 const proof=await confirmProspectivePool(id,p,observed,"f".repeat(64),phaseB,clock);
 assert.equal(phaseBCalls,2);
 await assert.rejects(confirmProspectivePool(id,p,observed,"f".repeat(64),async()=>({...observationBlock,number:qty(9)}),clock));
 await assert.rejects(confirmProspectivePool(id,p,observed,"f".repeat(64),async(m,params)=>params[0]==="finalized"?finalBlock:{...observationBlock,hash:hash(999)},clock));
 const a={...auth(chainId),pool:p,poolProspective:proof,poolEvidenceHash:compoundProspectiveEvidence(id,p,proof)};
 const calls=[];
 const rpc=async(m,params)=>{
  calls.push({m,params});
  if(m==="eth_chainId")return qty(chainId);
  if(m==="eth_getBlockByNumber"){
   if(params[0]==="latest"||params[0]===qty(16))return latestBlock;
   if(params[0]==="finalized")return finalBlock;
   if(params[0]===qty(11))return first;
   if(params[0]===qty(14))return last;
   if(params[0]===qty(12))return {number:qty(12),hash:hash(12),parentHash:hash(11),timestamp:qty((from+1000)/1000)};
   throw Error("no old historical header allowed");
  }
  if(m==="eth_getLogs")return [{...log(chainId,12,0,2000),address:p}];
  if(m==="eth_call"){assert.deepEqual(params[1],{blockHash:hash(16),requireCanonical:true});return params[0].to===id.factory?"0x"+p.slice(2).padStart(64,"0"):"0x"+word(params[0].to===id.baseToken?18:6);}
  throw Error("unexpected read");
 };
 const chunk=await readFinalizedSwapChunk(a,11,14,rpc,guard,consume,clock,hash(10));
 assert.equal(chunk.metadataObservation.block.hash,hash(16));
 assert.equal(chunk.poolEvidenceHash,a.poolEvidenceHash);
 assert.equal(calls.some(c=>c.params[0]===qty(10)),false); // don't fetch old anchor after its separately verified finality
 const {candles,missing}=hourlySpotBars([chunk],from,to);
 assert.equal(candles[0].close,"2000");assert.deepEqual(missing,[from+HOUR]);
 // A valid older phase-A observation must not masquerade as per-chunk fresh
 // metadata. Even a valid digest for a conflicting same-height header fails.
 assert.throws(()=>hourlySpotBars([{...chunk,metadataObservation:observed}],from,to));
 const conflictBlock={...chunk.finalized,hash:hash(999)};
 const conflictObservedAt=now;
 const conflict={version:prospectivePoolVersion,block:conflictBlock,observedAt:conflictObservedAt,
  evidenceHash:prospectiveObservationDigest(id,p,conflictBlock,conflictObservedAt)};
 assert.throws(()=>hourlySpotBars([{...chunk,metadataObservation:conflict}],from,to));
 const n=calls.length;
 await assert.rejects(readFinalizedSwapChunk(a,10,14,rpc,guard,consume,clock,hash(9)));
 await assert.rejects(readFinalizedSwapChunk(a,11,14,rpc,guard,consume,clock));
 await assert.rejects(readFinalizedSwapChunk({...a,poolProspective:{...proof,finalityEvidenceHash:"e".repeat(64)}},11,14,rpc,guard,consume,clock,hash(10)));
 assert.equal(calls.length,n);
 await assert.rejects(readFinalizedSwapChunk(a,11,14,rpc,guard,consume,clock,hash(999)));
 await assert.rejects(readFinalizedSwapChunk(a,11,14,async(m,params)=>{
  if(m==="eth_call")throw Error("canonical pinned call unavailable");return rpc(m,params);
 },guard,consume,clock,hash(10)));
});
