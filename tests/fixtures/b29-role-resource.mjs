// Aggregate synthetic fixture evidence only; no runtime code or credentials.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {performance} from "node:perf_hooks";
const ms=n=>Number(n.toFixed(3));
const natural=n=>{assert.ok(Number.isSafeInteger(n)&&n>=0);return n;};
function cgroup(){
 // Only read the isolated container cgroup; never report host-global metrics.
 if(process.env.B29_PG_ROLE_DISPOSABLE!=="1")return null;
 assert.equal(process.platform,"linux");
 const read=f=>readFileSync("/sys/fs/cgroup/"+f,"utf8").trim();
 const memoryLimit=natural(Number(read("memory.max")));
 const [quota,period]=read("cpu.max").split(/\s+/).map(Number);
 assert.equal(memoryLimit,1073741824);assert.equal(quota/period,2);
 const cpu=Object.fromEntries(read("cpu.stat").split("\n").map(row=>row.split(/\s+/)));
 return {cpuUsec:natural(Number(cpu.usage_usec)),memoryCurrent:natural(Number(read("memory.current"))),
  memoryPeak:natural(Number(read("memory.peak"))),memoryLimit,cpuLimit:2};
}
export function resourceStart(){
 return {time:performance.now(),cpu:process.cpuUsage(),rss:process.memoryUsage().rss,cgroup:cgroup()};
}
export async function measured(fn,record){
 const start=performance.now();const value=await fn();record.push(ms(performance.now()-start));return value;
}
export function summarize(values){
 assert.ok(values.length>0&&values.length<=64&&values.every(n=>Number.isFinite(n)&&n>=0));
 const sorted=[...values].sort((a,b)=>a-b),p=q=>sorted[Math.ceil(sorted.length*q)-1];
 const median=ms((sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2);
 return {count:sorted.length,p50Ms:median,p95Ms:p(.95),maxMs:sorted.at(-1)};
}
export async function repeated(count,parallel,fn,record){
 assert.ok(Number.isInteger(count)&&count>0&&count<=64&&Number.isInteger(parallel)&&parallel>0&&parallel<=2);
 let next=0;
 const results=await Promise.allSettled(Array.from({length:parallel},async()=>{while(next<count){next++;await measured(fn,record);}}));
 for(const result of results)if(result.status==="rejected")throw result.reason;
 assert.equal(record.length,count);
}
export function resourceFinish(start,samples,extra={}){
 const cpu=process.cpuUsage(start.cpu),end=cgroup();
 const sampleMetrics=Object.fromEntries(Object.entries(samples).map(([key,v])=>[key,summarize(v)]));
 const group=start.cgroup===null?null:{
   cpuUsec:natural(end.cpuUsec-start.cgroup.cpuUsec),memoryStartBytes:start.cgroup.memoryCurrent,memoryEndBytes:end.memoryCurrent,
   memoryPeakSinceContainerStartBytes:end.memoryPeak,memoryLimitBytes:end.memoryLimit,cpuLimit:end.cpuLimit
 };
 return {fixture:"synthetic-role-resource.1",elapsedMs:ms(performance.now()-start.time),samples:sampleMetrics,
  nodeCpuUserUsec:cpu.user,nodeCpuSystemUsec:cpu.system,nodeRssStartBytes:start.rss,nodeRssEndBytes:process.memoryUsage().rss,
  nodePeakRssSinceProcessStartBytes:process.resourceUsage().maxRSS*1024,cgroup:group,...extra};
}
