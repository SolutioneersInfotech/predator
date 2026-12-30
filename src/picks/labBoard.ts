import {labDataAt,pickSources,validLabCut} from "./labSource.js";
import type {PickPlan} from "./plans.js";
export type LabView="current"|"history";
export type LabCheckpoint={cut:number;plans:PickPlan[];health:"warming"|"running"|"ready"|"degraded"|"complete";lastAttempt:string|null;lastSuccess:string|null};
export function labBoard(enabled:boolean,checkpoint:LabCheckpoint|undefined,view:LabView,cursor?:string,now=Date.now()){
 const cut=enabled?checkpoint?.cut??0:0;
 if(cut!==0&&!validLabCut(cut))throw Error("Invalid LAB cut");
 const dataAt=cut===0?null:labDataAt(cut as Parameters<typeof labDataAt>[0]);
 const [wanted,position]=cursor?cursor.split(":").map(Number):[cut,0];
 if(wanted!==cut)throw Error("lab_cursor_changed");
 const offset=position!;
 if(!Number.isInteger(offset)||offset<0||offset>500)throw Error("invalid_lab_cursor");
 const items=(enabled?checkpoint?.plans??[]:[]).filter(p=>view==="history"?p.status!=="ACTIVE":p.status==="ACTIVE"&&dataAt!==null&&Date.parse(p.expiresAt)>dataAt);
 items.sort((a,b)=>view==="history"?b.asOf.localeCompare(a.asOf)||a.pickId.localeCompare(b.pickId):b.score.points-a.score.points||b.effectiveAt.localeCompare(a.effectiveAt)||a.pickId.localeCompare(b.pickId));
 const next=offset+20<items.length?cut+":"+(offset+20):null;
 return {featureEnabled:enabled,source:pickSources.lab.id,origin:pickSources.lab.origin,environment:pickSources.lab.environment,
  health:enabled?checkpoint?.health??"warming":"disabled",cut:cut||null,dataAsOf:dataAt===null?null:new Date(dataAt).toISOString(),
  lastAttempt:enabled?checkpoint?.lastAttempt??null:null,lastSuccess:enabled?checkpoint?.lastSuccess??null:null,
  checkedAt:new Date(now).toISOString(),count:items.length,items:items.slice(offset,offset+20),nextCursor:next};
}
