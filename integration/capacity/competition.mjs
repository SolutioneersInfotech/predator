import assert from 'node:assert/strict';
import {Socket} from 'node:net';
const connect=Socket.prototype.connect;let externalAttempts=0;
Socket.prototype.connect=function(...args){const o=Array.isArray(args[0])?args[0][0]:args[0];const host=typeof o==='object'?o.host:args[1];if(host!=='127.0.0.1'){externalAttempts++;throw Error('non-loopback transport denied');}return connect.apply(this,args);};
import {randomUUID} from 'node:crypto';
import {writeFileSync,readFileSync} from 'node:fs';
import {execFileSync,spawn} from 'node:child_process';
import {performance,monitorEventLoopDelay} from 'node:perf_hooks';
import {WebSocket} from 'ws';
import {capacityApi} from '../fixtures/capacity-api.mjs';
import {continuousRuntime} from '../../src/derivatives/continuous/runtime.ts';
import {admin} from '../../db/scripts/admin.mjs';
function pgResources(){
 const lines=execFileSync('ps',['-eo','pid=,ppid=,comm='],{encoding:'utf8'}).trim().split('\n').map(l=>l.trim().split(/\s+/));
 const root=Number(process.env.CAPACITY_PG_PID);const ids=new Set([root]);
 for(let i=0;i<4;i++)for(const [pid,ppid] of lines)if(ids.has(Number(ppid)))ids.add(Number(pid));
 const result=[];for(const pid of ids)try{const stat=readFileSync('/proc/'+pid+'/stat','utf8').split(') ')[1].split(' ');const mem=readFileSync('/proc/'+pid+'/status','utf8').match(/VmRSS:\s+(\d+)/);result.push({pid,cpuTicks:Number(stat[11])+Number(stat[12]),rssKB:Number(mem?.[1]??0)});}catch{}return result;
}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const summary=a=>{a=[...a].sort((x,y)=>x-y);return {n:a.length,p50:a[Math.ceil(a.length*.5)-1]??null,p95:a[Math.ceil(a.length*.95)-1]??null,p99:a[Math.ceil(a.length*.99)-1]??null,max:a.at(-1)??null};};
async function pool(items,n,fn){let i=0;await Promise.all(Array.from({length:n},async()=>{while(i<items.length){const index=i++;await fn(items[index],index);}}));}
const duration=Number(process.env.CAPACITY_SECONDS??60);
assert.ok(duration>=30&&duration<=180);
const out={baseline:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),started:new Date().toISOString(),seconds:duration,
 environment:{node:process.version,cpu:readFileSync('/proc/cpuinfo','utf8').match(/model name\s*:\s*(.*)/)?.[1],meminfo:readFileSync('/proc/meminfo','utf8').split('\n').slice(0,3)},
 cpuQuota:readFileSync('/sys/fs/cgroup/cpu.max','utf8').trim(),memoryLimit:readFileSync('/sys/fs/cgroup/memory.max','utf8').trim(),profile:'100 isolated tenants, one authorized anchor and one fixture BTC PAPER wallet each; empty synthetic risk source; no external adapters',errors:[]};
