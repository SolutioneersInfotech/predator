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
  const password = env.B10_OPERATOR_PASSWORD ?? env.B03_PAPER_PASSWORD;
  const user = env.B10_OPERATOR_PASSWORD ? "ta_paper_operator" : "ta_paper_app";
  if (!password || password.length < 24) {
    throw Error("TESTNET PostgreSQL requires B10_OPERATOR_PASSWORD or B03_PAPER_PASSWORD.");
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

function lockKey(scope: TestnetScope, instrumentId: string): number {
  return createHash("sha256")
    .update(`${scope.tenantId}:${scope.memberId}:${instrumentId}`)
    .digest()
    .readInt32BE();
}

export function createPostgresTestnetStore(pool: Pool) {
  return {
    async withLock<T>(scope: TestnetScope, instrumentId: string, fn: (db: PoolClient) => Promise<T>): Promise<T> {
      const db = await pool.connect();
      const key = lockKey(scope, instrumentId);
      let locked = false;
      try {
        const res = await db.query<{ locked: boolean }>(
          "select pg_try_advisory_lock($1, $2) as locked",
          [LOCK_DOMAIN, key],
        );
        locked = Boolean(res.rows[0]?.locked);
        if (!locked) throw new TestnetBusyError();
        return await fn(db);
      } finally {
        if (locked) {
          await db.query("select pg_advisory_unlock($1, $2)", [LOCK_DOMAIN, key]).catch(() => {});
        }
        db.release(true);
      }
    },

    async getBroker(scope: TestnetScope): Promise<StoredBrokerRecord | null> {
      const res = await pool.query<{
        tenant_id: string;
        member_id: string;
        encrypted_credentials: Buffer;
        account_hint: string;
        venue_user_id: string | null;
        state: BrokerState;
        last_verified_at: Date | null;
        last_error: string | null;
        snapshot: TestnetBrokerStatus | null;
      }>(
        `select tenant_id::text, member_id::text, encrypted_credentials, account_hint,
                venue_user_id, state, last_verified_at, last_error, snapshot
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
        venueUserId: r.venue_user_id,
        state: r.state,
        lastVerifiedAt: r.last_verified_at ? r.last_verified_at.toISOString() : null,
        lastError: r.last_error,
        snapshot: r.snapshot,
      };
    },

    async upsertBroker(record: StoredBrokerRecord): Promise<void> {
      await pool.query(
        `insert into ta_testnet.broker_account
          (tenant_id, member_id, provider, environment, encrypted_credentials, account_hint, venue_user_id, state, last_verified_at, last_error, snapshot, updated_at)
         values ($1, $2, 'delta-india', 'india-testnet', $3, $4, $5, $6, $7, $8, $9, clock_timestamp())
         on conflict (tenant_id, member_id) do update set
          encrypted_credentials = excluded.encrypted_credentials,
          account_hint = excluded.account_hint,
          venue_user_id = excluded.venue_user_id,
          state = excluded.state,
          last_verified_at = excluded.last_verified_at,
          last_error = excluded.last_error,
          snapshot = excluded.snapshot,
          updated_at = clock_timestamp()`,
        [
          record.tenantId,
          record.memberId,
          record.encryptedCredentials,
          record.accountHint,
          record.venueUserId,
          record.state,
          record.lastVerifiedAt,
          record.lastError,
          record.snapshot ? JSON.stringify(record.snapshot) : null,
        ],
      );
    },

    async deleteBroker(scope: TestnetScope): Promise<void> {
      await pool.query(
        "delete from ta_testnet.broker_account where tenant_id = $1 and member_id = $2",
        [scope.tenantId, scope.memberId],
      );
    },

    async listAllConnectedScopes(): Promise<Array<TestnetScope & { encryptedCredentials: Buffer; accountHint: string; snapshot: TestnetBrokerStatus | null }>> {
      const res = await pool.query<{
        tenant_id: string;
        member_id: string;
        encrypted_credentials: Buffer;
        account_hint: string;
        snapshot: TestnetBrokerStatus | null;
      }>(
        `select tenant_id::text, member_id::text, encrypted_credentials, account_hint, snapshot
           from ta_testnet.broker_account
          where state = 'connected'`,
      );
      return res.rows.map((r) => ({
        tenantId: r.tenant_id,
        memberId: r.member_id,
        encryptedCredentials: r.encrypted_credentials,
        accountHint: r.account_hint,
        snapshot: r.snapshot,
      }));
    },

    async listBots(scope: TestnetScope): Promise<StoredBotRecord[]> {
      const res = await pool.query<{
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
        last_signal: { action: string; reason: string; at: string } | null;
        last_error: string | null;
      }>(
        `select id::text, tenant_id::text, member_id::text, revision, state, instrument_id, symbol,
                strategy_id, frame, position_size, max_position_size, max_daily_loss,
                stop_loss_pct, take_profit_pct, leverage, cumulative_loss, last_signal, last_error
           from ta_testnet.bot
          where tenant_id = $1 and member_id = $2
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
        lastSignal: r.last_signal,
        lastError: r.last_error,
      }));
    },

    async getBot(scope: TestnetScope, id: string): Promise<StoredBotRecord | null> {
      const res = await pool.query<{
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
        last_signal: { action: string; reason: string; at: string } | null;
        last_error: string | null;
      }>(
        `select id::text, tenant_id::text, member_id::text, revision, state, instrument_id, symbol,
                strategy_id, frame, position_size, max_position_size, max_daily_loss,
                stop_loss_pct, take_profit_pct, leverage, cumulative_loss, last_signal, last_error
           from ta_testnet.bot
          where id = $1 and tenant_id = $2 and member_id = $3`,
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
        lastSignal: r.last_signal,
        lastError: r.last_error,
      };
    },

    async insertBot(bot: StoredBotRecord): Promise<void> {
      await pool.query(
        `insert into ta_testnet.bot
          (id, tenant_id, member_id, revision, state, instrument_id, symbol, strategy_id, frame,
           position_size, max_position_size, max_daily_loss, stop_loss_pct, take_profit_pct,
           leverage, cumulative_loss, last_signal, last_error, updated_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,clock_timestamp())`,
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
        ],
      );
    },

    async updateBot(bot: StoredBotRecord, expectedRevision?: number): Promise<boolean> {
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
       where id = $1 and tenant_id = $2 and member_id = $3`;
      if (expectedRevision !== undefined) {
        params.push(expectedRevision);
        sql += ` and revision = $9`;
      }
      const res = await pool.query(sql, params);
      return (res.rowCount ?? 0) === 1;
    },

    async appendActivity(botId: string, scope: TestnetScope, event: string, detail: string): Promise<void> {
      await pool.query(
        "insert into ta_testnet.activity (bot_id, tenant_id, member_id, event, detail) values ($1, $2, $3, $4, $5)",
        [botId, scope.tenantId, scope.memberId, event.slice(0, 64), detail.slice(0, 500)],
      );
    },

    async listActivity(botId: string, limit = 20): Promise<TestnetBotReport["activity"]> {
      const res = await pool.query<{ recorded_at: Date; event: string; detail: string }>(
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

    async listUnresolvedIntents(botId: string): Promise<StoredIntentRecord[]> {
      const res = await pool.query<{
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
            and state not in ('observed_filled', 'observed_canceled')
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

    async countIntents(botId: string): Promise<number> {
      const res = await pool.query<{ count: string }>(
        "select count(*)::text as count from ta_testnet.intent where bot_id = $1",
        [botId],
      );
      return Number(res.rows[0]?.count ?? "0");
    },

    async beginIntent(intent: Omit<StoredIntentRecord, "state" | "venueOrderId">): Promise<void> {
      const db = await pool.connect();
      try {
        await db.query("begin");
        await db.query(
          `insert into ta_testnet.intent (client_id, bot_id, tenant_id, member_id, instrument_id, terms, reservation, state)
           values ($1, $2, $3, $4, $5, $6, $7, 'submitting')`,
          [intent.clientId, intent.botId, intent.tenantId, intent.memberId, intent.instrumentId, JSON.stringify(intent.terms), intent.reservation],
        );
        await db.query(
          "insert into ta_testnet.event (client_id, kind, facts) values ($1, 'submitting', $2)",
          [intent.clientId, JSON.stringify(intent.terms)],
        );
        await db.query("commit");
      } catch (error) {
        await db.query("rollback").catch(() => {});
        throw error;
      } finally {
        db.release();
      }
    },

    async recordEvent(
      clientId: string,
      kind: "submitting" | "canceling" | "unknown" | "observed",
      nextState: StoredIntentRecord["state"],
      facts?: unknown,
      venueOrderId?: string | null,
    ): Promise<void> {
      const db = await pool.connect();
      try {
        await db.query("begin");
        await db.query(
          "insert into ta_testnet.event (client_id, kind, facts) values ($1, $2, $3)",
          [clientId, kind, facts ? JSON.stringify(facts) : null],
        );
        await db.query(
          `update ta_testnet.intent
              set state = $2,
                  venue_order_id = coalesce($3, venue_order_id),
                  updated_at = clock_timestamp()
            where client_id = $1`,
          [clientId, nextState, venueOrderId ?? null],
        );
        await db.query("commit");
      } catch (error) {
        await db.query("rollback").catch(() => {});
        throw error;
      } finally {
        db.release();
      }
    },

    async recordFill(venueId: string, clientId: string, botId: string, facts: unknown): Promise<void> {
      await pool.query(
        `insert into ta_testnet.fill (venue_id, client_id, bot_id, facts)
         values ($1, $2, $3, $4)
         on conflict (venue_id) do nothing`,
        [venueId, clientId, botId, JSON.stringify(facts)],
      );
    },

    async close(): Promise<void> {
      await pool.end();
    },
  };
}

export type TestnetStore = ReturnType<typeof createPostgresTestnetStore>;
