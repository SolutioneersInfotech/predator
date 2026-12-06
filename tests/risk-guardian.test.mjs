import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {evaluateRisk} from "../src/risk/guardian.ts";
import {toRiskDecisionV1} from "../src/risk/admission.ts";
import {facts,policy,target,protection,now,botA,botB,uuid,hash} from "./fixtures/risk-slice.mjs";

const {vectors}=JSON.parse(readFileSync(new URL("../docs/codex-evidence/03-design/D05-golden-vectors.json",import.meta.url)));
const golden=id=>vectors.find(item=>item.id==="risk-"+id);
const ledger=(overrides={})=>({version:"0",cashUSD:"100",entryLatched:false,staged:[],...overrides});
const evaluate=(targets,f=facts(),p=policy(),l=ledger())=>evaluateRisk(f,p,l,targets,now);
const grants=result=>Object.fromEntries(result.allocations.map(row=>[row.botId,Number(row.granted)]));

test("same-cut golden allocation and deterministic residuals",()=>{
    const {inputs,expected}=golden("same-cut-reservations");
    const demands=inputs.requests.map((x,index)=>target([botA,botB][index],String(x.lots),index));
    const result=evaluate(demands,facts(),policy(),ledger({cashUSD:inputs.freeUSD}));
    assert.deepEqual(grants(result),{[botA]:expected.grantedLots.A,[botB]:expected.grantedLots.B});
    assert.deepEqual(result,evaluate(demands.slice().reverse(),facts(),policy(),ledger({cashUSD:inputs.freeUSD})));
    const residual=evaluate(demands,facts(),policy(),ledger({cashUSD:"90"}));
    assert.deepEqual(grants(residual),{[botA]:5,[botB]:4});
    assert.equal(result.status,"reduced");
    const wire=toRiskDecisionV1({...result,riskDecisionId:uuid(99)});
    assert.equal(wire.allowed,true);
    assert.equal(wire.reason,"CAPPED");
});
test("distinct-cut retained holds and opposing flat targets match D05",()=>{
    const {expected}=golden("distinct-cuts-retain-holds");
    const first=evaluate([target()]);
    const second=evaluate([target(botB,"8",2)],facts(),policy(),ledger({cashUSD:"20",
        staged:[{botId:botA,increaseLots:"8",exitLots:"0",lossUSD:"8"}]}));
    assert.equal(grants(first)[botA],expected.grantedLots.A);
    assert.equal(grants(second)[botB],expected.grantedLots.B);
    const opposing=golden("opposing-netted-flat");
    const conflict=evaluate([target(botA,String(opposing.inputs.targetsAtCut.A)),
        target(botB,String(opposing.inputs.targetsAtCut.B),2)]);
    assert.equal(conflict.reason,opposing.expected.reason);
    assert.deepEqual(grants(conflict),{[botA]:0,[botB]:0});
});
test("trade loss bound, unit mismatch, and FX denial match applicable golden vectors",()=>{
    const {inputs,expected}=golden("trade-loss-size");
    const demand=target(botA,String(inputs.candidateLots));
    // Scale the unit-lot quote and its ATR to the .001 synthetic lot.
    demand.decision.outcome.protect.atr="10000";
    const base=facts();
    const f=facts({terms:{...base.terms,entryCeiling:"1000000",markCeiling:"1000000",stressExit:"980000",
        roundTripCostPerLot:inputs.entryAndExitCostsPerLotUSD,gapLossPerLot:inputs.gapBufferPerLotUSD},
        valuation:{...base.valuation,equity:inputs.equityUSD,sessionOpeningEquity:inputs.equityUSD,
            remainingLossBudget:inputs.availableRiskBudgetUSD},
        legs:[{botId:botA,lots:"0",grossBudget:"10000"}]});
    const result=evaluate([demand],f,policy({maxGross:"10000",maxTradeFraction:inputs.mandatoryRiskFraction}),
        ledger({cashUSD:"10000"}));
    assert.equal(grants(result)[botA],expected.approvedLots);
    assert.equal(result.allocations[0].lossUSD,expected.totalBoundUSD);
    assert.equal(evaluate([target()],facts({quantityUnit:"underlying-units"})).reason,golden("unit-mismatch").expected.decision);
    assert.equal(evaluate([target()],facts({currency:"INR"})).reason,golden("unavailable-fx").expected.reason);
});
test("daily loss, drawdown and missing evidence pause admission",()=>{
    const {inputs,expected}=golden("drawdown-flow-adjusted");
    const base=facts();
    base.valuation={...base.valuation,equity:inputs.closingEquity,sessionOpeningEquity:inputs.sessionOpeningEquity,
        sessionNetFlows:inputs.deposit,navUnits:expected.endingUnits,peakUnitNav:inputs.priorPeakUnitNav};
    const limits=policy({dailyLossLimit:inputs.dailyLossCeiling,drawdownLimit:inputs.drawdownCeiling});
    const result=evaluate([target()],base,limits);
    assert.equal(result.latch,expected.reason);
    assert.equal(result.status,"denied");
    assert.equal(evaluate([target()],base,{...limits,dailyLossLimit:"13",drawdownLimit:"0.08"}).reason,"DRAWDOWN_LIMIT");
    assert.equal(evaluate([target()],facts(),null).reason,"POLICY_UNDEFINED");
    assert.equal(evaluate([target()],facts({quote:{availableAt:1,validUntil:now}})).reason,"STALE_FACTS");
    assert.equal(evaluate([target()],facts({entryPaused:true})).reason,"ENTRY_PAUSED");
    assert.equal(evaluate([target()],facts(),policy(),ledger({entryLatched:true})).reason,"ENTRY_PAUSED");
});
test("reachable exposure includes pending buys and never credits pending sales or unknowns",()=>{
    const working=[{id:hash(1),botId:botA,signedLots:"-3",state:"open"},{id:hash(2),botId:botB,signedLots:"2",state:"open"}];
    const base=facts({confirmedLots:"4",legs:[{botId:botA,lots:"4",grossBudget:"1000"},{botId:botB,lots:"0",grossBudget:"1000"}],working});
    assert.equal(grants(evaluate([target(botB,"5")],base,policy({maxGross:"80"})))[botB],2);
    const unknown={...base,working:[{...working[0],state:"unknown"},working[1]]};
    assert.equal(evaluate([target(botB,"5")],unknown).reason,"RECONCILIATION_REQUIRED");
    assert.equal(evaluate([target()],facts({confirmedLots:"3"})).reason,"RECONCILIATION_REQUIRED");
    const ambiguous=ledger({staged:[{botId:botA,increaseLots:"8",exitLots:"0",lossUSD:"8"}]});
    assert.equal(evaluate([target(botA,"4")],facts(),policy(),ambiguous).reason,"REDUCTION_UNVERIFIED");
});
test("protective reductions use free attribution through entry pause, without sale proceeds",()=>{
    const base=facts({confirmedLots:"7",entryPaused:true,valuation:null,
        legs:[{botId:botA,lots:"7",grossBudget:"1000"},{botId:botB,lots:"0",grossBudget:"1000"}]});
    const l=ledger({cashUSD:"0",staged:[{botId:botA,increaseLots:"0",exitLots:"3",lossUSD:"0"}]});
    const result=evaluate([protection(botA,"9"),target(botB,"8",2)],base,policy(),l);
    assert.deepEqual(grants(result),{[botA]:-4,[botB]:0});
    assert.ok(result.allocations.every(a=>a.cashUSD==="0"));
    assert.equal(evaluate([protection()],{...base,reduceBounded:false}).reason,"REDUCTION_UNVERIFIED");
    const stale=target();
    stale.decision.outcome.expiresAt=now;
    assert.equal(evaluate([stale]).reason,"TARGET_STALE");
    const other=target();
    other.scope.accountId=uuid(555);
    assert.equal(evaluate([other]).reason,"UNAUTHORIZED_SCOPE");
});
test("cent ceiling reserves each nonzero lot independently",()=>{
    const f=facts();
    f.terms={...f.terms,entryCeiling:"4",markCeiling:"4",stressExit:"2"};
    const a=target(botA,"1"),b=target(botB,"1",2);
    a.decision.outcome.protect.atr=b.decision.outcome.protect.atr="1";
    const result=evaluate([a,b],f,policy(),ledger({cashUSD:"0.01"}));
    assert.deepEqual(grants(result),{[botA]:1,[botB]:0});
    assert.equal(result.allocations[0].cashUSD,"0.01");
});

test("exact resource ratios determine fractional priorities and decision ids bind to their source run",()=>{
    const result=evaluate([target(botA,"1"),target(botB,"3",2)],facts(),policy(),ledger({cashUSD:"25"}));
    assert.deepEqual(grants(result),{[botA]:0,[botB]:2});
    const transplanted=target();
    transplanted.scope.botId=botB;
    assert.equal(evaluate([transplanted]).reason,"INVALID_TARGET");
});

test("concentration retains sub-quantum products and missing hold attribution fences new risk",()=>{
    const f=facts();
    f.valuation={...f.valuation,equity:"100.000000000000000001",sessionOpeningEquity:"100",navUnits:"100"};
    const result=evaluate([target(botA,"1"),target(botB,"3",2)],f,policy({concentration:"0.2"}));
    assert.deepEqual(grants(result),{[botA]:0,[botB]:2});
    const orphan=ledger({staged:[{botId:uuid(100),increaseLots:"0",exitLots:"1",lossUSD:"0"}]});
    assert.equal(evaluate([target()],facts(),policy(),orphan).reason,"RECONCILIATION_REQUIRED");
});
