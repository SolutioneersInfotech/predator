import { resolveProfile } from "../src/derivatives/futuresProfiles.ts";
import { at, control, enroll, event, family, funding, marketPlans, play, quote, runner, series } from "./fixtures/futures-strategies.mjs";

if (process.env.B12_FUTURES_STRATEGY_DEMO !== "1") throw Error("Explicit local synthetic demo required");

async function scenario(mode, variant, revision, events) {
    const scope=await enroll(mode,variant,revision,events);
    const r=runner(mode,events);
    try { return await play(r,scope,events); } finally { await r.close(); }
}

try {
    const markets=[];
    for (const [market,n,dir] of marketPlans) {
        const revision=`synthetic.${market}.1`, variant=family(n);
        let events=series(revision,variant,0,90,dir);
        if (market==="crypto") events.push(funding(revision,100),control(revision,"pause",at(100,3),"pause"),
            quote(revision,"paper-stop",at(100,4),108,0),quote(revision,"paper-exit",at(100,5),108));
        if (market==="brent") events.push(event(revision,"expiry",resolveProfile(revision).expiry,{kind:"expiry",settle:"-40"}));
        if (market==="gold") {
            const expiry=resolveProfile(revision).expiry, successor="synthetic.gold.2";
            events.push(event(revision,"expiry",expiry,{kind:"expiry",settle:"110"}),
                event(revision,"roll",expiry+1,{kind:"roll",successor}),
                ...series(successor,variant,150,240,-1));
        }
        const results=await scenario(market==="crypto"?"PAPER":"BACKTEST",variant,revision,events);
        const last=results.at(-1).projection;
        markets.push({ market,variant,targets:results.filter(x=>x.decision?.kind==="target")
            .map(x=>({revision:x.decision.revision,lots:x.decision.lots})),confirmedLots:last.signedLots,
            revision:last.revision,equityUSD:last.equityUSD,realizedUSD:last.realizedUSD,
            fundingUSD:last.perpetualRisk?.fundingUSD });
    }
    process.stdout.write(JSON.stringify({origin:"synthetic",settlement:"USD fixture",markets},null,2)+"\n");
} catch (error) {
    const code=typeof error?.code==="string"&&/^[0-9A-Z]{5}$/.test(error.code)?error.code:"INVALID_FIXTURE";
    process.stderr.write("Synthetic futures strategy demo failed ("+code+")\n");
    process.exitCode=1;
}
