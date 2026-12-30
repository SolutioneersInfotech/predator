import {randomUUID} from "node:crypto";
import {admin} from "../../db/scripts/admin.mjs";

// Each test owns its anchor and child wallets for the lifetime of this disposable DB.
// Keep append-only financial evidence intact instead of deleting prior tests' rows.
export async function isolatedContinuousAnchor(base) {
    const scope={...base,accountId:randomUUID()};
    const db=await admin("ta_paper");
    try {
        await db.query("begin");
        await db.query(`insert into ta.account(tenant_id,account_id,mode,provider_id,identity_fingerprint,position_mode,base_ccy,state)
            values($1,$2,'PAPER','fixture',encode(sha256(convert_to($2::uuid::text,'UTF8')),'hex'),'netted','USD','ready')`,
            [scope.tenantId,scope.accountId]);
        await db.query("insert into ta.account_grant values($1,$2,$3)",[scope.tenantId,scope.accountId,scope.memberId]);
        await db.query("insert into ta.b11_anchor values($1,$2,$3)",[scope.tenantId,scope.accountId,scope.memberId]);
        await db.query("commit");
        return scope;
    } catch(error) {
        await db.query("rollback");
        throw error;
    } finally {await db.end();}
}
