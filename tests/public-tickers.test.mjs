import {test} from "node:test";
import assert from "node:assert/strict";
import express from "express";
import {testnetTickers} from "../src/marketData/delta/tickers.ts";
import {marketRouter} from "../src/runtime/market.ts";

function fixture(){
 let now=1798489380000;
 const tasks=new Map(),sockets=[];
 const clock={now:()=>now,later(ms,fn){tasks.set(fn,now+ms);return ()=>tasks.delete(fn)}};
 function advance(ms){
  const until=now+ms;
  while(tasks.size){
   const [fn,at]=[...tasks].sort((a,b)=>a[1]-b[1])[0];
   if(at>until)break;
   tasks.delete(fn);now=at;fn();
  }
  now=until;
 }
 const stream=testnetTickers({clock,connect(url,events){
  const socket={url,events,sent:[],closed:false};
  sockets.push(socket);
  return {send(text){socket.sent.push(JSON.parse(text))},close(){socket.closed=true}};
 }});
 const emit=(i=0,patch={})=>sockets[i].events.message(JSON.stringify({
  type:"ticker",sy:"BTCUSD",ts:now*1000,d:[{s:"BTCUSD",ohlc:[10,13,9,12.25],m24hc:"55"}],...patch
 }));
 return {stream,clock,sockets,tasks,advance,emit};
}

test("TESTNET ticker normalization, event-time watermark, stale and idle expiry",()=>{
 const {stream,sockets,emit,clock,advance,tasks}=fixture();
 stream.watch(["BTCUSD","BTCUSD"]);stream.watch(["BTCUSD"]);
 const [s]=sockets;
 assert.equal(s.url,"wss://socket-ind-pub.testnet.deltaex.org");
 s.events.open();
 assert.deepEqual(s.sent,[{type:"enable_heartbeat"},{type:"subscribe",payload:{channels:[{name:"ticker",symbols:["BTCUSD"]}]}}]);
 const now=clock.now();
 const other={s:"BTCUSD",ohlc:[10,13,9,11]};
 for(const patch of [{ts:null},{ts:now},{ts:(now+1)*1000},{ts:(now-15000)*1000},{sy:"UNKNOWN"},
  {d:[{...other,s:"ETHUSD"}]},{d:[{...other,ohlc:[0,0,0,-1]}]},{d:[other,other]},{d:[null]}]){
  emit(0,patch);assert.equal(stream.latest("BTCUSD"),undefined);
 }
 emit(0,{ts:now*1000+123});
 emit(0,{ts:now*1000+123,d:[other]});emit(0,{ts:now*1000+122,d:[other]});
 assert.deepEqual(stream.latest("BTCUSD"),{price:"12.25",symbol:"BTCUSD",at:now,sourceMicros:String(now*1000+123)});
 advance(15000);s.events.message('{"type":"heartbeat"}');
 assert.equal(stream.status().fresh,0);
 emit();assert.equal(stream.status().fresh,1);
 stream.watch(["ETHUSD"]);
 assert.equal(s.sent.at(-1).type,"unsubscribe");
 assert.equal(stream.latest("BTCUSD"),undefined);
 stream.watch(Array.from({length:100},(_,i)=>"S"+i));
 assert.equal(stream.status().subscriptions,32);
 advance(60000);assert.equal(stream.status().connection,"idle");assert.equal(tasks.size,0);
});

test("heartbeat timeout fences old sockets, resubscribes and requires new evidence",()=>{
 const {stream,sockets,emit,advance,tasks}=fixture();
 stream.watch(["BTCUSD"]);
 const [s]=sockets;s.events.open();emit();
 advance(35000);
 assert.ok(s.closed);assert.equal(stream.status().connection,"backoff");
 advance(999);assert.equal(sockets.length,1);advance(1);
 const second=sockets[1];second.events.open();
 assert.deepEqual(second.sent,s.sent);
 emit();assert.equal(stream.latest("BTCUSD"),undefined);
 emit(1);assert.equal(stream.status().fresh,1);
 second.events.disconnect();
 assert.equal(stream.latest("BTCUSD"),undefined);
 advance(1999);assert.equal(sockets.length,2);advance(1);
 sockets[2].events.open();emit(2,{ts:(1798489380000+36000)*1000});
 assert.equal(stream.status().fresh,0);
 emit(2);assert.equal(stream.status().fresh,1);
 sockets[2].events.disconnect(true);
 stream.watch(["BTCUSD"]);
 for(let i=0;i<6;i++){advance(49000);stream.watch(["BTCUSD"]);}
 stream.watch([]);stream.watch(["BTCUSD"]);
 assert.equal(sockets.length,3);advance(6000);assert.equal(sockets.length,4);
 stream.close();stream.watch(["BTCUSD"]);assert.equal(tasks.size,0);
});

test("authorized market snapshot prefers newer ticker then falls back to cached REST without extra requests",async t=>{
 const {stream,clock,sockets,emit}=fixture();
 let calls=0;
 const app=express();
 app.use((req,res,next)=>{res.locals.session={permissions:req.headers.allowed?["account.read"]:[]};next()});
 app.use(marketRouter(async()=>{
  calls++;
  return Response.json({success:true,result:[{contract_type:"perpetual_futures",symbol:"BTCUSD",
   timestamp:(clock.now()-2000)*1000,close:10,ltp_change_24h:"1.25",volume:500}]});
 },clock.now,stream));
 const server=app.listen(0,"127.0.0.1");
 t.after(()=>{server.close();stream.close()});
 await new Promise(r=>server.once("listening",r));
 const url="http://127.0.0.1:"+server.address().port;
 const get=()=>fetch(url,{headers:{allowed:"1"}}).then(r=>r.json());
 assert.equal((await fetch(url)).status,403);assert.equal(sockets.length,0);
 const first=await get();assert.equal(first.quotes[0].transport,"rest");
 sockets[0].events.open();
 emit(0,{ts:(clock.now()-3000)*1000});assert.deepEqual((await get()).quotes,first.quotes);
 emit();
 const fresh=await get();
 assert.deepEqual(fresh.quotes[0],{...first.quotes[0],price:"12.25",transport:"websocket",at:clock.now()});
 sockets[0].events.disconnect();
 const fallback=await get();
 assert.deepEqual(fallback.quotes,first.quotes);
 assert.equal(fallback.stream.connection,"backoff");
 assert.equal(fallback.stream.fresh,0);assert.equal(calls,1);
});
