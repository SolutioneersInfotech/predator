import test from "node:test";
import assert from "node:assert/strict";
import {crossUidPath,crossUidSocketNames,verifyCrossUidCustody,sameCrossUidAncestors,sameCrossUidSocket} from "../src/runtime/testnetCrossUidPath.ts";
import {createPrivateReadClient,startPrivateReadServer} from "../src/runtime/testnetControlUds.ts";
const config={version:"testnet-cross-uid-path.1",kernelUid:2101,apiUid:2102,socketGid:2103},pin="AA:".repeat(31)+"AA";
const identity=(uid)=>({uid,euid:uid,gid:2103,egid:2103,groups:[2103],umask:0o077});
const entry=(kind,uid,gid,mode,ino)=>({kind,uid,gid,mode,dev:5n,ino:BigInt(ino),nlink:kind==="socket"?1n:2n});
const dirs=[entry("dir",2101,2103,0o750,1),entry("dir",0,2103,0o750,2),entry("dir",0,0,0o755,3),entry("dir",0,0,0o755,4)];
const dir={ancestors:dirs,socket:null},bound={ancestors:dirs,socket:entry("socket",2101,2103,0o700,5)},ready={...bound,socket:{...bound.socket,mode:0o660}};
const verify=(role,phase,snap,extra={})=>verifyCrossUidCustody(extra.config??config,role,extra.path??crossUidPath("control.sock"),extra.name??"control.sock",extra.pin??pin,phase,extra.identity??identity(role==="kernel"?2101:2102),snap);
test("fixed cross-UID path role, exact modes and exclusive primary group; BigInt inode custody",()=>{
 assert.equal(verify("kernel","directory",dir),dir);assert.equal(verify("kernel","bound",bound),bound);assert.equal(verify("api","ready",ready),ready);
 assert.equal(sameCrossUidAncestors(dir,bound),true);assert.equal(sameCrossUidSocket(bound,ready),true);
 assert.deepEqual([...crossUidSocketNames],["control.sock","command.sock","retirement.sock","refresh.sock","admission.sock","reveal.sock","enroll.sock","disconnect.sock"]);
 for(const name of crossUidSocketNames)assert.equal(verify("api","ready",ready,{path:crossUidPath(name),name}),ready);
 assert.throws(()=>crossUidPath("other.sock"),/testnet_control_unavailable/);
 const fresh={...ready,socket:{...ready.socket,ino:9007199254740993n}};assert.equal(sameCrossUidSocket(ready,fresh),false);
 assert.equal(sameCrossUidSocket(fresh,{...fresh,socket:{...fresh.socket,ino:9007199254740992n}}),false);
 assert.equal(sameCrossUidSocket(ready,{...ready,ancestors:dirs.map((d,i)=>i===1?{...d,ino:99n}:d)}),false);
});
test("cross-UID custody rejects identity, group, root ancestor, phase, ABI path and socket substitution",()=>{
 for(const patch of [{uid:2101},{euid:2101},{gid:2104},{egid:2104},{groups:[2103,2104]},{groups:[]},{groups:[2104]}])assert.throws(()=>verify("api","ready",ready,{identity:{...identity(2102),...patch}}),/testnet_control_unavailable/);
 assert.throws(()=>verify("kernel","directory",dir,{identity:{...identity(2101),umask:0o022}}));
 for(const c of [{...config,apiUid:2101},{...config,apiUid:0},{...config,socketGid:0},{...config,version:"unknown"},{...config,extra:true}])assert.throws(()=>verify("api","ready",ready,{config:c}));
 for(const path of ["/tmp/control.sock","/run/tradeastra-control/sockets/../sockets/control.sock",crossUidPath("command.sock")])assert.throws(()=>verify("api","ready",ready,{path}));
 assert.throws(()=>verify("api","ready",ready,{pin:"bogus"}));assert.throws(()=>verify("kernel","directory",ready));
 for(const [i,x] of [[0,{uid:2102}],[0,{mode:0o770}],[0,{gid:2104}],[1,{uid:2101}],[1,{mode:0o755}],[2,{mode:0o777}],[2,{kind:"other"}],[3,{mode:0o1755}],[3,{uid:2101}]])assert.throws(()=>verify("api","ready",{...ready,ancestors:dirs.map((d,j)=>i===j?{...d,...x}:d)}));
 for(const patch of [{uid:2102},{gid:2104},{mode:0o666},{mode:0o600},{kind:"other"},{nlink:2n}])assert.throws(()=>verify("api","ready",{...ready,socket:{...ready.socket,...patch}}));
 assert.throws(()=>verify("kernel","bound",ready));assert.throws(()=>verify("api","ready",bound));
});
test("explicit malformed cross-UID mode never falls back to legacy same-UID fixture",async()=>{
 const {mkdtempSync,rmSync,chmodSync}=await import("node:fs"),{join}=await import("node:path");const dir=mkdtempSync("/tmp/b29-split-fallback-");chmodSync(dir,0o700);
 try{const peer={path:join(dir,"control.sock"),ownerUid:process.geteuid(),ca:Buffer.alloc(0),cert:Buffer.alloc(0),key:Buffer.alloc(0),peerFingerprint256:pin};
  for(const crossUidCustody of [undefined,null,{},config]){assert.throws(()=>createPrivateReadClient({...peer,crossUidCustody}),/testnet_control_unavailable/);await assert.rejects(startPrivateReadServer({...peer,crossUidCustody},()=>assert.fail("must not bind")),/testnet_control_unavailable/);}
 }finally{rmSync(dir,{recursive:true,force:true});}
});
