import {parentPort,workerData} from "node:worker_threads";
import {open} from "node:fs/promises";
import {evaluateSnapshot} from "./model.js";
import {replay} from "./history.js";
if(!parentPort)throw Error("Invalid compute context");
if(typeof workerData==="string")parentPort.postMessage(await evaluateSnapshot(workerData));
else{
 const {dataset,window,path}=workerData;
 const file=await open(path,"r");
 try{
  const stat=await file.stat();
  if(!stat.isFile()||stat.size>4_000_000)throw Error("Invalid archive");
  parentPort.postMessage(replay(dataset,window,await file.readFile(),Date.now()));
 }finally{await file.close();}
}
