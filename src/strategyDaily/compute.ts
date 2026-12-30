import {parentPort,workerData} from "node:worker_threads";
import {evaluateSnapshot} from "./model.js";
if(!parentPort||typeof workerData!=="string")throw Error("Invalid LAB compute context");
parentPort.postMessage(await evaluateSnapshot(workerData));
