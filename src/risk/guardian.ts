import {createHash} from "node:crypto";
import {decimal, format, SCALE, abs} from "../quantitative/decimal.js";
import {syntheticSpot,day} from "../marketData/syntheticSpot.js";
import {strategyDecisionId} from "../strategy/runner.js";
import {allocateLots} from "./allocation.js";
import type {Allocation,Facts,Ledger,Policy,Result,RiskScope,Stamp,Status,Target} from "./types.js";

const CENT = SCALE/100n;
const PER_LOT = decimal(syntheticSpot.lotStep);
const ZERO = 0n;
const min = (...values:bigint[])=>values.reduce((a,b)=>a<b?a:b);
const floorZero = (n:bigint)=>n<0n?0n:n;
const maxLots = 2n**63n-1n;
export const uuid = (value:unknown):value is string => typeof value==="string" &&
    /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const isHash = (value:unknown):value is string => typeof value==="string" && /^[0-9a-f]{64}$/.test(value);
const time = (value:unknown):value is number => typeof value==="number" && Number.isSafeInteger(value)
    && value>=0 && value<=8_000_000_000_000_000;

function lots(value:string,signed=false) {
    if (typeof value!=="string" || !/^-?(0|[1-9][0-9]{0,18})$/.test(value)) throw Error("lots");
    const parsed=BigInt(value);
    if ((!signed&&parsed<0n)||abs(parsed)>maxLots) throw Error("lots");
    return parsed;
}
function cash(value:string,sign=false) {
    const parsed=decimal(value);
    if (!sign&&parsed<0n) throw Error("cash");
    return parsed;
}
function positive(value:string) {
    const number=cash(value);
    if (!number) throw Error("positive amount required");
    return number;
}
function fresh(stamp:Stamp,now:number) {
    return stamp && time(stamp.availableAt) && time(stamp.validUntil) &&
        stamp.availableAt<=now && now<stamp.validUntil;
}
export function sameScope(a:RiskScope,b:RiskScope):boolean {
    return a && b && uuid(a.tenantId) && uuid(a.accountId) &&
        (a.mode==="BACKTEST"||a.mode==="PAPER") && a.tenantId===b.tenantId &&
        a.accountId===b.accountId && a.mode===b.mode;
}
export function digest(input:unknown):string {
    return createHash("sha256").update(JSON.stringify(input,(_,value)=>{
        if (value && typeof value==="object" && !Array.isArray(value)) {
            const record=value as Record<string,unknown>;
            return Object.fromEntries(Object.keys(record).sort().map(key=>[key,record[key]]));
        }
        return value;
    })).digest("hex");
}
export function ordered(targets:readonly Target[]):Target[] {
    return [...targets].sort((a,b)=>a.scope.botId<b.scope.botId?-1:a.scope.botId>b.scope.botId?1:0);
}
function targetId(target:Target):string {
    return target.kind==="protective"?target.id:target.decision.id;
}
function allocation(target:Target,status:Status,reason:string,requested=0n,granted=0n,cashUSD=0n,lossUSD=0n):Allocation {
    return {botId:target.scope.botId,targetId:targetId(target),status,reason,
        requested:requested.toString(),granted:granted.toString(),cashUSD:format(cashUSD),lossUSD:format(lossUSD)};
}

