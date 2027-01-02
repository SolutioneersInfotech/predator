// Offline bounded ABI-content evidence only. Not a transitive dependency
// classifier, effective-schema proof, compatibility guarantee or activation.
// The exact full artifact digest must be independently approved.
import {createHash} from "node:crypto";
import {constants,closeSync,fstatSync,lstatSync,openSync,readSync,readdirSync,realpathSync} from "node:fs";
import {join,resolve} from "node:path";
import {measureKernelArtifact,measureInstalledKernelArtifact} from "./kernel-closure.mjs";
export const controlAbiProtocols=Object.freeze({
 "control.sock":"testnet-control-read.2","command.sock":"testnet-control-command.1","retirement.sock":"testnet-control-retirement.1",
 "refresh.sock":"testnet-control-refresh.1","admission.sock":"testnet-control-admission.1","reveal.sock":"testnet-control-reveal.1",
 "enroll.sock":"testnet-control-enroll.1","disconnect.sock":"testnet-control-disconnect.1"
});
const protocolFiles=Object.freeze({"control.sock":"testnetControlReadV2","command.sock":"testnetControlCommand","retirement.sock":"testnetControlRetirement",
 "refresh.sock":"testnetControlRefresh","admission.sock":"testnetControlAdmission","reveal.sock":"testnetControlReveal","enroll.sock":"testnetControlEnroll","disconnect.sock":"testnetControlDisconnect"});
export const controlAbiSourcePaths=Object.freeze([...Object.values(protocolFiles).map(x=>"src/runtime/"+x+".ts"),
 ...["testnetControlError","testnetControlUds","testnetControlApi","testnetControlHttp","testnetCrossUidPath","stagedKernelSessionAuthority","astraTestnetPort"].map(x=>"src/runtime/"+x+".ts"),
 "src/contracts/validation.ts","src/derivatives/api/validation.ts","src/session/authority.ts",
 "src/testnet/service.ts","src/testnet/store.ts","src/testnet/retirement.ts","src/testnet/performanceResponse.ts"].sort());
export const controlAbiArtifactPaths=Object.freeze([...controlAbiSourcePaths,...controlAbiSourcePaths.map(x=>x.replace(/^src\//,"dist/").replace(/\.ts$/,".js")),"package.json","package-lock.json"].sort());
const fail=()=>{throw Error("control_abi_content_unverified");},require=ok=>{if(!ok)fail();};
const sha=/^[a-f0-9]{64}$/;
const stat=p=>lstatSync(p,{bigint:true});
const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.uid===b.uid&&a.gid===b.gid&&a.mode===b.mode&&a.nlink===b.nlink&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
const maxBytes=64n*1024n*1024n,maxFile=8n*1024n*1024n,maxEntries=8192;
function measure(root,owner,label,paths,roots,protocols=false){
 const hash=createHash("sha256"),buf=Buffer.alloc(64*1024),protocolChecks=new Map();let bytes=0n,entries=0;
 const add=v=>hash.update(JSON.stringify(v)+"\n");add([label]);
 if(protocols)for(const [socket,file] of Object.entries(protocolFiles)){
  protocolChecks.set("src/runtime/"+file+".ts",controlAbiProtocols[socket]);
  protocolChecks.set("dist/runtime/"+file+".js",controlAbiProtocols[socket]);
 }
 const walk=(rel,tree,depth)=>{
  require(depth<=40&&++entries<=maxEntries);const path=join(root,rel),before=stat(path);
  require(realpathSync(path)===path&&before.uid===BigInt(owner)&&!(before.mode&0o7022n));
  const mode=Number(before.mode&0o777n);
  if(before.isDirectory()){
   require(tree);const names=readdirSync(path,{encoding:"utf8"}).sort();add(["directory",rel,mode]);
   for(const name of names){require(name!=="."&&name!==".."&&!name.includes("\uFFFD"));walk(rel+"/"+name,true,depth+1);}
   require(same(before,stat(path))&&JSON.stringify(names)===JSON.stringify(readdirSync(path,{encoding:"utf8"}).sort()));return;
  }
  require(before.isFile()&&before.nlink===1n&&before.size>=0n&&before.size<=maxFile);
  bytes+=before.size;require(bytes<=maxBytes);
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
   require(same(before,fstatSync(fd,{bigint:true})));const content=createHash("sha256"),parts=protocolChecks.has(rel)?[]:null;let length=0n,n;
   while((n=readSync(fd,buf,0,buf.length,null))>0){length+=BigInt(n);require(length<=before.size);content.update(buf.subarray(0,n));if(parts)parts.push(Buffer.from(buf.subarray(0,n)));}
   require(length===before.size&&same(before,fstatSync(fd,{bigint:true}))&&same(before,stat(path)));
   if(parts){
    const text=new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(parts));
    const labels=[...text.matchAll(/^\s*export const \w+Protocol\s*=\s*"([^"\r\n]+)"/gm)];
    require(labels.length===1&&labels[0][1]===protocolChecks.get(rel));protocolChecks.delete(rel);
   }
   add(["file",rel,mode,String(length),content.digest("hex")]);
  }finally{closeSync(fd);}
 };
 for(const path of paths)walk(path,false,0);for(const root of roots)walk(root,true,0);
 require(protocolChecks.size===0&&entries>0);
 return {digest:hash.digest("hex"),entries,bytes:Number(bytes)};
}
function measureAbi(directory,expectedRelease,owner,approvedFullDigest,installed){
 try{
  require(typeof approvedFullDigest==="string"&&sha.test(approvedFullDigest));const root=resolve(directory),full=installed?measureInstalledKernelArtifact:measureKernelArtifact,before=full(root,expectedRelease,owner);
  require(before.digest===approvedFullDigest);
  const abi=measure(root,owner,"tradeastra-private-abi-content-v1",controlAbiArtifactPaths,["contracts"],true);
  // All schema/migration/script bytes rather than inferring database state.
  const schema=measure(root,owner,"tradeastra-schema-source-content-v1",[],["db"]);
  const after=full(root,expectedRelease,owner);
  require(JSON.stringify(before)===JSON.stringify(after));
  return Object.freeze({format:"tradeastra-private-abi-content-evidence-v1",release:expectedRelease,fullArtifactDigest:before.digest,
   protocols:controlAbiProtocols,abiContractDigest:abi.digest,schemaDigest:schema.digest,
   measuredAbiEntries:abi.entries,measuredSchemaEntries:schema.entries,actualCompatibility:"unverified",activation:"FORBIDDEN"});
 }catch{fail();}
}

export function measureControlAbiContent(directory,expectedRelease,owner,approvedFullDigest){return measureAbi(directory,expectedRelease,owner,approvedFullDigest,false);}
export function measureInstalledControlAbiContent(directory,expectedRelease,approvedFullDigest){return measureAbi(directory,expectedRelease,0,approvedFullDigest,true);}
