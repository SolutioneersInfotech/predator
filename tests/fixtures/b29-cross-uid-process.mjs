// Synthetic disposable container child. No broker or production credentials.
import {readFileSync,writeFileSync,unlinkSync,renameSync} from "node:fs";
import {X509Certificate} from "node:crypto";
import readline from "node:readline";
import tls from "node:tls";
import {once} from "node:events";
import {createPrivateReadClient,startPrivateReadServer,createReadFrameDecoder,probeSplitPrivatePeer} from "../../src/runtime/testnetControlUds.ts";
import {crossUidPath,crossUidRoot,crossUidSocketNames} from "../../src/runtime/testnetCrossUidPath.ts";
import {fixture,request} from "./b29-read-uds-process.mjs";
import {bindDedicatedKernelListener} from "../../src/runtime/dedicatedTestnetProcess.ts";
import {createKernelOwnerReceiptReader,monotonicMs} from "../../src/runtime/kernelOwnerReceipt.ts";
import {answerSupervisorOnce} from "../../src/runtime/kernelSupervisorChannel.ts";
const role=process.argv[2],root=crossUidRoot,uid=role.startsWith("cross-kernel")?2101:2102;
const protocols={"control.sock":"testnet-control-read.2","command.sock":"testnet-control-command.1","retirement.sock":"testnet-control-retirement.1","refresh.sock":"testnet-control-refresh.1","admission.sock":"testnet-control-admission.1","reveal.sock":"testnet-control-reveal.1","enroll.sock":"testnet-control-enroll.1","disconnect.sock":"testnet-control-disconnect.1"};
const cfg={version:"testnet-cross-uid-path.1",kernelUid:2101,apiUid:2102,socketGid:2103};
if(process.env.B29_CROSS_UID_DISPOSABLE!=="1")throw Error("disposable fixture required");
process.umask(0o077);
const cert=name=>readFileSync(root+"/"+name+".crt"),key=name=>readFileSync(root+"/keys-"+(name==="kernel"?"kernel":"api")+"/"+name+".key");
const config=(own,peer)=>({path:crossUidPath("control.sock"),ownerUid:cfg.kernelUid,crossUidCustody:cfg,ca:Buffer.concat([cert("kernel"),cert("api"),cert("rogue")]),cert:cert(own),key:key(own),peerFingerprint256:new X509Certificate(cert(peer)).fingerprint256});
const send=v=>process.stdout.write(JSON.stringify(v)+"\n");
const identity=()=>{const status=Object.fromEntries(readFileSync("/proc/self/status","utf8").split("\n").map(line=>{const [key,value]=line.split(":");return [key,value?.trim()];}));return {uid:process.getuid(),euid:process.geteuid(),gid:process.getgid(),egid:process.getegid(),groups:process.getgroups(),pid:process.pid,capabilitiesClear:["CapInh","CapPrm","CapEff","CapAmb"].every(key=>/^0+$/.test(status[key])),noNewPrivs:status.NoNewPrivs==="1"};};
let f,server,client;const all=[];const allCalls=[];
try{if(role==="cross-kernel"){f=fixture();server=await startPrivateReadServer(config("kernel","api"),f.dispatch);}else if(role==="cross-kernel-all"){
  for(const name of crossUidSocketNames){all.push(await bindDedicatedKernelListener(cfg,config("kernel","api"),name,async frame=>{allCalls.push(name);return Buffer.from(JSON.stringify({fixture:name,accepted:true}));}));}
  for(const h of all)h.check();
 }else if(role==="cross-api")client=createPrivateReadClient(config("api","kernel"));else throw Error("unknown fixture role");send({ready:true,identity:identity()});}
catch{for(const h of all.reverse())await h.close().catch(()=>{});await new Promise(resolve=>process.stdout.write(JSON.stringify({ready:false,error:"testnet_control_unavailable",identity:identity()})+"\n",resolve));process.exit(1);}
if(server||client||all.length===8){
 for await(const line of readline.createInterface({input:process.stdin,crlfDelay:Infinity})){
  let m;try{m=JSON.parse(line);}catch{send({error:"fixture_invalid"});continue;}
  try{
   if(m.action==="close"){if(server)await server.close();for(const h of all.reverse())await h.close();await new Promise(resolve=>process.stdout.write(JSON.stringify({closed:true})+"\n",resolve));process.exit(0);}
   if(m.action==="receipt"&&client){send({verified:createKernelOwnerReceiptReader(m.pin).verified()});continue;}
   if(m.action==="supervisor-answer"&&all.length===8){
    // Synthetic response only: actual factory's separate fixture always
    // refuses positive readiness. This exercises fixed root channel bytes.
    const ok=await answerSupervisorOnce(cfg,new AbortController().signal,async q=>({...q,scanMonoMs:monotonicMs(),observedMonoMs:monotonicMs()}));
    send({answered:ok});continue;
   }
   if(m.action==="all-count"&&all.length===8){send({calls:[...allCalls]});continue;}
   if(m.action==="probe-all"&&client){
    const own=config("api",m.wrong?"rogue":"kernel");
    await Promise.all(crossUidSocketNames.map(name=>probeSplitPrivatePeer({...own,path:crossUidPath(name)},name)));
    send({probed:true});continue;
   }
   if(m.action==="raw-all"&&client){
    const name=m.name;if(!crossUidSocketNames.includes(name))throw Error("fixture invalid");
    const own=config("api","kernel"),s=tls.connect({path:crossUidPath(name),ca:own.ca,cert:own.cert,key:own.key,minVersion:"TLSv1.3",rejectUnauthorized:true,checkServerIdentity:()=>undefined});
    s.on("error",()=>{});
    const timer=setTimeout(()=>s.destroy(Error("fixture raw timeout")),4000);
    try{
      await once(s,"secureConnect");
      if(!s.authorized||s.getPeerCertificate().fingerprint256!==own.peerFingerprint256)throw Error("fixture pin invalid");
      const closed=once(s,"close"),responses=[],decode=createReadFrameDecoder(1024*1024);
      s.on("data",chunk=>{const bytes=decode(chunk);if(bytes)responses.push(JSON.parse(bytes));});
      const b=Buffer.from(JSON.stringify({protocol:m.wrong?"wrong-protocol":protocols[name]})),h=Buffer.alloc(4);h.writeUInt32BE(b.length);s.write(Buffer.concat([h,b]));
      await closed;send({responses});
    }finally{clearTimeout(timer);s.destroy();}
    continue;
   }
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
