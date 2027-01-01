import {candleStrategies} from "../strategy/candleSignals.js";
import type { AdmissionEvidence, Journal } from "./dailyLoss.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import type {
  BotState,
  BrokerState,
  TestnetBotReport,
  TestnetBrokerStatus,
  TestnetScope,
} from "./service.js";

const LOCK_DOMAIN = 1542001;

export type StoredBrokerRecord = {
  tenantId: string;
  memberId: string;
  encryptedCredentials: Buffer;
  accountHint: string;
  venueUserId: string | null;
  generation: string;
  state: BrokerState;
  lastVerifiedAt: string | null;
  lastError: string | null;
  snapshot: TestnetBrokerStatus | null;
};

export type StoredBotRecord = {
  id: string;
  tenantId: string;
  memberId: string;
  revision: number;
  state: BotState;
  instrumentId: string;
  symbol: string;
  strategyId: string;
  frame: string;
  positionSize: string;
  maxPositionSize: string;
  maxDailyLoss: string;
  stopLossPct: string;
  takeProfitPct: string;
  leverage: string;
  cumulativeLoss: string;
  stopPending?: boolean;
  lastSignal: { action: string; reason: string; at: string } | null;
  lastError: string | null;
};

export type StoredIntentRecord = {
  clientId: string;
  botId: string;
  tenantId: string;
  memberId: string;
  instrumentId: string;
  terms: {
    action: "open" | "close";
    product: string;
    side: "buy" | "sell";
    size: number;
    limit: string | null;
    candleClose?: number;
    riskBasis?: AdmissionEvidence;
  };
  reservation: string;
  state:
    | "submitting"
    | "acknowledged"
    | "canceling"
    | "unknown"
    | "observed_working"
    | "observed_filled"
    | "observed_canceled"
    | "observed_rejected"
    | "not_dispatched"
    | "discrepancy";
  venueOrderId: string | null;
};

export class TestnetBusyError extends Error {
  constructor() {
    super("TESTNET account/instrument execution is currently locked.");
  }
}

export function createTestnetPool(env: NodeJS.ProcessEnv): Pool {
  if (env.B03_HOST !== "127.0.0.1" || !/^\d+$/.test(env.B03_PORT ?? "")) {
    throw Error("TESTNET PostgreSQL requires explicit loopback B03_HOST=127.0.0.1 and B03_PORT.");
  }
  const password = env.B10_OPERATOR_PASSWORD;
  const user = "ta_paper_operator";
  if (!password || password.length < 24) {
    throw Error("TESTNET PostgreSQL requires B10_OPERATOR_PASSWORD.");
  }
  return new Pool({
    host: env.B03_HOST,
    port: Number(env.B03_PORT),
    database: "ta_paper",
    user,
    password,
    max: 6,
    connectionTimeoutMillis: 3000,
    query_timeout: 5000,
  });
}

function lockKey(scope: TestnetScope, instrumentId: string, venue?: string | null): number {
  return createHash("sha256")
    .update(venue ? `delta-india:india-testnet:${venue}` : `unverified:${scope.tenantId}:${scope.memberId}:${instrumentId}`)
    .digest()
    .readInt32BE();
}

export class TestnetCommandConflict extends Error {}
export class TestnetFillScopeError extends Error {
  constructor(){super("testnet_fill_scope_mismatch");}
}
export class TestnetEventScopeError extends Error { constructor(){super("testnet_event_scope_mismatch");} }
export class TestnetEventStaleError extends Error { constructor(){super("testnet_event_stale");} }
export type ScopedEventState="unknown"|"discrepancy"|"acknowledged"|"observed_working"|"observed_filled"|"observed_canceled";
export class TestnetStopDisconnectedError extends Error {}
export class TestnetDeploymentDrainError extends Error {
  constructor(){super("TESTNET entry admission is paused for deployment.");}
}


