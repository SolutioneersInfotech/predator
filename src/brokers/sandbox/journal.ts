import {Pool,type PoolClient} from "pg";
import {createHash} from "node:crypto";
import {decimal} from "../../quantitative/decimal.js";
import {clientId,requireCondition as check,matches,type OrderIntent,type Receipt,type SandboxExecution} from "./protocol.js";

import {commissionAllowed,type deltaIndiaTradingFeePolicy} from "./fees.js";

type Qualification={approval:string;termsDigest:string;tick:string;multiplier:string;maxFeeRate:string;settlement:string;feePolicy?:typeof deltaIndiaTradingFeePolicy};
type IntentRow={client_id:string;terms:OrderIntent;reservation:string;qualification:Qualification};
type Binding={tenant:string;account:string;venueUser:string};
const lockDomain=1332001;

export async function withSandboxJournal<T>(pool:Pool,binding:Binding,worker:(db:PoolClient,scope:string)=>Promise<T>){
    const db=await pool.connect();
    // Destroy this one-shot connection on release, even if unlocking fails.
    try {
        const row=(await db.query("select current_database() as db,current_user as role")).rows[0];
        check(row.db==="tradeastra_sandbox"&&row.role==="ta_sandbox_operator","sandbox_database_denied");
        const owned=(await db.query("select tenant::text,account::text,venue_user from sandbox.binding where tenant=$1 and account=$2 and venue_user=$3",
            [binding.tenant,binding.account,binding.venueUser])).rows[0];
        check(owned,"sandbox_scope_denied");
        const scope=JSON.stringify([owned.tenant,owned.account,owned.venue_user]);
        const key=createHash("sha256").update(owned.venue_user).digest().readInt32BE();
        check((await db.query("select pg_try_advisory_lock($1,$2) as locked",[lockDomain,key])).rows[0].locked,"sandbox_busy");
        return await worker(db,scope);
    } finally {db.release(true);}
}

