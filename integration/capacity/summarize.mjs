import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
const r=JSON.parse(readFileSync(process.argv[2],'utf8')),hz=Number(execFileSync('getconf',['CLK_TCK'],{encoding:'utf8'}));
const low=new Map(),high=new Map();
for(const sample of r.resources??[])for(const p of sample.postgres){if(!low.has(p.pid))low.set(p.pid,p.cpuTicks);high.set(p.pid,Math.max(high.get(p.pid)??0,p.cpuTicks));}
const max=(items,fn)=>items.length?Math.max(...items.map(fn)):null;
console.log(JSON.stringify({functionalCombinedPass:r.passed,elapsed:r.elapsedSeconds,rest:r.rest,worker:r.worker,node:r.node,research:r.research,invariants:r.invariants,
 observedPostgresCpuSeconds:[...low].reduce((sum,[pid,tick])=>sum+high.get(pid)-tick,0)/hz,
 postgresPeakSummedRssMiB:max(r.resources??[],s=>s.postgres.reduce((n,p)=>n+p.rssKB,0)/1024),nodePeakRssMiB:max(r.resources??[],s=>s.nodeRss/1048576),
 lockWaitersMax:max(r.contention??[],s=>s.lock_waiters),activeDbMax:max(r.contention??[],s=>s.active),dbConnectionsMax:max(r.contention??[],s=>s.connections),samplingQueryMaxMs:max(r.contention??[],s=>s.queryMs)},null,2));
