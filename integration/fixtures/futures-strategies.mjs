import { randomUUID } from "node:crypto";
import { admin } from "../../db/scripts/admin.mjs";
import { fixtureWallet, simulator } from "./linear-futures.mjs";
import { baseCut, resolveProfile } from "../../src/derivatives/futuresProfiles.ts";
import { createFuturesRunner, digest, manifest } from "../../src/derivatives/futuresRunner.ts";
import { interval as day } from "../../src/strategy/research/features.ts";

export const marketPlans = [
    ["crypto",1,1],["gold",2,1],["silver",4,1],["wti",2,1],["brent",2,-1],["sp500",3,1],["sensex",2,-1],["stock",4,-1],
];
export const family = n => `TA-00${n}.futures@1`;
export const at = (session, offset = 0) => baseCut + session * day + offset;
const source = "synthetic-raw.1";
export const event = (revision, id, time, payload) => ({ source, revision, id, at: time, ...payload });
export const quote = (revision, id, time, value, lots = 6, extra = {}) => event(revision,id,time,{
    kind:"quote",effectiveAt:time,bid:String(value),ask:String(value),mark:String(value),bidLots:lots,askLots:lots,
    ...(resolveProfile(revision).kind==="perpetual"?{index:String(value)}:{}),...extra,
});
export const control = (revision, id, time, kind) => event(revision,id,time,{kind});
export const funding = (revision, i, price = "100", rate = "0.01", offset = 2) =>
    event(revision,"fund-"+i,at(i,offset),{kind:"funding",cutoff:at(i),index:price,rate});

export function series(revision, variant, first, end, direction = 1) {
    const pattern=[0,1,0,-1,0,1,0,-1,1,0];
    const spec=resolveProfile(revision), n=end-first;
    const center=spec.priceDomain==="signed"?-30:revision.endsWith(".2")?130:100;
    const prices=Array.from({length:n},(_,i)=>{
        if (variant===family(1) || variant===family(3)) return 60+Math.floor(i*0.7)+(i%4===0?1:0);
        return center+direction*pattern[i%pattern.length];
    });
    if (variant===family(2)) prices[n-1]=center+direction*8;
    if (variant===family(4)) prices[n-1]=center+direction*2;
    const bars=prices.map((p,i)=>{
        const session=first+i+1, high=p+(variant===family(4)?3:1), low=p-(variant===family(4)?3:1);
        return event(revision,"bar-"+session,at(session),{kind:"bar",opensAt:at(session-1),closesAt:at(session),
            high:String(high),low:String(low),close:String(p)});
    });
    const price=prices.at(-1);
    bars.splice(-1,0,quote(revision,"signal-quote-"+end,at(end,-1),price,0));
    return [...bars,quote(revision,"prepare-"+end,at(end,1),price,0),quote(revision,"partial-"+end,at(end,2),price,1),
        quote(revision,"fill-"+end,at(end,3),price)];
}

export async function enroll(mode, variant, revision, events, options = {}) {
    const m=manifest(mode,variant,revision,mode==="BACKTEST"?events:undefined);
    const db=await admin("ta_"+mode.toLowerCase());
    try {
        for (const key of [revision,...Object.values(m.successors)]) {
            const p=resolveProfile(key);
            await db.query(`insert into ta.linear_spec values ($1,$2,$3,$4,$5,'USD',$6,$7,$8,$9,$10,$11,$12,$13,$14)
                on conflict do nothing`,[
                p.revision,p.market,p.tick,p.lot,p.multiplier,p.priceDomain,p.minPrice,p.maxPrice,p.expiry??Number.MAX_SAFE_INTEGER,
                p.margin.initialBps,p.margin.maintenanceBps,p.margin.maxLeverage,p.margin.feeCeilingPerLot,p.margin.maxLots,
            ]);
            if (p.kind==="perpetual") await db.query("insert into ta.perpetual_spec values ($1,$2,$3,$4) on conflict do nothing",
                [p.revision,p.funding.model,p.funding.intervalMs,p.funding.maxRate]);
        }
        const scope=await fixtureWallet(mode,undefined,revision);
        const seed=simulator(scope,mode);
        try {
            if (resolveProfile(revision).kind==="perpetual")
                await db.query("insert into ta.perpetual_wallet(tenant_id,account_id,next_cut) values($1,$2,$3)",
                    [scope.tenantId,scope.accountId,options.fundingStart??at(100)]);
            await seed.apply("deposit",1,{amount:options.deposit??"3200"});
        } finally { await seed.close(); }
        await db.query("insert into ta.linear_run(tenant_id,account_id,run_id,attribution,manifest) values($1,$2,$3,$4,$5)",
            [scope.tenantId,scope.accountId,options.runId??randomUUID(),randomUUID(),m]);
        return scope;
    } finally { await db.end(); }
}

export function runner(mode,events) {
    return createFuturesRunner(mode,process.env,mode==="BACKTEST"?events:undefined);
}

export async function play(r,scope,events,from=0,to=events.length) {
    const result=[];
    for (let i=from;i<to;i++) result.push(await r.consume(scope,events[i],i));
    return result;
}

export function economics(results) {
    return digest(results.map(({decision,actions,projection})=>({
        decision:decision&&[decision.kind,decision.reason,decision.lots,decision.variant,decision.revision,decision.featureHash],
        actions, mark:projection.perpetualRisk?.mark,
        lots:projection.signedLots, cash:projection.balance,equity:projection.equityUSD,
        realized:projection.realizedUSD,revision:projection.revision,
    })));
}
