import {admin,modes} from "./admin.mjs";

for(const mode of modes) {
    const db=await admin("ta_"+mode.toLowerCase());
    try {
        await db.query("begin");
        for(const [tenant,member,suffix] of [["1","2","1"],["5","6","2"]]) {
            const actor="00000000-0000-4000-8000-00000000000";
            const wallet=(mode==="PAPER"?"b1100000":"b1110000")+"-0000-4000-8000-00000000000"+suffix;
            const cap=(mode==="PAPER"?"b1120000":"b1130000")+"-0000-4000-8000-000000000001";
            await db.query(`insert into ta.account(tenant_id,account_id,mode,provider_id,identity_fingerprint,position_mode,base_ccy,state)
                values($1,$2,$3,'fixture',encode(sha256(convert_to($2::uuid::text,'UTF8')),'hex'),'netted','USD','ready') on conflict do nothing`,
                [actor+tenant,wallet,mode]);
            await db.query("insert into ta.account_grant values($1,$2,$3) on conflict do nothing",[actor+tenant,wallet,actor+member]);
            await db.query("insert into ta.b11_anchor values($1,$2,$3) on conflict do nothing",[actor+tenant,wallet,actor+member]);
            await db.query(`insert into ta.capability values($1,'fixture',$2,'a0500000-0000-4000-8000-000000000002',
                'b11.synthetic-spot',1,'verified','{"origin":"SIMULATED","dataEligible":true,"timeframes":["1d"]}',repeat('b',64)) on conflict do nothing`,[cap,mode]);
            await db.query("insert into ta.capability_grant values($1,$2,$3) on conflict do nothing",[actor+tenant,wallet,cap]);
        }
        await db.query("commit");
    } finally {await db.end();}
}
