import {paperAccounts,qualifiedPaperSelection,type PaperSelection} from "../../brokers/paper.js";
import {continuousEnrollment,type Metrics} from "../continuous/runtime.js";
import {timingSafeEqual} from "node:crypto";
import express from "express";
import type {Session,createSessionAuthority} from "../../session/authority.js";
import {anchor} from "../../demo/profile.js";
import {validateContract} from "../../contracts/validation.js";
import {intervals,type Resolution} from "../../marketData/public/provider.js";
import {decimal} from "../../quantitative/decimal.js";
import {catalogue,requireVariant,variants,resolveProfile,type Variant} from "../futuresProfiles.js";
import {fixtureManifest,fixtureTape,btc,type Scenario} from "../marketPaper/fixture.js";
import {createFuturesStore,type Projection} from "../store.js";
import {futuresValid} from "./validation.js";

const synthetic=resolveProfile("synthetic.crypto.1");
const options={
    mode:"PAPER",
    instruments:[
        {id:btc.revision,label:"BTCUSD perpetual",source:"Mock-market PAPER",scenarios:["up","down","rangeHigh","rangeLow"]},
        {id:synthetic.revision,label:"Synthetic crypto perpetual",source:"Synthetic PAPER",scenarios:["synthetic"]}
    ],
    frames:Object.keys(intervals),
    strategies:variants.map((id,i)=>({id,label:["Trend Rider","Channel Breaker","Volatility Shield","Range Master"][i]})),
    blocked:[
        {mode:"Qualified real-data PAPER",reason:"Strategy and retention rights, venue terms, stream recovery and confirmed funding fixings are unverified."},
        {mode:"SANDBOX",reason:"Autonomous venue execution is unqualified. Manual testnet approval does not authorize bots."},
        {mode:"LIVE",reason:"External execution disabled. Security containment and separate release approval remain open."}
    ]
};


export const multiOptions={...options,profile:"multimarket-v1",
    instruments:[{...options.instruments[0],market:"crypto",kind:"perpetual",eligibleStrategies:[...variants]},
        ...catalogue.filter(p=>p.revision.endsWith(".1")).map(p=>({
            id:p.revision,label:p.product,source:"Synthetic PAPER",scenarios:["synthetic"],market:p.market,kind:p.kind,
            eligibleStrategies:variants.filter(v=>{try{requireVariant(v,p);return true;}catch{return false;}})
        }))].map(p=>({...p,frames:options.frames,capital:{min:"3200",max:"100000",currency:"USD"},
            lifecycle:["start","pause","resume","stop"]}))
};

export function botRiskFields(v:Projection){
    const risk=v.perpetualRisk;
    return risk?{exposure:risk.grossUSD,margin:risk.collateralUSD,maintenance:risk.maintenanceUSD,
        headroom:risk.stressedHeadroomUSD,liquidation:risk.liquidationState,fundingState:risk.fundingStatus}:
        {exposure:v.grossStressExposureUSD,margin:v.balance.collateral??null,maintenance:v.maintenanceUSD,
        headroom:null,liquidation:"not_applicable",fundingState:"not_applicable"};
}

type Create={action:"create";instrument:string;variant:Variant;frame:Resolution;scenario:Scenario;capital:string};
export function enrollment(input:Create,multi=false){
    const discovery=multi?multiOptions:options;
    const {instrument,capital,frame,variant,scenario}=input;
    if(!discovery.instruments.some(i=>i.id===instrument&&i.scenarios.includes(scenario))||
        !options.frames.includes(frame)||!variants.includes(variant)||decimal(capital)<decimal("3200")||
        decimal(capital)>decimal("100000"))return null;
    if(instrument===btc.revision)return {action:"enrollFixture",capital,manifest:fixtureManifest(variant,frame,scenario)};
    try{return {action:"enroll",...continuousEnrollment(variant,frame,capital,instrument)};}catch{return null;}
}

// The stored projection is checked against BrokerBotBoard before delivery.
type DashboardRow={
    projection:Projection;brokerSelection:PaperSelection;instrument:string;cursor:number;frame:Resolution;scenario:Scenario;feed:string;
    id:string;revision:string;state:"running"|"paused"|"stopped";capital:string|null;variant:string;
    health:string;stop:string|null;curve:(string|null)[];fillCount:number;
    metrics:Omit<Metrics,"feesUSD"|"fundingUSD">&{feesUSD:string|null;fundingUSD:string|null};
    signals:{cut:number;reason:string;lots:number|null}[];
    orders:{id:string;side:number;lots:number;filled:number;state:string;reduce:boolean;reason:string}[];
    fills:{cut:number;orderId:string;lots:number;price:string|null;fee:string|null}[];
};

