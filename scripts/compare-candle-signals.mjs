// Offline signal screen only. No credentials, broker or order transport.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { decimal } from "../src/quantitative/decimal.ts";
import { candleSignal } from "../src/strategy/candleSignals.ts";
const hash = value => createHash("sha256").update(value).digest("hex");
const seconds=process.argv.includes("--daily")?86400:14400, length=60*86400/seconds, cut=Date.parse("2026-12-30T00:00:00Z")/1000;
const ids=["trend","grid","donchian","cross","bands"];

function load(file){
  const bars=JSON.parse(readFileSync(file,"utf8"))
    .map(([ms,open,high,low,close,,end])=>({time:ms/1000,open,high,low,close,end}))
    .filter(b=>b.time>=cut-(3*length+22)*seconds && b.time<cut);
  if(bars.length!==3*length+22 || bars.some(({time,open,high,low,close,end},i)=>
    time!==cut-(bars.length-i)*seconds || end!==(time+seconds)*1000-1 ||
    ![open,high,low,close].every(x=>typeof x==="string" && /^\d+\.\d+$/.test(x) && Number(x)>0) ||
    +low>Math.min(+open,+close) || +high<Math.max(+open,+close))) throw Error("Invalid or incomplete data");
  return bars;
}

// Unlevered initial notional reference, fractional costs and close-to-close
// drawdown for research only. No exchange rounding, funding or margin model.
function screen(bars,id,start,bps){
  const initial=3*Number(bars[start].open);
  let cash=initial, peak=initial, dd=0, held=0, basis=0, trades=0;
  function fill(delta,price){
    cash-=delta*price+Math.abs(delta)*price*bps/10000;
    if(!held || delta*held>0) basis=(basis*held+delta*price)/(held+delta);
    held+=delta;
    if(!held) basis=0;
    trades++;
  }
  function mark(price){
    const nav=cash+held*price;
    peak=Math.max(nav,peak);
    dd=Math.max(dd,1-nav/peak);
  }
  for(let i=start;i<start+length;i++){
    const prior=bars.slice(i-22,i);
    const last=+prior.at(-1).close, prev=+prior.at(-2).close;
    const move=held ? Math.sign(held)*(last/basis-1) : 0;
    let action;
    if(move<=-0.02 || move>=0.04) action="exit";
    else if(id==="trend"){
      const mean=prior.slice(-5).reduce((sum,b)=>sum+Number(b.close),0)/5;
      action=last>prev&&last>mean?"buy":last<prev&&last<mean?"sell":"hold";
    } else if(id==="cross"){
      // Offline comparator only. No catalogue registration.
      const sum=rows=>rows.reduce((total,b)=>total+decimal(b.close),0n);
      const diff=rows=>4n*sum(rows.slice(-5))-sum(rows);
      const current=diff(prior.slice(-20)), previous=diff(prior.slice(-21,-1));
      action=held ? (current*BigInt(Math.sign(held))<=0n?"exit":"hold")
        : current>0n && previous<=0n?"buy":current<0n && previous>=0n?"sell":"hold";
    } else {
      action=candleSignal(id+".futures@1",prior,seconds,bars[i].time,held,1,held?String(basis):null,"0.00000001").action;
    }
    const delta=action==="exit"?-held:action==="buy"?1:action==="sell"?-1:0;
    if(delta && Math.abs(held+delta)<=3) fill(delta,+bars[i].open);
    mark(+bars[i].close);
  }
  if(held) fill(-held,+bars[start+length-1].close);
  mark(0);
  return {net:+(100*(cash/initial-1)).toFixed(2), drawdown:+(100*dd).toFixed(2), trades};
}
console.log("signal",hash(readFileSync(new URL("../src/strategy/candleSignals.ts",import.meta.url))),
  "screen",hash(readFileSync(new URL(import.meta.url))));
if(process.argv.length<3) throw Error("Supply chronological kline JSON files");
for(const file of process.argv.slice(2).filter(x=>x!=="--daily")){
  const bars=load(file);
  console.log(file,hash(JSON.stringify(bars)));
  for(const id of ids){
    const results=[0,1,2].map(i=>screen(bars,id,22+i*length,8));
    console.log(id,...results.map(r=>r.net),results[2].drawdown,results[2].trades,screen(bars,id,22+2*length,16).net);
  }
}
