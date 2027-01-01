// Offline deployment check. Never echo tenant IDs, archive contents or environment.
import {open} from "node:fs/promises";
import {join,isAbsolute} from "node:path";
import {archiveRows,datasets} from "./history.js";
try{
 const dir=process.env.TA_STRATEGY_HISTORY_DIR;
 const policies=datasets(process.env);
 if(!dir||!isAbsolute(dir)||!policies.length)throw Error();
 for(const d of policies){
  const file=await open(join(dir,d.sha256+".json"),"r");
  try{
   const stat=await file.stat();
   if(!stat.isFile()||stat.size>4_000_000)throw Error();
   archiveRows(d,await file.readFile(),Date.now());
  }finally{await file.close();}
 }
 console.log("History archives verified.");
}catch{
 console.error("History check failed. Verify policy, expiry, checksum, UTC coverage and price grid.");
 process.exitCode=1;
}
