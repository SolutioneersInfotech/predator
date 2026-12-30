import {createHash,randomUUID} from "node:crypto";
import {setTimeout as wait} from "node:timers/promises";
import {Redis} from "ioredis";

const quota=`
local n=redis.call('INCR',KEYS[1])
if n==1 then redis.call('PEXPIRE',KEYS[1],ARGV[1]) end
return n`;
// One slot per scope, up to a fixed capacity across replicas. All keys share
// a Redis Cluster hash tag. Never put a member ID or a request body in Redis.
const reserveSlot=`
local free=0
for i,k in ipairs(KEYS) do
  local held=redis.call('GET',k)
  if not held then free=i
  elseif string.sub(held,1,string.len(ARGV[1]))==ARGV[1] then return 0 end
end
if free>0 then redis.call('SET',KEYS[free],ARGV[2],'PX',ARGV[3]) end
return free`;
const maintainSlot=`
if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end
if ARGV[2]=='0' then return redis.call('DEL',KEYS[1]) end
return redis.call('PEXPIRE',KEYS[1],ARGV[2])`;
const acquire=`
local v=redis.call('GET',KEYS[1])
if v then return v end
if redis.call('SET',KEYS[2],ARGV[1],'PX',20000,'NX') then return 1 end
return 0`;
const publish=`
if redis.call('GET',KEYS[2])~=ARGV[1] then return 0 end
if tonumber(ARGV[2])>0 then redis.call('SET',KEYS[1],ARGV[3],'PX',ARGV[2]) end
redis.call('DEL',KEYS[2])
return 1`;

function connection(raw?:string){
    try{
        const url=new URL(raw??"");
        const tls=url.protocol==="rediss:";
        if((!tls&&(url.protocol!=="redis:"||url.hostname!=="127.0.0.1"))||
            !url.hostname||url.search||url.hash||url.pathname.length>1)throw Error();
        return new Redis({host:url.hostname,port:Number(url.port||6379),
            username:decodeURIComponent(url.username)||undefined,password:decodeURIComponent(url.password)||undefined,
            tls:tls?{rejectUnauthorized:true}:undefined,connectTimeout:1500,commandTimeout:750,
            enableOfflineQueue:false,enableReadyCheck:false,maxRetriesPerRequest:0,autoResendUnfulfilledCommands:false,
            retryStrategy:n=>Math.min(30000,250*2**Math.min(n,7))+Math.floor(Math.random()*250)});
    }catch{throw Error("Invalid protected REDIS_URL configuration");}
}

