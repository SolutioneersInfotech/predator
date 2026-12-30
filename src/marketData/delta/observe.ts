import {readFile} from "node:fs/promises";
import {deltaPublic} from "./public.js";
import {continuousDelta,type PublicQualification} from "./continuous.js";

async function main(){
    const path=process.argv[2];
    if(process.env.B132B_DELTA_OBSERVE!=="1"||!path)throw Error("Local observation approval required");
    const file=await readFile(path);
    if(file.length>8192)throw Error("Invalid qualification file");
    const qualifications=JSON.parse(file.toString("utf8")) as PublicQualification[];
    if(!Array.isArray(qualifications)||!qualifications.length||qualifications.length>6||
        !qualifications.every(q=>q&&q.environment==="india-testnet"))throw Error("Only qualified local Delta testnet observation is enabled");
    const provider=deltaPublic("india-testnet"),stops:(()=>void)[]=[];
    const close=()=>{for(const stop of stops.splice(0))stop();provider.close();};
    process.once("SIGINT",close);
    process.once("SIGTERM",close);
    try{
        for(const q of qualifications){
            const stream=continuousDelta(provider,q);
            stops.push(stream.close);
            stream.subscribe(event=>{
                if(event.kind==="bar"&&event.warmup)return;
                process.stdout.write(JSON.stringify({kind:event.kind,product:q.productKey,resolution:q.resolution})+"\n");
            });
            await stream.start();
        }
    }catch(error){close();throw error;}
}
main().catch(()=>{console.error("Qualified Delta observation unavailable");process.exitCode=1;});
