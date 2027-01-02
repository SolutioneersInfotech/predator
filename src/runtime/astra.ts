import {technicalAnswer,type Research} from "./astra-research.js";
import {Router} from "express";
import {paperSelection} from "../brokers/paper.js";
import {btc} from "../derivatives/marketPaper/fixture.js";
import {catalogue} from "../derivatives/futuresProfiles.js";
import {anchor} from "../demo/profile.js";
import type {botRouter} from "../derivatives/api/bots.js";
import {futuresValid} from "../derivatives/api/validation.js";
import {scopedCache} from "../infrastructure/scopedCache.js";
import type {Session,createSessionAuthority} from "../session/authority.js";
import type {createTestnetService,TestnetScope,TestnetBotReport} from "../testnet/service.js";
import type {TestnetStore} from "../testnet/store.js";
import {gemini,routeQuestion,type Question,type Topic} from "./astra-intent.js";
import type {createStagedAstraTestnetPort} from "./astraTestnetPort.js";
import {readMaxAge} from "./testnetControlReadV2.js";

type Row={label:string;value:string};
type Destination="automation"|"integrations"|"risk"|"portfolio"|"none";
type Paper=ReturnType<typeof botRouter>["committed"];
type Service=ReturnType<typeof createTestnetService>;
type TestnetReads={
    service:Pick<Service,"board"|"performance"|"getStatus">&{retirement:Pick<Service["retirement"],"list">};
    store:Pick<TestnetStore,"watermark">&{
        proof:(scope:TestnetScope)=>Promise<{generation:string;stamp:string}|null>;
        botCount:(scope:TestnetScope)=>Promise<number>;
    };
};
function answer(summary:string,destination:Destination="none",rows:Row[]=[],observedAt:string|null=null){
    return {summary:summary+(rows.length>12?" Showing 12 of "+rows.length+".":""),destination,rows:rows.slice(0,12),observedAt};
}
const help=()=>answer("I can explain your workspace, balances, open positions, P&L, bot activity and archive restrictions. Try “Which bots need attention?”");
const unavailable=()=>answer("I can't verify a current broker snapshot. Check the connection in Integrations and ask again after verification.","integrations");
const blockers:Record<string,string>={
    not_stopped:"The bot must be stopped first. Stopping does not flatten exposure.",
    emergency_pending:"Emergency reconciliation is still pending. Review outstanding obligations.",
    account_busy:"Another bot or stop is active on this account.",
    refresh_required:"Fresh broker verification is required.",
    outstanding_orders:"There are outstanding account orders.",
    account_not_flat:"The account still has open exposure.",
    invalid_disposition:"Historical evidence needs administrator review.",
    pending_execution:"An execution obligation remains unresolved.",
    incomplete_inventory:"Confirmed inventory is incomplete. Review the journal.",
    inventory_mismatch:"Inventory differs from the broker. Review closure evidence.",
    quarantined:"Archiving preserves the permanent quarantine.",
    manual_close:"Manual closure was verified.",
    flat:"The account is verified flat."
};
function incident(bot:TestnetBotReport){
    if(bot.lastError?.includes("insufficient_margin")&&bot.lastError.includes("uncertain"))return "Insufficient margin was reported. Submission remains uncertain. Review reconciliation before retrying.";
    if(bot.lastError?.startsWith("Entry rejected by Delta TESTNET (insufficient_margin)"))return "Entry rejected for insufficient margin. Review available margin and position size.";
    if(bot.lastError)return "A bot warning is recorded. Check the latest activity before retrying.";
    return "";
}
const events:Record<string,string>={created:"Bot created",start:"Started",stop:"Stopped",pause:"Paused",resume:"Resumed",
    entry_rejected:"Entry rejected for insufficient margin",margin_rejection_verified:"Margin rejection verified",
    order_submitted:"Order submitted",order_uncertain:"Order submission uncertain",risk_close_order:"Risk close submitted",
    emergency_stop:"Emergency stop requested",authorization_revoked:"Authorization revoked"};
