import express from "express";
import {createHash,timingSafeEqual} from "node:crypto";
import type {createSessionAuthority,Session} from "../session/authority.js";
import {catalogue,variants,variantLabels,type Variant,type Profile} from "../derivatives/futuresProfiles.js";
import {futuresValid} from "../derivatives/api/validation.js";
import {labCuts,labDataAt,pickSources} from "./labSource.js";
import {discoveryFixture,discoveryFixtureCut,discoveryFixtureDigest} from "./discoverySnapshot.generated.js";
import type {PickPlan} from "./plans.js";

type View="current"|"history";
type Filters={view:View;strategyId?:Variant;category?:Profile["market"];direction?:"BUY"|"SELL";cursor?:string};
const source=pickSources.lab;
const categories=[...new Set(catalogue.map(item=>item.market))];
const strategies=variants.map(id=>({id,label:variantLabels[id]}));
const dataAt=labDataAt(discoveryFixtureCut);
const sha=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const cursorPattern=/^[a-f0-9]{64}:[1-9]\d{0,2}$/;
const beforeCut=(iso:string)=>Number.isFinite(Date.parse(iso))&&Date.parse(iso)<=dataAt;

class DiscoveryError extends Error{constructor(readonly status:number){super("discovery_unavailable");}}
const reject=(status:number):never=>{throw new DiscoveryError(status)};

function freeze(value:unknown){
    if(value&&typeof value==="object"&&!Object.isFrozen(value)){
        for(const child of Object.values(value))freeze(child);
        Object.freeze(value);
    }
}

// One immutable release snapshot, validated only once in this process. Data
// comes exclusively from the checked-in causal simulator output. No tenant,
// exchange, provider, worker, notification or execution interfaces exist here.
let fixture:readonly PickPlan[]|null|undefined;
function plans():readonly PickPlan[]{
    if(fixture===undefined){
        // Invalid releases stay unavailable without repeated work per request.
        fixture=null;
        const raw=discoveryFixture;
        if(discoveryFixtureCut!==labCuts.at(-1)||!Array.isArray(raw)||raw.length>500||
           sha(raw)!==discoveryFixtureDigest||new Set(raw.map(p=>p?.pickId)).size!==raw.length||
           raw.some(p=>!futuresValid("ExpertPick",p)||p.origin!=="SIMULATED"||
             p.previewAuthority!=="NONE"||p.basis!=="finalized-synthetic-close"||
             !variants.includes(p.strategyId)||!categories.includes(p.category)||
             !catalogue.some(spec=>spec.revision===p.instrumentId&&spec.product===p.symbol&&spec.market===p.category)||
             ![p.effectiveAt,p.availableAt,p.asOf,...p.revisions.map(r=>r.at),...p.historicalOutcomes.map(o=>o.observedAt)].every(beforeCut)))
            return reject(503);
        freeze(raw);
        fixture=raw as PickPlan[];
    }
    return fixture??reject(503);
}

function query(raw:express.Request["query"]):Filters{
    const {view="current",strategyId,category,direction,cursor}=raw;
    if(Object.keys(raw).some(key=>!["view","strategyId","category","direction","cursor"].includes(key))||
       typeof view!=="string"||!["current","history"].includes(view)||
       strategyId!==undefined&&(typeof strategyId!=="string"||!variants.includes(strategyId as Variant))||
       category!==undefined&&(typeof category!=="string"||!categories.includes(category as Profile["market"]))||
       direction!==undefined&&(direction!=="BUY"&&direction!=="SELL")||
       cursor!==undefined&&(typeof cursor!=="string"||!cursorPattern.test(cursor)))return reject(422);
    return {view,strategyId,category,direction,cursor} as Filters;
}

export function discoveryBoard(raw:express.Request["query"]){
    const {view,strategyId,category,direction,cursor}=query(raw);
    const items=plans().filter(p=>(view==="current"?p.status==="ACTIVE"&&Date.parse(p.expiresAt)>dataAt:p.status!=="ACTIVE")&&
        (!strategyId||p.strategyId===strategyId)&&(!category||p.category===category)&&(!direction||p.direction===direction));
    items.sort((a,b)=>view==="history"?b.asOf.localeCompare(a.asOf)||a.pickId.localeCompare(b.pickId):
        b.score.points-a.score.points||b.effectiveAt.localeCompare(a.effectiveAt)||a.pickId.localeCompare(b.pickId));
    const version=sha([discoveryFixtureDigest,view,strategyId,category,direction]);
    const [wanted,position]=cursor?.split(":")??[version,"0"];
    if(wanted!==version)return reject(410);
    const offset=Number(position);
    if(!Number.isInteger(offset)||offset%20!==0||offset>500||cursor&&offset>=items.length)return reject(422);
    const result={source:source.id,origin:source.origin,environment:source.environment,replayCut:discoveryFixtureCut,
        dataAsOf:new Date(dataAt).toISOString(),evaluation:"COMPLETE",strategies,categories,
        count:items.length,items:items.slice(offset,offset+20),nextCursor:offset+20<items.length?version+":"+(offset+20):null};
    return futuresValid("DiscoveryPickBoard",result)?result:reject(503);
}

// This baseline ADDS no permission. Every current active authenticated
// workspace membership can read only identical public-synthetic fixture data. It
// deliberately does not authorize a PAPER account, which isn't required for
// discovery; the private picks, LAB, notifications and market routes keep
// their existing picks.read and account-scoped authorization.
export function discoveryRouter(auth:ReturnType<typeof createSessionAuthority>){
    const router=express.Router();
    router.all("/",async(req,res)=>{
        res.set("Cache-Control","private, no-store");
        const session=res.locals.session as Session|undefined,token=res.locals.token as string|undefined;
        const fail=(status:number)=>res.status(status).json({code:"discovery_unavailable"});
        if(!session||!token)return fail(401);
        const proof=Buffer.from(req.get("X-CSRF-Token")??""),expected=Buffer.from(session.csrfToken);
        if(!proof.length||proof.length!==expected.length||!timingSafeEqual(proof,expected))return fail(403);
        if(req.method!=="GET")return fail(405);
        try{
            // The authority rechecks the current identity, grants and
            // membership under its session fence. No request ID is accepted.
            const board=await auth.withSession(token,session,async()=>discoveryBoard(req.query));
            return res.json(board);
        }catch(error){
            if(error instanceof DiscoveryError)return fail(error.status);
            if((error instanceof Error&&error.message==="unauthorized")||(error as {code?:string})?.code==="42501")return fail(403);
            return fail(503);
        }
    });
    return router;
}
