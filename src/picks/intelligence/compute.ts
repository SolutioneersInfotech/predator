import {parentPort,workerData} from "node:worker_threads";
import {advanceIntelligence} from "./model.js";
if(parentPort){
 try{parentPort.postMessage(advanceIntelligence(workerData.job,workerData.bars,workerData.now));}
 catch{process.exitCode=1;}
}
