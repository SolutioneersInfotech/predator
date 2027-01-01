// Synthetic disposable container child. No broker or production credentials.
import {readFileSync,writeFileSync,unlinkSync,renameSync} from "node:fs";
import {X509Certificate} from "node:crypto";
import readline from "node:readline";
import tls from "node:tls";
import {once} from "node:events";
import {createPrivateReadClient,startPrivateReadServer,createReadFrameDecoder} from "../../src/runtime/testnetControlUds.ts";
import {crossUidPath,crossUidRoot} from "../../src/runtime/testnetCrossUidPath.ts";
import {fixture,request} from "./b29-read-uds-process.mjs";
const role=process.argv[2],root=crossUidRoot,uid=role==="cross-kernel"?2101:2102;
const cfg={version:"testnet-cross-uid-path.1",kernelUid:2101,apiUid:2102,socketGid:2103};
if(process.env.B29_CROSS_UID_DISPOSABLE!=="1")throw Error("disposable fixture required");
process.umask(0o077);
const cert=name=>readFileSync(root+"/"+name+".crt"),key=name=>readFileSync(root+"/keys-"+(name==="kernel"?"kernel":"api")+"/"+name+".key");
const config=(own,peer)=>({path:crossUidPath("control.sock"),ownerUid:cfg.kernelUid,crossUidCustody:cfg,ca:Buffer.concat([cert("kernel"),cert("api"),cert("rogue")]),cert:cert(own),key:key(own),peerFingerprint256:new X509Certificate(cert(peer)).fingerprint256});
const send=v=>process.stdout.write(JSON.stringify(v)+"\n");
const identity=()=>{const status=Object.fromEntries(readFileSync("/proc/self/status","utf8").split("\n").map(line=>{const [key,value]=line.split(":");return [key,value?.trim()];}));return {uid:process.getuid(),euid:process.geteuid(),gid:process.getgid(),egid:process.getegid(),groups:process.getgroups(),pid:process.pid,capabilitiesClear:["CapInh","CapPrm","CapEff","CapAmb"].every(key=>/^0+$/.test(status[key])),noNewPrivs:status.NoNewPrivs==="1"};};
let f,server,client;
try{if(role==="cross-kernel"){f=fixture();server=await startPrivateReadServer(config("kernel","api"),f.dispatch);}else if(role==="cross-api")client=createPrivateReadClient(config("api","kernel"));else throw Error("unknown fixture role");send({ready:true,identity:identity()});}
catch{await new Promise(resolve=>process.stdout.write(JSON.stringify({ready:false,error:"testnet_control_unavailable",identity:identity()})+"\n",resolve));process.exit(1);}
if(server||client){
 for await(const line of readline.createInterface({input:process.stdin,crlfDelay:Infinity})){
  let m;try{m=JSON.parse(line);}catch{send({error:"fixture_invalid"});continue;}
  try{
   if(m.action==="close"){if(server)await server.close();await new Promise(resolve=>process.stdout.write(JSON.stringify({closed:true})+"\n",resolve));process.exit(0);}
   if(m.action==="calls"&&f){send({count:f.calls().length});continue;}
   if(m.action==="mode"&&f){f.setMode(m.mode);send({mode:m.mode});continue;}
   if(m.action==="permissions"&&client){
    const attempts=[()=>unlinkSync(crossUidPath("control.sock")),()=>renameSync(crossUidPath("control.sock"),root+"/sockets/moved.sock"),()=>writeFileSync(root+"/sockets/forbidden", "synthetic"),()=>readFileSync(root+"/keys-kernel/kernel.key")];
    const denied=attempts.map(fn=>{try{fn();return false;}catch(e){return ["EACCES","EPERM"].includes(e.code);}});send({denied});continue;
   }
   if(m.action==="raw"&&client){
    const own=config("api","kernel"),s=tls.connect({path:own.path,ca:own.ca,cert:own.cert,key:own.key,minVersion:"TLSv1.3",rejectUnauthorized:true,checkServerIdentity:()=>undefined});s.on("error",()=>{});s.setTimeout(4000,()=>s.destroy(Error("fixture raw timeout")));await once(s,"secureConnect");
    const close=once(s,"close"),responses=[],decode=createReadFrameDecoder(1024*1024);s.on("data",chunk=>{const bytes=decode(chunk);if(bytes)responses.push(JSON.parse(bytes));});
    if(m.kind==="oversize"){const h=Buffer.alloc(4);h.writeUInt32BE(16385);s.write(h);}else{const b=Buffer.from(JSON.stringify(request("board",{protocol:"testnet-control-read.1"}))),h=Buffer.alloc(4);h.writeUInt32BE(b.length);s.write(Buffer.concat([h,b]));}
    await close;send({responses});continue;
   }
   if(client){const active=m.action==="rogue"?createPrivateReadClient(config("rogue","kernel")):m.action==="wrong-pin"?createPrivateReadClient(config("api","rogue")):client;send({result:await active(m.request??request("board"))});continue;}
   throw Error("unavailable");
  }catch{send({error:"testnet_control_unavailable"});}
 }
}