export type ScopedCache=ReturnType<typeof scopedCache>;
export function scopedCache(env:NodeJS.ProcessEnv,namespace:string,now=Date.now){
    const provider=env.CACHE_PROVIDER??"memory";
    if(!["memory","redis"].includes(provider))throw Error("Invalid CACHE_PROVIDER");
    const client=provider==="redis"?connection(env.REDIS_URL):undefined;
    const metrics={hits:0,misses:0,coalesced:0,errors:0,denied:0};
    let degraded=false;
    client?.on("ready",()=>{degraded=false;});
    client?.on("error",()=>{degraded=true;metrics.errors++;});
    const values=new Map<string,{raw:string;until:number;timer:NodeJS.Timeout}>();
    const counters=new Map<string,{until:number;count:number}>();
    const pending=new Map<string,Promise<unknown>>();
    function key(kind:string,parts:unknown){
        const digest=createHash("sha256").update(JSON.stringify(parts)).digest("hex");
        return "ta:"+namespace+":v1:"+kind+":{"+digest+"}";
    }
    async function run(script:string,keys:string[],...args:(string|number)[]){
        try{
            if(client?.status!=="ready")throw Error();
            const result=await client.eval(script,keys.length,...keys,...args);
            degraded=false;
            return result;
        }catch{
            degraded=true;metrics.errors++;
            throw Error("Cache coordination unavailable");
        }
    }
    // Counter capacity is fail-closed. Never evict a live quota to admit another.
    async function allow(parts:unknown,limit:number,windowMs:number){
        const id=key("limit",parts);
        let count:number;
        if(client)count=Number(await run(quota,[id],windowMs));
        else{
            const time=now();
            for(const [k,c] of counters)if(c.until<=time)counters.delete(k);
            if(!counters.has(id)&&counters.size>=256)return false;
            const c=counters.get(id)??{count:0,until:time+windowMs};
            count=++c.count;
            counters.set(id,c);
        }
        const ok=Number.isSafeInteger(count)&&count>0&&count<=limit;
        if(!ok)metrics.denied++;
        return ok;
    }
    const active=new Set<string>();
    async function admitted<T>(parts:unknown,capacity:number,work:()=>Promise<T>):Promise<T>{
        if(!Number.isInteger(capacity)||capacity<1||capacity>32)throw Error("Invalid admission capacity");
        const scope=key("member",parts)+":";
        const busy=()=>Object.assign(Error("busy"),{status:429});
        if(active.has(scope)||active.size>=capacity)throw busy();
        active.add(scope);
        try{
            if(!client)return await work();
            const prefix=key("slots",[]),owner=scope+randomUUID(),ttl=30000;
            const slots=Array.from({length:capacity},(_,i)=>prefix+":"+i);
            const index=await run(reserveSlot,slots,scope,owner,ttl);
            if(index===0)throw busy();
            if(typeof index!=="number"||!Number.isInteger(index)||!slots[index-1])throw Error("Admission unavailable");
            const slot=slots[index-1]!;
            let lost=false;
            const timer=setInterval(async()=>{
                try{if(await run(maintainSlot,[slot],owner,ttl)!==1)lost=true;}
                catch{lost=true;}
                if(lost)clearInterval(timer);
            },ttl/3);
            timer.unref();
            try{return await work();}
            finally{
                clearInterval(timer);
                // A failed renewal or superseded owner cannot return private evidence.
                if(await run(maintainSlot,[slot],owner,0)!==1||lost)throw Error("Admission lost");
            }
        }finally{active.delete(scope);}
    }
    function remove(id:string){
        clearTimeout(values.get(id)?.timer);
        values.delete(id);
    }
    async function resolve<T>(id:string,until:number,load:()=>Promise<T>):Promise<T>{
        const keys=[id,id+":lock"],owner=randomUUID();
        let raw:string|undefined;
        if(client){
            const deadline=performance.now()+12000;
            for(let attempt=0;;attempt++){
                const reply=await run(acquire,keys,owner);
                if(reply===1)break;
                if(typeof reply==="string"){raw=reply;break;}
                if(reply!==0||performance.now()>=deadline||now()>=until)throw Error("Cache wait expired");
                if(!attempt)metrics.coalesced++;
                await wait(Math.min(500,50*2**attempt)+Math.floor(Math.random()*40));
            }
        }else{
            const hit=values.get(id);
            if(hit&&hit.until>now())raw=hit.raw;
            else remove(id);
        }
        if(raw!==undefined){
            if(Buffer.byteLength(raw)>65536)throw Error("Oversized cache value");
            const entry=JSON.parse(raw);
            if(!Number.isSafeInteger(entry.until)||entry.until<=now()||entry.until>until)throw Error("Invalid cache lifetime");
            metrics.hits++;
            return entry.value;
        }
        metrics.misses++;
        let payload="";
        try{
            if(now()>=until)throw Error("Expired cache scope");
            const value=await load();
            const encoded=JSON.stringify({until,value});
            if(Buffer.byteLength(encoded)>65536||now()>=until)throw Error("Invalid cache entry");
            payload=encoded;
            if(!client){
                if(values.size>=128)remove(values.keys().next().value!);
                const timer=setTimeout(()=>remove(id),until-now()).unref();
                values.set(id,{raw:payload,until,timer});
            }
            return value;
        }finally{
            // A timed-out producer cannot publish over a newer lease or release it.
            if(client&&await run(publish,keys,owner,payload?Math.max(0,until-now()):0,payload)!==1)
                throw Error("Cache lease lost");
        }
    }
    function get<T>(parts:unknown,until:number,load:()=>Promise<T>):Promise<T>{
        if(!Number.isSafeInteger(until)||until<=now())return Promise.reject(Error("Expired cache scope"));
        const id=key("data",parts);
        const prior=pending.get(id);
        if(prior){metrics.coalesced++;return prior as Promise<T>;}
        if(pending.size>=32)return Promise.reject(Error("Cache capacity"));
        const work=resolve(id,until,load).finally(()=>pending.delete(id));
        pending.set(id,work);
        return work;
    }
    return {allow,admitted,get,health:()=>({provider,healthy:!client||(client.status==="ready"&&!degraded),...metrics}),
        close(){client?.disconnect();for(const id of values.keys())remove(id);counters.clear();}};
}
