// Offline only. No network, database, grant writes or apply option.
import {closeSync,constants,fstatSync,openSync,readSync} from "node:fs";
import {BlockedGrantPlan,validateGrantPlan} from "../src/picks/intelligence/grantPlan.ts";
const flags=["--approval","--metadata","--catalogue-page","--detail","--cost"];
function privateFile(path,limit){
 let fd;
 try{
  fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  const info=fstatSync(fd);
  if(!info.isFile()||info.size<1||info.size>limit||(info.mode&0o077)!==0)throw Error();
  // Bound actual reads even if a local file changes after fstat.
  const buffer=Buffer.alloc(info.size+1);let read=0;
  while(read<buffer.length){const n=readSync(fd,buffer,read,buffer.length-read,null);if(!n)break;read+=n;}
  if(read!==info.size)throw Error();
  return buffer.subarray(0,read);
 }catch{throw new BlockedGrantPlan("invalid_private_evidence_file");}
 finally{if(fd!==undefined)closeSync(fd);}
}
try{
 const args=process.argv.slice(2);
 if(args.length!==flags.length*2)throw new BlockedGrantPlan("invalid_offline_arguments");
 const fields=new Map();
 for(let i=0;i<args.length;i+=2){
  if(!flags.includes(args[i])||fields.has(args[i])||!args[i+1]||args[i+1].startsWith("--"))throw new BlockedGrantPlan("invalid_offline_arguments");
  fields.set(args[i],args[i+1]);
 }
 const small=64*1024,raw=4*1024*1024;
 const plan=validateGrantPlan({approval:privateFile(fields.get("--approval"),small),metadata:privateFile(fields.get("--metadata"),small),
  cataloguePage:privateFile(fields.get("--catalogue-page"),raw),detail:privateFile(fields.get("--detail"),raw),cost:privateFile(fields.get("--cost"),small)},Date.now());
 process.stdout.write(JSON.stringify(plan,null,2)+"\n");
}catch(error){
 process.stderr.write(JSON.stringify({status:"blocked",reason:error instanceof BlockedGrantPlan?error.reason:"invalid_offline_evidence"})+"\n");
 process.exitCode=1;
}