export function botRouter(env:NodeJS.ProcessEnv,auth:ReturnType<typeof createSessionAuthority>){
    const router=express.Router(),store=createFuturesStore("PAPER",env,4);
    async function snapshot(actor:{mode:"PAPER";tenantId:string;memberId:string;accountId:string},multi:boolean,brokerProfile:boolean){
        const rows=await store.dashboard<DashboardRow[]>(actor,"snapshot",null);
        const items=rows.filter(row=>multi||options.instruments.some(i=>i.id===row.instrument)).map(({projection:v,brokerSelection:binding,...row})=>{
            const spec=row.instrument===btc.revision?null:resolveProfile(v.revision);
            const expiredFlat=spec?.kind==="future"&&v.cut>=spec.expiry&&v.signedLots===0&&!v.activeOrder;
            const ended=row.instrument===btc.revision&&row.cursor>=fixtureTape(row.frame,row.scenario).length;
            return {...row,...(brokerProfile?{brokerSelection:binding}:{}),feed:ended?"fixture complete":row.feed,equity:v.equityUSD,realized:v.realizedUSD,unrealized:v.unrealizedUSD,lots:v.signedLots,
                ...botRiskFields(v),valuation:v.valuation,
                ...(multi?{...(expiredFlat?{health:spec?.successor?"awaiting rollover":"terminal expiry"}:{}),contract:{revision:v.revision,kind:spec?.kind??"perpetual",expiry:spec?.kind==="future"?v.expiry:null,
                    settlement:spec?.settlement??null,successor:spec?.successor??null,
                    rollover:v.revision!==row.instrument?"rolled":spec?.successor?(expiredFlat?"pending":"available"):"not_applicable",
                    expiryState:spec?.kind==="future"&&v.cut>=spec.expiry?(v.signedLots===0&&!v.activeOrder?(spec.successor?"awaiting_successor":"terminal_flat"):"reconciliation_required"):"not_expired"}}:{})};
        });
        const board={...(multi?multiOptions:options),items,...(brokerProfile?{profile:"broker-selection-v1",brokers:paperAccounts(actor)}:{})};
        return board;
    }
    async function committed(actor:Parameters<typeof snapshot>[0]){
        const board=await snapshot(actor,true,true);
        if(!futuresValid("BrokerBotBoard",board))throw Error("invalid_projection");
        return board.items;
    }
    router.all("/",async(req,res)=>{
        const session=res.locals.session as Session,token=res.locals.token as string;
        const scope={mode:"PAPER",tenantId:session.tenantId,accountId:anchor(session,"PAPER")} as const;
        const actor={...scope,memberId:session.userId};
        const reject=(status:number)=>res.status(status).json({code:"paper_request_rejected",status,
            message:"PAPER request unavailable",retryable:status===503,correlationId:res.get("X-Correlation-Id"),issues:[]});
        // A shared cookie can change in a different tab before the old workspace resets.
        const proof=Buffer.from(req.get("X-CSRF-Token")??""),expected=Buffer.from(session.csrfToken);
        if(proof.length!==expected.length||!timingSafeEqual(proof,expected))return reject(403);
        const brokerProfile=req.query.profile==="broker-selection-v1";
        const multi=brokerProfile||req.query.profile==="multimarket-v1";
        if(!["GET","POST"].includes(req.method)||Object.keys(req.query).some(k=>k!=="profile")||
            (req.query.profile!==undefined&&!multi))return reject(422);
        if(!["bot.manage","audit.read","account.read"].every(p=>session.permissions.includes(p))||
            !await auth.authorize(token,scope))return reject(403);
        const locked=<T>(work:()=>Promise<T>)=>auth.withSession(token,session,work,scope.accountId);
        try{
            if(req.method==="GET"){
                const board=await locked(()=>snapshot(actor,multi,brokerProfile));
                return futuresValid(brokerProfile?"BrokerBotBoard":multi?"MultiMarketBotBoard":"BotBoard",board)?res.json(board):reject(503);
            }
            const id=req.get("Idempotency-Key");
            if(!validateContract("Id",id)||!req.is("application/json")||!futuresValid(brokerProfile?"BrokerBotCommand":"BotCommand",req.body))return reject(422);
            if(!multi&&req.body.action!=="create"){
                const rows=await locked(()=>store.dashboard<Array<{id:string;instrument:string}>>(actor,"snapshot",null));
                if(rows.some(row=>row.id===req.body.id&&!options.instruments.some(i=>i.id===row.instrument)))return reject(422);
            }
            let command=req.body.action==="create"?enrollment(req.body,multi):req.body;
            if(command&&req.body.action==="create"&&brokerProfile){
                try{command={...command,brokerSelection:qualifiedPaperSelection(actor,req.body.instrument,req.body.brokerSelection)};}
                catch{return reject(req.body.brokerSelection?.accountId!==undefined&&req.body.brokerSelection.accountId!==actor.accountId?404:422);}
            }else if(brokerProfile&&req.body.action!=="create"&&req.body.brokerSelection!==undefined)return reject(422);
            if(!command)return reject(422);
            const result=await locked(()=>store.dashboard(actor,"command",id!,command));
            return futuresValid("BotReply",result)?res.json(result):reject(503);
        }catch(error){
            const code=(error as {code?:string}).code;
            return reject(({P0404:404,P0412:412,P0409:409,P0429:429,P0422:422,"42501":404,"23505":409} as Record<string,number>)[code??""]??503);
        }
    });
    return {router,committed,close:store.close};
}
