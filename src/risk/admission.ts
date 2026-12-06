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
export async function stageRisk(db:RiskStore, principal:AccountScope, requestKey:string,
    facts:Facts,policy:Policy|null,targets:readonly Target[],now:number):Promise<StoredRisk> {
    const scope={tenantId:principal.tenantId,accountId:principal.accountId,mode:db.mode};
    if (!/^[a-zA-Z0-9_.-]{1,120}$/.test(requestKey) || !sameScope(scope,facts.scope) ||
        facts.authorized!==true || !targets.length || targets.length>100 ||
        targets.some(target=>!sameScope(scope,target.scope))) throw Error("Unscoped risk command");
    const snapshot=structuredClone({facts,policy,targets:ordered(targets),now});
    const hash=digest([scope,snapshot.targets]);
    for (let attempt=0;;attempt++) {
        try {
            return await db.transaction({...principal},async tx=>{
                const prior=await tx.risk.find(requestKey,hash);
                if (prior) return prior;
                const ledger=await tx.risk.ledger();
                if (ledger.version!==snapshot.facts.version) throw Error("Risk account version changed");
                const result=evaluateRisk(snapshot.facts,snapshot.policy,ledger,snapshot.targets,snapshot.now);
                return tx.risk.record(requestKey,hash,result);
            });
        } catch (error) {
            // Retry only a known transaction abort. A newer version will
            // require new facts unless an identical command already won.
            const code=(error as {code?:string})?.code;
            if (attempt>=3 || (code!=="40001"&&code!=="40P01")) throw error;
        }
    }
}
