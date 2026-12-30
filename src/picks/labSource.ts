import {simulatedPlans,type PickPlan} from "./plans.js";
import {interval} from "../strategy/research/features.js";

export const labCuts=[61,91,110,151,191,218,219,220,230] as const;
export type LabCut=typeof labCuts[number];
export const pickSources={
 lab:{id:"synthetic-fixture.1",origin:"SIMULATED",environment:"LAB",requiresApprovedRights:false,requiresBrokerConnection:false},
 delta:{id:"delta-india-testnet",origin:"DELTA_INDIA_TESTNET",environment:"india-testnet",requiresApprovedRights:true,requiresBrokerConnection:false}
} as const;
export function validLabCut(cut:unknown):cut is LabCut{return labCuts.includes(cut as LabCut);}
export function labDataAt(cut:LabCut){return (1000+cut)*interval;}
export function evaluateLab(cut:LabCut):PickPlan[]{
 if(!validLabCut(cut))throw Error("Invalid LAB checkpoint");
 return simulatedPlans(cut);
}
