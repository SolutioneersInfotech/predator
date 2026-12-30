import { decimal } from "../quantitative/decimal.js";

export const candleStrategies = [
  {id:"grid.futures@1",label:"Grid Bot"},
  {id:"donchian.futures@1",label:"Donchian Breakout"},
  {id:"bands.futures@1",label:"Bollinger Re-entry"},
] as const;

export type Candle = Readonly<{time:number; close:string; high:string; low:string}>;
type Bar = {close:bigint; high:bigint; low:bigint};
type Decision = {action:"hold"|"buy"|"sell"|"exit"; reason:string};

const hold = (reason:string):Decision => ({action:"hold", reason});
const exit = (reason:string):Decision => ({action:"exit", reason});
const sum = (bars:Bar[]) => bars.reduce((s,b)=>s+b.close,0n);

// The last sample must be the most recently completed interval. Never bridge
// gaps or coerce malformed prices to zero. Only the bounded decision window
// is required, so a gap ages out without intervention.
function windowOf(candles:readonly Candle[], seconds:number, nowSec:number, tick:string):Bar[] | null {
  if (!Number.isSafeInteger(seconds) || seconds<=0 || !Number.isSafeInteger(nowSec) || candles.length<22) return null;
  let step:bigint;
  try { step=decimal(tick); } catch { return null; }
  if (step<=0n) return null;
  const tail=candles.slice(-22);
  const end=tail[21]!.time+seconds;
  if (end>nowSec || nowSec-end>=seconds) return null;
  const bars:Bar[]=[];
  for (const c of tail) {
    if (!Number.isSafeInteger(c.time) || c.time<=0 || c.time%seconds!==0 || c.time!==end-(22-bars.length)*seconds) return null;
    try {
      const high=decimal(c.high), low=decimal(c.low), close=decimal(c.close);
      if (low<=0n || close<low || close>high || high%step || low%step || close%step) return null;
      bars.push({high,low,close});
    } catch { return null; }
  }
  return bars;
}

// One confirmed order unit per rung. Both closes are compared to the same
// prior mean so movement of the grid alone cannot create an entry.
function grid(bars:Bar[], held:number, unit:number, basis:string|null):Decision {
  const center=sum(bars.slice(-21,-1));
  const distance=(price:bigint)=>(price*20n-center)*100n;
  const last=bars.at(-1)!.close, d=distance(last), prev=distance(bars.at(-2)!.close);
  if ((held>0 && d>=0n) || (held<0 && d<=0n)) return exit("Grid Bot: return to the 20-bar mean");
  if (held%unit!==0 || Math.abs(held)>=3*unit) return hold("Grid Bot: partial layer or grid full");
  const rung=1+Math.abs(held)/unit;
  const level=BigInt(rung)*center;
  const buy=held>=0 && prev > -level && d<=-level && d>-(level+center);
  const sell=held<=0 && prev < level && d>=level && d<level+center;
  if (!buy && !sell) return hold("Grid Bot: waiting for next 1% crossing");
  if (held) {
    let average:bigint;
    try { average=decimal(basis??""); } catch { return hold("Grid Bot: missing fill basis"); }
    if (average<=0n || (buy ? last>=average : last<=average)) return hold("Grid Bot: no improvement on fill basis");
  }
  return {action:buy?"buy":"sell",reason:"Grid Bot: crossed level "+rung+" of 3"};
}

function channel(bars:Bar[], held:number):Decision {
  const close=bars.at(-1)!.close;
  const prior=bars.slice(-21,-1);
  if (held) {
    const broken=prior.slice(-10).every(b=>held>0 ? close<b.low : close>b.high);
    return broken ? exit("Donchian: 10-bar exit") : hold("Donchian: in channel");
  }
  const before=bars.slice(-22,-2), prev=prior.at(-1)!.close;
  if (prior.every(b=>close>b.high) && before.some(b=>prev<=b.high)) return {action:"buy",reason:"Donchian: 20-bar upside break"};
  if (prior.every(b=>close<b.low) && before.some(b=>prev>=b.low)) return {action:"sell",reason:"Donchian: 20-bar downside break"};
  return hold("Donchian: no new breakout");
}

function bands(bars:Bar[],held:number):Decision {
  const side=(window:Bar[])=>{
    const total=sum(window), deviation=20n*window.at(-1)!.close-total;
    const variance=20n*window.reduce((s,b)=>s+b.close*b.close,0n)-total*total;
    return {deviation,outside:deviation*deviation>4n*variance};
  };
  const prior=side(bars.slice(-21,-1)), current=side(bars.slice(-20));
  if (held) return current.deviation*BigInt(Math.sign(held))>=0n ? exit("Band mean reached") : hold("Waiting for band mean");
  if (prior.outside && !current.outside && prior.deviation*current.deviation>0n)
    return {action:current.deviation<0n?"buy":"sell",reason:"Returned inside two standard deviations"};
  return hold("No band re-entry");
}

export function candleSignal(id:string, candles:readonly Candle[], seconds:number, nowSec:number,
  held:number, unit:number, basis:string|null, tick:string):Decision {
  if (!Number.isSafeInteger(held) || !Number.isSafeInteger(unit) || unit<=0) return hold("Invalid inventory or sizing");
  const bars=windowOf(candles,seconds,nowSec,tick);
  if (!bars) return hold("Need 22 consecutive, valid, recently closed candles");
  switch (id) {
    case "grid.futures@1": return grid(bars,held,unit,basis);
    case "donchian.futures@1": return channel(bars,held);
    case "bands.futures@1": return bands(bars,held);
    default: return hold("Unsupported strategy");
  }
}