export function sandboxJournal(db:PoolClient,scope:string,adapter:SandboxExecution){
    const event=(id:string,kind:string,facts?:unknown)=>db.query(
        "insert into sandbox.event(client_id,kind,facts) values($1,$2,$3)",[id,kind,facts??null]);
    const find=async(operation:string)=>{
        const id=clientId(scope,operation);
        const result=await db.query<IntentRow>("select client_id,terms,reservation,qualification from sandbox.intent where client_id=$1",[id]);
        if(result.rowCount!==1)throw Error("sandbox_intent_missing");
        return result.rows[0];
    };
    const previous=async()=> (await db.query(
        `select latest.kind,latest.facts from sandbox.intent i
         left join lateral (
           select kind,facts from sandbox.event where client_id=i.client_id order by sequence desc limit 1
         ) latest on true`)).rows;
    async function confirmedPosition(product:string){
        const rows=(await db.query("select facts from sandbox.fill where facts->>'product'=$1",[product])).rows;
        return rows.reduce((net,row)=>net+(row.facts.side==="buy"?row.facts.size:-row.facts.size),0);
    }
    async function reconcile(operation:string) {
        const intent=await find(operation);
        try{return await observe(intent);}
        catch(error){
            await event(intent.client_id,"unknown");
            throw error;
        }
    }
    async function observe(intent:IntentRow){
        const id=intent.client_id;
        const order=await adapter.lookup(id);
        check(matches(intent.terms,id,order)&&order.state!=="unknown","sandbox_order_unconfirmed");
        const prior=(await db.query("select facts from sandbox.event where client_id=$1 and kind='observed' order by sequence desc limit 1",[id])).rows[0]?.facts;
        check(!prior||(prior.order.id===order.id&&prior.order.remaining>=order.remaining&&
            (prior.ackOnly||prior.order.state==="working"||prior.order.state===order.state)),"sandbox_order_conflict");
        const fills=await adapter.fills(order.product,order.id);
        const ids=new Set(fills.map(x=>x.id));
        const position=await adapter.position(order.product);
        check(ids.size===fills.length&&fills.every(x=>x.orderId===order.id&&x.product===order.product&&x.side===order.side&&
            x.size>0&&decimal(x.price)>0n)&&fills.reduce((sum,x)=>sum+x.size,0)===order.size-order.remaining,
            "sandbox_fill_unconfirmed");
        const terms=intent.qualification;
        await db.query("begin");
        try {
            for(const fill of fills){
                const stored=await db.query<{matches:boolean}>(
                    "select client_id=$2 and facts=$3::jsonb as matches from sandbox.fill where venue_id=$1",
                    [fill.id,id,fill]
                );
                if(stored.rowCount){
                    check(stored.rows[0].matches,"sandbox_fill_conflict");
                    continue;
                }
                check(decimal(fill.price)%decimal(terms.tick)===0n&&
                    (intent.terms.limit===null||decimal(fill.price)<=decimal(intent.terms.limit))&&
                    commissionAllowed(fill.price,fill.size,fill.fee,terms),"sandbox_fill_discrepancy");
                await db.query("insert into sandbox.fill values($1,$2,$3)",[fill.id,id,fill]);
            }
            check(position===await confirmedPosition(order.product),"sandbox_position_unconfirmed");
            await event(id,"observed",{order,position,confirmedQuantity:order.size-order.remaining,discrepancy:false});
            await db.query("commit");
        }catch(error){
            await db.query("rollback");
            if(error instanceof Error&&["sandbox_position_unconfirmed","sandbox_fill_discrepancy"].includes(error.message))
                await event(id,"unknown",{order,position,fills,discrepancy:true});
            throw error;
        }
        return {order,position,confirmedQuantity:order.size-order.remaining,discrepancy:false};
    }
    return {reconcile,confirmedPosition,async submit(operation:string,terms:OrderIntent,reservation:string,qualification:Qualification,authorize:()=>void){
        const id=clientId(scope,operation);
        check(decimal(reservation)>=0n,"sandbox_reservation");
        check((await previous()).every(row=>row.kind==="observed"&&!row.facts?.ackOnly&&!row.facts?.discrepancy&&
            (row.facts?.order?.state==="filled"||row.facts?.order?.state==="canceled")),"sandbox_unknown_obligation");
        check(!(await db.query("select 1 from sandbox.intent where client_id=$1",[id])).rowCount,
            "sandbox_duplicate_operation");
        await db.query("begin");
        try{
            await db.query("insert into sandbox.intent(client_id,terms,reservation,qualification) values($1,$2,$3,$4)",[id,terms,reservation,qualification]);
            await event(id,"submitting");
            await db.query("commit");
        }catch(error){await db.query("rollback");throw error;}
        try{
            authorize();
            // The committed unique attempt is never resent, including after a process crash.
            const order=await adapter.submit(terms,id);
            check(matches(terms,id,order)&&order.state!=="unknown","sandbox_order_unconfirmed");
            await event(id,"observed",{order,ackOnly:true});
            return {state:"acknowledged"};
        }catch{
            await event(id,"unknown");
            return {state:"unknown"};
        }
    },async cancel(operation:string,authorize:(order:Receipt)=>void){
        const observed=await reconcile(operation);
        check(observed.order.state==="working","sandbox_cancel_unavailable");
        check(!(await db.query("select 1 from sandbox.event where client_id=$1 and kind='canceling' limit 1",
            [observed.order.clientId])).rowCount,"sandbox_cancel_already_attempted");
        authorize(observed.order);
        await event(observed.order.clientId,"canceling");
        try{
            authorize(observed.order);
            // The cancel response is not sufficient to release any obligation.
            await adapter.cancel(observed.order);
        }catch{/* The next authorized reconciliation determines the outcome. */}
        await event(observed.order.clientId,"unknown");
        return {state:"reconcile_required"};
    }};
}