function latest(bot:TestnetBotReport,orders:boolean){
    const event=bot.activity.findLast(a=>Object.hasOwn(events,a.event)&&(!orders||/order|rejected|rejection/.test(a.event)));
    return event?events[event.event]+" · "+event.at:"No matching event in recent activity";
}
function symbols(q:Question){
    const tokens=q.question.toUpperCase().match(/\b[A-Z0-9]{2,26}(?:USDT|USD|INR)\b/g);
    return [...new Set(tokens??(q.symbol?[q.symbol.toUpperCase()]:[]))];
}
const product=(instrument:string)=>[btc,...catalogue].find(p=>p.revision===instrument)?.product??instrument;
const matches=(instrument:string,selected?:string)=>!selected||instrument.toUpperCase()===selected||product(instrument).toUpperCase()===selected;
const decimal=(value:unknown)=>typeof value==="string"&&/^-?\d{1,40}(?:\.\d{1,36})?$/.test(value)?value:"unavailable";
// Legacy wallet projections use zero as the sentinel for omitted fields.
const wallet=(v:string)=>/^-?0+(\.0+)?$/.test(v)?"zero or unreported":decimal(v);

async function paperAnswer(read:Paper,session:Session,q:Question,topic:Topic,accountId:string){
    if(topic==="portfolio"&&/\b(yesterday|today|daily|weekly|month|since|overnight)\b/i.test(q.question))
        return answer("Only committed simulation totals are available here. I cannot establish a period return.","automation");
    const actor={mode:"PAPER" as const,accountId,tenantId:session.tenantId,memberId:session.userId};
    if(topic==="portfolio"&&/\b(fees?|commissions?)\b/i.test(q.question))
        return answer("Review the simulated fill fees in Automation Studio. Broker fees cannot be inferred from PAPER.","automation");
    if(["archive","reconcile","margin"].includes(topic))return answer("Synthetic PAPER has no TESTNET retirement, exchange reconciliation or broker wallet. Review simulated bot positions in Automation Studio.","automation");
    const items=(await read(actor)).filter(b=>b.brokerSelection?.accountId===accountId&&b.brokerSelection.provider===q.provider&&
        b.brokerSelection.environment==="PAPER"&&matches(b.instrument,symbols(q)[0]));
    const filtered=items.filter(b=>topic==="running"?b.state==="running":topic==="attention"?b.valuation!=="fresh"||b.state==="paused"||b.contract?.expiryState==="reconciliation_required"||!!b.stop:
        topic==="exposure"?b.lots!==0:true);
    const rows=filtered.map(b=>({label:product(b.instrument)+" · "+b.state,value:topic==="portfolio"?
        "Realized "+decimal(b.realized)+" USD · Unrealized "+(b.valuation==="fresh"?decimal(b.unrealized)+" USD":"unavailable ("+b.valuation+" valuation)"):
        topic==="orders"?b.fillCount+" simulated fills · "+b.orders.length+" orders in report":
        b.lots+" signed lots · "+b.fillCount+" simulated fills"+(b.valuation==="fresh"?"":" · "+b.valuation+" valuation")+(b.stop?" · Review stop details":"")}));
    return answer((topic==="activity"?"No prior login baseline. ":"")+"Synthetic PAPER · "+rows.length+" matching bots in this virtual account. Values are from committed simulations.","automation",rows);
}

