import {parentPort,workerData} from "node:worker_threads";
import {evaluateSpotConsensus} from "../spotModel.js";
if(!parentPort)throw Error("Spot compute worker required");
const {job,now}=workerData;
parentPort.postMessage(evaluateSpotConsensus(job.bars,job.policy,now));
