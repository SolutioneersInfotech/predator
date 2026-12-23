import {test} from "node:test";
import assert from "node:assert/strict";
import {Pool} from "pg";
import {clientId} from "../src/brokers/sandbox/protocol.ts";
import {deltaIndiaTradingFeePolicy} from "../src/brokers/sandbox/fees.ts";
import {sandboxJournal,withSandboxJournal} from "../src/brokers/sandbox/journal.ts";

const env=process.env;
test("sandbox attempts survive a lost ACK, reconcile partial fills, fence duplicate and foreign scope",async t=>{
    const pool=new Pool({host:"127.0.0.1",port:Number(env.B132_DB_PORT),database:"tradeastra_sandbox",
        user:"ta_sandbox_operator",password:env.B132_DB_OPERATOR_PASSWORD,max:3});
    t.after(()=>pool.end());
    const foreign=new Pool({host:"127.0.0.1",port:Number(env.B132_DB_PORT),database:"ta_paper",
        user:"ta_sandbox_operator",password:env.B132_DB_OPERATOR_PASSWORD,connectionTimeoutMillis:1500});
    t.after(()=>foreign.end());
    await assert.rejects(foreign.query("select 1"),error=>error.code==="42501"||error.code==="3D000");
    const binding={tenant:env.B132_TENANT,account:env.B132_ACCOUNT,venueUser:env.B132_VENUE_USER};
    const run=work=>withSandboxJournal(pool,binding,work);
    const intent={action:"open",product:"17",size:2,side:"buy",limit:"100"};
    const qualification={approval:"fixture",termsDigest:"fixture",tick:"0.5",multiplier:"1",maxFeeRate:"0.001",settlement:"USD"};
    let calls=0,id,remaining=1,canceled=false,position=1;
    const adapter={
        async submit(_terms,client){calls++;id=client;throw Error("fixture lost acknowledgement");},
        async lookup(){return {id:"800",clientId:id,product:"17",side:"buy",size:2,remaining,
            state:canceled?"canceled":"working",limit:"100",reduceOnly:false};},
        async fills(){return [{id:"700",orderId:"800",product:"17",side:"buy",size:1,price:"100",fee:"0.1"}];},
        async position(){return position;},
        async cancel(){canceled=true;}
    };
    await run(async(db,scope)=>{
        await assert.rejects(withSandboxJournal(pool,{...binding,tenant:binding.tenant.toUpperCase()},async()=>{}),/sandbox_busy/);
        assert.equal((await sandboxJournal(db,scope,adapter).submit("open_test",intent,"201",qualification,()=>{})).state,"unknown");
    });
    await assert.rejects(withSandboxJournal(pool,{...binding,account:"3f8ccd5b-4098-49fa-87b1-99adf3006733"},async()=>{}),/scope_denied/);
    await run(async(db,scope)=>{
        const journal=sandboxJournal(db,scope,adapter);
        await assert.rejects(journal.submit("open_test",intent,"201",qualification,()=>{}),/unknown_obligation/);
        remaining=0;
        await assert.rejects(journal.reconcile("open_test"),/fill_unconfirmed/);
        remaining=1;
        position=0;
        await assert.rejects(journal.reconcile("open_test"),/position_unconfirmed/);
        assert.equal(await journal.confirmedPosition("17"),0);
        position=1;
        assert.equal((await journal.reconcile("open_test")).confirmedQuantity,1);
        assert.equal((await journal.reconcile("open_test")).confirmedQuantity,1);
        assert.equal(await journal.confirmedPosition("17"),1);
        await journal.cancel("open_test",observed=>assert.equal(observed.remaining,1));
        assert.equal((await journal.reconcile("open_test")).order.state,"canceled");
        assert.equal((await db.query("select count(*)::integer as n from sandbox.fill")).rows[0].n,1);
        await assert.rejects(db.query("delete from sandbox.intent"),/permission denied/);
        const closing={action:"close",product:"17",side:"sell",size:1,limit:null};
        const exitAdapter={...adapter,
            async submit(_terms,client){id=client;return this.lookup();},
            async lookup(){return {id:"801",clientId:id,product:"17",side:"sell",size:1,remaining:0,
                state:"filled",limit:null,reduceOnly:true};},
            async fills(){return [{id:"701",orderId:"801",product:"17",side:"sell",size:1,price:"100",fee:"0.1"}];},
            async position(){return 0;}
        };
        const exits=sandboxJournal(db,scope,exitAdapter);
        assert.equal((await exits.submit("close_test",closing,"0",qualification,()=>{})).state,"acknowledged");
        assert.equal((await exits.reconcile("close_test")).position,0);
        assert.equal(await exits.confirmedPosition("17"),0);
        await assert.rejects(exits.submit("close_test",closing,"0",qualification,()=>{}),/duplicate_operation/);


        const makeFilled=(product,orderId,fillId,fee)=>({
            async submit(_terms,client){id=client;return this.lookup();},
            async lookup(){return {id:orderId,clientId:id,product,side:"buy",size:1,remaining:0,
                state:"filled",limit:"100",reduceOnly:false};},
            async fills(){return [{id:fillId,orderId,product,side:"buy",size:1,price:"100",fee}];},
            async position(){return 1;}
        });
        const legacy=makeFilled("18","802","abcd".repeat(8),"0.118");
        const legacyIntent={...intent,product:"18",size:1};
        id=clientId(scope,"prior_owner");
        await db.query("insert into sandbox.intent(client_id,terms,reservation,qualification) values($1,$2,$3,$4)",
            [id,legacyIntent,"101",qualification]);
        await db.query("insert into sandbox.fill values($1,$2,$3)",["abcd".repeat(8),id,(await legacy.fills())[0]]);
        const historical=sandboxJournal(db,scope,legacy);
        await assert.rejects(historical.submit("unreconciled_prior",legacyIntent,"101",qualification,()=>{}),
            /unknown_obligation/);

        assert.equal((await historical.reconcile("prior_owner")).confirmedQuantity,1);
        assert.equal((await historical.reconcile("prior_owner")).confirmedQuantity,1);

        const policy={...qualification,feePolicy:deltaIndiaTradingFeePolicy};
        const qualified=makeFilled("19","803","abcd1234".repeat(4),"0.118");
        const gst=sandboxJournal(db,scope,qualified);
        await gst.submit("gst_fill",{...legacyIntent,product:"19"},"100.236",policy,()=>{});
        assert.equal((await gst.reconcile("gst_fill")).confirmedQuantity,1);
        assert.equal((await gst.reconcile("gst_fill")).confirmedQuantity,1);
        assert.equal((await db.query("select count(*)::integer as n from sandbox.fill")).rows[0].n,4);

        const high=makeFilled("20","804","face1234".repeat(4),"0.118000000000000001");
        const excess=sandboxJournal(db,scope,high);
        await excess.submit("high_fee",{...legacyIntent,product:"20"},"100.236",policy,()=>{});
        await assert.rejects(excess.reconcile("high_fee"),/sandbox_fill_discrepancy/);
        assert.equal(await excess.confirmedPosition("20"),0);
        const latest=(await db.query("select reservation,qualification from sandbox.intent where client_id=$1",[id])).rows[0];
        assert.equal(latest.reservation,"100.236");
        assert.equal(latest.qualification.feePolicy,deltaIndiaTradingFeePolicy);
        await assert.rejects(excess.submit("next_fill",{...legacyIntent,product:"20"},"100.236",policy,()=>{}),
            /unknown_obligation/);
    });
    assert.equal(calls,1);
});