export async function testnetAnswer(reads:TestnetReads,scope:TestnetScope,q:Question,topic:Topic,now:()=>number){
    const {store,service}=reads;
    const before=await store.watermark(scope);
    const account=await store.proof(scope);
    const stamp=account?.stamp;
    const fresh=()=>!!stamp&&now()>=Date.parse(stamp)&&now()-Date.parse(stamp)<15000;
    if(!account||!fresh())return unavailable();
    const status=await service.getStatus(scope);
    if(status.lastVerifiedAt!==stamp||status.state!=="connected"||status.lastError||!status.instruments.length||
        status.provider!=="delta-india"||status.environment!=="india-testnet"||status.mode!=="TESTNET")return unavailable();
    async function project(){
        if(topic==="margin")return answer("Account wallet balances, available funds and blocked margin by asset. No currency conversion.","risk",
            status.balances.map(b=>({label:b.asset,value:"Balance "+wallet(b.balance)+" · Available "+wallet(b.available)+" · Blocked "+wallet(b.blockedMargin)})),stamp);
        if(topic==="exposure"){
            const positions=status.positions.filter(p=>matches(p.symbol,symbols(q)[0])&&!/^-?0+(\.0+)?$/.test(p.size));
            return answer(positions.length?"Signed contracts by instrument. Negative quantities indicate short exposure.":
                "No matching open positions in this snapshot.","risk",positions.map(p=>({label:p.symbol,value:decimal(p.size)+" contracts · Mark "+decimal(p.markPrice)})),stamp);
        }
        if(await store.botCount(scope)>32)return answer("This workspace exceeds the assistant's 32-bot review limit. Use Automation Studio for the full list.","automation");
        if(topic==="portfolio"){
            const pnl=await service.performance(scope);
            if(pnl.observedAt!==stamp)return unavailable();
            if(/\b(yesterday|today|daily|weekly|month|since|overnight)\b/i.test(q.question))
                return answer("I can verify the current snapshot only. Period returns need a historical account baseline.","portfolio");
            const symbol=symbols(q)[0];
            if(symbol||/\b(bots?|compare|strategies|fees?|commissions?)\b/i.test(q.question)){
                const board=await service.board(scope);
                const rows=[];
                for(const bot of board.items){
                    if(!matches(bot.symbol,symbol))continue;
                    const evidence=pnl.bots.find(b=>b.id===bot.id&&b.revision===bot.revision);
                    if(!evidence)return unavailable();
                    const metric=(m:typeof evidence.realized)=>m.reason==="available"&&evidence.currency?
                        decimal(m.value)+" "+evidence.currency:"unavailable ("+m.reason.replaceAll("_"," ")+")";
                    const negative=(m:typeof evidence.realized)=>m.reason==="available"&&m.value?.startsWith("-")&&/[1-9]/.test(m.value);
                    const drivers=negative(evidence.unrealized)?"The open position has a mark loss. ":
                        negative(evidence.realized)?"Realized P&L after fees is negative. ":"";
                    rows.push({label:bot.symbol+" · "+bot.strategyId+" · "+bot.frame,value:drivers+"Realized "+metric(evidence.realized)+
                        " · Unrealized "+metric(evidence.unrealized)+" · Fees "+metric(evidence.fees)});
                }
                return answer(rows.length?"Bot P&L from the execution journal. Realized figures already include fees. Open exposure changes with the mark.":
                    "No matching active bot. An account position alone cannot establish bot P&L.","portfolio",rows,stamp);
            }
            if(pnl.account.state==="unavailable"||pnl.account.state==="unverified_currency")return answer("P&L evidence or settlement currency is unavailable. Review Portfolio Intelligence.","portfolio");
            if(pnl.account.state==="flat")return answer("No open positions in this account. Lifetime and daily returns are unavailable.","portfolio",[],stamp);
            return answer("Account P&L for open positions only, grouped by currency. Lifetime and daily returns are unavailable.","portfolio",
                pnl.account.byCurrency.map(p=>({label:p.currency,value:"Realized on open positions "+decimal(p.realizedOpen.value)+" · Unrealized "+decimal(p.unrealized.value)})),stamp);
        }
        const board=await service.board(scope);
        const life=await service.retirement.list(scope,"active");
        const rows:Row[]=[];
        for(const bot of board.items){
            if(!matches(bot.symbol,symbols(q)[0]))continue;
            const item=life.items.find(l=>l.id===bot.id&&l.revision===bot.revision&&l.generation===account!.generation);
            if(!item||!item.snapshotFresh||item.verifiedAt!==stamp)return unavailable();
            if(topic==="running"&&item.lifecycle!=="running")continue;
            const warning=incident(bot);
            if(topic==="attention"&&!warning&&!item.quarantined&&!["paused","emergency_stopped"].includes(item.lifecycle)&&
                !["invalid_disposition","pending_execution","incomplete_inventory","inventory_mismatch"].includes(item.reason))continue;
            const reason=blockers[item.reason]??"Review retirement eligibility.";
            const value=topic==="archive"?(item.actions.includes("archive")?"Archive available for review. ":"Archive blocked. ")+reason:
                topic==="orders"||topic==="activity"?latest(bot,topic==="orders")+(warning?" · "+warning:""):
                topic==="reconcile"||topic==="attention"?[warning,item.quarantined?"Permanent quarantine. Restart prohibited.":"",reason].filter(Boolean).join(" "):
                [warning,"Confirmed lots "+(item.confirmedLots??"unavailable"),bot.fills.length+" reported fills"].filter(Boolean).join(" · ");
            rows.push({label:bot.symbol+" · "+item.lifecycle.replaceAll("_"," "),value});
        }
        return answer((topic==="activity"?"No prior login baseline. Latest recognized events only. ":"")+rows.length+
            " matching TESTNET bots. Review the full journal in Automation Studio.","automation",rows,stamp);
    }
    const result=await project();
    const latestAccount=await store.proof(scope);
    return latestAccount?.generation===account.generation&&latestAccount.stamp===stamp&&
        before===await store.watermark(scope)&&fresh()?result:unavailable();
}

