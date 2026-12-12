import {timingSafeEqual} from "node:crypto";
import express from "express";
import type {Session,createSessionAuthority} from "../../session/authority.js";
import {anchor} from "../../demo/profile.js";
import {validateContract} from "../../contracts/validation.js";
import {intervals,type Resolution} from "../../marketData/public/provider.js";
import {decimal} from "../../quantitative/decimal.js";
import {baseCut,variants,resolveProfile,type Variant} from "../futuresProfiles.js";
import {continuousManifest} from "../futuresRunner.js";
import {fixtureManifest,fixtureTape,btc,type Scenario} from "../marketPaper/fixture.js";
import {syntheticEvent} from "../continuous/tape.js";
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

type Create={action:"create";instrument:string;variant:Variant;frame:Resolution;scenario:Scenario;capital:string};
function enrollment(input:Create){
    const {instrument,capital,frame,variant,scenario}=input;
    if(!options.instruments.some(i=>i.id===instrument&&i.scenarios.includes(scenario))||
        !options.frames.includes(frame)||!variants.includes(variant)||decimal(capital)<decimal("3200")||
        decimal(capital)>decimal("100000"))return null;
    if(instrument===btc.revision)return {action:"enrollFixture",capital,manifest:fixtureManifest(variant,frame,scenario)};
    const manifest=continuousManifest(variant,instrument,frame);
    return {action:"enroll",capital,terms:synthetic,manifest,openingUSD:"3200",fundingStart:baseCut+intervals["1d"],
        events:[syntheticEvent(manifest,0)],selection:{}};
}

export function botRouter(env:NodeJS.ProcessEnv,auth:ReturnType<typeof createSessionAuthority>){
    const router=express.Router(),store=createFuturesStore("PAPER",env,4);
    router.all("/",async(req,res)=>{
        const session=res.locals.session as Session,token=res.locals.token as string;
        const scope={mode:"PAPER",tenantId:session.tenantId,accountId:anchor(session,"PAPER")} as const;
        const actor={...scope,memberId:session.userId};
        const reject=(status:number)=>res.status(status).json({code:"paper_request_rejected",status,
            message:"PAPER request unavailable",retryable:status===503,correlationId:res.get("X-Correlation-Id"),issues:[]});
        // A shared cookie can change in a different tab before the old workspace resets.
        const proof=Buffer.from(req.get("X-CSRF-Token")??""),expected=Buffer.from(session.csrfToken);
        if(proof.length!==expected.length||!timingSafeEqual(proof,expected))return reject(403);
        if(!["GET","POST"].includes(req.method)||Object.keys(req.query).length)return reject(422);
        if(!["bot.manage","audit.read","account.read"].every(p=>session.permissions.includes(p))||
            !await auth.authorize(token,scope))return reject(403);
        const locked=<T>(work:()=>Promise<T>)=>auth.withSession(token,session,work,scope.accountId);
        try{
            if(req.method==="GET"){
                const rows=await locked(()=>store.dashboard<Array<{projection:Projection;instrument:string;cursor:number;frame:Resolution;scenario:Scenario;feed:string}>>(actor,"snapshot",null));
                const items=rows.map(({projection:v,...row})=>{
                    const risk=v.perpetualRisk!;
                    const ended=row.instrument===btc.revision&&row.cursor>=fixtureTape(row.frame,row.scenario).length;
                    return {...row,feed:ended?"fixture complete":row.feed,equity:v.equityUSD,realized:v.realizedUSD,unrealized:v.unrealizedUSD,lots:v.signedLots,
                        exposure:risk.grossUSD,margin:risk.collateralUSD,maintenance:risk.maintenanceUSD,headroom:risk.stressedHeadroomUSD,
                        liquidation:risk.liquidationState,fundingState:risk.fundingStatus,valuation:v.valuation};
                });
                const board={...options,items};
                return futuresValid("BotBoard",board)?res.json(board):reject(503);
            }
            const id=req.get("Idempotency-Key");
            if(!validateContract("Id",id)||!req.is("application/json")||!futuresValid("BotCommand",req.body))return reject(422);
            const command=req.body.action==="create"?enrollment(req.body):req.body;
            if(!command)return reject(422);
            const result=await locked(()=>store.dashboard(actor,"command",id!,command));
            return futuresValid("BotReply",result)?res.json(result):reject(503);
        }catch(error){
            const code=(error as {code?:string}).code;
            return reject(({P0404:404,P0412:412,P0409:409,P0429:429,"42501":404,"23505":409} as Record<string,number>)[code??""]??503);
        }
    });
    return {router,close:store.close};
}
