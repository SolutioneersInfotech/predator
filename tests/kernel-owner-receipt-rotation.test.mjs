import test from "node:test";
import assert from "node:assert/strict";
import {readRotatingReceiptBytes,matchesKernelOwnerReceipt,matchesPhysicalKernelOwnerReceipt} from "../src/runtime/kernelOwnerReceipt.ts";
const gid=2104;
const stat=(ino,more={})=>({dev:1n,ino:BigInt(ino),uid:0n,gid:BigInt(gid),mode:0o100640n,nlink:1n,size:3n,mtimeNs:10n,ctimeNs:10n,isFile:()=>true,...more});
const a=stat(8),b=stat(9),c=stat(10),d=stat(11),directory=stat(100,{mode:0o40750n});
function fixture({named,stats,contents=["old","new"],ancestors,missing=false}){
 let opens=0,closed=0,n=0,s=0,p=0;
 const ops={ancestry:()=>ancestors?.[p++]??[directory],named:()=>{const v=named[n++];if(v instanceof Error)throw v;assert.ok(v);return v;},
  open:()=>{opens++;if(missing)throw Error("missing");return opens;},stat:()=>{const v=stats[s++];assert.ok(v);return v;},
  read:(fd,buffer,offset,len)=>{const data=Buffer.from(contents[fd-1]??"new");const take=Math.min(len,Math.max(0,data.length-offset));data.copy(buffer,offset,offset,offset+take);return take;},
  close:()=>{closed++;}};
 return {ops,counts:()=>({opens,closed})};
}
test("receipt snapshots accept stable current bytes and close fd",()=>{
 const x=fixture({named:[b,b],stats:[b,b],contents:["new"]});assert.equal(readRotatingReceiptBytes(x.ops,gid)?.toString(),"new");assert.deepEqual(x.counts(),{opens:1,closed:1});
});
test("atomic replacement before opening discards both observations and reads new current bytes",()=>{
 const x=fixture({named:[a,b,b,b],stats:[b,b,b]});assert.equal(readRotatingReceiptBytes(x.ops,gid)?.toString(),"new");assert.deepEqual(x.counts(),{opens:2,closed:2});
});
test("atomic unlink after open or after reading discards the old inode",()=>{
 for(const stats of [[stat(8,{nlink:0n,ctimeNs:11n}),b,b],[a,stat(8,{nlink:0n,ctimeNs:11n}),b,b]]){
  const x=fixture({named:[a,b,b,b],stats});assert.equal(readRotatingReceiptBytes(x.ops,gid)?.toString(),"new");assert.deepEqual(x.counts(),{opens:2,closed:2});
 }
});
test("missing, foreign, same-inode changed, wrong ownership and replaced ancestry never retry",()=>{
 const cases=[
  {named:[a,new Error("missing")],stats:[a,a]},
  {named:[a,stat(9,{uid:2105n})],stats:[a,a]},
  {named:[a,stat(9,{gid:1n})],stats:[a,a]},
  {named:[a,stat(9,{mode:0o100660n})],stats:[a,a]},
  {named:[a,stat(9,{nlink:2n})],stats:[a,a]},
  {named:[a,stat(8,{mtimeNs:11n,ctimeNs:11n})],stats:[a,stat(8,{mtimeNs:11n,ctimeNs:11n})]},
  {named:[a,b],stats:[a,stat(8,{nlink:0n,mtimeNs:11n,ctimeNs:11n})]},
  {named:[a,b],stats:[b],ancestors:[[directory],[directory],[stat(101,{mode:0o40750n})]]},
  {named:[a,b],stats:[b],ancestors:[[directory],[directory],[directory],[stat(101,{mode:0o40750n})]]}
 ];
 for(const value of cases){const x=fixture(value);assert.equal(readRotatingReceiptBytes(x.ops,gid),null);assert.deepEqual(x.counts(),{opens:1,closed:1});}
 const x=fixture({named:[a],stats:[],missing:true});assert.equal(readRotatingReceiptBytes(x.ops,gid),null);assert.deepEqual(x.counts(),{opens:1,closed:0});
});
test("continual publication never loops unbounded or returns old content",()=>{
 const x=fixture({named:[a,b,b,c,c,d],stats:[b,c,d]});assert.equal(readRotatingReceiptBytes(x.ops,gid),null);assert.deepEqual(x.counts(),{opens:3,closed:3});
});
test("a fully current replacement still cannot extend expiry or change owner",()=>{
 const boot="00000000-0000-0000-0000-000000000001",pin={release:"a".repeat(40),closureDigest:"b".repeat(64),kernelPid:12,kernelStartTime:"1",lockDev:"2",lockInode:"3",paperUid:2105,paperGid:gid};
 const wire={revision:"b29-kernel-owner-receipt.1",release:pin.release,closureDigest:pin.closureDigest,kernelPid:pin.kernelPid,kernelStartTime:pin.kernelStartTime,lockDev:pin.lockDev,lockInode:pin.lockInode,bootId:boot,scanMonoMs:100,issuedMonoMs:110,expiresMonoMs:1610,nonce:"d".repeat(64)};
 const bytes=v=>Buffer.from(JSON.stringify(Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]]))));
 function replacement(v){const fresh=bytes(v),old=stat(8,{size:BigInt(fresh.length)}),next=stat(9,{size:BigInt(fresh.length)}),x=fixture({named:[old,next,next,next],stats:[next,next,next],contents:[fresh,fresh]});return readRotatingReceiptBytes(x.ops,gid);}
 const valid=replacement(wire);assert.ok(valid);assert.equal(matchesKernelOwnerReceipt(valid,pin,boot,120),true);
 assert.equal(matchesKernelOwnerReceipt(valid,pin,boot,1610),false);
 assert.equal(matchesKernelOwnerReceipt(replacement({...wire,kernelPid:13}),pin,boot,120),false);
 assert.equal(matchesKernelOwnerReceipt(replacement({...wire,expiresMonoMs:1611}),pin,boot,120),false);
 const physicalPin={release:pin.release,closureDigest:pin.closureDigest,kernelPid:pin.kernelPid,kernelStartTime:pin.kernelStartTime,lockDev:pin.lockDev,lockInode:pin.lockInode,kernelUid:2101,socketGid:2103};
 const physical={...wire,revision:"b29-kernel-physical-owner.1"};delete physical.scanMonoMs;
 assert.equal(matchesPhysicalKernelOwnerReceipt(replacement(physical),physicalPin,boot,120),true);
 assert.equal(matchesPhysicalKernelOwnerReceipt(replacement(physical),physicalPin,boot,1610),false);
 assert.equal(matchesPhysicalKernelOwnerReceipt(replacement({...physical,kernelPid:13}),physicalPin,boot,120),false);
});
