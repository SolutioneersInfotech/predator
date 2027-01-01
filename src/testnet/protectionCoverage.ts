// Staged diagnostic only: no runtime caller, provider transport, credential
// access, submission/cancel, or admission capability. A threshold observation
// is NOT proof of an executed close or of future protection continuity.
import {canonical} from "../backtest/manifest.js";
import {decimal} from "../quantitative/decimal.js";
import {verifiedResumeSnapshot} from "./resume.js";
import {collectScopedOrderEvidence} from "./orderEvidenceCollector.js";
import {verifyBotHistory} from "./performance.js";
import {recoverOpenOrders,recoverReconciliation} from "./orderEvidenceCapture.js";
import {evaluateDailyLoss} from "./dailyLoss.js";
import {fillMicros,protectionMove,type AuthorizeScopeFn,type TestnetScope} from "./service.js";
import type {TestnetStore} from "./store.js";

type Reason="scope"|"stale"|"incomplete"|"changed"|"ambiguous";
type Threshold="flat"|"inside"|"stop_loss"|"take_profit";
export type ProtectionCoverage=
  | {kind:"unverified";reason:Reason}
  | {kind:"observed";observedAt:string;threshold:Threshold;confirmedLots:string;
      unresolved:number;workingEntryRemaining:string;workingCloseRemaining:string;
      path:"reconciliation_blocks_mark_path"|"not_running"|"pending_stop"|"mark_path_candidate";
      coverage:"not_proven"};
