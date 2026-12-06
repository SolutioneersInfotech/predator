import {validateContract} from "../contracts/validation.js";
import type {AccountScope,RiskStore} from "../storage/operationalStore.js";
import {digest,evaluateRisk,ordered,sameScope} from "./guardian.js";
import type {Facts,Ledger,Policy,Result,Target} from "./types.js";

export type StoredRisk = Result & Readonly<{riskDecisionId:string}>;
export interface RiskTransaction {
    ledger():Promise<Ledger>;
    find(key:string,requestHash:string):Promise<StoredRisk|null>;
    record(key:string,requestHash:string,result:Result):Promise<StoredRisk>;
}

export function toRiskDecisionV1(row:StoredRisk) {
    if (!row.policyId || !row.policyRevision) return null;
    const wire={riskDecisionId:row.riskDecisionId,
        allowed:row.status==="approved"||row.status==="reduced",reason:row.reason,
        policyId:row.policyId,policyRevision:row.policyRevision,accountVersion:row.accountVersion,
        snapshotHash:row.snapshotHash,at:new Date(row.at).toISOString()};
    if (!validateContract("RiskDecision",wire)) throw Error("Invalid risk decision projection");
    return wire;
}

// Only the authorized internal composition root may supply facts and policy.
// A caller with stale account version must reacquire authenticated facts;
// the command never substitutes cached policy or replays an ambiguous COMMIT.
export function prepareRiskCommand(mode:RiskStore["mode"],principal:AccountScope,requestKey:string,
    facts:Facts,policy:Policy|null,targets:readonly Target[],now:number) {
    const scope={tenantId:principal.tenantId,accountId:principal.accountId,mode};
    if (!/^[a-zA-Z0-9_.-]{1,120}$/.test(requestKey) || !sameScope(scope,facts.scope) ||
        facts.authorized!==true || !targets.length || targets.length>100 ||
        targets.some(target=>!sameScope(scope,target.scope))) throw Error("Unscoped risk command");
    const memberId=principal.memberId;
    const snapshot=structuredClone({facts,policy,targets:ordered(targets),now});
    const hash=digest([scope,snapshot.targets]);
    return async (risk:RiskTransaction):Promise<StoredRisk>=>{
        const prior=await risk.find(requestKey,hash);
        if (prior) return prior;
        const ledger=await risk.ledger();
        if (ledger.version!==snapshot.facts.version) throw Error("Risk account version changed");
        const result=evaluateRisk(snapshot.facts,snapshot.policy,ledger,snapshot.targets,snapshot.now);
        // Only a single synthetic entry has a B08 submission profile. Pin the
        // exact evaluated decision and the earliest exclusive validity cut.
        const [target]=snapshot.targets;
        const outcome=target.kind==="strategy" ? target.decision.outcome : null;
        const {facts:f,policy:p}=snapshot;
        if (snapshot.targets.length===1 && target.kind==="strategy" && outcome?.kind==="TARGET" &&
            outcome.reason==="entry" && p && f.terms && f.valuation &&
            BigInt(result.allocations[0].granted)>0n) {
            const execution={profile:"b08.synthetic-buy.1",memberId,mode,runId:target.scope.runId,
                decision:target.decision,policy:p,specId:f.specId,specRevision:f.specRevision,
                entryCeiling:f.terms.entryCeiling,buyCostPerLot:f.terms.buyCostPerLot,
                until:Math.min(outcome.expiresAt,target.decision.closesAt+p.maxSignalAgeMs,
                    ...[p.stamp,f.position,f.quote,f.authorization,f.terms,f.valuation].map(s=>s.validUntil))};
            return risk.record(requestKey,hash,{...result,execution} as Result);
        }
        if (snapshot.targets.length===1 && target.kind==="protective" && p && f.terms &&
            BigInt(result.allocations[0].granted)<0n) {
            const execution={profile:"b08.synthetic-sell.1",memberId,mode,policy:p,specId:f.specId,specRevision:f.specRevision,
                until:Math.min(target.expiresAt,target.at+p.maxSignalAgeMs,...[p.stamp,f.position,f.quote,f.authorization,f.terms].map(s=>s.validUntil))};
            return risk.record(requestKey,hash,{...result,execution} as Result);
        }
        return risk.record(requestKey,hash,result);
    };
}

export async function stageRisk(db:RiskStore, principal:AccountScope, requestKey:string,
    facts:Facts,policy:Policy|null,targets:readonly Target[],now:number):Promise<StoredRisk> {
    const command=prepareRiskCommand(db.mode,principal,requestKey,facts,policy,targets,now);
    for (let attempt=0;;attempt++) {
        try {
            return await db.transaction({...principal},tx=>command(tx.risk));
        } catch (error) {
            // Retry only a known transaction abort. A newer version will
            // require new facts unless an identical command already won.
            const code=(error as {code?:string})?.code;
            if (attempt>=3 || (code!=="40001"&&code!=="40P01")) throw error;
        }
    }
}
