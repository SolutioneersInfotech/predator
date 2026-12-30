import assert from "node:assert/strict";
import {test} from "node:test";
import {groundingFailureReasons,verifyDisplay} from "../src/runtime/grounded-news.ts";
import {newsReader} from "../src/runtime/intelligence-news.ts";

const now=1800000005000;
const asset={name:"Ethereum",kind:"crypto",code:"ETH"};
const text="[High] Ethereum synthetic update — fixture.";
const uri="https://publisher.invalid/article";
const at=new Date(now-60000).toISOString();
const redirect="https://vertexaisearch.cloud.google.com/grounding-api-redirect/fixture_123";
const config={TA_NEWS_DISCOVERY_PROVIDER:"gemini",GEMINI_API_KEY:"synthetic-private-key",
 TA_NEWS_DISCOVERY_MODEL:"gemini-3.5-flash-lite",TA_NEWS_GEMINI_DISPLAY:"google-search-v2",
 TA_INTELLIGENCE_AI_PER_HOUR:"20"};

function grounded(native=true){
 return {finishReason:"STOP",content:{parts:[{text}]},groundingMetadata:{
  webSearchQueries:["synthetic Ethereum query"],
  searchEntryPoint:{renderedContent:'<div><a href="https://www.google.com/search?q=Ethereum">Synthetic fixture</a></div>'},
  groundingChunks:[{web:{uri:native?redirect:uri,title:native?"publisher.invalid":"Ethereum rises | Published: "+at}}],
  groundingSupports:[{segment:{text,startIndex:0,endIndex:Buffer.byteLength(text)},groundingChunkIndices:[0]}]
 }};
}
function verify(candidate,native=true,records=[]){
 const reasons=[];
 const answer=verifyDisplay(candidate,asset,records,native,reason=>reasons.push(reason));
 return {answer,reasons};
}
test("native and strict successful displays are unchanged and log no rejection",()=>{
 for(const native of [true,false]){
  const candidate=grounded(native);
  const {answer,reasons}=verify(candidate,native);
  assert.ok(answer);
  assert.deepEqual(reasons,[]);
  assert.deepEqual(answer,verifyDisplay(candidate,asset,[],native));
  assert.equal(answer.text,text);
  assert.equal(answer.citations[0].publishedAt,native?null:at);
  assert.equal(answer.suggestionsHtml,candidate.groundingMetadata.searchEntryPoint.renderedContent);
 }
});
test("every bounded grounding rejection category preserves the fail-closed verifier",()=>{
 const fixtures=[
  ["candidate_incomplete",c=>c.finishReason="MAX_TOKENS"],
  ["candidate_parts",c=>{c.content.parts.unshift({text:"synthetic hidden thought",thought:true});c.groundingMetadata.groundingSupports[0].segment.partIndex=1;}],
  ["answer_invalid",c=>c.content.parts[0].text=""],
  ["answer_scope_mismatch",c=>{const a=c.content.parts[0].text.replace("Ethereum","ETH");c.content.parts[0].text=a;c.groundingMetadata.groundingSupports[0].segment={text:a,endIndex:Buffer.byteLength(a)};}],
  ["suggestions_missing",c=>delete c.groundingMetadata.searchEntryPoint],
  ["suggestions_unsupported",c=>c.groundingMetadata.searchEntryPoint.renderedContent='<div style="display:flex"><a href="https://www.google.com/search?q=Ethereum">Synthetic</a></div>'],
  ["search_queries_missing",c=>c.groundingMetadata.webSearchQueries=[""]],
  ["chunks_missing",c=>c.groundingMetadata.groundingChunks=[]],
  ["chunks_limit",c=>c.groundingMetadata.groundingChunks=Array(6).fill(c.groundingMetadata.groundingChunks[0])],
  ["supports_missing",c=>c.groundingMetadata.groundingSupports=[]],
  ["supports_limit",c=>c.groundingMetadata.groundingSupports=Array(41).fill(c.groundingMetadata.groundingSupports[0])],
  ["support_shape",c=>c.groundingMetadata.groundingSupports[0].segment.partIndex=1],
  ["segment_mismatch",c=>c.groundingMetadata.groundingSupports[0].segment.endIndex=text.length],
  ["support_index",c=>c.groundingMetadata.groundingSupports[0].groundingChunkIndices=[1]],
  ["coverage_incomplete",c=>c.content.parts[0].text+=" Unattributed.",false],
  ["unreferenced_chunk",c=>c.groundingMetadata.groundingChunks.push({web:{uri:redirect+"2",title:"publisher.invalid"}})],
  ["citation_metadata",c=>delete c.groundingMetadata.groundingChunks[0].web.title],
  ["citation_url",c=>c.groundingMetadata.groundingChunks[0].web.uri="https://publisher.invalid/"],
  ["citation_redirect",c=>c.groundingMetadata.groundingChunks[0].web.uri="https://vertexaisearch.cloud.google.com.evil.invalid/grounding-api-redirect/opaque"],
  ["publication_evidence",c=>c.groundingMetadata.groundingChunks[0].web.title="Ethereum no publication date",false],
  ["citation_title_mismatch",()=>{},false,[{url:uri,title:"Ethereum unrelated title",date_published:at}]],
 ];
 assert.deepEqual(fixtures.map(([reason])=>reason),[...groundingFailureReasons]);
 for(const [reason,mutate,native=true,records=[]] of fixtures){
  const candidate=grounded(native);mutate(candidate);
  const {answer,reasons}=verify(candidate,native,records);
  assert.equal(answer,undefined,reason);
  assert.deepEqual(reasons,[reason],reason);
  assert.equal(verifyDisplay(candidate,asset,records,native),undefined,reason);
 }
});

