import { Pool } from "pg";
import { pathToFileURL } from "node:url";
import { externalTradingAllowlist } from "../../security/executionContainment.js";
import { decimal, format, SCALE } from "../../quantitative/decimal.js";
import { testnetCredential } from "../credentials.js";
import { deltaPrivateFeed } from "../deltaStream.js";
import {
  deltaTestnetSocket,
  deltaHmac,
  testnetTransport,
} from "../deltaRead.js";
import { privateObservation } from "../deltaWire.js";
import { deltaSandbox } from "./delta.js";
import { sandboxJournal, withSandboxJournal } from "./journal.js";
import {
  digest,
  requireCondition as check,
  type OrderIntent,
} from "./protocol.js";

async function envelope() {
  const parts: Buffer[] = [];
  let length = 0;
  try {
    for await (const chunk of process.stdin) {
      const data = Buffer.from(chunk);
      parts.push(data);
      length += data.length;
      check(length <= 8192, "sandbox_input_denied");
    }
    const raw = Buffer.concat(parts);
    try {
      return JSON.parse(raw.toString("utf8"));
    } finally {
      raw.fill(0);
    }
  } finally {
    for (const chunk of parts) chunk.fill(0);
  }
}

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const operationPattern = /^[A-Za-z0-9_-]{8,64}$/;
const portPattern = /^[1-9]\d{1,4}$/;
async function main() {
  check(
    process.env.B132_OWNER_SANDBOX === "1" &&
      externalTradingAllowlist.length === 0,
    "sandbox_disabled",
  );
  const input = await envelope(),
    proof = input.proof,
    action = input.action,
    operation = input.operation;
  const at = Date.parse(proof?.verifiedAt),
    now = Date.now();
  check(
    proof?.issuerRevoked === true &&
      proof.exposedWorkersDisabled === true &&
      proof.liveEgressDenied === true &&
      proof.freshSandboxTradingKey === true &&
      proof.dedicatedTestnetAccount === true &&
      proof.noWithdrawalGrant === true &&
      proof.environment === "india-testnet" &&
      Number.isFinite(at) &&
      at <= now &&
      now - at < 900_000,
    "sandbox_owner_gate",
  );
  const credential = testnetCredential(input.tradingCredential);
  check(
    typeof input.tenant === "string" &&
      uuid.test(input.tenant) &&
      typeof input.account === "string" &&
      uuid.test(input.account) &&
      typeof input.databasePassword === "string" &&
      input.databasePassword.length >= 24 &&
      typeof input.port === "string" &&
      portPattern.test(input.port) &&
      Number(input.port) <= 65535 &&
      typeof operation === "string" &&
      operationPattern.test(operation) &&
      ["discover", "open", "close", "cancel", "reconcile"].includes(action),
    "sandbox_input_denied",
  );
  const binding = {
    tenant: input.tenant,
    account: input.account,
    venueUser: credential.account,
  };
  const pool = new Pool({
    host: "127.0.0.1",
    port: Number(input.port),
    user: "ta_sandbox_operator",
    database: "tradeastra_sandbox",
    password: input.databasePassword,
    max: 1,
    connectionTimeoutMillis: 2500,
    statement_timeout: 5000,
  });
  const expires = Math.min(at + 900_000, now + 90_000);
  try {
    const output = await withSandboxJournal(
      pool,
      binding,
      async (db, scope) => {
        const adapter = deltaSandbox(credential, expires);
        await adapter.auth();
        const journal = sandboxJournal(db, scope, adapter.execution);
        if (action === "reconcile") {
          if (input.waitForStream === true) {
            const lease = new AbortController();
            const transport = testnetTransport(expires, lease.signal);
            const feed = deltaPrivateFeed({
              connect: transport.socket,
              url: deltaTestnetSocket,
              now: Date.now,
              clock: () => Math.floor(Date.now() / 1000).toString(),
              decode: privateObservation,
              auth: (timestamp) => ({
                type: "key-auth",
                payload: {
                  "api-key": credential.key,
                  timestamp: Number(timestamp),
                  signature: deltaHmac(credential.secret, timestamp, "/live"),
                },
              }),
            });
            try {
              await new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, 1800);
                feed.stream((event) => {
                  if (event.kind === "update" || event.kind === "gap") {
                    clearTimeout(timer);
                    resolve();
                  }
                });
              });
            } finally {
              feed.close();
              lease.abort();
            }
          }
          const observed = await journal.reconcile(operation);
          return {
            state: observed.order.state,
            confirmedQuantity: observed.confirmedQuantity,
            position: observed.position,
            discrepancy: observed.discrepancy,
          };
        }
        const approvalFor = (details: unknown) =>
          digest([
            "B132-SANDBOX",
            scope,
            action,
            operation,
            at,
            credential.generation,
            digest(credential.key),
            details,
          ]);
        function approve(details: unknown, display: unknown = details) {
          const approval = approvalFor(details);
          if (input.confirmation === undefined)
            return {
              environment: "india-testnet",
              action,
              details: display,
              approval,
            };
          check(
            input.confirmation === "EXECUTE SANDBOX " + approval &&
              Date.now() < expires,
            "sandbox_approval_denied",
          );
          return null;
        }
        if (action === "cancel") {
          const seen = await journal.reconcile(operation);
          check(seen.order.state === "working", "sandbox_cancel_unavailable");
          const display = {
            product: seen.order.product,
            side: seen.order.side,
            remaining: seen.order.remaining,
          };
          const preview = approve(
            {
              clientId: seen.order.clientId,
              orderId: seen.order.id,
              ...display,
            },
            display,
          );
          return (
            preview ??
            (await journal.cancel(operation, (order) => {
              approve({
                clientId: order.clientId,
                orderId: order.id,
                product: order.product,
                side: order.side,
                remaining: order.remaining,
              });
            }))
          );
        }
        const qualified = await adapter.qualify(input.product);
        if (action === "discover")
          return { qualified, termsDigest: digest(qualified) };
        check(
          digest(qualified) === input.qualifiedTermsDigest,
          "sandbox_qualification_required",
        );
        // Some venue listings omit minimum and lot. An independently verified qualification
        // may supply those terms, but any reported venue terms must agree.
        const minimum = input.minimum,
          lot = input.lot;
        check(
          proof.productTermsVerified === true &&
            Number.isSafeInteger(minimum) &&
            minimum > 0 &&
            minimum <= 100 &&
            Number.isSafeInteger(lot) &&
            lot > 0 &&
            minimum % lot === 0 &&
            (qualified.venueMinimum === null ||
              qualified.venueMinimum === minimum) &&
            (qualified.venueLot === null || qualified.venueLot === lot),
          "sandbox_qualification_required",
        );
        let intent: OrderIntent,
          reservation = "0";
        if (action === "open") {
          check(await adapter.flatAndIdle(), "sandbox_requires_flat");
          const price = decimal(input.limit),
            cap = decimal(input.maxCollateral);
          check(
            price > 0n && price % decimal(qualified.tick) === 0n && cap > 0n,
            "sandbox_order_unqualified",
          );
          const fee =
            decimal(qualified.taker) > decimal(qualified.maker)
              ? decimal(qualified.taker)
              : decimal(qualified.maker);
          const collateral =
            price *
            decimal(qualified.multiplier) *
            BigInt(minimum) *
            (100n * SCALE + 236n * fee);

          const denominator = 100n * SCALE * SCALE;
          const rounded = (collateral + denominator - 1n) / denominator;
          check(
            rounded <= cap &&
              rounded <=
                decimal(await adapter.balance(String(qualified.settlement))),
            "sandbox_insufficient_collateral",
          );
          reservation = format(rounded);
          intent = {
            action: "open",
            product: qualified.product,
            side: "buy",
            size: minimum,
            limit: format(price),
          };
        } else {
          check(
            typeof input.parent === "string" &&
              operationPattern.test(input.parent),
            "sandbox_input_denied",
          );
          const parent = await journal.reconcile(input.parent);
          check(
            !parent.discrepancy &&
              parent.order.product === qualified.product &&
              !parent.order.reduceOnly &&
              parent.order.side === "buy" &&
              (parent.order.state === "filled" ||
                parent.order.state === "canceled") &&
              parent.position > 0 &&
              parent.position ===
                (await journal.confirmedPosition(qualified.product)) &&
              parent.position <= parent.confirmedQuantity &&
              parent.position % lot === 0,
            "sandbox_no_confirmed_reduction",
          );
          intent = {
            action: "close",
            product: qualified.product,
            side: "sell",
            size: parent.position,
            limit: null,
          };
        }
        const details = {
          intent,
          reservation,
          termsDigest: digest(qualified),
          minimum,
          lot,
        };
        const preview = approve(details);
        const maxFeeRate =
          decimal(qualified.taker) > decimal(qualified.maker)
            ? qualified.taker
            : qualified.maker;
        const qualification = {
          approval: approvalFor(details),
          termsDigest: details.termsDigest,
          tick: qualified.tick,
          multiplier: qualified.multiplier,
          maxFeeRate,
          settlement: String(qualified.settlement),
        };
        return (
          preview ??
          (await journal.submit(
            operation,
            intent,
            reservation,
            qualification,
            () => {
              approve(details);
            },
          ))
        );
      },
    );
    process.stdout.write(JSON.stringify(output) + "\n");
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((error) => {
    const code =
      error instanceof Error && /^sandbox_[a-z_]+$/.test(error.message)
        ? error.message
        : "sandbox_unavailable";
    process.stderr.write(code + "\n");
    process.exitCode = 1;
  });
