import {privatePaperConnection} from "../staging/database.js";
import {createHash, randomBytes, timingSafeEqual} from "node:crypto";
import {Pool, type PoolClient} from "pg";
import {validateContract} from "../contracts/validation.js";

export interface Session {
    tenantId:string; userId:string; sessionRevision:string; expiresAt:string;
    csrfToken:string; permissions:string[];
}
export interface SessionScope {tenantId:string; accountId:string; mode:string}
type Mode = "PAPER"|"BACKTEST";
interface RecordRow {
    issuer:string; subject:string; tenant_id:string; user_id:string; revision:string; expires_at:Date;
}

const digest=(value:string)=>createHash("sha256").update(value).digest();
const csrfFor=(token:string)=>digest("csrf-v1:"+token).toString("base64url");
const validToken=(token:unknown): token is string => typeof token==="string" && /^[A-Za-z0-9_-]{43}$/.test(token);

export type SessionAuthorityPolicy={allowFixture:boolean;namedWorkspaces?:boolean;permissions:(row:Readonly<RecordRow>)=>readonly string[]|Promise<readonly string[]>};
export function createSessionAuthority(env:NodeJS.ProcessEnv, streamEnabled=false, fixturePermissions:readonly string[]=[], policy?:SessionAuthorityPolicy) {
    const host=env.B03_HOST,port=Number(env.B03_PORT);
    const remote=privatePaperConnection(env);
    if(!remote && host!=="127.0.0.1" || !Number.isInteger(port) || port<1 || port>65535)
        throw Error("Invalid identity database binding");
    const poolFor=(mode:Mode)=>{
        const database="ta_"+mode.toLowerCase(), password=env["B04_"+mode+"_PASSWORD"];
        if(!password || password.length<32) throw Error("Missing identity service credential");
        const pool=new Pool({host,port,database,user:database+"_identity",password,max:4,
            idleTimeoutMillis:15000,connectionTimeoutMillis:4000,ssl:false,...remote,
            options:"-c search_path=pg_catalog -c statement_timeout=5s -c idle_in_transaction_session_timeout=10s"});
        pool.on("error",()=>console.error("Identity connection lost"));
        return pool;
    };
    const pools={PAPER:poolFor("PAPER"),BACKTEST:remote?undefined:poolFor("BACKTEST")};
    return createSessionAuthorityFromPools(pools,streamEnabled,fixturePermissions,policy);
}
// Trusted pool injection only; keeps the existing session lifecycle and
// authorization semantics. Staged split composition supplies its separately
// verified fixed API roles, never maps passwords to old B04 names.
export function createSessionAuthorityFromPools(pools:{PAPER:Pool;BACKTEST?:Pool},streamEnabled=false,fixturePermissions:readonly string[]=[],policy?:SessionAuthorityPolicy){
    const permissions=["catalog.read","account.read",...(streamEnabled?["stream.read"]:[])];
    async function admit(row:RecordRow){if(policy){if(!policy.allowFixture&&row.issuer==="fixture")throw Error("unauthorized");await policy.permissions(row);}}
    const session=async(row:RecordRow,token:string):Promise<Session>=>{
        await admit(row);
        if(policy&&!policy.allowFixture&&row.issuer==="fixture")throw Error("unauthorized");
        return ({
        tenantId:row.tenant_id,userId:row.user_id,sessionRevision:row.revision,
        expiresAt:row.expires_at.toISOString(),csrfToken:csrfFor(token),permissions:[...permissions,...(policy?await policy.permissions(row):row.issuer==="fixture"?fixturePermissions:[])]
    });};
    const boundPool=(mode:string)=>{
        if(mode!=="PAPER" && mode!=="BACKTEST") throw Error("forbidden");
        if (!pools[mode]) throw Error("forbidden");
        return pools[mode];
    };
    async function transaction<T>(work:(client:PoolClient)=>Promise<T>) {
        const client=await pools.PAPER.connect();
        let discard=false;
        try {
            await client.query("begin");
            const result=await work(client);
            await client.query("commit");
            return result;
        } catch(error) {
            try {await client.query("rollback");} catch {discard=true;}
            throw error;
        } finally {client.release(discard);}
    }
    async function current(token:string, db:Pool|PoolClient=pools.PAPER, touch=true) {
        if(!validToken(token)) return null;
        if(policy&&touch)await current(token,db,false);
        // Bind the stored subject AND membership ID. Remapping/revocation invalidates existing sessions.
        const predicate=`where token_hash=$1 and idle_until>clock_timestamp() and expires_at>clock_timestamp()
          and exists(select 1 from ta.identity_memberships(s.issuer,s.subject) m
              where (m.tenant_id,m.user_id)=(s.tenant_id,s.user_id))`;
        const query=touch ? `update ta.web_session s
          set idle_until=least(s.expires_at,clock_timestamp()+interval '30 minutes') ${predicate} returning s.*` :
          `select s.* from ta.web_session s ${predicate}`;
        const result=await db.query<RecordRow>(query,[digest(token)]);
        const row=result.rows[0];if(row)await admit(row);return row??null;
    }
    async function requireSession(token:string,db:Pool|PoolClient=pools.PAPER) {
        const row=await current(token,db);
        if(!row) throw Error("unauthorized");
        return row;
    }
    async function insert(client:PoolClient,issuer:string,subject:string,tenantId:string,previous?:RecordRow) {
        if(!validateContract("Id",tenantId)) throw Error("forbidden");
        const token=randomBytes(32).toString("base64url");
        const result=await client.query<RecordRow>(`insert into ta.web_session
          (token_hash,tenant_id,user_id,issuer,subject,revision,expires_at,idle_until)
          select $1,tenant_id,user_id,$2,$3,$5::bigint+1,
            coalesce($6::timestamptz,clock_timestamp()+interval '8 hours'),
            least(clock_timestamp()+interval '30 minutes',coalesce($6::timestamptz,'infinity'))
          from ta.identity_memberships($2,$3) where tenant_id=$4 returning *`,
          [digest(token),issuer,subject,tenantId,previous?.revision??"0",previous?.expires_at??null]);
        if(!result.rows[0]) throw Error("forbidden");
        return {token,session:await session(result.rows[0],token)};
    }
    function checkCsrf(token:string,csrf:string) {
        if(!validToken(token) || !validToken(csrf) || !timingSafeEqual(Buffer.from(csrfFor(token)),Buffer.from(csrf)))
            throw Error("forbidden");
    }
    async function visible(token:string,mode:string,wallet?:string,touch=true) {
        const pool=boundPool(mode), row=await current(token,pools.PAPER,touch);
        if(!row) throw Error("unauthorized");
        if(wallet!==undefined && !validateContract("Id",wallet)) throw Error("forbidden");
        const result=await pool.query(`select * from ta.identity_accounts($1,$2,$3)
            where $4::uuid is null or account_id=$4 order by account_id limit 201`,
            [row.issuer,row.subject,row.tenant_id,wallet??null]);
        if(result.rows.length>200) throw Error("page_limit");
        return {row,items:result.rows.map(a=>({
            scope:{tenantId:row.tenant_id,mode,accountId:a.account_id},providerId:a.provider_id,
            label:"Simulation account "+a.account_id,baseCurrency:a.base_ccy,positionMode:a.position_mode,
            state:a.state,version:a.version,permissions:[...permissions]
        }))};
    }
    return {
        // Trusted integration seam. The HTTP router must never accept issuer/subject claims from request bodies.
        issue:(issuer:string,subject:string,tenantId:string)=>transaction(c=>insert(c,issuer,subject,tenantId)),
        async read(token:string) { const r=await current(token); return r?session(r,token):null; },
        async readPassive(token:string) {const r=await current(token,pools.PAPER,false);return r?session(r,token):null;},
        async withSession<T>(token:string,expected:Session,work:()=>Promise<T>,paperAccount?:string) {
            return transaction(async client=>{
                if(!validToken(token)) throw Error("unauthorized");
                // This trusted callback waits on a separately bounded database
                // transaction. Keep the authority lock until it has finished.
                await client.query("set local idle_in_transaction_session_timeout=0");
                const result=await client.query<RecordRow>(`select s.* from ta.web_session s
                    where token_hash=$1 and idle_until>clock_timestamp() and expires_at>clock_timestamp()
                    and exists(select 1 from ta.identity_memberships(s.issuer,s.subject) m
                        where (m.tenant_id,m.user_id)=(s.tenant_id,s.user_id))
                    for share of s`,[digest(token)]);
                const row=result.rows[0];if(row)await admit(row);
                if(!row||row.tenant_id!==expected.tenantId||row.user_id!==expected.userId||row.revision!==expected.sessionRevision)
                    throw Error("unauthorized");
                const guard=await client.query<{ok:boolean}>(policy?"select ta.runtime_identity_fence($1,$2,$3,$4) as ok":"select ta.b11_identity_fence($1,$2,$3) as ok",policy?[row.tenant_id,row.user_id,row.issuer,row.subject]:[row.tenant_id,row.user_id,row.subject]);
                if(!guard.rows[0]?.ok) throw Error("unauthorized");
                const fresh=await session(row,token);
                if(expected.permissions.some(p=>!fresh.permissions.includes(p)))throw Error("unauthorized");
                if(paperAccount!==undefined){
                    if(!validateContract("Id",paperAccount)) throw Error("unauthorized");
                    const grant=await client.query(
                        "select 1 from ta.identity_accounts($1,$2,$3) where account_id=$4",
                        [row.issuer,row.subject,row.tenant_id,paperAccount]
                    );
                    if(grant.rowCount!==1) throw Error("unauthorized");
                }
                return work();
            });
        },
        async switchTenant(token:string,tenantId:string,csrf:string) {
            checkCsrf(token,csrf);
            return transaction(async c=>{
                const r=await requireSession(token,c);
                const next=await insert(c,r.issuer,r.subject,tenantId,r);
                await c.query("delete from ta.web_session where token_hash=$1",[digest(token)]);
                return next;
            });
        },
        async revoke(token:string,csrf:string) {
            checkCsrf(token,csrf);
            await transaction(async c=>{
                await requireSession(token,c);
                await c.query("delete from ta.web_session where token_hash=$1",[digest(token)]);
            });
        },
        async tenants(token:string) {
            const r=await requireSession(token);
            const result=await pools.PAPER.query(policy?.namedWorkspaces?
                "select * from ta.identity_workspace_labels($1,$2) order by tenant_id limit 201":
                "select tenant_id from ta.identity_memberships($1,$2) order by tenant_id limit 201",[r.issuer,r.subject]);
            if(result.rows.length>200) throw Error("page_limit");
            return {items:result.rows.map(t=>({tenantId:t.tenant_id,displayName:t.display_name??"Workspace "+t.tenant_id,state:"active"}))};
        },
        async accounts(token:string,mode:string) {return {items:(await visible(token,mode)).items};},
        async capabilities(token:string,mode:string,wallet?:string) {
            const {row,items}=await visible(token,mode,wallet);
            if(!items.length) throw Error("forbidden");
            const result=await boundPool(mode).query("select * from ta.identity_capabilities($1,$2,$3,$4) order by \"capabilityId\" limit 201",
                [row.issuer,row.subject,row.tenant_id,wallet??null]);
            if(result.rows.length>200) throw Error("page_limit");
            const page={items:result.rows};
            if(!validateContract("CapabilityPage",page)) throw Error("invalid_projection");
            return page;
        },
        async authorize(token:string,scope:SessionScope) {
            if(!validateContract("Scope",scope) || !["PAPER","BACKTEST"].includes(scope.mode)) return false;
            try {
                const {row,items}=await visible(token,scope.mode,scope.accountId,false);
                return row.tenant_id===scope.tenantId && items.length===1;
            } catch(error) {
                if(error instanceof Error && error.message==="unauthorized") return false;
                throw error;
            }
        },
        close:()=>Promise.all(Object.values(pools).map(pool=>pool?.end()))
    };
}
