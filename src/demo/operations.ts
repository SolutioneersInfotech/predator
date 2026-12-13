import {readFile,writeFile,mkdir} from "node:fs/promises";
import {join} from "node:path";

/** Local supervisor evidence only. Financial health remains in scoped projections. */
export function operations(env:NodeJS.ProcessEnv,role:"api"|"worker") {
    const dir=Object.hasOwn(env,"B14_OPS_DIR")?env.B14_OPS_DIR:undefined;
    let closing=false;
    const pulse=async(status:string)=>{
        if(!dir)return;
        await mkdir(dir,{recursive:true,mode:0o700});
        await writeFile(join(dir,role+".json"),JSON.stringify({version:1,role,pid:process.pid,at:Date.now(),status}),{mode:0o600});
    };
    const stopped=async()=>{
        if(!dir)return false;
        try{await readFile(join(dir,"stop-"+role));return true;}catch{return false;}
    };
    const health=async()=>{
        if(!dir)return {status:"unmanaged"};
        try{
            const value=JSON.parse(await readFile(join(dir,"worker.json"),"utf8"));
            return {status:value.role==="worker"&&value.status==="ready"&&Date.now()-value.at>=0&&Date.now()-value.at<15000?"ready":"stale"};
        }catch{return {status:"unavailable"};}
    };
    return {pulse,stopped,health,watch(close:()=>Promise<void>){
        const timer=setInterval(()=>{void (async()=>{
            if(closing)return;
            if(await stopped()){closing=true;clearInterval(timer);await close();await pulse("stopped");}
            else await pulse("ready");
        })().catch(()=>{closing=true;clearInterval(timer);void close();});},1000);
        timer.unref();return ()=>clearInterval(timer);
    }};
}