function accountState(facts:Facts,ledger:Ledger) {
    const books=new Map(facts.legs.map(row=>{
        if (!uuid(row.botId)) throw Error("attribution");
        return [row.botId,{position:lots(row.lots),budget:cash(row.grossBudget),buy:0n,sell:0n}];
    }));
    if (books.size!==facts.legs.length) throw Error("duplicate attribution");
    const confirmed=lots(facts.confirmedLots);
    let attributed=0n,buy=0n,sell=0n,loss=0n;
    let unknown=false;
    for (const book of books.values()) attributed+=book.position;
    if (attributed>confirmed) throw Error("attribution");
    const seen=new Set<string>();
    for (const row of facts.working) {
        const remainder=lots(row.signedLots,true);
        if (!remainder || !isHash(row.id) || seen.has(row.id) || !["open","unknown"].includes(row.state)) throw Error("working remainder");
        seen.add(row.id);
        unknown ||= row.state==="unknown";
        const book=books.get(row.botId);
        if (!book) throw Error("working attribution");
        if (remainder>0n) {book.buy+=remainder;buy+=remainder;}
        else {book.sell-=remainder;sell-=remainder;}
    }
    for (const row of ledger.staged) {
        const book=books.get(row.botId);
        // A staged entry remains an obligation even if the bot disappears.
        const increases=lots(row.increaseLots), exits=lots(row.exitLots);
        if (book) {book.buy+=increases;book.sell+=exits;}
        else unknown=true;
        buy+=increases;sell+=exits;loss+=cash(row.lossUSD);
    }
    if (sell>confirmed || [...books.values()].some(book=>book.sell>book.position)) unknown=true;
    return {books,confirmed,buy,loss,unknown,reconciled:attributed===confirmed&&facts.reconciled===true};
}

type TradeTerms = NonNullable<Facts["terms"]>;
function pricing(terms:TradeTerms) {
    const entry = positive(terms.entryCeiling), mark=positive(terms.markCeiling), stress=cash(terms.stressExit);
    const tick = decimal(syntheticSpot.tick);
    const price = entry > mark ? entry : mark;
    if (entry%tick || mark%tick || stress%tick || stress>=entry) throw Error("price units");
    const buyCost=cash(terms.buyCostPerLot), roundTrip=cash(terms.roundTripCostPerLot);
    if (roundTrip<buyCost) throw Error("cost bound");
    const gross=price*PER_LOT/SCALE;
    const buy=entry*PER_LOT/SCALE+buyCost;
    const hold=(buy+CENT-1n)/CENT*CENT;
    const loss=(entry-stress)*PER_LOT/SCALE+roundTrip+cash(terms.gapLossPerLot);
    // Tick-aligned USD times the pinned .001 lot is exactly representable.
    return {entry,stress,gross,hold,loss};
}

