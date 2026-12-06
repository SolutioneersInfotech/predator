import pg from "pg";
import {admin} from "../../db/scripts/admin.mjs";
import {createPaperFixture,createBacktestFixture,createFixtureAdmission,fencedDecisionStore} from "../../src/execution/offline.ts";
import {createOperationalStore,createRiskStore} from "../../src/storage/operationalStore.ts";
import {createStrategyRun} from "../../src/strategy/runner.ts";
import {compile,fixture,vector} from "../../tests/fixtures/cr01-evaluation.mjs";
import {facts,policy,uuid,hash,botA} from "../../tests/fixtures/risk-slice.mjs";

let serial=400;
export async function setup(t,mode="PAPER",reply="lost-ack",options={}) {
    const id=serial++;
    const principal={tenantId:uuid(1),accountId:uuid(id),memberId:uuid(2)};
    const scope={tenantId:principal.tenantId,accountId:principal.accountId,botId:botA,runId:uuid(297),mode};
    const root=mode==="PAPER"?createPaperFixture:createBacktestFixture;
    const accesses=[];
    const workerEnv=new Proxy(process.env,{get(values,key){
        accesses.push(key);
        if (!["B03_HOST","B03_PORT","B08_"+mode+"_PASSWORD"].includes(key)) throw Error("Unexpected credential lookup");
        return values[key];
    }});
    const runtime=root(workerEnv,"recording-fixture",reply);
    const admission=createFixtureAdmission(mode,process.env,"recording-fixture");
    const db=runtime.db,a=await admin("ta_"+mode.toLowerCase()),op=createOperationalStore(mode,process.env);
    const risk=createRiskStore(mode,process.env);
    const ledger=()=>risk.transaction(principal,tx=>tx.risk.ledger());
    t.after(()=>Promise.all([runtime.close(),admission.close(),risk.close(),a.end(),op.close()]));
    const work=fn=>db.transaction(principal,fn);
    const input=fixture(100),cut=input.cut.closesAt,run=createStrategyRun(compile(),scope);
    const {decision}=run.evaluate(input,null);
    const stamp={availableAt:cut,validUntil:cut+5000};
    const limits=policy({stamp,maxLots:options.maxLots??"2"});
    const snapshot=facts({scope,version:"1",authorization:stamp,position:stamp,quote:stamp});
    Object.assign(snapshot.valuation,stamp);Object.assign(snapshot.terms,stamp,{stressExit:"6000",entryCeiling:options.entryCeiling??"10000"});
    const sql=(q,params=[])=>a.query(q,params);
    await sql("insert into ta.family values('b08-family','offline only') on conflict do nothing");
    await sql("insert into ta.strategy_version values($1,'b08-family','1',$2,'{}') on conflict do nothing",[uuid(289),hash("cr01")]);
    await sql("insert into ta.strategy_config values($1,$2,$3,'{}',$4) on conflict do nothing",[scope.tenantId,uuid(290),uuid(289),decision.configHash]);
    await sql("insert into ta.account(tenant_id,account_id,mode,provider_id,identity_fingerprint,position_mode,base_ccy,state) values($1,$2,$3,'fixture',$4,'netted','USD','ready')",
        [scope.tenantId,scope.accountId,mode,hash(id)]);
    await sql("insert into ta.account_grant values($1,$2,$3)",[scope.tenantId,scope.accountId,principal.memberId]);
    await sql("insert into ta.bot(tenant_id,account_id,bot_id,config_id,spec_id,desired,runtime,revision) values($1,$2,$3,$4,$5,'running','running',1)",
        [scope.tenantId,scope.accountId,botA,uuid(290),snapshot.specId]);
    await sql("insert into ta.risk_policy values($1,$2,$3,1,$4,to_timestamp(0),1000,1000,1)",
        [scope.tenantId,scope.accountId,limits.id,limits]);
    // Independent test files can cause PostgreSQL predicate-lock aborts even
    // on separate fixture accounts. Retry only a confirmed whole-transaction
    // abort, preserving the deposit key. Never replay an ambiguous COMMIT.
    for (let attempt=0;;attempt++) {
        try {
            await op.transaction(principal,tx=>tx.postJournal("seed",
                [{book:"available",ccy:"USD",delta:options.deposit??"100"},{book:"external",ccy:"USD",delta:"-"+(options.deposit??"100")}]));
            break;
        } catch (error) {
            if (attempt>=3 || !["40001","40P01"].includes(error.code)) throw error;
        }
    }
    const store=await fencedDecisionStore(db,principal,scope,uuid(250));
    const target={kind:"strategy",scope,decision};
    const admit=()=>admission.admit(principal,"entry",snapshot,limits,target,cut);
    const lease=()=>work(tx=>tx.claim(null,uuid(251)));
    const balances=async()=>{
        const {rows}=await sql("select book,trim_scale(sum(delta))::text qty from ta.posting where account_id=$1 group by book",[scope.accountId]);
        return Object.fromEntries(rows.map(r=>[r.book,r.qty]));
    };
    const expireLease=()=>sql("update ta.b08_work set lease_until=clock_timestamp()-interval '1 second' where account_id=$1",[scope.accountId]);
    return {principal,scope,mode,root,runtime,work,db,run,store,input,decision,cut,admit,lease,balances,sql,expireLease,snapshot,limits,target,ledger,risk,accesses};
}
