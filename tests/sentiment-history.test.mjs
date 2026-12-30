import test from "node:test";
import assert from "node:assert/strict";
import {sentimentHistory} from "../src/runtime/sentiment-history.ts";

const step=300000,cut=step*100,product={symbol:"ETHUSD"};
const bars=Array.from({length:80},(_,i)=>({opensAt:cut-(80-i)*step}));
async function run(indices,patch,expired=false){
 const calls=[];
 const first={candles:bars.filter((_,i)=>!indices.includes(i)),missing:indices.map(i=>bars[i].opensAt)};
 const provider={async history(p,frame,from,to){
  assert.equal(p,product);assert.equal(frame,"5m");calls.push([from,to]);
  return calls.length===1?first:patch;
 }};
 const result=await sentimentHistory(provider,product,"5m",cut,step,80,cut+step,()=>expired?cut+step:cut+12000);
 return {calls,result,first};
}
test("ETHUSD sentiment repairs only missing slots at the same cut",async()=>{
 for(const indices of [[0],[42,43],[79]]){
  const {calls,result}=await run(indices,{candles:indices.map(i=>bars[i]),missing:[]});
  assert.deepEqual(calls,[[cut-80*step,cut],[bars[indices[0]].opensAt,bars[indices.at(-1)].opensAt+step]]);
  assert.deepEqual(result,{candles:bars,missing:[]});
 }
});
test("no invented bars, repeated retries or extra reads on complete windows",async()=>{
 for(const patch of [{missing:[cut-step],candles:[]},{missing:[],candles:[bars[0]]}]){
  const {calls,result,first}=await run([79],patch);
  assert.equal(calls.length,2);assert.equal(result,first);
 }
 for(const [indices,expired] of [[[],false],[[1,3],false],[[79],true]]){
  const {calls,result,first}=await run(indices,null,expired);
  assert.equal(calls.length,1);assert.equal(result,first);
 }
});
