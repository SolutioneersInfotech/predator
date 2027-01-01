// Synthetic disposable container child. No broker or production credentials.
import {readFileSync,writeFileSync,unlinkSync,renameSync} from "node:fs";
import {X509Certificate} from "node:crypto";
import readline from "node:readline";
import tls from "node:tls";
import {once} from "node:events";
import {createPrivateReadClient,startPrivateReadServer,createReadFrameDecoder} from "../../src/runtime/testnetControlUds.ts";
import {crossUidPath,crossUidRoot,crossUidSocketNames} from "../../src/runtime/testnetCrossUidPath.ts";
import {fixture,request} from "./b29-read-uds-process.mjs";
import {bindDedicatedKernelListener} from "../../src/runtime/dedicatedTestnetProcess.ts";
const role=process.argv[2],root=crossUidRoot,uid=role.startsWith("cross-kernel")?2101:2102;
const protocols={"control.sock":"testnet-control-read.2","command.sock":"testnet-control-command.1","retirement.sock":"testnet-control-retirement.1","refresh.sock":"testnet-control-refresh.1","admission.sock":"testnet-control-admission.1","reveal.sock":"testnet-control-reveal.1","enroll.sock":"testnet-control-enroll.1","disconnect.sock":"testnet-control-disconnect.1"};
const cfg={version:"testnet-cross-uid-path.1",kernelUid:2101,apiUid:2102,socketGid:2103};
if(process.env.B29_CROSS_UID_DISPOSABLE!=="1")throw Error("disposable fixture required");
process.umask(0o077);
const cert=name=>readFileSync(root+"/"+name+".crt"),key=name=>readFileSync(root+"/keys-"+(name==="kernel"?"kernel":"api")+"/"+name+".key");
const config=(own,peer)=>({path:crossUidPath("control.sock"),ownerUid:cfg.kernelUid,crossUidCustody:cfg,ca:Buffer.concat([cert("kernel"),cert("api"),cert("rogue")]),cert:cert(own),key:key(own),peerFingerprint256:new X509Certificate(cert(peer)).fingerprint256});
const send=v=>process.stdout.write(JSON.stringify(v)+"\n");
const identity=()=>({uid:process.getuid(),euid:process.geteuid(),gid:process.getgid(),egid:process.getegid(),groups:process.getgroups(),pid:process.pid});
let f,server,client;const all=[];const allCalls=[];
try{if(role==="cross-kernel"){f=fixture();server=await startPrivateReadServer(config("kernel","api"),f.dispatch);}else if(role==="cross-kernel-all"){
  for(const name of crossUidSocketNames){all.push(await bindDedicatedKernelListener(cfg,config("kernel","api"),name,async frame=>{allCalls.push(name);return Buffer.from(JSON.stringify({fixture:name,accepted:true}));}));}
  for(const h of all)h.check();
 }else if(role==="cross-api")client=createPrivateReadClient(config("api","kernel"));else throw Error("unknown fixture role");send({ready:true,identity:identity()});}
catch{for(const h of all.reverse())await h.close().catch(()=>{});send({ready:false,error:"testnet_control_unavailable",identity:identity()});process.exitCode=1;}
if(server||client||all.length===8){
 for await(const line of readline.createInterface({input:process.stdin,crlfDelay:Infinity})){
  let m;try{m=JSON.parse(line);}catch{send({error:"fixture_invalid"});continue;}
  try{
   if(m.action==="close"){if(server)await server.close();for(const h of all.reverse())await h.close();send({closed:true});break;}
   if(m.action==="all-count"&&all.length===8){send({calls:[...allCalls]});continue;}
   if(m.action==="raw-all"&&client){
    const name=m.name;if(!crossUidSocketNames.includes(name))throw Error("fixture invalid");
    const own=config("api","kernel"),s=tls.connect({path:crossUidPath(name),ca:own.ca,cert:own.cert,key:own.key,minVersion:"TLSv1.3",rejectUnauthorized:true,checkServerIdentity:()=>undefined});s.on("error",()=>{});await once(s,"secureConnect");
    if(!s.authorized||s.getPeerCertificate().fingerprint256!==own.peerFingerprint256){s.destroy();throw Error("fixture pin invalid");}
    const closed=once(s,"close"),responses=[],decode=createReadFrameDecoder(1024*1024);s.on("data",chunk=>{const bytes=decode(chunk);if(bytes)responses.push(JSON.parse(bytes));});
    const b=Buffer.from(JSON.stringify({protocol:m.wrong?"wrong-protocol":protocols[name]})),h=Buffer.alloc(4);h.writeUInt32BE(b.length);s.write(Buffer.concat([h,b]));
    await closed;send({responses});continue;
   }
   if(m.action==="calls"&&f){send({count:f.calls().length});continue;}
   if(m.action==="mode"&&f){f.setMode(m.mode);send({mode:m.mode});continue;}
   if(m.action==="permissions"&&client){
    const attempts=[()=>unlinkSync(crossUidPath("control.sock")),()=>renameSync(crossUidPath("control.sock"),root+"/sockets/moved.sock"),()=>writeFileSync(root+"/sockets/forbidden", "synthetic"),()=>readFileSync(root+"/keys-kernel/kernel.key")];
    const denied=attempts.map(fn=>{try{fn();return false;}catch(e){return ["EACCES","EPERM"].includes(e.code);}});send({denied});continue;
   }
   if(m.action==="raw"&&client){
    const own=config("api","kernel"),s=tls.connect({path:own.path,ca:own.ca,cert:own.cert,key:own.key,minVersion:"TLSv1.3",rejectUnauthorized:true,checkServerIdentity:()=>undefined});s.on("error",()=>{});await once(s,"secureConnect");
    const close=once(s,"close"),responses=[],decode=createReadFrameDecoder(1024*1024);s.on("data",chunk=>{const bytes=decode(chunk);if(bytes)responses.push(JSON.parse(bytes));});
    if(m.kind==="oversize"){const h=Buffer.alloc(4);h.writeUInt32BE(16385);s.write(h);}else{const b=Buffer.from(JSON.stringify(request("board",{protocol:"testnet-control-read.1"}))),h=Buffer.alloc(4);h.writeUInt32BE(b.length);s.write(Buffer.concat([h,b]));}
    await close;send({responses});continue;
   }
   if(client){const active=m.action==="rogue"?createPrivateReadClient(config("rogue","kernel")):m.action==="wrong-pin"?createPrivateReadClient(config("api","rogue")):client;send({result:await active(m.request??request("board"))});continue;}
   throw Error("unavailable");
  }catch{send({error:"testnet_control_unavailable"});}
 }
}
