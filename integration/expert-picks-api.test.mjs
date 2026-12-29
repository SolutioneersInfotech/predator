import {randomUUID} from "node:crypto";
import {test} from "node:test";
import assert from "node:assert/strict";
import {startDemo} from "../src/demo/server.ts";
import {admin} from "../db/scripts/admin.mjs";
import {futuresValid} from "../src/derivatives/api/validation.ts";
test("Expert Picks API preserves scoped history, cursor, preview authority and private inbox across restart",{timeout:120000},async t=>{
 const env={...process.env,F01_PICKS:"1",B11_OFFLINE_DEMO:"1",B11_PORT:"35622"};
 let runtime=await startDemo(env);
 const audit=await admin("ta_paper");
 t.after(()=>Promise.all([runtime.close(),audit.end()]));
 const clients=new Map();
 async function call(who,path="",method="GET",body,status=200,headers={}){
  const current=clients.get(who)??{};
  const res=await fetch(runtime.origin+"/api/v1"+(path||"/expert-picks"),{method,headers:{
   ...(current.cookie?{Cookie:current.cookie,"X-CSRF-Token":current.csrf}:{}),
   ...(method==="POST"?{"Idempotency-Key":randomUUID(),Origin:runtime.origin,"Content-Type":"application/json"}:{}),...headers},
   ...(body?{body:JSON.stringify(body)}:{})});
  const data=await res.json().catch(()=>null);
  assert.equal(res.status,status,JSON.stringify(data));
  if(path==="/demo/session"&&res.ok)clients.set(who,{cookie:res.headers.get("set-cookie").split(";")[0],csrf:data.csrfToken});
  if(!path&&res.ok)assert.ok(futuresValid("ExpertPickBoard",data));
  return data;
 }
 await call("anon","", "GET",null,401);
 await call("a","/demo/session","POST",{} ,200,{"X-TradeAstra-Demo":"first"});
 await call("b","/demo/session","POST",{},200,{"X-TradeAstra-Demo":"second"});
 await call("a","","GET",null,403,{"X-CSRF-Token":"old-tab"});
 const preferenceKey=randomUUID();
 await call("a","","POST",{action:"subscribe",enabled:true},200,{"Idempotency-Key":preferenceKey});
 await call("a","","POST",{action:"subscribe",enabled:false},409,{"Idempotency-Key":preferenceKey});
 await call("a","","POST",{action:"subscribe",enabled:false});
 await call("a","","POST",{action:"subscribe",enabled:true},200,{"Idempotency-Key":preferenceKey});
 assert.equal((await call("a")).subscribed,false);
 await call("a","","POST",{action:"subscribe",enabled:true});
 const initial=await call("a");assert.equal(initial.facets.strategies.length,4);assert.equal(initial.items.length,0);
 const before=await audit.query("select count(*) n from ta.journal");
 const feed=await call("a","","POST",{action:"publish"});
 assert.ok(feed.items.length);
 assert.equal(feed.origin,"SIMULATED");
 const repeat=await call("a","","POST",{action:"publish"});
 assert.equal(repeat.notifications.length,feed.notifications.length);
 const foreign=await call("b");
 assert.equal(foreign.items.length,0);assert.equal(foreign.notifications.length,0);
 const pick=feed.items[0],notice=feed.notifications[0];
 const chartPath="/expert-picks?id="+pick.pickId+"&revision="+pick.revision+"&chart=true";
 const chart=await call("a",chartPath);
 assert.ok(futuresValid("ExpertPickChartFrame",chart.chartFrame));
 assert.ok(chart.chartFrame.series.every(bar=>bar.availableAt<=chart.chartFrame.asOf));
 await call("b",chartPath,"GET",null,404);
 await call("a",chartPath,"GET",null,403,{"X-CSRF-Token":"old-tab"});
 await call("a","/expert-picks?chart=true","GET",null,422);
 assert.ok(notice);
 const inbox=await call("a","/notifications");
 assert.ok(futuresValid("NotificationPage",inbox));
 assert.ok(inbox.items.every(x=>x.hypothetical&&x.source==="synthetic"));
 assert.ok(inbox.items.length>0);
 const id=inbox.items[0].id;
 await call("b","/notifications","POST",{action:"read",id},404);
 await call("a","/notifications","POST",{action:"readAll"},403,{"X-CSRF-Token":"expired"});
 await call("a","/notifications?memberId=forged","GET",null,422);
 if(inbox.nextCursor){
   const next=await call("a","/notifications?cursor="+encodeURIComponent(inbox.nextCursor));
   assert.ok(next.items.length&&next.items.every(x=>!inbox.items.some(y=>x.id===y.id)));
 }
 const muted=await call("a","/notifications","POST",{action:"preferences",muted:["picks"]});
 assert.equal(muted.unreadCount,0);
 await call("a","/notifications","POST",{action:"preferences",muted:[]});
 const marked=await call("a","/notifications","POST",{action:"read",id});
 assert.equal(marked.unreadCount,inbox.unreadCount-1);
 await call("b","","POST",{action:"read",id:notice.id},404);
 await call("a","","POST",{action:"read",id:notice.id});
 assert.ok((await call("a")).notifications.find(n=>n.id===notice.id).read);
 const cleared=await call("a","/notifications","POST",{action:"readAll"});
 assert.equal(cleared.unreadCount,0);
 assert.ok((await call("a")).notifications.every(x=>x.read));

 const preview=await call("a","","POST",{action:"preview",id:pick.pickId,revision:pick.revision});
 assert.equal(preview.preview.executionAuthority,"NONE");
 assert.equal(preview.preview.reservations,false);
 await call("a","","POST",{action:"preview",id:pick.pickId,revision:"999"},412);
 if(feed.nextCursor){
  const next=await call("a","/expert-picks?cursor="+encodeURIComponent(feed.nextCursor));
  assert.ok(next.items.every(row=>!feed.items.some(old=>old.pickId===row.pickId)));
  await call("a","/expert-picks?category=oil&cursor="+encodeURIComponent(feed.nextCursor),"GET",null,410);
 }
 await runtime.close();runtime=await startDemo(env);
 const restored=await call("a");
 assert.deepEqual(restored.items,feed.items);
 assert.ok(restored.notifications.find(n=>n.id===notice.id).read);
 assert.deepEqual((await audit.query("select count(*) n from ta.journal")).rows,before.rows);
});
