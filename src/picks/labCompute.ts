import {parentPort,workerData} from "node:worker_threads";
import {evaluateLab,validLabCut} from "./labSource.js";
if(!parentPort||!validLabCut(workerData))throw Error("Invalid LAB worker invocation");
parentPort.postMessage(evaluateLab(workerData));
