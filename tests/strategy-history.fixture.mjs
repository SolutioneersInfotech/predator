import {hash} from "../src/strategyDaily/history.ts";
import {randomUUID} from "node:crypto";
export function fixture(){
 const first="2024-01-01",end="2024-04-01";
 const rows=Array.from({length:91},(_,i)=>{
  const p=1000+(i%12)*7;
  return [Date.parse(first)/1000+i*86400,String(p),String(p+4),String(p-4),String(p+2)];
 });
 const bytes=Buffer.from(JSON.stringify(rows)),sha256=hash(bytes);
 const dataset={id:"fixture",tenantId:randomUUID(),provider:"fixture",instrument:"TEST",frame:"1d",quote:"USD",tick:"0.01",sha256,
  research:true,retain:true,display:true,feeBps:5,slippageBps:3,first,end,expiresAt:new Date(Date.now()+86400000).toISOString()};
 return {rows,bytes,dataset,window:{id:"fixture",sha256,start:"2024-02-01",end}};
}
