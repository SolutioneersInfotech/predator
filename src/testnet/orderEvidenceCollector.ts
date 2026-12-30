// Read-only internal Stage B collector. Not exposed to API, worker admission,
// release gates, or commands. No provider request or credential access.
import {verifiedResumeSnapshot} from "./resume.js";
import {provenLocalAbort} from "./dailyLoss.js";
import {canonical} from "../backtest/manifest.js";
import {classifyOrderEvidence,type CandidateIdentity,type OrderEvidence,type OrderCandidate,type OrderScope} from "./orderEvidence.js";
import {recoverOpenOrders,recoverReconciliation,sameOrderScope} from "./orderEvidenceCapture.js";
import type {AuthorizeScopeFn,TestnetScope,TestnetBrokerStatus} from "./service.js";
import type {TestnetStore} from "./store.js";

const blocked=(reason:"scope"|"incomplete"|"stale"|"mismatch"|"unowned"):OrderEvidence=>({kind:"unverified",reason});
const projection=(s:TestnetBrokerStatus)=>({positions:s.positions,orders:s.orders,fills:s.fills});
export async function collectScopedOrderEvidence(store:TestnetStore,scope:TestnetScope,authorize:AuthorizeScopeFn,clock=Date.now):Promise<OrderEvidence>{
    try{
        if(!await authorize(scope))return blocked("scope");
        const initial=await store.orderEvidenceAccount(scope);
        if(!initial?.venueUserId)return blocked("scope");
        return await store.withLock(scope,"order-evidence",async()=>{
            if(!await authorize(scope))return blocked("scope");
            const watermark=await store.watermark(scope);
            const account=await store.orderEvidenceAccount(scope);
            if(!account||!account.venueUserId||account.tenantId!==scope.tenantId||account.memberId!==scope.memberId||
                account.generation!==initial.generation||account.venueUserId!==initial.venueUserId)return blocked("scope");
            const identity:OrderScope={...scope,venueUserId:account.venueUserId,generation:account.generation};
            const snapshot=account.snapshot;
            if(account.state!=="connected"||account.lastError||!snapshot||snapshot.state!=="connected"||snapshot.lastError||
                snapshot.provider!=="delta-india"||snapshot.environment!=="india-testnet"||snapshot.mode!=="TESTNET"||
                snapshot.sync?.riskVenueUserId!==identity.venueUserId||!verifiedResumeSnapshot(snapshot,identity.venueUserId)||!account.lastVerifiedAt||account.lastVerifiedAt!==snapshot.lastVerifiedAt)
                return blocked("incomplete");
            const now=clock(),since=now-15000;
            const open=recoverOpenOrders(snapshot.sync?.orderEvidence,identity,account.lastVerifiedAt,projection(snapshot),now);
            if(!open)return blocked("incomplete");
            const index=await store.orderEvidenceIndex(scope,since);
            const candidates:OrderCandidate[]=[],expectedCandidates:CandidateIdentity[]=[];
            const journals=new Map<string,Awaited<ReturnType<TestnetStore["dailyLossJournal"]>>>();
            let totalFills=0,totalHistory=0;
            for(const item of index){
                if(item.tenantId!==scope.tenantId||item.memberId!==scope.memberId)return blocked("scope");
                const bot=await store.getBot(scope,item.botId);
                if(!bot||bot.tenantId!==scope.tenantId||bot.memberId!==scope.memberId||bot.instrumentId!==item.product||
                    bot.stopPending||await store.hasDisposition(bot.id)||await store.isQuarantined(bot.id))return blocked("incomplete");
                const candidate={...identity,botId:item.botId,product:item.product,clientId:item.clientId};
                let journal=journals.get(bot.id);
                if(!journal){
                    journal=await store.dailyLossJournal(bot);
                    totalHistory+=journal.intents.length+journal.fills.length;
                    if(journal.intents.length>10000||journal.fills.length>10000||totalHistory>10000)return blocked("incomplete");
                    journals.set(bot.id,journal);
                }
                const matched=journal.intents.filter(i=>i.clientId===item.clientId);
                if(matched.length!==1||matched[0]!.state!==item.state)return blocked("mismatch");
                const intent=matched[0]!,journalFills=journal.fills.filter(f=>f.clientId===item.clientId);
                if(intent.state==="not_dispatched"){
                    if(!provenLocalAbort(intent,journalFills)||canonical(intent.terms)!==canonical(intent.submitting))return blocked("incomplete");
                    continue;
                }
                if(intent.state==="observed_rejected"){
                    if(intent.venueOrderId||journalFills.length||canonical(intent.terms)!==canonical(intent.submitting)||
                        canonical(intent.observed)!==canonical({rawState:"rejected",status:400,code:"insufficient_margin"}))return blocked("incomplete");
                    continue;
                }
                totalFills+=journalFills.length;
                if(totalFills>10000)return blocked("incomplete");
                const observed=intent.observed as {orderEvidence?:unknown}|null;
                const proof= recoverReconciliation(observed?.orderEvidence,candidate,journalFills.map(f=>f.facts),open,clock());
                if(!proof)return blocked("incomplete");
                expectedCandidates.push(candidate);candidates.push({scope:identity,botId:bot.id,product:bot.instrumentId,intent,journalFills,...proof});
            }
            // Recent local no-venue terminal transitions were separately checked,
            // not silently omitted or treated as flatness proof.
            const latest=await store.orderEvidenceAccount(scope);
            if(!latest?.venueUserId||latest.tenantId!==scope.tenantId||latest.memberId!==scope.memberId||!sameOrderScope(identity,{...scope,venueUserId:latest.venueUserId,generation:latest.generation})||
                !latest.snapshot||latest.state!=="connected"||latest.lastError||latest.lastVerifiedAt!==account.lastVerifiedAt||
                canonical(latest.snapshot)!==canonical(snapshot)||canonical(await store.orderEvidenceIndex(scope,since))!==canonical(index)||
                !await authorize(scope)||await store.watermark(scope)!==watermark)return blocked("mismatch");
            const finalNow=clock();
            if(finalNow<now||!recoverOpenOrders(open,identity,account.lastVerifiedAt,projection(snapshot),finalNow)||
                candidates.some(c=>!recoverReconciliation((c.intent.observed as {orderEvidence?:unknown}|null)?.orderEvidence,
                    {...identity,botId:c.botId,product:c.product,clientId:c.intent.clientId},c.journalFills.map(f=>f.facts),open,finalNow)))return blocked("stale");
            return classifyOrderEvidence({scope:identity,authenticatedScope:identity,asOf:open.interval.ended,now:finalNow,
                completeOpenOrders:true,completeCandidates:true,completeFills:true,openOrders:open.orders,expectedCandidates,candidates});
        },initial.venueUserId);
    }catch{return blocked("incomplete");}
}
