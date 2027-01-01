// Explicit staged composition only. No entrypoint registers this runtime.
// The exact protected profile is checked again before any scheduler is built.
import {validateSplitPaperProfile,type SplitConfigAttestation} from "./splitConfigAttestation.js";
import {createStagedCombinedPaperPorts} from "./stagedPaperResearchPorts.js";
import {marketScanner} from "../picks/scanner.js";
import {intelligenceScheduler} from "../picks/intelligence/scheduler.js";
import {onchainSpotScheduler} from "../picks/intelligence/onchain/scheduler.js";
import {spotEvaluationScheduler} from "../picks/intelligence/onchain/evaluation.js";
import {labScanner} from "../picks/labScanner.js";
import {strategyDailyScheduler} from "../strategyDaily/schedule.js";
import {createSplitPaperWorker,type SplitPaperPorts} from "./splitPaperWorker.js";
import type {KernelOwnerPin} from "./kernelOwnerReceipt.js";

export async function openStagedCombinedPaperWorker(profile:unknown,expected:SplitConfigAttestation):Promise<SplitPaperPorts>{
 const {env}=validateSplitPaperProfile(profile,expected);
 const p=await createStagedCombinedPaperPorts(profile,expected);
 // The existing worker owns scheduler close order. Runtime.close owns every
 // bounded pool, including probes and stores not yet used if startup fails.
 const factories:SplitPaperPorts["factories"]={};
 if(p.market){const store=p.market;factories.market=(signal,authorized,budget)=>marketScanner(env,signal,authorized,budget,undefined,store);}
 if(p.intelligence){const store=p.intelligence;factories.intelligence=(signal,budget)=>intelligenceScheduler(env,signal,budget,undefined,undefined,store);}
 if(p.spot){const store=p.spot;factories.spot=(signal,admission)=>onchainSpotScheduler(env,signal,store,undefined,undefined,undefined,undefined,undefined,admission);}
 if(p.spotEvaluation){const store=p.spotEvaluation;factories.spotEvaluation=signal=>spotEvaluationScheduler(env,signal,store);}
 if(p.lab){const store=p.lab;factories.lab=(signal,authorized)=>labScanner(env,signal,authorized,undefined,store);}
 if(p.strategy){const store=p.strategy;factories.strategy=signal=>strategyDailyScheduler(env,signal,undefined,store);}
 return Object.freeze({verify:p.verifyResearchPorts,directory:p.directory,runtime:p.runtime,notices:p.notices,factories:Object.freeze(factories)});
}

// Fixed production-shaped staged constructor: no injection of provider gate,
// receipt, directory, runtime, scheduler or broader legacy credential lane.
// This is not wired to a service entrypoint or installed on any host.
export function createStagedCombinedPaperWorker(options:{profile:unknown;expected:SplitConfigAttestation;kernelOwner:KernelOwnerPin;shutdown:AbortSignal}){
 if(Object.keys(options).some(key=>!["profile","expected","kernelOwner","shutdown"].includes(key)))throw Error("Staged PAPER composition unavailable");
 return createSplitPaperWorker({profile:options.profile,expected:options.expected,kernelOwner:options.kernelOwner,shutdown:options.shutdown,
  openPorts:()=>openStagedCombinedPaperWorker(options.profile,options.expected)});
}
