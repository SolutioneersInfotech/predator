import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash,randomUUID} from "node:crypto";
import {Client} from "pg";
import {admin} from "../db/scripts/admin.mjs";
import {createSessionAuthority} from "../src/session/authority.ts";
import {validateContract} from "../src/contracts/validation.ts";

const fixtureId=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const hash=token=>createHash("sha256").update(token).digest();
test("PostgreSQL session ownership, CSRF, consent rotation, expiry and entitlement boundaries",async()=>{
    const db=await admin("ta_paper"), service=createSessionAuthority(process.env);
    const org=randomUUID(),other=randomUUID(), uid=randomUUID(),otherUid=randomUUID(), owner=randomUUID();
    const account=randomUUID(),denied=randomUUID(), subject=randomUUID();
    const scope={tenantId:org,accountId:account,mode:"PAPER"};
    try {
        await db.query("set search_path=ta,pg_catalog");
        await db.query("insert into tenant values ($1,'active'),($2,'active')",[org,other]);
        await db.query("insert into member values ($1,$2,'fixture',$3,'active'),($4,$5,'fixture',$3,'active'),($1,$6,'another-issuer',$3,'active')",
            [org,uid,subject,other,otherUid,owner]);
        await db.query(`insert into account(tenant_id,account_id,mode,provider_id,identity_fingerprint,position_mode,base_ccy,state)
            select $1,id,'PAPER','fixture',encode(sha256(uuid_send(id)),'hex'),'netted','USD','ready'
            from unnest($2::uuid[]) id`,[org,[account,denied]]);
        await db.query("insert into account_grant values($1,$2,$3),($1,$4,$5)",[org,account,uid,denied,owner]);
        const {token,session}=await service.issue("fixture",subject,org);
        assert.ok(validateContract("Session",session)); assert.equal(session.userId,uid);
        assert.deepEqual(new Set((await service.tenants(token)).items.map(t=>t.tenantId)),new Set([org,other]));
        assert.ok(validateContract("AccountPage",await service.accounts(token,"PAPER")));
        assert.deepEqual((await service.accounts(token,"PAPER")).items.map(a=>a.scope.accountId),[account]);
        assert.deepEqual((await service.accounts(token,"BACKTEST")).items,[]);
        assert.ok(await service.authorize(token,scope));
        for(const invalid of [{...scope,mode:"LIVE"},{...scope,mode:"BACKTEST"},{...scope,tenantId:other},{...scope,accountId:denied}])
            assert.equal(await service.authorize(token,invalid),false);
        await assert.rejects(service.capabilities(token,"PAPER",denied),/forbidden/);
        await assert.rejects(service.switchTenant(token,fixtureId(1),session.csrfToken),/forbidden/);
        await assert.rejects(service.switchTenant(token,other,"invalid"),/forbidden/);
        await assert.rejects(service.revoke(token,"invalid"),/forbidden/);

        // Only explicitly admitted market data for this wallet can enter the page.
        const calendar=randomUUID(),inst=randomUUID(),spec=randomUUID(),cap=randomUUID();
        await db.query("insert into calendar values($1,'UTC',repeat('a',64),'{}')",[calendar]);
        await db.query("insert into instrument values($1,'crypto','spot',$2)",[inst,randomUUID()]);
        await db.query(`insert into contract_spec(spec_id,instrument_id,revision,calendar_id,quantity_unit,lot_step,tick,multiplier,payoff,allow_negative_price,quote_ccy,settle_ccy,terms_hash)
             values($1,$2,1,$3,'unit',1,1,1,'cash',false,'USD','USD',repeat('b',64))`,[spec,inst,calendar]);
        await db.query(`insert into capability values($1,'fixture','PAPER',$2,$3,1,'verified',$4,repeat('c',64))`,
            [cap,spec,randomUUID(),{origin:"SIMULATED",dataEligible:true,timeframes:["1m"]}]);
        await db.query("insert into capability_grant values($1,$2,$3)",[org,denied,cap]);
        assert.deepEqual((await service.capabilities(token,"PAPER",account)).items,[]);
        await db.query("insert into capability_grant values($1,$2,$3)",[org,account,cap]);
        const page=await service.capabilities(token,"PAPER",account);
        assert.ok(validateContract("CapabilityPage",page));assert.equal(page.items.length,1);
        assert.equal(page.items[0].executionEligible,false);
        await db.query("delete from account_grant where tenant_id=$1 and account_id=$2",[org,account]);
        assert.equal(await service.authorize(token,scope),false);
        await db.query("insert into account_grant values($1,$2,$3)",[org,account,uid]);

        // Polling session and grant status must never silently refresh the idle deadline.
        const idle=(await db.query("update web_session set idle_until=now()+interval '3 minutes' where token_hash=$1 returning idle_until",[hash(token)])).rows[0].idle_until;
        assert.ok(await service.readPassive(token));assert.ok(await service.authorize(token,scope));
        assert.deepEqual((await db.query("select idle_until from web_session where token_hash=$1",[hash(token)])).rows[0].idle_until,idle);
        const switched=await service.switchTenant(token,other,session.csrfToken);
        assert.equal(switched.session.userId,otherUid);
        assert.equal(switched.session.expiresAt,session.expiresAt);
        assert.notEqual(switched.session.csrfToken,session.csrfToken);
        assert.equal(await service.read(token),null);
        assert.equal(await service.authorize(switched.token,scope),false);
        await service.revoke(switched.token,switched.session.csrfToken);
        assert.equal(await service.read(switched.token),null);
        for(const column of ["idle_until","expires_at"]){
            const issued=await service.issue("fixture",subject,org);
            await db.query("update web_session set "+column+"=now()-interval '1 second' where token_hash=$1",[hash(issued.token)]);
            assert.equal(await service.readPassive(issued.token),null);assert.equal(await service.authorize(issued.token,scope),false);
        }
        const issued=await service.issue("fixture",subject,org);
        await db.query("update member set state='revoked' where tenant_id=$1 and user_id=$2",[org,uid]);
        assert.equal(await service.read(issued.token),null);
        await assert.rejects(service.issue("fixture",subject,org),/forbidden/);
    }finally {await Promise.all([service.close(),db.end()]);}
});
test("identity service role lacks financial and foreign-database access",async()=>{
    const config={host:"127.0.0.1",port:Number(process.env.B03_PORT),user:"ta_paper_identity",password:process.env.B04_PAPER_PASSWORD,ssl:false};
    const client=new Client({...config,database:"ta_paper"});
    try {await client.connect();
        for(const query of ["select * from ta.account","select * from ta.journal","update ta.account_grant set user_id=user_id","set role ta_paper_directory"])
            await assert.rejects(client.query(query),{code:"42501"});
    }finally {await client.end();}
    const foreign=new Client({...config,database:"ta_backtest"});
    try {await assert.rejects(foreign.connect(),{code:"42501"});}finally {await foreign.end();}
});