// The staged router has local routing and a fixed private read port. The
// distinct installed API may also reuse its exact already-authorized
// technical-only research callback, never an AI/news provider or fallback.
type StagedAstra={testnet:ReturnType<typeof createStagedAstraTestnetPort>;
    technicalResearch?:Readonly<{read:Research;now:()=>number}>;
    authorizeOutput:(token:string,session:Session,accountId?:string)=>Promise<boolean>};
export function astraRouter(env:NodeJS.ProcessEnv,auth:Pick<ReturnType<typeof createSessionAuthority>,"authorize"|"withSession">,
    paper:Paper,testnet?:TestnetReads,request:typeof fetch=fetch,now=Date.now,research?:Research,staged?:StagedAstra){
    const router=Router(),limits=scopedCache(staged?{CACHE_PROVIDER:"memory"}:env,"astra",now);
    const provider=!staged&&env.CACHE_PROVIDER==="redis"?gemini(env,request):undefined;
    const budgets=provider?scopedCache(env,"astra-ai",now):undefined;
    router.post("/ask",async(req,res)=>{
        res.set("Cache-Control","private, no-store");
        if(!req.is("application/json")||Object.keys(req.query).length||!futuresValid("AstraQuestion",req.body))throw Error("invalid_schema");
        const q:Question={...req.body,question:req.body.question.trim()};
        if(!q.question||/[\p{Cc}\p{Cf}]/u.test(q.question)||
            (q.mode==="paper"?(!q.accountId||!q.provider):!!(q.accountId||q.provider)))throw Error("invalid_schema");
        const s:Session=res.locals.session,token:string=res.locals.token;
        const scope={tenantId:s.tenantId,memberId:s.userId};
        const accountId=q.mode==="paper"?anchor(s,"PAPER"):undefined;
        if(accountId&&accountId!==q.accountId)throw Error("forbidden");
        const canRead=["account.read","bot.manage","audit.read"].every(p=>s.permissions.includes(p));
        if(q.mode!=="guide"&&!canRead)throw Error("forbidden");
        const payload=await limits.admitted(scope,2,async()=>{
            if(!await limits.allow(["ask",s.tenantId,s.userId],15,60000))throw Object.assign(Error("rate"),{status:429});
            const route=await routeQuestion(q,s.tenantId,env,budgets?.allow??(async()=>false),q.mode==="guide"?undefined:provider);
            if(res.destroyed)return;
            const topic=route.topic;
            if(accountId&&!await auth.authorize(token,{mode:"PAPER",tenantId:s.tenantId,accountId}))throw Error("forbidden");
            const selected=symbols(q);
            // Never hold a session transaction over a market provider call.
            const chart=topic==="technical"&&selected.length<=1?
                await technicalAnswer(q,selected[0],s,token,staged?staged.technicalResearch?.read:research,staged?.technicalResearch?.now??now):undefined;
            // The fixed staged port performs current pre/post authorization
            // itself. Await it outside the API identity transaction; never
            // hold an API session lock across private IPC.
            let privateProjection:Awaited<ReturnType<typeof testnetAnswer>>|undefined;
            if(staged&&q.mode==="testnet"&&!chart&&selected.length<=1&&
                !["blocked","connect","help","technical"].includes(topic)){
                const site=req.get("Sec-Fetch-Site");
                let fetchSite:"same-origin"|"same-site"|"none"|null;
                // Explicit parser keeps the narrow literal type even with
                // the repository non-strict null-checking configuration.
                switch(site){
                    case undefined:fetchSite=null;break;
                    case "same-origin":fetchSite="same-origin";break;
                    case "same-site":fetchSite="same-site";break;
                    case "none":fetchSite="none";break;
                    default:throw Error("forbidden");
                }
                privateProjection=await staged.testnet({token,session:s,origin:req.get("Origin")??null,
                    csrf:req.get("X-CSRF-Token")??null,fetchSite},q,topic);
            }
            const payload=await auth.withSession(token,s,async()=>{
                let result:ReturnType<typeof answer>,source="guide";
                if(topic==="blocked")result=answer("Ask Astra is read-only. Never paste credentials here. Review trading actions in the existing workspace.");
                else if(topic==="connect")result=answer("Open Integrations, select your broker and environment, then follow its setup guide. Authorize only through the broker or the secure connection form. LIVE execution is disabled.","integrations");
                else if(q.mode==="guide")result=answer("Account answers require an authorized synthetic PAPER or Delta India TESTNET workspace. Check your selection in Integrations.","integrations");
                else if(topic==="help")result=help();
                else if(symbols(q).length>1)result=answer("Choose one instrument per question so I can match the correct evidence.");
                else if(chart){result=chart;source=q.mode==="testnet"?"testnet":"guide";}
                else if(accountId){
                    try{paperSelection({...scope,accountId},{provider:q.provider!,environment:"PAPER",accountId});}
                    catch{throw Error("forbidden");}
                    result=await paperAnswer(paper,s,q,topic,accountId);
                    source="paper";
                }else{
                    result=staged?(privateProjection??unavailable()):testnet?await testnetAnswer(testnet,scope,q,topic,now):unavailable();
                    source="testnet";
                }
                return {...route,mode:q.mode,source,...result,...(q.research&&selected.length===1?{subject:selected[0]}:{})};
            },accountId);
            if(staged&&!await staged.authorizeOutput(token,s,accountId))throw Error("forbidden");
            if(privateProjection?.observedAt&&(now()<Date.parse(privateProjection.observedAt)||now()-Date.parse(privateProjection.observedAt)>=readMaxAge))throw Error("expired");
            if(chart&&"validUntil" in chart&&typeof chart.validUntil==="number"&&chart.validUntil<=(staged?.technicalResearch?.now??now)())throw Error("expired");
            if(!futuresValid("AstraAnswer",payload))throw Error("invalid_projection");
            return payload;
        });
        if(!res.destroyed&&payload)res.json(payload);
    });
    return {router,close(){limits.close();budgets?.close();}};
}