export type RetirementWitness=(tx:string,proof:Record<string,unknown>)=>Promise<void>;
export function createPostgresTestnetStore(pool: Pool,apiEnv?:NodeJS.ProcessEnv,options?:Readonly<{retirementAttestation:"narrow"}>) {
  const narrow=options?.retirementAttestation==="narrow";
  if(options!==undefined&&(!narrow||apiEnv!==undefined))throw Error("Dedicated retirement attestation configuration required");
  // Only the standard API can attest. No TESTNET table access for identity.
  const identity=apiEnv?.B04_PAPER_PASSWORD && apiEnv.B03_HOST==="127.0.0.1" ?
    new Pool({host:"127.0.0.1",port:Number(apiEnv.B03_PORT),database:"ta_paper",user:"ta_paper_identity",
      password:apiEnv.B04_PAPER_PASSWORD,max:1,connectionTimeoutMillis:3000,query_timeout:5000}) : null;
  identity?.on("error",()=>console.error("Retirement identity connection lost"));
  const transaction = new AsyncLocalStorage<PoolClient>();
  const lockedConnection = new AsyncLocalStorage<PoolClient>();
  // This is a witnessed session lock, not a durable ownership epoch. Never
  // let an inherited async context outlive its lock callback.
  type ExecutionLock={tenantId:string;memberId:string;venue:string|null;active:boolean;pending:Promise<void>|null};
  const executionLock = new AsyncLocalStorage<ExecutionLock>();
  const db = () => transaction.getStore() ?? lockedConnection.getStore() ?? pool;
  async function persistIntent(intent: Omit<StoredIntentRecord,"state"|"venueOrderId">,
      mayDispatch:()=>Promise<boolean>,generation?:string,riskDay?:string,strictLock?:ExecutionLock):Promise<void>{
    const held = lockedConnection.getStore();
    const db = held ?? await pool.connect();
    try {
      await db.query("begin");
      if(strictLock&&!strictLock.active)throw new TestnetBusyError();
      // The administrator's exclusive fence update serializes with this
      // shared singleton lock through COMMIT. A previously journaled entry
      // remains an unresolved intent; a post-fence entry cannot be journaled.
      // Only independent mark-based protective exits bypass candle gates.
      const scheduled = intent.terms.action==="open" || intent.terms.candleClose!==undefined;
      if(scheduled){
        const gate=await db.query<{allowed:boolean}>("select ta_testnet.release_entry_allowed() as allowed");
        if(gate.rows[0]?.allowed!==true)throw new TestnetDeploymentDrainError();
      }
      if (generation !== undefined) {
        // Serialize durable admission with the scoped stop mutation. The
        // scheduler's venue lock also excludes credential rotation.
        const claim = strictLock!==undefined
          ? await db.query(`select b.id from ta_testnet.bot b join ta_testnet.broker_account a using(tenant_id,member_id)
            where b.tenant_id=$1 and b.member_id=$2 and b.id=$3 and b.instrument_id=$4
              and b.state='running' and not b.stop_pending and a.state='connected'
              and a.generation::text=$5 and a.verified_venue_id=$6
            for update of b for share of a`,[intent.tenantId,intent.memberId,intent.botId,intent.instrumentId,generation,strictLock.venue])
          : await db.query(`select id from ta_testnet.bot
          where tenant_id=$1 and member_id=$2 and id=$3 and state='running' and not stop_pending
          for update`, [intent.tenantId,intent.memberId,intent.botId]);
        if (claim.rowCount !== 1 || !(await transaction.run(db,
            mayDispatch))) throw new TestnetBusyError();
      }
      if(generation!==undefined && scheduled){
        const gate=await db.query(`select 1 from ta_testnet.daily_risk_day r
          join ta_testnet.broker_account a using(tenant_id,member_id)
          where r.bot_id=$1 and r.tenant_id=$2 and r.member_id=$3 and r.utc_day=$4::date
            and r.state='clear' and r.utc_day=(clock_timestamp() at time zone 'UTC')::date
            and a.generation=$5 and a.verified_venue_id=$6`,
          [intent.botId,intent.tenantId,intent.memberId,riskDay??null,generation,intent.terms.riskBasis?.venueUserId??null]);
        if(gate.rowCount!==1 || intent.terms.riskBasis?.generation!==generation)throw new TestnetBusyError();
      }
      await db.query(
        `insert into ta_testnet.intent (client_id, bot_id, tenant_id, member_id, instrument_id, terms, reservation, state)
         values ($1, $2, $3, $4, $5, $6, $7, 'submitting')`,
        [intent.clientId, intent.botId, intent.tenantId, intent.memberId, intent.instrumentId, JSON.stringify(intent.terms), intent.reservation],
      );
      await db.query(
        "insert into ta_testnet.event (client_id, kind, facts) values ($1, 'submitting', $2)",
        [intent.clientId, JSON.stringify(intent.terms)],
      );
      if(strictLock&&!strictLock.active)throw new TestnetBusyError();
      await db.query("commit");
    } catch (error) {
      await db.query("rollback").catch(() => {});
      throw error;
    } finally {
      if (!held) db.release();
    }
  }

  return {
    async admitRequest(kind:import('./quota.js').Priority,cooldown:number):Promise<boolean>{
      if(transaction.getStore())throw Error("Exchange request inside command transaction");
      const result=await db().query("select ta_testnet.admit_request($1,$2) as allowed",[kind,cooldown]);
      return result.rows[0]?.allowed===true;
    },
    async requestMetrics(){
      const result=await db().query("select admitted,denied,throttles,cooling,recent from ta_testnet.request_metrics");
      return result.rows[0];
    },
    async withCommand<T>(scope: TestnetScope, key: string, fingerprint: string, fn: () => Promise<T>, prepare?:()=>Promise<void>, fence?:(work:()=>Promise<T>)=>Promise<T>): Promise<T> {
      const params = [scope.tenantId, scope.memberId, key];
      // Fast replay before network I/O. The locked check below still decides concurrent races.
      if(prepare){
        const prior=await pool.query(fence
          ?"select fingerprint,response,response::text as response_text from ta_testnet.command_receipt where tenant_id=$1 and member_id=$2 and request_key=$3"
          :"select fingerprint,response from ta_testnet.command_receipt where tenant_id=$1 and member_id=$2 and request_key=$3",params);
        if(prior.rows[0]){
          const observed=prior.rows[0];
          // Staged authority fence also guards an existing receipt
          // and even a conflict result. A changed/deleted receipt cannot
          // fall into an unprepared mutation or cause a new venue read.
          if(fence&&(observed.fingerprint!==fingerprint||observed.response!==null)){
            return fence(async()=>{
              const {rows:[current]}=await pool.query(`select response from ta_testnet.command_receipt
                where tenant_id=$1 and member_id=$2 and request_key=$3 and fingerprint=$4
                  and response is not distinct from $5::jsonb`,
                // Compare database JSONB bytes semantically, not a JS
                // number-parsed/re-serialized approximation.
                [...params,observed.fingerprint,observed.response_text]);
              if(!current||observed.fingerprint!==fingerprint||current.response===null)throw new TestnetCommandConflict();
              return current.response;
            });
          }
          if(observed.fingerprint!==fingerprint)throw new TestnetCommandConflict();
          if(observed.response!==null)return observed.response;
        }
        await prepare();
      }
      const commit=async()=>{
      const client = await pool.connect();
      try {
        await client.query("begin");
        await client.query(
          "insert into ta_testnet.command_receipt values ($1,$2,$3,$4,null) on conflict do nothing",
          [...params, fingerprint]);
        const {rows:[receipt]} = await client.query(
          "select fingerprint,response from ta_testnet.command_receipt where tenant_id=$1 and member_id=$2 and request_key=$3 for update", params);
        if (receipt.fingerprint !== fingerprint) throw new TestnetCommandConflict();
        const response = receipt.response ?? await transaction.run(client, fn);
        if (receipt.response === null) await client.query(
          "update ta_testnet.command_receipt set response=$4 where tenant_id=$1 and member_id=$2 and request_key=$3",
          [...params, JSON.stringify(response)]);
        await client.query("commit");
        return response;
      } catch (error) {
        await client.query("rollback").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
      };
      return fence?fence(commit):commit();
    },

    async withLock<T>(scope: TestnetScope, instrumentId: string, fn: (db: PoolClient) => Promise<T>, venue?: string): Promise<T> {
      const account = venue ?? (await this.getBroker(scope))?.venueUserId;
      const key = lockKey(scope, instrumentId, account);
      const tx = transaction.getStore();
      if (tx) {
        const result = await tx.query("select pg_try_advisory_xact_lock($1,$2) as locked", [LOCK_DOMAIN,key]);
        if (!result.rows[0].locked) throw new TestnetBusyError();
        return fn(tx);
      }
      const db = await pool.connect();
      let locked = false;
      try {
        const res = await db.query<{ locked: boolean }>(
          "select pg_try_advisory_lock($1, $2) as locked",
          [LOCK_DOMAIN, key],
        );
        locked = Boolean(res.rows[0]?.locked);
        if (!locked) throw new TestnetBusyError();
        const context:ExecutionLock={tenantId:scope.tenantId,memberId:scope.memberId,venue:account??null,active:true,pending:null};
        try{return await lockedConnection.run(db,()=>executionLock.run(context,()=>fn(db)));}
        finally{
          context.active=false;
          // An unawaited admission cannot race session unlock/release. If
          // already committing, preserve possible durable unresolved receipt.
          await context.pending?.catch(()=>{});
        }
      } finally {
        if (locked) {
          await db.query("select pg_advisory_unlock($1, $2)", [LOCK_DOMAIN, key]).catch(() => {});
        }
        db.release(true);
      }
    },

    async getBroker(scope: TestnetScope): Promise<StoredBrokerRecord | null> {
      const res = await db().query<{
        tenant_id: string;
        member_id: string;
        encrypted_credentials: Buffer;
        account_hint: string;
        verified_venue_id: string | null;
        generation: string;
        state: BrokerState;
        last_verified_at: Date | null;
        last_error: string | null;
        snapshot: TestnetBrokerStatus | null;
      }>(
        `select tenant_id::text, member_id::text, encrypted_credentials, account_hint,
                verified_venue_id, generation::text, state, last_verified_at, last_error, snapshot
           from ta_testnet.broker_account
          where tenant_id = $1 and member_id = $2`,
        [scope.tenantId, scope.memberId],
      );
      const r = res.rows[0];
      if (!r) return null;
      return {
        tenantId: r.tenant_id,
        memberId: r.member_id,
        encryptedCredentials: r.encrypted_credentials,
        accountHint: r.account_hint,
        venueUserId: r.verified_venue_id,
        generation: r.generation,
        state: r.state,
        lastVerifiedAt: r.last_verified_at ? r.last_verified_at.toISOString() : null,
        lastError: r.last_error,
        snapshot: r.snapshot,
      };
    },

    async upsertBroker(record: StoredBrokerRecord, expectedGeneration: string): Promise<boolean> {
      const result = await db().query(
        `insert into ta_testnet.broker_account
          (tenant_id, member_id, provider, environment, encrypted_credentials, account_hint, verified_venue_id, state, last_verified_at, last_error, snapshot)
         select $1::uuid,$2::uuid,'delta-india','india-testnet',$3,$4,$5,$6,$7,$8,$9
         where ta_testnet.release_entry_allowed() and ($10::bigint = 0 or exists (
           select 1 from ta_testnet.broker_account where tenant_id=$1 and member_id=$2 and generation=$10
         ))
         on conflict (tenant_id, member_id) do update set
          encrypted_credentials=excluded.encrypted_credentials, account_hint=excluded.account_hint,
          verified_venue_id=excluded.verified_venue_id, state=excluded.state,
          last_verified_at=excluded.last_verified_at, last_error=excluded.last_error, snapshot=excluded.snapshot,
          generation=ta_testnet.broker_account.generation+1, updated_at=clock_timestamp()
         where ta_testnet.broker_account.generation=$10
           and (ta_testnet.broker_account.verified_venue_id is null
             or ta_testnet.broker_account.verified_venue_id=excluded.verified_venue_id)`,
        [record.tenantId, record.memberId, record.encryptedCredentials, record.accountHint, record.venueUserId,
          record.state, record.lastVerifiedAt, record.lastError, record.snapshot, expectedGeneration]
      );
      return result.rowCount === 1;
    },

    async refreshBroker(record: StoredBrokerRecord): Promise<boolean> {
      const result = await db().query(
        `update ta_testnet.broker_account set state=$5,last_verified_at=$6,last_error=$7,snapshot=$8,
            updated_at=clock_timestamp()
          where tenant_id=$1 and member_id=$2 and generation=$3 and verified_venue_id=$4 and state<>'disconnected'`,
        [record.tenantId,record.memberId,record.generation,record.venueUserId,record.state,record.lastVerifiedAt,record.lastError,record.snapshot]);
      return result.rowCount === 1;
    },

    // Only a verified flat account may lose its credentials. The caller
    // holds the exact canonical venue lock; no exchange I/O occurs here.
    async deleteBrokerVerified(scope:TestnetScope,expected:{venueUserId:string;generation:string;lastVerifiedAt:string;readStartedAt:number;snapshot:TestnetBrokerStatus},
      verifyJournal:(ids:readonly string[])=>Promise<boolean>):Promise<boolean>{
      const held=lockedConnection.getStore(),lock=executionLock.getStore();
      if(!held||!lock?.active||lock.pending||transaction.getStore()||lock.venue!==expected.venueUserId||
         lock.tenantId!==scope.tenantId||lock.memberId!==scope.memberId)throw new TestnetBusyError();
      const args=[scope.tenantId,scope.memberId,expected.generation,expected.venueUserId,expected.lastVerifiedAt,JSON.stringify(expected.snapshot),expected.readStartedAt];
      const apply=async()=>{
        let committed=false,commitAdmitted=false;
        try{
          // Stable MVCC evidence without locking account/bot rows during
          // expensive journal qualification. The canonical venue lock
          // excludes legitimate journal writers, while urgent stop may
          // commit freely. A changed locked row then causes serialization
          // failure rather than admitting disconnect from an old snapshot.
          await held.query("begin isolation level repeatable read");
          if(!lock.active)throw new TestnetBusyError();
          if(!(await held.query("select attempt_sha is null as open from ta_testnet.release_admission where singleton")).rows[0]?.open)
            throw new TestnetDeploymentDrainError();
          const {rows:bots}=await held.query<{id:string;stop_pending:boolean;disposed:boolean}>(`select b.id::text,b.stop_pending,
            exists(select from ta_testnet.retirement r where r.bot_id=b.id) as disposed
            from ta_testnet.bot b where (b.tenant_id,b.member_id)=($1,$2) order by b.id
            limit 65`,args.slice(0,2));
          if(bots.length>64||bots.some(b=>b.stop_pending))return false;
          const {rows:[proof]}=await held.query(`select not exists(
            select from ta_testnet.intent i join ta_testnet.bot b on b.id=i.bot_id
              where ((i.tenant_id,i.member_id)=($1,$2) or (b.tenant_id,b.member_id)=($1,$2))
                and ((i.tenant_id,i.member_id,i.instrument_id) is distinct from (b.tenant_id,b.member_id,b.instrument_id)
                  or i.state not in ('observed_filled','observed_canceled','observed_rejected','not_dispatched'))
            union all select from ta_testnet.fill f join ta_testnet.intent i using(client_id)
              join ta_testnet.bot b on b.id=f.bot_id
              where ((i.tenant_id,i.member_id)=($1,$2) or (b.tenant_id,b.member_id)=($1,$2))
                and f.bot_id<>i.bot_id
            union all select from ta_testnet.retirement r join ta_testnet.bot b on b.id=r.bot_id
              where ((r.tenant_id,r.member_id)=($1,$2) or (b.tenant_id,b.member_id)=($1,$2))
                and ((r.tenant_id,r.member_id,r.instrument) is distinct from (b.tenant_id,b.member_id,b.instrument_id)
                  or r.venue<>$3)
            union all select from ta_testnet.intent i
              where (i.tenant_id,i.member_id)=($1,$2) and i.venue_order_id is not null
              group by case when i.venue_order_id ~ '^[0-9]{1,20}$'
                then coalesce(nullif(ltrim(i.venue_order_id,'0'),''),'0') else i.venue_order_id end
              having count(*)>1
            union all select from ta_testnet.fill f join ta_testnet.bot b on b.id=f.bot_id
              where (b.tenant_id,b.member_id)=($1,$2)
                and f.venue_id ~* '^([0-9a-f]{32}|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$'
              group by lower(replace(f.venue_id,'-','')) having count(*)>1
            ) as clean`,[scope.tenantId,scope.memberId,expected.venueUserId]);
          if(proof?.clean!==true||!await transaction.run(held,()=>verifyJournal(bots.filter(b=>!b.disposed).map(b=>b.id))))return false;
          // Only the bounded final commit holds exclusive broker/bot rows.
          // Keep a nonurgent disconnect from waiting behind an emergency.
          if(!lock.active)throw new TestnetBusyError();
          await held.query("set local lock_timeout='500ms'");
          await held.query("set local statement_timeout='1000ms'");
          const commitDeadline=performance.now()+1500;
          if(!(await held.query("select ta_testnet.release_entry_allowed() as allowed")).rows[0]?.allowed)
            throw new TestnetDeploymentDrainError();
          const account=await held.query(`select 1 from ta_testnet.broker_account
            where tenant_id=$1 and member_id=$2 and generation=$3 and verified_venue_id=$4
              and last_verified_at=$5 and state='connected' and last_error is null and snapshot=$6::jsonb
              and last_verified_at between clock_timestamp()-interval '15 seconds' and clock_timestamp()
              and to_timestamp($7::double precision/1000) between clock_timestamp()-interval '15 seconds' and last_verified_at
              and snapshot->>'state'='connected' and snapshot->'orders'='[]'
              and jsonb_typeof(snapshot->'positions')='array'
              and not exists(select from jsonb_array_elements(snapshot->'positions') p where coalesce(p->>'size','') !~ '^0([.]0+)?$')
            for update`,args);
          if(account.rowCount!==1)return false;
          const lockedBots=await held.query<{id:string;stop_pending:boolean}>(`select id::text,stop_pending from ta_testnet.bot
            where tenant_id=$1 and member_id=$2 order by id limit 65 for update`,args.slice(0,2));
          if(lockedBots.rows.length!==bots.length||lockedBots.rows.some((b,i)=>b.id!==bots[i]?.id||b.stop_pending)||
              performance.now()>commitDeadline)return false;
          // Repeat exact broker binding/freshness and pending state at the
          // credential write. The shared release fence lasts until commit.
          if(!lock.active)throw new TestnetBusyError();
          const result=await held.query(`update ta_testnet.broker_account a
            set state='disconnected',updated_at=clock_timestamp(),generation=generation+1,
              encrypted_credentials=''::bytea,account_hint='',snapshot=null,last_verified_at=null,last_error=null
            where tenant_id=$1 and member_id=$2 and generation=$3 and verified_venue_id=$4
              and last_verified_at=$5 and snapshot=$6::jsonb and state='connected' and last_error is null
              and last_verified_at between clock_timestamp()-interval '15 seconds' and clock_timestamp()
              and to_timestamp($7::double precision/1000) between clock_timestamp()-interval '15 seconds' and last_verified_at
              and not exists(select from ta_testnet.bot b where (b.tenant_id,b.member_id)=(a.tenant_id,a.member_id) and b.stop_pending)
              and not exists(select from ta_testnet.intent i where (i.tenant_id,i.member_id)=(a.tenant_id,a.member_id)
                and i.state not in ('observed_filled','observed_canceled','observed_rejected','not_dispatched'))`,args);
          if(result.rowCount!==1)return false;
          await held.query(`update ta_testnet.bot set state='stopped',updated_at=clock_timestamp(),revision=revision+1
            where tenant_id=$1 and member_id=$2 and state in ('running','paused')`,args.slice(0,2));
          if(!lock.active)throw new TestnetBusyError();
          if(performance.now()>commitDeadline)return false;
          // A failed or lost COMMIT acknowledgment cannot prove the
          // credentials remain connected; surface an unknown outcome, then
          // require an explicit, currently authorized repeat.
          commitAdmitted=true;
          await held.query("commit");committed=true;
          return true;
        }catch(error){
          if(!commitAdmitted&&["40001","55P03","57014"].includes((error as {code?:string}).code??""))return false;
          throw error;
        }finally{
          if(!committed)await held.query("rollback").catch(()=>{});
        }
      };
      const pending=apply();
      // Same lock lifetime protection as intent admission.
      lock.pending=pending.then(()=>{},()=>{});
      try{return await pending;}finally{lock.pending=null;}
    },

    async listAllConnectedScopes(): Promise<StoredBrokerRecord[]> {
      const {rows} = await db().query<TestnetScope>(`select tenant_id as "tenantId",member_id as "memberId"
        from ta_testnet.broker_account where state<>'disconnected' and verified_venue_id is not null`);
      const records = await Promise.all(rows.map(scope => this.getBroker(scope)));
      return records.filter((record): record is StoredBrokerRecord => !!record && record.state !== "disconnected" && !!record.venueUserId);
    },

    async requestStop(scope: TestnetScope, id?: string): Promise<number> {
      const {rows:[result]} = await db().query<{disconnected:boolean;count:number}>(`with account as materialized (
        select state from ta_testnet.broker_account where tenant_id=$1 and member_id=$2 for share
      ), stopped as (
        update ta_testnet.bot set state='emergency_stopped',stop_pending=true,updated_at=clock_timestamp(),
          revision=revision+1,last_error='Emergency stop pending exchange reconciliation.'
          where tenant_id=$1 and member_id=$2 and ($3::uuid is null or id=$3)
            and not exists(select from account where state='disconnected') returning id
      ) select exists(select from account where state='disconnected') as disconnected,
          (select count(*)::int from stopped) as count`, [scope.tenantId,scope.memberId,id??null]);
      if(result?.disconnected)throw new TestnetStopDisconnectedError();
      return result?.count??0;
    },

    async finishStop(bot: StoredBotRecord, note: string, pending = false): Promise<void> {
      await db().query(`update ta_testnet.bot set stop_pending=$6,last_error=$5,updated_at=clock_timestamp()
        where tenant_id=$1 and member_id=$2 and id=$3 and revision=$4`,
        [bot.tenantId,bot.memberId,bot.id,bot.revision,note,pending]);
    },

    async hasOrders(scope: TestnetScope): Promise<boolean> {
      const {rows:[row]} = await db().query(
        "select exists(select 1 from ta_testnet.intent where tenant_id=$1 and member_id=$2) as found",
        [scope.tenantId,scope.memberId]);
      return row.found === true;
    },


    async entryAdmissionOpen(): Promise<boolean> {
      const {rows:[row]}=await db().query("select attempt_sha is null as open from ta_testnet.release_admission where singleton");
      return row?.open===true;
    },

    async mayDispatch(scope: TestnetScope, id: string, generation: string): Promise<boolean> {
      const {rows:[result]} = await db().query(`select exists(
        select 1 from ta_testnet.bot b join ta_testnet.broker_account a using (tenant_id,member_id)
        where b.id=$3 and b.tenant_id=$1 and b.member_id=$2 and b.state='running'
          and a.state='connected' and a.verified_venue_id is not null and a.generation=$4
          and not ta_testnet.instrument_blocked(b.tenant_id,b.member_id,b.instrument_id,b.symbol)
          and not exists(select 1 from ta_testnet.bot pending where
             (pending.tenant_id,pending.member_id)=(b.tenant_id,b.member_id) and pending.stop_pending)
      ) as allowed`, [scope.tenantId,scope.memberId,id,generation]);
      return result.allowed === true;
    },

    async cancelAttempted(clientId: string): Promise<boolean> {
      return (await db().query("select 1 from ta_testnet.event where client_id=$1 and kind='canceling' limit 1",[clientId])).rowCount === 1;
    },

    async listBots(scope: TestnetScope,filter:"active"|"archived"|"all"="active"): Promise<StoredBotRecord[]> {
      const res = await db().query<{
        id: string;
        tenant_id: string;
        member_id: string;
        revision: number;
        state: BotState;
        instrument_id: string;
        symbol: string;
        strategy_id: string;
        frame: string;
        position_size: string;
        max_position_size: string;
        max_daily_loss: string;
        stop_loss_pct: string;
        take_profit_pct: string;
        leverage: string;
        cumulative_loss: string;
        stop_pending: boolean;
        last_signal: { action: string; reason: string; at: string } | null;
        last_error: string | null;
      }>(
        `select id::text, tenant_id::text, member_id::text, revision, state, instrument_id, symbol,
                strategy_id, frame, position_size, max_position_size, max_daily_loss,
                stop_loss_pct, take_profit_pct, leverage, cumulative_loss, stop_pending, last_signal, last_error
           from ta_testnet.bot
          where tenant_id = $1 and member_id = $2
          ${await this.retirementInstalled() ? `and not exists(select from ta_testnet.retirement r where r.bot_id=bot.id and kind='delete')
            ${filter==="all"?"":(filter==="active"?"and not ":"and ")+"exists(select from ta_testnet.retirement r where r.bot_id=bot.id and kind='archive')"}` : ""}
          order by updated_at desc`,
        [scope.tenantId, scope.memberId],
      );
      return res.rows.map((r) => ({
        id: r.id,
        tenantId: r.tenant_id,
        memberId: r.member_id,
        revision: r.revision,
        state: r.state,
        instrumentId: r.instrument_id,
        symbol: r.symbol,
        strategyId: r.strategy_id,
        frame: r.frame,
        positionSize: r.position_size,
        maxPositionSize: r.max_position_size,
        maxDailyLoss: r.max_daily_loss,
        stopLossPct: r.stop_loss_pct,
        takeProfitPct: r.take_profit_pct,
        leverage: r.leverage,
        cumulativeLoss: r.cumulative_loss,
        stopPending: r.stop_pending,
        lastSignal: r.last_signal,
        lastError: r.last_error,
      }));
    },

    async getBot(scope: TestnetScope, id: string): Promise<StoredBotRecord | null> {
      const res = await db().query<{
        id: string;
        tenant_id: string;
        member_id: string;
        revision: number;
        state: BotState;
        instrument_id: string;
        symbol: string;
        strategy_id: string;
        frame: string;
        position_size: string;
        max_position_size: string;
        max_daily_loss: string;
        stop_loss_pct: string;
        take_profit_pct: string;
        leverage: string;
        cumulative_loss: string;
        stop_pending: boolean;
        last_signal: { action: string; reason: string; at: string } | null;
        last_error: string | null;
      }>(
        `select id::text, tenant_id::text, member_id::text, revision, state, instrument_id, symbol,
                strategy_id, frame, position_size, max_position_size, max_daily_loss,
                stop_loss_pct, take_profit_pct, leverage, cumulative_loss, stop_pending, last_signal, last_error
           from ta_testnet.bot
          where id = $1 and tenant_id = $2 and member_id = $3
            ${await this.retirementInstalled()?"and not exists(select from ta_testnet.retirement r where r.bot_id=bot.id and kind in ('archive','delete'))":""}`,
        [id, scope.tenantId, scope.memberId],
      );
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: r.id,
        tenantId: r.tenant_id,
        memberId: r.member_id,
        revision: r.revision,
        state: r.state,
        instrumentId: r.instrument_id,
        symbol: r.symbol,
        strategyId: r.strategy_id,
        frame: r.frame,
        positionSize: r.position_size,
        maxPositionSize: r.max_position_size,
        maxDailyLoss: r.max_daily_loss,
        stopLossPct: r.stop_loss_pct,
        takeProfitPct: r.take_profit_pct,
        leverage: r.leverage,
        cumulativeLoss: r.cumulative_loss,
        stopPending: r.stop_pending,
        lastSignal: r.last_signal,
        lastError: r.last_error,
      };
    },

    async insertBot(bot: StoredBotRecord): Promise<void> {
      const result=await db().query(
        `insert into ta_testnet.bot
          (id, tenant_id, member_id, revision, state, instrument_id, symbol, strategy_id, frame,
           position_size, max_position_size, max_daily_loss, stop_loss_pct, take_profit_pct,
           leverage, cumulative_loss, last_signal, last_error, updated_at)
         select $1::uuid,$2::uuid,$3::uuid,$4::integer,$5::text,$6::text,$7::text,$8::text,$9::text,
           $10::text,$11::text,$12::text,$13::text,$14::text,$15::text,$16::text,$17::jsonb,$18::text,clock_timestamp()
         where not $19::boolean or ta_testnet.release_entry_allowed()`,
        [
          bot.id,
          bot.tenantId,
          bot.memberId,
          bot.revision,
          bot.state,
          bot.instrumentId,
          bot.symbol,
          bot.strategyId,
          bot.frame,
          bot.positionSize,
          bot.maxPositionSize,
          bot.maxDailyLoss,
          bot.stopLossPct,
          bot.takeProfitPct,
          bot.leverage,
          bot.cumulativeLoss,
          bot.lastSignal ? JSON.stringify(bot.lastSignal) : null,
          bot.lastError,
          candleStrategies.some(s=>s.id===bot.strategyId),
        ],
      );
      if(result.rowCount!==1)throw new TestnetDeploymentDrainError();
    },

    async updateBot(bot: StoredBotRecord, expectedRevision?: number, admission?:{generation:string;venueUserId:string;observedAt:string}): Promise<boolean> {
      const params: unknown[] = [
        bot.id,
        bot.tenantId,
        bot.memberId,
        bot.revision,
        bot.state,
        bot.cumulativeLoss,
        bot.lastSignal ? JSON.stringify(bot.lastSignal) : null,
        bot.lastError,
      ];
      let sql = `update ta_testnet.bot
         set revision = $4, state = $5, cumulative_loss = $6, last_signal = $7, last_error = $8, updated_at = clock_timestamp()
       where id = $1 and tenant_id = $2 and member_id = $3 and not stop_pending and revision <= $4`;
      if (expectedRevision !== undefined) {
        params.push(expectedRevision);
        sql += ` and revision = $9`;
      }
      if(admission){
        const n=params.length;
        params.push(admission.generation,admission.venueUserId,admission.observedAt);
        // Serialize this explicit entry-state transition with release
        // admission and account replacement in the same database commit.
        sql += ` and ta_testnet.release_entry_allowed() and exists(select 1 from ta_testnet.broker_account a
          where a.tenant_id=$2 and a.member_id=$3 and a.state='connected'
            and a.generation::text=$${n+1} and a.verified_venue_id=$${n+2}
            and a.last_verified_at=$${n+3}::timestamptz for share)`;
      }
      const res = await db().query(sql, params);
      return (res.rowCount ?? 0) === 1;
    },

    async appendActivity(botId: string, scope: TestnetScope, event: string, detail: string): Promise<void> {
      await db().query(
        "insert into ta_testnet.activity (bot_id, tenant_id, member_id, event, detail) values ($1, $2, $3, $4, $5)",
        [botId, scope.tenantId, scope.memberId, event.slice(0, 64), detail.slice(0, 500)],
      );
    },

    // Start with a durable pending fence. A previously pending evaluation
    // is ambiguous after interruption, so no later caller may clear it.
    async beginDailyRiskEvaluation(bot: StoredBotRecord, day: string): Promise<"pending"|"halted"|null> {
      const result = await db().query<{state:"pending"|"halted"}>(
        `insert into ta_testnet.daily_risk_day as risk (bot_id,tenant_id,member_id,utc_day,state)
         select b.id,b.tenant_id,b.member_id,$4::date,
           case when exists(select 1 from ta_testnet.activity a where a.bot_id=b.id and
             a.tenant_id=b.tenant_id and a.member_id=b.member_id and a.event='daily_entry_halt' and a.detail=to_char($4::date,'YYYY-MM-DD'))
             then 'halted' else 'pending' end
         from ta_testnet.bot b where b.id=$1 and b.tenant_id=$2 and b.member_id=$3 and not b.stop_pending
         on conflict(bot_id,utc_day) do update set state=case
           when excluded.state='halted' or risk.state<>'clear' then 'halted' else 'pending' end
         where risk.tenant_id=excluded.tenant_id and risk.member_id=excluded.member_id
         returning state`,
        [bot.id,bot.tenantId,bot.memberId,day],
      );
      return result.rows[0]?.state??null;
    },

    async completeDailyRiskEvaluation(bot: StoredBotRecord, day: string, halt: boolean): Promise<boolean> {
      const result=await db().query(
        `update ta_testnet.daily_risk_day set state=$5 where bot_id=$1 and tenant_id=$2 and member_id=$3
          and utc_day=$4::date and state='pending'`,
        [bot.id,bot.tenantId,bot.memberId,day,halt?"halted":"clear"],
      );
      return result.rowCount===1;
    },

    // Read-only release evidence. A pending day is ambiguous after an
    // interrupted evaluation, just as beginDailyRiskEvaluation treats it.
    // Keep legacy halt activity and inconsistent identity evidence denied.
    async handoverRiskClear(bot: StoredBotRecord, day: string): Promise<boolean> {
      const {rows:[row]}=await db().query<{clear:boolean}>(`select
        not exists(select from ta_testnet.daily_risk_day d where d.bot_id=$1 and d.utc_day=$4::date and
          (d.state<>'clear' or (d.tenant_id,d.member_id) is distinct from ($2::uuid,$3::uuid)))
        and not exists(select from ta_testnet.activity a where a.bot_id=$1 and
          a.event='daily_entry_halt' and a.detail=to_char($4::date,'YYYY-MM-DD')) as clear`,
        [bot.id,bot.tenantId,bot.memberId,day]);
      return row?.clear===true;
    },

    async botEvidence(bot: StoredBotRecord) {
      const params = [bot.id, bot.tenantId, bot.memberId, bot.instrumentId];
      const scope = "i.bot_id=$1 and i.tenant_id=$2 and i.member_id=$3 and i.instrument_id=$4";
      const fills = await db().query<{facts:unknown}>(`select f.facts from ta_testnet.fill f
        join ta_testnet.intent i using(client_id,bot_id) where ${scope}
        order by f.recorded_at desc,f.venue_id limit 100`, params);
      const orders = await db().query<{venue_order_id:string}>(`select i.venue_order_id from ta_testnet.intent i
        where ${scope} and i.venue_order_id is not null order by i.created_at desc limit 100`, params);
      return {fills:fills.rows.map(f=>f.facts), ids:new Set(orders.rows.map(o=>o.venue_order_id))};
    },

    async listActivity(botId: string, limit = 20): Promise<TestnetBotReport["activity"]> {
      const res = await db().query<{ recorded_at: Date; event: string; detail: string }>(
        `select recorded_at, event, detail
           from ta_testnet.activity
          where bot_id = $1
          order by sequence desc
          limit $2`,
        [botId, limit],
      );
      return res.rows.reverse().map((r) => ({
        at: r.recorded_at.toISOString(),
        event: r.event,
        detail: r.detail,
      }));
    },

    async retirementInstalled(){
      return !!(await db().query("select to_regclass('ta_testnet.retirement') as installed")).rows[0].installed;
    },
    async hasDisposition(id:string){
      return !!(await db().query("select from ta_testnet.retirement where bot_id=$1",[id])).rowCount;
    },
    async instrumentBlocked(scope:TestnetScope,product:string,symbol:string){
      return (await db().query("select ta_testnet.instrument_blocked($1,$2,$3,$4) as blocked",
        [scope.tenantId,scope.memberId,product,symbol])).rows[0].blocked===true;
    },
    async retirementFacts(scope:TestnetScope,id:string,lock=false){
      const args=[scope.tenantId,scope.memberId,id];
      if(lock){
        await db().query("select generation from ta_testnet.broker_account where tenant_id=$1 and member_id=$2 for update",args.slice(0,2));
        await db().query("select id from ta_testnet.bot where tenant_id=$1 and member_id=$2 and id=$3 for update",args);
      }
      const {rows:[row]}=await db().query(`select
        ta_testnet.emergency_complete(b) as emergency_complete,
        exists(select from ta_testnet.retirement_admin where tenant_id=$1 and member_id=$2) as admin,
        exists(select from ta_testnet.owner_resolution where bot_id=b.id) as legacy,
        exists(select from ta_testnet.valid_owner_resolution v join ta_testnet.intent i using(client_id) where i.bot_id=b.id) as valid,
        exists(select from ta_testnet.activity where bot_id=b.id and event<>'created') as used,
        exists(select from ta_testnet.bot x where x.tenant_id=$1 and x.member_id=$2 and (x.state='running' or x.stop_pending)) as busy,
        exists(select from ta_testnet.intent i where i.tenant_id=$1 and i.member_id=$2
          and i.state not in ('observed_filled','observed_canceled','observed_rejected','not_dispatched') and i.client_id not in(select client_id from ta_testnet.valid_owner_resolution)) as pending,
        exists(select from ta_testnet.intent i where i.tenant_id=$1 and i.member_id=$2 and i.instrument_id=b.instrument_id and i.bot_id<>b.id) as shared,
        (select jsonb_agg(jsonb_build_object('kind',kind,'at',recorded_at,'generation',generation::text,'venue',venue,
             'instrument',instrument,'revision',revision) order by recorded_at)
           from ta_testnet.retirement where bot_id=b.id) as decisions,
        (select jsonb_agg(jsonb_build_object('client',i.client_id,'order',i.venue_order_id,'state',i.state,'terms',i.terms,
           'owned',(i.tenant_id,i.member_id,i.instrument_id)=(b.tenant_id,b.member_id,b.instrument_id),
           'localAbort',(select e.facts from ta_testnet.event e where e.client_id=i.client_id and e.kind='not_dispatched' order by sequence desc limit 1)) order by i.client_id)
           from ta_testnet.intent i where i.bot_id=b.id) as intents,
        (select jsonb_agg(jsonb_build_object('id',f.venue_id,'client',f.client_id,'facts',f.facts) order by f.venue_id)
           from ta_testnet.fill f where f.bot_id=b.id) as fills
        from ta_testnet.bot b where b.tenant_id=$1 and b.member_id=$2 and b.id=$3`,args);
      return row;
    },
    async retire(scope:TestnetScope,id:string,revision:string,generation:string,kind:string,evidence:object,witness?:RetirementWitness){
      if(narrow){
        // The witness can only attest an existing target withCommand transaction, never a pool-level SQL call.
        if(!witness||!transaction.getStore())throw Error("Dedicated retirement witness required");
        const {rows:[{tx}]}=await db().query("select pg_current_xact_id()::text tx");
        await witness(tx,evidence as Record<string,unknown>);
      }else if(witness)throw Error("Dedicated retirement attestation configuration required");
      else if(identity && transaction.getStore()){
        const {rows:[{tx}]}=await db().query("select pg_current_xact_id()::text tx");
        await identity.query("insert into ta.retirement_attestation values($1,sha256(convert_to($2::jsonb::text,'UTF8')))",[tx,evidence]);
      }
      await db().query("select ta_testnet.retire($1,$2,$3,$4,$5,$6,$7)",
        [scope.tenantId,scope.memberId,id,revision,generation,kind,evidence]);
    },
    async isQuarantined(id:string):Promise<boolean>{
      // The staged GET-only reader also runs before the additive migration.
      if(!(await db().query("select to_regclass('ta_testnet.owner_resolution') as installed")).rows[0].installed)return false;
      return (await db().query("select bot_id from ta_testnet.owner_resolution where bot_id=$1",[id])).rowCount===1;
    },

    // One statement sees only committed changes. No financial data or account
    // identifiers travel over the invalidation topic.
    async watermark(scope:TestnetScope){
      const {rows:[row]}=await db().query(`select
        (select updated_at::text from ta_testnet.broker_account where tenant_id=$1 and member_id=$2) broker,
        (select max(updated_at)::text from ta_testnet.bot where tenant_id=$1 and member_id=$2) bot,
        (select max(updated_at)::text from ta_testnet.intent where tenant_id=$1 and member_id=$2) intent,
        (select max(sequence)::text from ta_testnet.activity where tenant_id=$1 and member_id=$2) activity,
        (select max(recorded_at)::text from ta_testnet.fill f join ta_testnet.bot b on b.id=f.bot_id
          where b.tenant_id=$1 and b.member_id=$2) fill`,[scope.tenantId,scope.memberId]);
      return createHash("sha256").update(JSON.stringify(row)).digest("hex");
    },

    // B29 evidence access only. No credentials, mutation or recovery filter:
    // every scoped nonterminal intent is independently indexed, including
    // archived/deleted/quarantined bots; fresh terminal transitions may also qualify.
    async orderEvidenceAccount(scope:TestnetScope){
      const {rows:[r]}=await db().query<{
        tenantId:string;memberId:string;venueUserId:string|null;generation:string;state:BrokerState;
        lastVerifiedAt:Date|null;lastError:string|null;snapshot:TestnetBrokerStatus|null;
      }>(`select tenant_id::text as "tenantId",member_id::text as "memberId",verified_venue_id as "venueUserId",
        generation::text,state,last_verified_at as "lastVerifiedAt",last_error as "lastError",snapshot
        from ta_testnet.broker_account where tenant_id=$1 and member_id=$2`,[scope.tenantId,scope.memberId]);
      return r?{...r,lastVerifiedAt:r.lastVerifiedAt?.toISOString()??null}:null;
    },

    // Staged diagnostic only: include disposed peers and do not enumerate
    // unrelated bot details or mistake hidden history for exclusive ownership.
    async protectionCoveragePeerExists(scope:TestnetScope,product:string,botId:string):Promise<boolean>{
      const {rows:[row]}=await db().query(`select exists(select 1 from ta_testnet.bot
        where tenant_id=$1 and member_id=$2 and instrument_id=$3 and id<>$4) as peer`,
        [scope.tenantId,scope.memberId,product,botId]);
      return row?.peer!==false;
    },

    async orderEvidenceIndex(scope:TestnetScope,since:number){
      const {rows:[proof]}=await db().query(`select exists(
        select from ta_testnet.intent i join ta_testnet.bot b on b.id=i.bot_id
        where b.tenant_id=$1 and b.member_id=$2 and
          (i.tenant_id,i.member_id,i.instrument_id) is distinct from (b.tenant_id,b.member_id,b.instrument_id)
      ) as inconsistent`,[scope.tenantId,scope.memberId]);
      if(proof.inconsistent)throw Error("order evidence scope");
      const {rows}=await db().query<{tenantId:string;memberId:string;botId:string;product:string;clientId:string;state:string}>(`
        select tenant_id::text as "tenantId",member_id::text as "memberId",bot_id::text as "botId",
          instrument_id as product,client_id as "clientId",state from ta_testnet.intent
        where tenant_id=$1 and member_id=$2 and
          (state not in ('observed_filled','observed_canceled','observed_rejected','not_dispatched') or
          updated_at>=to_timestamp($3::double precision/1000))
        order by client_id limit 101`,[scope.tenantId,scope.memberId,since]);
      if(rows.length>100)throw Error("order evidence bound");
      return rows;
    },

    async recoveryBots(scope:TestnetScope):Promise<string[]>{
      // recordEvent advances updated_at even on inconclusive lookups.
      const result=await db().query(`select i.bot_id from ta_testnet.intent i join ta_testnet.bot b
        on (b.id,b.tenant_id,b.member_id)=(i.bot_id,i.tenant_id,i.member_id)
        where i.tenant_id=$1 and i.member_id=$2 and not b.stop_pending
        and i.state not in ('observed_filled','observed_canceled','observed_rejected','not_dispatched')
        and not exists(select from ta_testnet.owner_resolution r where r.bot_id=b.id)
        and not exists(select from ta_testnet.retirement r where r.bot_id=b.id)
        group by i.bot_id order by min(i.updated_at),i.bot_id limit 2`,[scope.tenantId,scope.memberId]);
      return result.rows.map(r=>r.bot_id);
    },

    async listUnresolvedIntents(botId: string): Promise<StoredIntentRecord[]> {
      const res = await db().query<{
        client_id: string;
        bot_id: string;
        tenant_id: string;
        member_id: string;
        instrument_id: string;
        terms: StoredIntentRecord["terms"];
        reservation: string;
        state: StoredIntentRecord["state"];
        venue_order_id: string | null;
      }>(
        `select client_id, bot_id::text, tenant_id::text, member_id::text, instrument_id, terms, reservation, state, venue_order_id
           from ta_testnet.intent
          where bot_id = $1
            and state not in ('observed_filled', 'observed_canceled', 'observed_rejected', 'not_dispatched')
          order by created_at asc`,
        [botId],
      );
      return res.rows.map((r) => ({
        clientId: r.client_id,
        botId: r.bot_id,
        tenantId: r.tenant_id,
        memberId: r.member_id,
        instrumentId: r.instrument_id,
        terms: r.terms,
        reservation: r.reservation,
        state: r.state,
        venueOrderId: r.venue_order_id,
      }));
    },

    // Called under the venue lock. Old intents predate the candle cursor.
    async entryRecorded(bot:StoredBotRecord, close:number, includeExits=false):Promise<boolean>{
      return (await db().query(`select 1 from ta_testnet.intent where bot_id=$1 and tenant_id=$2
        and member_id=$3 and instrument_id=$4 and (terms->>'action'='open' or $6::boolean)
        and coalesce((terms->>'candleClose')::bigint,floor(extract(epoch from created_at))) >= $5
        limit 1`,[bot.id,bot.tenantId,bot.memberId,bot.instrumentId,close,includeExits])).rowCount===1;
    },

    // Only the original placement response carried a code. Later lookup failures
    // (status alone) cannot establish a rejection. Never accept contrary evidence.
    async legacyMarginRejection(bot:StoredBotRecord, client:string){
      const {rows:[proof]}=await db().query(`select exists(select from pg_constraint where
          conrelid='ta_testnet.intent'::regclass and conname='intent_outcome_check') as migrated
        from ta_testnet.intent i where i.client_id=$1 and i.bot_id=$2 and i.tenant_id=$3
          and i.member_id=$4 and i.instrument_id=$5 and i.state='unknown' and i.venue_order_id is null
          and i.terms->>'action'='open' and not (i.terms ? 'candleClose') and i.terms->>'product'=i.instrument_id
          and not exists(select from ta_testnet.fill f where f.client_id=i.client_id)
          and (select e.kind='submitting' and e.facts=i.terms from ta_testnet.event e
            where e.client_id=i.client_id order by sequence limit 1)
          and (select e.kind='unknown' and e.facts='{"status":400,"code":"insufficient_margin"}'::jsonb
            from ta_testnet.event e where e.client_id=i.client_id order by sequence offset 1 limit 1)
          and not exists(select from (select kind,facts from ta_testnet.event where client_id=i.client_id
            order by sequence offset 2) later where (kind='unknown' and
              facts in ('{"status":400}'::jsonb,'{"status":404}'::jsonb)) is not true)`,
        [client,bot.id,bot.tenantId,bot.memberId,bot.instrumentId]);
      return proof ? (proof.migrated ? "verified" : "pre_migration") : null;
    },

    async recordMarginRejection(bot:StoredBotRecord,client:string,legacy:boolean){
      const note="Entry rejected by Delta TESTNET (insufficient_margin). Check available margin and position size. Existing exposure is unchanged by this rejection.";
      const result=await db().query(`with rejected as (
        update ta_testnet.intent i set state='observed_rejected', updated_at=clock_timestamp()
        where client_id=$1 and bot_id=$2 and tenant_id=$3 and member_id=$4 and instrument_id=$5
          and state=$6 and venue_order_id is null and terms->>'action'='open'
          and not exists(select from ta_testnet.fill f where f.client_id=i.client_id)
        returning client_id,bot_id,tenant_id,member_id
      ), evidence as (
        insert into ta_testnet.event(client_id,kind,facts)
        select client_id,'observed','{"rawState":"rejected","status":400,"code":"insufficient_margin"}'::jsonb from rejected
      ), notice as (
        update ta_testnet.bot b set last_error=$7,updated_at=clock_timestamp() from rejected r
        where b.id=r.bot_id and b.revision=$8 and not b.stop_pending and b.state<>'emergency_stopped'
          and ($6='submitting' or b.last_error='Order submission uncertain/rejected (insufficient_margin); reconciliation required.'
            or b.last_error='Paused on restart: unresolved order '||$1||'.')
      )
      insert into ta_testnet.activity(bot_id,tenant_id,member_id,event,detail)
        select bot_id,tenant_id,member_id,case when $6='unknown' then 'margin_rejection_verified' else 'entry_rejected' end,$7 from rejected`,
        [client,bot.id,bot.tenantId,bot.memberId,bot.instrumentId,legacy?"unknown":"submitting",note,bot.revision]);
      if(result.rowCount!==1)throw new TestnetBusyError();
      return note;
    },

    async countIntents(botId: string): Promise<number> {
      const res = await db().query<{ count: string }>(
        "select count(*)::text as count from ta_testnet.intent where bot_id = $1",
        [botId],
      );
      return Number(res.rows[0]?.count ?? "0");
    },

    // Only historical fixture/compatibility callers use this loose admission.
    async beginIntent(intent: Omit<StoredIntentRecord,"state"|"venueOrderId">,generation?:string,riskDay?:string):Promise<void>{
      return persistIntent(intent,()=>this.mayDispatch(intent,intent.botId,generation!),generation,riskDay);
    },

    // Live admission requires the current canonical account lock, matching
    // durable bot/product and exact connected broker generation.
    beginExecutionIntent(intent:Omit<StoredIntentRecord,"state"|"venueOrderId">,generation:string,riskDay?:string):Promise<void>{
      const lock=executionLock.getStore();
      // Snapshot the proposal before any validation or SQL await; later
      // caller mutation cannot alter the admitted tuple or stored terms.
      try{intent=structuredClone(intent);}catch{return Promise.reject(new TestnetBusyError());}
      if(!intent||!lockedConnection.getStore()||transaction.getStore()||!lock?.active||!lock.venue||lock.pending||
        lock.tenantId!==intent.tenantId||lock.memberId!==intent.memberId||
        typeof generation!=="string"||!(/^[1-9][0-9]{0,18}$/).test(generation)||
        !intent.terms||intent.terms.product!==intent.instrumentId||
        !/^[0-9a-f]{32}$/.test(intent.clientId)||
        !["open","close"].includes(intent.terms.action)||!["buy","sell"].includes(intent.terms.side)||
        !Number.isSafeInteger(intent.terms.size)||intent.terms.size<=0||intent.terms.limit!==null||
        intent.reservation!==String(intent.terms.size))return Promise.reject(new TestnetBusyError());
      const pending=persistIntent(intent,()=>this.mayDispatch(intent,intent.botId,generation),generation,riskDay,lock)
        .then(()=>{if(!lock.active)throw new TestnetBusyError();})
        .finally(()=>{lock.pending=null;});
      lock.pending=pending;
      return pending;
    },

    // Called only by the live process before any POST is attempted, under
    // the canonical venue lock. Never infer non-dispatch from venue absence.
    async recordNotDispatched(bot:StoredBotRecord, client:string, reason:"expired_before_dispatch"|"authorization_revoked"){
      if(!lockedConnection.getStore()||!["expired_before_dispatch","authorization_revoked"].includes(reason))throw new TestnetBusyError();
      const result=await db().query(`with aborted as (
        update ta_testnet.intent i set state='not_dispatched',updated_at=clock_timestamp()
        where client_id=$1 and bot_id=$2 and tenant_id=$3 and member_id=$4 and instrument_id=$5
          and state='submitting' and venue_order_id is null
          and jsonb_typeof(terms->'candleClose')='number' and terms->>'candleClose' ~ '^[1-9][0-9]{0,11}$'
          and (select count(*) from ta_testnet.event e where e.client_id=i.client_id)=1
          and exists(select from ta_testnet.event e where e.client_id=i.client_id and e.kind='submitting' and e.facts=i.terms)
          and not exists(select from ta_testnet.fill f where f.client_id=i.client_id)
        returning client_id
      ) insert into ta_testnet.event(client_id,kind,facts)
        select client_id,'not_dispatched',jsonb_build_object('localOutcome','not_dispatched','reason',$6::text) from aborted`,
        [client,bot.id,bot.tenantId,bot.memberId,bot.instrumentId,reason]);
      if(result.rowCount!==1)throw new TestnetBusyError();
    },

    // Runtime journal observation: exact scope plus expected prior receipt
    // under the existing venue lock. Never regress a terminal result after
    // a lost commit ACK or let a stale callback mutate another intent.
    async recordScopedEvent(scope:TestnetScope,botId:string,product:string,clientId:string,
      expectedState:StoredIntentRecord["state"],expectedVenueOrderId:string|null,
      kind:"unknown"|"observed",nextState:ScopedEventState,facts?:unknown,venueOrderId?:string|null):Promise<void>{
      if(!(kind==="unknown"&&["unknown","discrepancy"].includes(nextState)||
           kind==="observed"&&["acknowledged","observed_working","observed_filled","observed_canceled"].includes(nextState)))
        throw Error("testnet_event_invalid_transition");
      const {rows:[result]}=await db().query<{bound:boolean;inserted:boolean}>(`with bound as materialized (
        select i.client_id from ta_testnet.intent i join ta_testnet.bot b
          on (b.id,b.tenant_id,b.member_id,b.instrument_id)=(i.bot_id,i.tenant_id,i.member_id,i.instrument_id)
        where (i.client_id,i.bot_id,i.tenant_id,i.member_id,i.instrument_id)=($1,$2,$3,$4,$5)
          and i.terms->>'product'=$5 for update of i for share of b
      ), changed as (
        update ta_testnet.intent i set state=$9,venue_order_id=coalesce($11,i.venue_order_id),
          updated_at=clock_timestamp() from bound where i.client_id=bound.client_id
          and i.state=$6 and i.venue_order_id is not distinct from $7
          and ($11::text is null or i.venue_order_id is null or i.venue_order_id=$11)
          and i.state not in ('observed_filled','observed_canceled','observed_rejected','not_dispatched')
          returning i.client_id
      ), appended as (
        insert into ta_testnet.event(client_id,kind,facts)
        select client_id,$8,$10::jsonb from changed returning 1
      ) select exists(select from bound) as bound,exists(select from appended) as inserted`,
        [clientId,botId,scope.tenantId,scope.memberId,product,expectedState,expectedVenueOrderId,kind,nextState,
          facts ? JSON.stringify(facts):null,venueOrderId??null]);
      if(!result?.bound)throw new TestnetEventScopeError();
      if(!result.inserted)throw new TestnetEventStaleError();
    },

    // Historical fixture seam; live reconciliation and submit use scoped CAS.
    async recordEvent(
      clientId: string,
      kind: "submitting" | "canceling" | "unknown" | "observed",
      nextState: Exclude<StoredIntentRecord["state"],"not_dispatched">,
      facts?: unknown,
      venueOrderId?: string | null,
    ): Promise<void> {
      const held = lockedConnection.getStore();
      const db = held ?? await pool.connect();
      try {
        await db.query("begin");
        await db.query(
          "insert into ta_testnet.event (client_id, kind, facts) values ($1, $2, $3)",
          [clientId, kind, facts ? JSON.stringify(facts) : null],
        );
        const updated=await db.query(
          `update ta_testnet.intent
              set state = $2,
                  venue_order_id = coalesce($3, venue_order_id),
                  updated_at = clock_timestamp()
            where client_id = $1 and state not in ('observed_rejected','not_dispatched')`,
          [clientId, nextState, venueOrderId ?? null],
        );
        if(updated.rowCount!==1)throw new TestnetBusyError();
        await db.query("commit");
      } catch (error) {
        await db.query("rollback").catch(() => {});
        throw error;
      } finally {
        if (!held) db.release();
      }
    },

    // This is execution evidence, not the bounded display history. Reject a
    // scope mismatch, orphan fill, or an overlarge history instead of truncating.
    async dailyLossJournal(bot: StoredBotRecord): Promise<Journal> {
      const params=[bot.id,bot.tenantId,bot.memberId,bot.instrumentId];
      const {rows:[proof]}=await db().query(`select exists(
        select from ta_testnet.intent i where i.bot_id=$1 and
          (i.tenant_id,i.member_id,i.instrument_id) is distinct from ($2::uuid,$3::uuid,$4::text)
        union all select from ta_testnet.fill f join ta_testnet.intent i using(client_id)
          where (f.bot_id=$1 or i.bot_id=$1) and f.bot_id<>i.bot_id
      ) as inconsistent`,params);
      if(proof.inconsistent||await this.isQuarantined(bot.id))throw Error("daily_loss_evidence_unavailable");
      const intents=await db().query<Journal["intents"][number]>(`select i.client_id as "clientId",
        i.venue_order_id as "venueOrderId",i.state,i.terms,
        (select e.facts from ta_testnet.event e where e.client_id=i.client_id and e.kind='submitting' order by sequence limit 1) as submitting,
        (select case when e.kind in ('observed','not_dispatched') then e.facts end from ta_testnet.event e where e.client_id=i.client_id order by sequence desc limit 1) as observed
        from ta_testnet.intent i where i.bot_id=$1 and i.tenant_id=$2 and i.member_id=$3 and i.instrument_id=$4
        order by i.created_at,i.client_id limit 10001`,params);
      const fills=await db().query<Journal["fills"][number]>(`select f.venue_id as "venueId",f.client_id as "clientId",f.facts
        from ta_testnet.fill f join ta_testnet.intent i using(client_id,bot_id)
        where i.bot_id=$1 and i.tenant_id=$2 and i.member_id=$3 and i.instrument_id=$4 limit 10001`,params);
      return {intents:intents.rows,fills:fills.rows};
    },

    async netConfirmedLots(botId: string): Promise<number> {
      if(await this.isQuarantined(botId)|| (await this.retirementInstalled() && (await db().query("select from ta_testnet.retirement where bot_id=$1",[botId])).rowCount))throw Error("testnet_attribution_quarantined");
      const {rows:[row]} = await db().query(`select coalesce(sum(
        case i.terms->>'side' when 'buy' then (f.facts->>'size')::numeric else -(f.facts->>'size')::numeric end
      ),0)::text as net from ta_testnet.fill f join ta_testnet.intent i using(client_id)
      where f.bot_id=$1 and i.bot_id=$1`,[botId]);
      const net = Number(row.net);
      if (!Number.isSafeInteger(net)) throw Error("testnet_invalid_confirmed_inventory");
      return net;
    },

    // Existing cancel journal transition, bound atomically to the reloaded
    // working intent. A changed scope/state/order or previous attempt cannot
    // authorize an exchange cancel; preserve the existing venue lock.
    async recordScopedCancelAttempt(scope:TestnetScope,botId:string,product:string,clientId:string,venueOrderId:string):Promise<boolean>{
      const result=await db().query(`with bound as materialized (
        select i.client_id from ta_testnet.intent i join ta_testnet.bot b
          on (b.id,b.tenant_id,b.member_id,b.instrument_id)=(i.bot_id,i.tenant_id,i.member_id,i.instrument_id)
        where (i.client_id,i.bot_id,i.tenant_id,i.member_id,i.instrument_id)=($1,$2,$3,$4,$5)
          and i.terms->>'product'=$5 and i.state='observed_working' and i.venue_order_id=$6
          and not exists(select from ta_testnet.event e where e.client_id=i.client_id and e.kind='canceling')
          for update of i for share of b
      ), changed as (
        update ta_testnet.intent i set state='canceling',updated_at=clock_timestamp()
          from bound where i.client_id=bound.client_id returning i.client_id
      ) insert into ta_testnet.event(client_id,kind,facts)
        select client_id,'canceling',null from changed`,
        [clientId,botId,scope.tenantId,scope.memberId,product,venueOrderId]);
      return result.rowCount===1;
    },

    // Runtime reconciliation binds the receipt to the durable bot/intent
    // relationship, not independent caller-supplied foreign keys. Keep raw
    // IDs/facts and the existing 043 trigger, including pre-observed fills.
    async recordScopedFill(scope:TestnetScope,botId:string,product:string,clientId:string,venueId:string,facts:unknown):Promise<void>{
      const params=[venueId,clientId,botId,scope.tenantId,scope.memberId,product,JSON.stringify(facts)];
      const bound=`with bound as materialized (
        select i.client_id,i.bot_id from ta_testnet.intent i join ta_testnet.bot b
          on (b.id,b.tenant_id,b.member_id,b.instrument_id)=(i.bot_id,i.tenant_id,i.member_id,i.instrument_id)
        where (i.client_id,i.bot_id,i.tenant_id,i.member_id,i.instrument_id)=($2,$3,$4,$5,$6)
          and i.terms->>'product'=$6 for share of i,b
      )`;
      const {rows:[result]}=await db().query<{bound:boolean;inserted:boolean}>(bound+`, inserted as (
        insert into ta_testnet.fill(venue_id,client_id,bot_id,facts)
        select $1,client_id,bot_id,$7::jsonb from bound on conflict do nothing returning 1
      ) select exists(select from bound) as bound,exists(select from inserted) as inserted`,params);
      if(!result?.bound)throw new TestnetFillScopeError();
      if(result.inserted)return;
      // A concurrent insert may have committed while ON CONFLICT waited;
      // use a fresh statement, rechecking scope as well as exact raw replay.
      const {rows:[prior]}=await db().query<{bound:boolean;same:boolean}>(bound+`
        select exists(select from bound) as bound,exists(select from ta_testnet.fill f join bound b using(client_id,bot_id)
          where f.venue_id=$1 and f.facts=$7::jsonb) as same`,params);
      if(!prior?.bound)throw new TestnetFillScopeError();
      if(!prior.same)throw Error("testnet_fill_conflict");
    },

    // Historical fixture seam only; runtime reconciliation uses recordScopedFill.
    async recordFill(venueId: string, clientId: string, botId: string, facts: unknown): Promise<void> {
      const params = [venueId,clientId,botId,JSON.stringify(facts)];
      const result = await db().query(
        "insert into ta_testnet.fill (venue_id,client_id,bot_id,facts) values ($1,$2,$3,$4) on conflict do nothing",params);
      if (result.rowCount === 1) return;
      const prior = await db().query(
        "select 1 from ta_testnet.fill where venue_id=$1 and client_id=$2 and bot_id=$3 and facts=$4::jsonb",params);
      if (prior.rowCount !== 1) throw Error("testnet_fill_conflict");
    },

    async close(): Promise<void> {
      await identity?.end();
      await pool.end();
    },
  };
}

export type TestnetStore = ReturnType<typeof createPostgresTestnetStore>;