const env={...process.env,B132B_OFFLINE_PAPER:'1'};
const api=await capacityApi(env),workers=Array.from({length:4},()=>continuousRuntime(env));
const db=await admin('ta_paper'),sockets=[],research=[];let timer;
const clients=Object.entries(api.actors).map(([name,scope])=>({name,scope}));
const path='/continuous?profile=broker-selection-v1';
async function request(c,url,{body,key=randomUUID()}={}){
 const r=await fetch(api.origin+'/api/v1'+url,{method:body?'POST':'GET',signal:AbortSignal.timeout(15000),headers:{Cookie:c.cookie??'',Origin:api.origin,
 'X-CSRF-Token':c.csrf??'','X-TradeAstra-Demo':c.name,'Content-Type':'application/json','Idempotency-Key':key},...(body?{body:JSON.stringify(body)}:{})});
 const value=await r.json();return {r,value};
}
try{
 await pool(clients,8,async c=>{const {r,value}=await request(c,'/demo/session',{body:{}});assert.equal(r.status,200);c.cookie=r.headers.get('set-cookie').split(';')[0];c.csrf=value.csrfToken;});
 out.authenticated=clients.length;
 await pool(clients,8,async c=>{
 const {r,value}=await request(c,path,{body:{action:'create',instrument:'fixture.btc.paper.1',variant:'TA-001.futures@1',frame:'5m',scenario:'up',capital:'3200.01'}});assert.equal(r.status,200);c.id=value.id;
 assert.equal((await request(c,path,{body:{action:'start',id:c.id,revision:'1'}})).r.status,200);
 });out.bots=clients.length;
 const wsLatency=[];
 await pool(clients,8,async c=>{
 const {r,value}=await request(c,'/ws-tickets',{body:{}});assert.equal(r.status,200);
 const begin=performance.now();const ws=new WebSocket(api.origin.replace('http:','ws:')+'/ws/v1','tradeastra.v1',{headers:{Origin:api.origin,Cookie:c.cookie}});sockets.push(ws);
 await new Promise((resolve,reject)=>{const limit=setTimeout(()=>reject(Error('ws authentication timeout')),5000);ws.on('error',reject);ws.on('open',()=>ws.send(JSON.stringify({type:'authenticate',ticket:value.ticket})));ws.on('message',raw=>{const m=JSON.parse(String(raw));if(m.type==='authenticated'){clearTimeout(limit);wsLatency.push(performance.now()-begin);resolve();}if(m.type==='ping')ws.send(JSON.stringify({type:'pong',nonce:m.nonce}));});});
 });out.websocketsAuthenticated=sockets.length;out.wsAuthMs=summary(wsLatency);
 const cpu=process.cpuUsage(),t0=performance.now(),rest=[],schedule=[],passes=[],queue=[],protect=[],resources=[],contention=[];
 const loop=monitorEventLoopDelay({resolution:20});loop.enable();let sampling=false;
 timer=setInterval(async()=>{if(sampling)return;sampling=true;try{
 const q0=performance.now();const q=await db.query("select count(*) filter(where wait_event_type='Lock')::int lock_waiters,count(*) filter(where state='active')::int active,count(*)::int connections from pg_stat_activity where datname in ('ta_paper','ta_backtest')");
 contention.push({...q.rows[0],queryMs:performance.now()-q0});
 resources.push({postgres:pgResources(),elapsedMs:performance.now()-t0,nodeRss:process.memoryUsage().rss,processes:execFileSync('ps',['-eo','comm=,rss=,pcpu='],{encoding:'utf8'}).split('\n').filter(l=>/^\s*(node|postgres)\s/.test(l))});
 }catch{out.errors.push('resource_sample_failed');}finally{sampling=false;}},1000);
 for(let i=0;i<2;i++){
 const child=spawn(process.execPath,['--import','tsx','integration/capacity/research.mjs'],{env:{...env,B09_TENANT_ID:'00000000-0000-4000-8000-000000000001',B09_MEMBER_ID:'00000000-0000-4000-8000-000000000002',B09_WALLET_ID:randomUUID()},stdio:['ignore','ignore','pipe']});
 let stderr='';child.stderr.on('data',x=>{stderr+=x.toString();});research.push({child,done:new Promise(resolve=>child.on('exit',code=>resolve({code,sanitizedFailure:code?stderr.slice(0,240):null})))});
 }
 const work=pool(clients,4,async(c,i)=>{queue.push(performance.now()-t0);const worker=workers[i%workers.length];
 try{for(const n of [12,6]){let got=0;for(let retry=0;retry<4&&!got;retry++){const before=performance.now();got=await worker.pass(c.scope,c.id,n);passes.push(performance.now()-before);if(!got)await sleep(150);}assert.equal(got,n);}
 const paused=performance.now();assert.equal((await request(c,path,{body:{action:'pause',id:c.id,revision:'2'}})).r.status,200);
 await sleep(150);assert.equal(await worker.pass(c.scope,c.id,6),6);protect.push(performance.now()-paused);
 }catch(e){out.errors.push('worker:'+String(e.message).slice(0,120));}});
 const traffic=(async()=>{const requests=[];for(let i=0;i<duration*50;i++){
 const due=t0+i*20;await sleep(Math.max(0,due-performance.now()));schedule.push(Math.max(0,performance.now()-due));
 const c=clients[i%clients.length],begin=performance.now();requests.push(request(c,path).then(({r,value})=>{rest.push({ms:performance.now()-begin,status:r.status,completedAtMs:performance.now()-t0});if(r.ok)assert.ok(value.items.every(b=>b.id===c.id));}).catch(()=>{rest.push({ms:performance.now()-begin,status:0,completedAtMs:performance.now()-t0});out.errors.push('rest_error');}));
 }await Promise.all(requests);})();
 await Promise.all([work,traffic]);const researchResult=await Promise.all(research.map(x=>x.done));
 const elapsed=(performance.now()-t0)/1000;
 clearInterval(timer);while(sampling)await sleep(50);loop.disable();
 const cpuDelta=process.cpuUsage(cpu);
 Object.assign(out,{elapsedSeconds:elapsed,rest:{offered:duration*50,completed:rest.length,successful:rest.filter(x=>x.status===200).length,statuses:rest.reduce((a,x)=>(a[x.status]=(a[x.status]??0)+1,a),{}),successfulPerSecond:rest.filter(x=>x.status===200).length/elapsed,completionWindowSeconds:Math.max(...rest.map(x=>x.completedAtMs))/1000,completedWithinOfferedWindow:rest.filter(x=>x.status===200&&x.completedAtMs<=duration*1000).length,latencyMs:summary(rest.map(x=>x.ms)),scheduleLatenessMs:summary(schedule)},worker:{batchMs:summary(passes),startQueueLagMs:summary(queue),pauseToFlatAfterSyntheticObservationMs:summary(protect)},node:{cpuUserMs:cpuDelta.user/1000,cpuSystemMs:cpuDelta.system/1000,oneCorePercent:(cpuDelta.user+cpuDelta.system)/1e4/elapsed,eventLoopP99Ms:loop.percentile(99)/1e6},resources,contention,research:researchResult,websocketsRemaining:sockets.filter(w=>w.readyState===1).length});
 const reports=[];await pool(clients,8,async c=>{const {r,value}=await request(c,path);assert.equal(r.status,200);assert.equal(value.items.length,1);reports.push(value.items[0]);});
 out.invariants={wallets:reports.length,flat:reports.filter(b=>b.lots===0).length,exactFixtureEquity:reports.filter(b=>b.equity==='3199.14936436').length,exactFees:reports.filter(b=>b.metrics.feesUSD==='0.24024564').length,fourFills:reports.filter(b=>b.fills.length===4).length};
 const conservation=await db.query("select count(*)::int violations from (select tenant_id,journal_id,ccy from ta.posting group by tenant_id,journal_id,ccy having sum(delta)<>0) x");out.invariants.unbalancedJournals=conservation.rows[0].violations;
 assert.deepEqual(Object.values(out.invariants),[100,100,100,100,100,0]);
 out.externalAttempts=externalAttempts;
 out.passed=externalAttempts===0&&out.errors.length===0&&out.rest.successful===duration*50&&out.websocketsRemaining===100&&researchResult.every(r=>r.code===0);
}catch(e){out.passed=false;out.failure=String(e.message).slice(0,500);}finally{
 clearInterval(timer);for(const w of sockets)w.terminate();for(const x of research)if(x.child.exitCode===null)x.child.kill('SIGTERM');
 await Promise.all([api.close(),...workers.map(w=>w.close()),db.end()]);
 writeFileSync(process.env.CAPACITY_OUTPUT??'/dev/shm/capacity-result.json',JSON.stringify(out,null,2)+'\n');console.log(JSON.stringify({passed:out.passed,errors:out.errors,invariants:out.invariants,failure:out.failure}));
}
if(!out.passed)process.exitCode=1;