test("native diagnostic logs only the final fixed reason once per minute, without extra provider calls or payload leakage",async t=>{
 const logs=[];t.mock.method(console,"warn",(...args)=>logs.push(args));
 const bad=grounded();
 bad.groundingMetadata.searchEntryPoint.renderedContent='<div data-private="private-provider-sentinel">not allowed</div>';
 let calls=0,clock=now;
 const reader=newsReader(config,async()=>{calls++;return Response.json({candidates:[bad]});},()=>clock);
 async function read(scope){
  return reader(scope,"Ethereum",true,clock+60000,asset,["gemini"],"google-search-v2");
 }
 for(const scope of ["private-tenant-user-a","private-tenant-user-b"]){
  const result=await read(scope);
  assert.equal(result.reason,"grounding_evidence_missing");
  assert.equal(result.grounding,undefined);
  assert.equal(result.groundingFailure,undefined);
 }
 assert.equal(calls,2);
 assert.deepEqual(logs,[["news_grounding_rejected suggestions_unsupported"]]);
 clock+=60001;
 assert.equal((await read("private-tenant-user-c")).reason,"grounding_evidence_missing");
 assert.equal(calls,3);
 assert.deepEqual(logs,[["news_grounding_rejected suggestions_unsupported"],["news_grounding_rejected suggestions_unsupported"]]);
 assert.ok(!JSON.stringify(logs).includes("private"));
});

test("no additional native retry: existing no-search retry failure is logged, successful retry is silent",async t=>{
 const logs=[];t.mock.method(console,"warn",(...args)=>logs.push(args));
 const missing={finishReason:"STOP",content:{parts:[{text:"Ethereum synthetic no search."}]}};
 for(const success of [false,true]){
  let calls=0;
  const reader=newsReader(config,async()=>{
   calls++;
   return Response.json({candidates:[success&&calls===2?grounded():missing]});
  },()=>now);
  const result=await reader("synthetic-scope","Ethereum",true,now+60000,asset,["gemini"],"google-search-v2");
  assert.equal(calls,2);
  if(success){
   assert.equal(result.state,"available");
   assert.ok(result.grounding);
   assert.deepEqual(logs.splice(0),[]);
  }else{
   assert.equal(result.reason,"grounding_evidence_missing");
   assert.deepEqual(logs.splice(0),[["news_grounding_rejected search_not_run"]]);
  }
 }
});

test("partial attribution, invalid publication window and old display modes preserve public reason and call counts",async t=>{
 const logs=[];t.mock.method(console,"warn",(...args)=>logs.push(args));
 const partial=grounded();delete partial.groundingMetadata.groundingSupports;
 const stale=grounded(false);
 stale.groundingMetadata.groundingChunks[0].web.title="Ethereum rises | Published: "+new Date(now+1000).toISOString();
 for(const [candidate,reason,display] of [[partial,"supports_missing","google-search-v2"],
  [stale,"publication_time_invalid","google-search-v2"],[partial,undefined,true]]){
  let calls=0;
  const reader=newsReader(config,async()=>{calls++;return Response.json({candidates:[candidate]});},()=>now);
  const result=await reader("synthetic-scope","Ethereum",true,now+60000,asset,["gemini"],display);
  assert.equal(result.reason,"grounding_evidence_missing");
  assert.equal(result.grounding,undefined);
  assert.equal(calls,1);
  assert.deepEqual(logs.splice(0),reason?[["news_grounding_rejected "+reason]]:[]);
 }
});
