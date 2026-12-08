import express from "express";
import type {Request,Response} from "express";
import {createHash} from "node:crypto";
import {anchor} from "../demo/profile.js";
import type {createSessionAuthority,Session} from "../session/authority.js";
import {futuresValid} from "../derivatives/api/validation.js";
import {connection} from "./connection.js";
import {fixtureFactory} from "./fixture.js";
import {brokerRegistry,type Scope} from "./registry.js";

class BrokerHttpError extends Error { constructor(public status:number){super("broker_request_rejected");} }

export function fixtureBrokerRouter(auth:ReturnType<typeof createSessionAuthority>) {
    const router=express.Router(),registry=brokerRegistry([fixtureFactory]);
    const sessions=new Map<string,{active:ReturnType<typeof connection>;expires:number}>();
    const clear=()=>{for(const item of sessions.values())item.active.close();sessions.clear();};
    const evict=()=>{
        const now=Date.now();
        for(const [id,item] of sessions)if(item.expires<=now){item.active.close();sessions.delete(id);}
    };
    const timer=setInterval(evict,30000);
    timer.unref();
    async function scope(res:Response) {
        const session=res.locals.session as Session, token=res.locals.token as string;
        if(!session.permissions.includes("catalog.read")||!session.permissions.includes("research.read"))throw new BrokerHttpError(403);
        const id=anchor(session,"PAPER"), key=createHash("sha256").update(JSON.stringify([token,session.tenantId,session.userId,id])).digest("hex");
        const actor:Scope={tenantId:session.tenantId,memberId:session.userId,accountId:id};
        if(!await auth.authorize(token,{tenantId:session.tenantId,accountId:id,mode:"PAPER"})){
            sessions.get(key)?.active.close();sessions.delete(key);
            throw new BrokerHttpError(404);
        }
        return {key,actor,run:<T>(work:()=>Promise<T>)=>auth.withSession(token,session,async()=>{
            if(!await auth.authorize(token,{tenantId:session.tenantId,accountId:id,mode:"PAPER"}))
                throw new BrokerHttpError(404);
            return work();
        })};
    }
    function respond(res:Response,name:string,value:unknown){
        if(!futuresValid(name,value))throw new BrokerHttpError(503);
        res.json(value);
    }
    router.get("/",async(req,res)=>{
        if(Object.keys(req.query).length)throw new BrokerHttpError(422);
        const c=await scope(res);
        await c.run(async()=>respond(res,"BrokerCatalogue",{items:registry.capabilities(),source:"fixture"}));
    });
    router.get("/:provider",async(req,res)=>{
        if(Object.keys(req.query).length)throw new BrokerHttpError(422);
        const c=await scope(res);
        try{registry.resolve(req.params.provider,"india-testnet");}catch{throw new BrokerHttpError(404);}
        await c.run(async()=>{
            evict();
            respond(res,"BrokerStatus",sessions.get(c.key)?.active.status()??
                {state:"disconnected",source:"fixture",projection:null,lastObservation:null,streamState:"idle"});
        });
    });
    router.post("/:provider/:action",async(req:Request,res:Response)=>{
        const c=await scope(res);
        if(Object.keys(req.query).length||!req.is("application/json")||!futuresValid("BrokerCommand",req.body))throw new BrokerHttpError(422);
        let factory;
        try{factory=registry.resolve(String(req.params.provider),req.body.environment);}
        catch{throw new BrokerHttpError(404);}
        const action=req.params.action;
        if(action!=="connect"&&action!=="refresh"&&action!=="disconnect")throw new BrokerHttpError(404);
        await c.run(async()=>{
            evict();
            const previous=sessions.get(c.key);
            if(action==="disconnect"){
                previous?.active.close();sessions.delete(c.key);
                respond(res,"BrokerStatus",{state:"disconnected",source:"fixture",projection:null,lastObservation:null,streamState:"idle"});
                return;
            }
            if(!previous&&action==="refresh")throw new BrokerHttpError(409);
            if(!previous&&sessions.size>=8)throw new BrokerHttpError(429);
            const item=previous??{active:connection(factory,c.actor,"fixture"),expires:Date.now()+300000};
            if(!previous)sessions.set(c.key,item);
            try {
                const value=action==="connect"?await item.active.connect():await item.active.refresh();
                if(sessions.get(c.key)!==item)throw new BrokerHttpError(409);
                item.expires=Date.now()+300000;
                respond(res,"BrokerStatus",value);
            } catch {
                if(!previous&&sessions.get(c.key)===item){item.active.close();sessions.delete(c.key);}
                throw new BrokerHttpError(503);
            }
        });
    });
    return {router,close:()=>{clearInterval(timer);clear();}};
}