export function evaluateRisk(facts:Facts, policy:Policy|null, ledger:Ledger, targets:readonly Target[], now:number):Result {
    const demands=ordered(targets);
    const policyValid=policy && uuid(policy.id) && typeof policy.revision==="string" &&
        /^[1-9][0-9]{0,18}$/.test(policy.revision);
    let latch:Result["latch"]=null;
    const core={algorithm:"spot-risk.1" as const,policyId:policyValid?policy!.id:null,
        policyRevision:policyValid?policy!.revision:null,accountVersion:ledger.version,
        snapshotHash:digest({facts,policy,ledger,demands,now}),at:now};
    function all(status:Status,reason:string):Result {
        return {...core,status,reason,latch,allocations:demands.map(target=>allocation(target,status,reason))};
    }
    if (!time(now) || !sameScope(facts.scope,facts.scope) ||
        facts.authorized!==true || !demands.length || demands.length>100 ||
        demands.some(t=>!sameScope(t.scope,facts.scope)||!uuid(t.scope.botId)||!uuid(t.scope.runId)||!isHash(targetId(t))) ||
        new Set(demands.map(t=>t.scope.botId)).size!==demands.length)
        return all("denied","UNAUTHORIZED_SCOPE");
    const closeTimes=new Set(demands.filter(t=>t.kind==="strategy").map(t=>t.decision.closesAt));
    if (closeTimes.size>1) return all("deferred","MIXED_STRATEGY_CUTS");
    if (!policyValid) return all("denied","POLICY_UNDEFINED");
    if (!fresh(facts.authorization,now) || !fresh(facts.position,now) || !fresh(facts.quote,now) ||
        !fresh(policy!.stamp,now) || facts.version!==ledger.version)
        return all("deferred","STALE_FACTS");
    if (facts.specId!==syntheticSpot.specId || facts.specRevision!==1 || facts.quantityUnit!=="base")
        return all("denied","UNIT_MISMATCH");
    if (facts.currency!=="USD") return all("denied","MISSING_FX");
    if (facts.marketEligible!==true) return all("deferred","MARKET_UNAVAILABLE");

    try {
        const p=policy!;
        const maxGross=positive(p.maxGross),positionCap=lots(p.maxLots);
        const concentration=positive(p.concentration),fraction=positive(p.maxTradeFraction);
        const tradeLoss=positive(p.maxTradeLoss),dailyLimit=positive(p.dailyLossLimit),drawdownLimit=positive(p.drawdownLimit);
        if (!positionCap||concentration>SCALE||fraction>SCALE||drawdownLimit>SCALE||
            !Number.isInteger(p.maxSignalAgeMs)||p.maxSignalAgeMs<1||p.maxSignalAgeMs>day||
            typeof p.allowProtectiveReduction!=="boolean") throw Error("policy");
        const positions=accountState(facts,ledger);
        if (positions.unknown || !positions.reconciled) return all("deferred","RECONCILIATION_REQUIRED");

        const v=facts.valuation;
        const terms=facts.terms;
        const prices=terms&&fresh(terms,now)?pricing(terms):null;
        const equity=v&&fresh(v,now)?decimal(v.equity):null;
        let availableLoss:bigint|null=null,grossRoom=0n,sizeRoom=0n;
        if (v && equity!==null) {
            const loss=floorZero(positive(v.sessionOpeningEquity)-equity+cash(v.sessionNetFlows,true));
            const peak=positive(v.peakUnitNav)*positive(v.navUnits);
            if (loss>=dailyLimit) latch="DAILY_LOSS_LIMIT";
            else if (equity<=0n || (peak-equity*SCALE)*SCALE>=drawdownLimit*peak) latch="DRAWDOWN_LIMIT";
            availableLoss=floorZero(cash(v.remainingLossBudget)-positions.loss);
            if (prices && equity>0n) {
                const open=positions.confirmed+positions.buy;
                const grossCap=min(maxGross*SCALE,equity*SCALE,equity*concentration);
                grossRoom=floorZero(grossCap-open*prices.gross*SCALE);
                sizeRoom=floorZero(positionCap-open);
            }
        }

        type Candidate = {target:Target; request:bigint; lots:bigint};
        const candidates:Candidate[]=[];
        const done=new Map<string,Allocation>();
        let opposing=false;
        for (const target of demands) {
            const bot=target.scope.botId;
            const record=(status:Status,reason:string,request=0n,grant=0n)=>done.set(bot,allocation(target,status,reason,request,grant));
            const leg=positions.books.get(bot);
            if (!leg) {record("denied","UNATTRIBUTED_BOT");continue;}
            const protect=target.kind==="protective";
            const outcome=protect?null:target.decision.outcome;
            const at=protect?target.at:target.decision.asOf;
            if (target.kind==="strategy" && (!time(target.decision.closesAt) || target.decision.closesAt>at ||
                !isHash(target.decision.configHash) || !isHash(target.decision.inputHash) ||
                target.decision.id!==strategyDecisionId(target.scope,target.decision.closesAt))) {
                record("denied","INVALID_TARGET");continue;
            }
            const expiry=protect?target.expiresAt:outcome?.kind==="TARGET"?outcome.expiresAt:null;
            const knownCut=target.kind==="strategy"?target.decision.closesAt:at;
            if (!time(at)||!time(expiry)||at>now||now>=expiry||
                expiry-knownCut>day||now-knownCut>=p.maxSignalAgeMs) {
                record("deferred","TARGET_STALE");continue;
            }
            const desired=protect?floorZero(leg.position-lots(target.maxCloseLots)):
                outcome?.kind==="TARGET"?lots(outcome.signedLots,true):null;
            if (desired===null) {record("denied","NO_TARGET");continue;}
            if (desired<0n) {opposing=true;record("denied","SHORT_UNSUPPORTED");continue;}
            const delta=desired-(leg.position+leg.buy-leg.sell);
            if (!delta) {record("denied","ALREADY_COMMITTED");continue;}
            if (delta<0n) {
                if (leg.buy>0n || facts.reduceBounded!==true || !prices || (protect&&!p.allowProtectiveReduction) ||
                    (!protect&&(latch||ledger.entryLatched||facts.entryPaused||equity===null))) {
                    record("deferred","REDUCTION_UNVERIFIED",delta);continue;
                }
                const grant=min(-delta,leg.position-leg.sell);
                record(grant===0n?"deferred":grant===-delta?"approved":"reduced",
                    grant===0n?"NO_FREE_LOTS":grant===-delta?"BOUNDED_REDUCTION":"FREE_LOT_CAP",delta,-grant);
                continue;
            }
            if (protect || leg.sell>0n) {record("deferred","WORKING_CONFLICT",delta);continue;}
            if (latch || ledger.entryLatched || facts.entryPaused) {
                record("denied",latch??"ENTRY_PAUSED",delta);continue;
            }
            if (!prices || equity===null || equity<=0n || availableLoss===null) {
                record("deferred","MISSING_RISK_FACTS",delta);continue;
            }
            if (outcome?.kind!=="TARGET" || outcome.reason!=="entry" ||
                outcome.protect.policy!=="cr01.atr.1" || outcome.protect.specId!==facts.specId ||
                outcome.protect.specRevision!==1 || outcome.protect.tick!==syntheticSpot.tick ||
                outcome.protect.priceBasis!=="synthetic_spot_quote" || decimal(outcome.protect.initialATR)<SCALE ||
                (prices.entry-prices.stress)*SCALE<positive(outcome.protect.atr)*positive(outcome.protect.initialATR)) {
                record("denied","PROTECTION_BOUND",delta);continue;
            }
            const riskLots=min(tradeLoss,equity*fraction/SCALE)/prices.loss;
            const botRoom=floorZero(leg.budget/prices.gross-leg.position-leg.buy);
            candidates.push({target,request:delta,lots:min(delta,riskLots,botRoom)});
        }

        if (opposing && positions.confirmed===0n && positions.buy===0n && candidates.length)
            return all("deferred","INTENT_CONFLICT");
        if (prices && candidates.length) {
            const grants=allocateLots(candidates.map(c=>({botId:c.target.scope.botId,lots:c.lots})),[
                [grossRoom,prices.gross*SCALE],[sizeRoom,1n],[cash(ledger.cashUSD),prices.hold],[availableLoss!,prices.loss],
            ]);
            for (const [index,{target,request}] of candidates.entries()) {
                const grant=grants[index]!;
                const status=grant===0n?"denied":grant===request?"approved":"reduced";
                done.set(target.scope.botId,allocation(target,status,
                    status==="approved"?"ADMITTED":status==="reduced"?"CAPPED":"LIMIT_EXHAUSTED",
                    request,grant,grant*prices.hold,grant*prices.loss));
            }
        }
        const allocations=demands.map(d=>done.get(d.scope.botId)!);
        const successes=allocations.filter(row=>row.granted!=="0");
        const status:Status=successes.length===allocations.length&&allocations.every(row=>row.status==="approved")?
            "approved":successes.length?"reduced":allocations.some(row=>row.status==="deferred")?"deferred":"denied";
        const reason=allocations.length===1?allocations[0]!.reason:
            status==="approved"?"ADMITTED":status==="reduced"?"CAPPED":latch??(status==="deferred"?"BATCH_DEFERRED":"BATCH_DENIED");
        return {...core,status,reason,latch,allocations};
    } catch {
        return all("denied","INVALID_FACTS_OR_POLICY");
    }
}
