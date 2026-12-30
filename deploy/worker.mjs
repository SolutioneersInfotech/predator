import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
if(process.env.TA_PROFILE!=="protected-synthetic-paper"||process.env.B03_ADMIN_PASSWORD||
   !/^[a-z0-9-]+\.railway\.internal$/.test(process.env.B03_HOST??""))throw Error("Invalid worker binding");
process.env.B132B_OFFLINE_PAPER="1";
process.env.B132B_FIXTURE="1";
process.env.B14_OPS_DIR??="/tmp/ta-worker";
const monitor=createServer(async(req,res)=>{
    if(req.method!=="GET"||req.url!=="/health"){res.writeHead(404).end();return;}
    try{
        const beat=JSON.parse(await readFile(process.env.B14_OPS_DIR+"/worker.json","utf8"));
        const age=Date.now()-beat.at;
        res.writeHead(beat.pid===process.pid&&beat.status==="ready"&&age>=0&&age<15000?200:503).end();
    }catch{res.writeHead(503).end();}
});
monitor.listen(Number(process.env.PORT??8080),"::").unref();
process.argv=[process.execPath,"continuous","dashboard-worker"];
await import("../dist/derivatives/continuous/cli.js");