const unavailable=(reason:Reason):ProtectionCoverage=>({kind:"unverified",reason});
const terminal=new Set(["observed_filled","observed_canceled","observed_rejected","not_dispatched"]);
const integer=/^-?(0|[1-9]\d{0,14})$/;
const price=/^(0|[1-9]\d{0,19})(\.\d{1,18})?$/;
const positive=(s:unknown):s is string=>typeof s==="string"&&price.test(s)&&Number(s)>0&&Number.isFinite(Number(s));
const fillKey=(s:string)=>s.replaceAll("-","").toLowerCase();
const validFill=(s:string)=>/^(?:[a-f0-9]{32}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/.test(s);

// Reuses independent scoped GET receipt proof; a second lock checks the
// exact durable cut and watermark. The original collector deliberately
// acquires its own canonical venue lock. Never nest the two locks.
export async function collectProtectionCoverage(store:TestnetStore,scope:TestnetScope,botId:string,
  authorize:AuthorizeScopeFn,clock=Date.now):Promise<ProtectionCoverage>{
  try{
    if(!await authorize(scope))return unavailable("scope");
    const initial=await store.orderEvidenceAccount(scope),watermark=await store.watermark(scope);
    if(!initial?.venueUserId)return unavailable("scope");
    const proof=await collectScopedOrderEvidence(store,scope,authorize,clock);
    return await store.withLock(scope,"protection-coverage",async()=>{
      if(!await authorize(scope))return unavailable("scope");
      const account=await store.orderEvidenceAccount(scope),bot=await store.getBot(scope,botId);
      if(!account||account.tenantId!==scope.tenantId||account.memberId!==scope.memberId||
         !bot||bot.tenantId!==scope.tenantId||bot.memberId!==scope.memberId)return unavailable("scope");
      if(canonical(initial)!==canonical(account)||await store.watermark(scope)!==watermark)return unavailable("changed");
      const snapshot=account.snapshot,now=clock(),asOf=Date.parse(account.lastVerifiedAt??"");
      if(!Number.isSafeInteger(now)||!Number.isSafeInteger(asOf)||now<asOf||now-asOf>=15000)return unavailable("stale");
      if(account.state!=="connected"||account.lastError||!snapshot||snapshot.state!=="connected"||
        snapshot.lastError||snapshot.lastVerifiedAt!==account.lastVerifiedAt||snapshot.mode!=="TESTNET"||
        snapshot.provider!=="delta-india"||snapshot.environment!=="india-testnet"||
        snapshot.sync?.riskVenueUserId!==account.venueUserId||
        !verifiedResumeSnapshot(snapshot,account.venueUserId)?.fillHistoryComplete||
        !snapshot.sync?.riskProducts?.[bot.instrumentId]||
        snapshot.instruments.filter(i=>i.id===bot.instrumentId&&i.symbol===bot.symbol).length!==1||
        await store.hasDisposition(bot.id)||await store.isQuarantined(bot.id))return unavailable("incomplete");
      if(proof.kind!=="classified")return unavailable(proof.reason==="stale"?"stale":proof.reason==="scope"?"scope":proof.reason==="incomplete"?"incomplete":"ambiguous");
      // Include every historical intent (incl disposed/deleted bots), with
      // existing bound of 100. Refuse any same-product peer history rather
      // than guessing exclusive ownership from equal net lots. A visible
      // peer even with no history also precludes this diagnostic.
      const index=await store.orderEvidenceIndex(scope,0);
      if(index.some(i=>i.product===bot.instrumentId&&i.botId!==bot.id)||
        await store.protectionCoveragePeerExists(scope,bot.instrumentId,bot.id))return unavailable("ambiguous");
      const journal=await store.dailyLossJournal(bot),unresolved=journal.intents.filter(i=>!terminal.has(i.state));
      if(journal.intents.length>100||journal.fills.length>=1000||
        index.filter(i=>i.botId===bot.id).length!==journal.intents.length||
        journal.intents.some(i=>!index.some(r=>r.clientId===i.clientId&&r.botId===bot.id&&r.product===bot.instrumentId&&r.state===i.state))||
        journal.fills.some(f=>!validFill(f.venueId))||
        new Set(journal.fills.map(f=>fillKey(f.venueId))).size!==journal.fills.length||
        journal.intents.some(i=>{
          const basis=(i.submitting as {riskBasis?:{generation?:string;venueUserId?:string}}|null)?.riskBasis;
          return i.venueOrderId&&(basis?.generation!==account.generation||basis?.venueUserId!==account.venueUserId||
            canonical(i.submitting)!==canonical(i.terms));
        })||journal.fills.some(f=>{
          const raw=f.facts as {user_id?:unknown;product_id?:unknown;product_symbol?:unknown}|null;
          return !raw||raw.product_id!==bot.instrumentId||
            (Object.hasOwn(raw,"user_id")&&raw.user_id!==account.venueUserId)||
            (Object.hasOwn(raw,"product_symbol")&&raw.product_symbol!==bot.symbol);
        }))return unavailable("incomplete");
      const positions=snapshot.positions.filter(p=>p.productId===bot.instrumentId),pos=positions[0];
      if(positions.length>1||pos&&(pos.symbol!==bot.symbol||!integer.test(pos.size)))return unavailable("ambiguous");
      const lots=await store.netConfirmedLots(bot.id),size=Number(pos?.size??"0");
      if(!Number.isSafeInteger(lots)||size!==lots)return unavailable("ambiguous");
      // The scope's complete committed fill cut must corroborate the bot's
      // entire history from its admitted flat genesis, or pristine flatness.
      if(journal.intents.length||journal.fills.length||size!==0){
        if(!verifyBotHistory(journal,bot.instrumentId,snapshot.fills,fillMicros,asOf))return unavailable("ambiguous");
      }else if(snapshot.fills.some(f=>f.productId===bot.instrumentId))return unavailable("ambiguous");
      const working=proof.orders.filter(o=>o.product===bot.instrumentId&&o.kind==="attributed_working");
      if(working.some(o=>o.botId!==bot.id)||working.length!==unresolved.length||
         unresolved.some(i=>!working.some(o=>o.clientId===i.clientId&&o.venueOrderId===i.venueOrderId)))return unavailable("ambiguous");
      // A partial-order receipt can prove its own filled quantity, not a
      // mixed historical inventory. Until a separate complete nonterminal
      // replay is proved, support only a single flat-genesis working intent.
      if(unresolved.length){
        if(unresolved.length!==1||journal.intents.length!==1||working[0]?.reduceOnly||
          (unresolved[0]!.submitting as {riskBasis?:{flatGenesis?:boolean}}|null)?.riskBasis?.flatGenesis!==true)
          return unavailable("incomplete");
        const w=working[0]!,filled=BigInt(w.size)-BigInt(w.remaining);
        if(BigInt(lots)!==(w.side==="buy"?filled:-filled))return unavailable("ambiguous");
        // Match the current observed basis to the exact weighted fill basis
        // without using a floating tolerance or inventing a missing price.
        if(filled>0n){
          if(!positive(pos?.entryPrice))return unavailable("incomplete");
          const weighted=journal.fills.reduce((sum,f)=>{
            const fact=f.facts as {size:string;price:string};
            return sum+BigInt(fact.size)*decimal(fact.price);
          },0n);
          if(weighted!==filled*decimal(pos.entryPrice))return unavailable("ambiguous");
        }
      }else if(journal.intents.length){
        evaluateDailyLoss({journal,product:bot.instrumentId,venueUserId:account.venueUserId!,
          terms:snapshot.sync.riskProducts[bot.instrumentId]!,currentSize:lots,
          mark:pos?.markPrice??null,entryPrice:pos?.entryPrice??null,maxLoss:bot.maxDailyLoss,now:asOf,micros:fillMicros});
      }
      const sumRemaining=(reduceOnly:boolean)=>working.filter(o=>o.reduceOnly===reduceOnly)
        .reduce((n,o)=>n+BigInt(o.remaining),0n).toString();
      let threshold:Threshold="flat";
      if(size!==0){
        if(!pos||!positive(pos.entryPrice)||!positive(pos.markPrice)||!positive(bot.stopLossPct)||!positive(bot.takeProfitPct))
          return unavailable("incomplete");
        const move=protectionMove(Number(pos.entryPrice),Number(pos.markPrice),size);
        if(!Number.isFinite(move))return unavailable("incomplete");
        threshold=move<=-Number(bot.stopLossPct)?"stop_loss":move>=Number(bot.takeProfitPct)?"take_profit":"inside";
      }
      const latest=await store.orderEvidenceAccount(scope);
      if(canonical(account)!==canonical(latest)||
        canonical(bot)!==canonical(await store.getBot(scope,botId))||
        canonical(index)!==canonical(await store.orderEvidenceIndex(scope,0))||
        await store.protectionCoveragePeerExists(scope,bot.instrumentId,bot.id)||
        canonical(journal)!==canonical(await store.dailyLossJournal(bot))||
        !await authorize(scope)||await store.watermark(scope)!==watermark)return unavailable("changed");
      const finalNow=clock();
      if(finalNow<now||finalNow-asOf>=15000)return unavailable("stale");
      const identity={...scope,venueUserId:account.venueUserId!,generation:account.generation};
      const open=recoverOpenOrders(snapshot.sync.orderEvidence,identity,account.lastVerifiedAt!,
        {positions:snapshot.positions,orders:snapshot.orders,fills:snapshot.fills},finalNow);
      if(!open||proof.orders.some(o=>{
        if(o.botId!==bot.id)return false;
        const i=journal.intents.find(i=>i.clientId===o.clientId);
        return !i||!recoverReconciliation((i.observed as {orderEvidence?:unknown}|null)?.orderEvidence,
          {...identity,botId:bot.id,product:bot.instrumentId,clientId:i.clientId},
          journal.fills.filter(f=>f.clientId===i.clientId).map(f=>f.facts),open,finalNow);
      }))return unavailable("stale");
      return {kind:"observed",observedAt:account.lastVerifiedAt!,threshold,confirmedLots:String(lots),
        unresolved:unresolved.length,workingEntryRemaining:sumRemaining(false),workingCloseRemaining:sumRemaining(true),
        path:bot.stopPending?"pending_stop":unresolved.length?"reconciliation_blocks_mark_path":bot.state!=="running"?"not_running":"mark_path_candidate",coverage:"not_proven"};
    },initial.venueUserId);
  }catch{return unavailable("incomplete");}
}
