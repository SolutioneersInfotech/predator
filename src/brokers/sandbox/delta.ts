import { createHmac } from "node:crypto";
import { deltaTestnetRest } from "../deltaRead.js";
import { identifier, rows } from "../deltaWire.js";
import type { TestnetCredential } from "../credentials.js";
import { numeric, object, readJSON } from "../../marketData/delta/wire.js";
import { decimal } from "../../quantitative/decimal.js";
import {
  requireCondition as check,
  type Receipt,
  type SandboxExecution,
  type Side,
} from "./protocol.js";

const productPattern = /^[1-9]\d{0,13}$/;
const clientPattern = /^[a-f0-9]{32}$/;
export const sandboxAllow = (url: URL, method: string) => {
  if (
    url.origin !== deltaTestnetRest ||
    url.username ||
    url.password ||
    url.hash
  )
    return false;
  if (method === "GET") {
    return /^\/v2\/(products\/[1-9]\d{0,13}(\/orders\/leverage)?|orders\/client_order_id\/[a-f0-9]{32}|users\/trading_preferences|profile|wallet\/balances|positions\/margined|orders|fills)$/.test(
      url.pathname,
    );
  }
  return (
    (method === "POST" || method === "DELETE") &&
    url.pathname === "/v2/orders" &&
    !url.search
  );
};

const id = (value: unknown) => {
  const result = identifier(value);
  if (!result) throw Error("sandbox_schema");
  return result;
};

const fillId = (value: unknown): string => {
  if (typeof value === "string" && /^[a-f0-9]{32}$/.test(value)) {
    return value;
  }

  return id(value);
};

const side = (value: unknown): Side => {
  if (value !== "buy" && value !== "sell") throw Error("sandbox_schema");
  return value;
};
function integer(value: unknown, nonnegative = true) {
  if (typeof value !== "string" || !/^-?\d{1,12}$/.test(value))
    throw Error("sandbox_schema");
  const result = Number(value);
  if (nonnegative && result < 0) throw Error("sandbox_schema");
  return result;
}
function receipt(raw: unknown): Receipt {
  const row = object(raw),
    size = integer(row.size),
    remaining = integer(row.unfilled_size);
  check(
    remaining <= size &&
      size > 0 &&
      typeof row.reduce_only === "boolean" &&
      typeof row.client_order_id === "string" &&
      clientPattern.test(row.client_order_id),
    "sandbox_schema",
  );
  check(
    row.order_type === "market_order" || row.order_type === "limit_order",
    "sandbox_schema",
  );
  const limit =
    row.order_type === "limit_order" ? numeric(row.limit_price) : null;
  const state =
    row.state === "open" || row.state === "pending"
      ? "working"
      : (row.state === "closed" && remaining === 0) ||
          (row.state === "filled" && remaining === 0)
        ? "filled"
        : row.state === "cancelled" || row.state === "canceled"
          ? "canceled"
          : "unknown";
  return {
    id: id(row.id),
    product: id(row.product_id),
    side: side(row.side),
    size,
    remaining,
    state,
    limit,
    reduceOnly: row.reduce_only as boolean,
    clientId: row.client_order_id as string,
  };
}
export function deltaSandbox(
  credential: TestnetCredential,
  expires: number,
  transport: typeof fetch = fetch,
  now = Date.now,
) {
  let count = 0;
  async function request(
    method: "GET" | "POST" | "DELETE",
    path: string,
    query = {},
    payload?: object,
  ) {
    check(now() < expires && ++count <= 40, "sandbox_lease");
    const url = new URL("/v2" + path, deltaTestnetRest);
    url.search = new URLSearchParams(query).toString();
    check(sandboxAllow(url, method), "sandbox_route_denied");
    const body = payload === undefined ? "" : JSON.stringify(payload);
    const timestamp = Math.floor(now() / 1000).toString();
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "User-Agent": "TradeAstra-Testnet-Owner/1",
    };
    if (!/^\/v2\/products\/\d+$/.test(url.pathname)) {
      const signature = createHmac("sha256", credential.secret)
        .update(method + timestamp + url.pathname + url.search + body)
        .digest("hex");
      Object.assign(headers, {
        "api-key": credential.key,
        timestamp,
        signature,
      });
    }
    const response = await transport(url, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(Math.min(5000, expires - now())),
      headers,
      ...(body ? { body } : {}),
    });
    const reader = response.body?.getReader();
    if (!reader) throw Error("sandbox_schema");
    let text = "",
      total = 0;
    const decoder = new TextDecoder("utf-8", { fatal: true });
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        total += chunk.value.length;
        check(total <= 524288, "sandbox_schema");
        text += decoder.decode(chunk.value, { stream: true });
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    const row = object(readJSON(text + decoder.decode()));
    check(response.ok && row.success === true, "sandbox_venue_unconfirmed");
    return { result: row.result, meta: row.meta ? object(row.meta) : {} };
  }

  const auth = async () => {
    const preferences = object(
      (await request("GET", "/users/trading_preferences")).result,
    );

    check(
      id(preferences.user_id) === credential.account,
      "sandbox_account_mismatch",
    );

    const profile = object((await request("GET", "/profile")).result);

    check(id(profile.id) === credential.account, "sandbox_account_mismatch");

    check(
      profile.margin_mode === "isolated" &&
        preferences.default_auto_topup === false,
      "sandbox_margin_unqualified",
    );
  };
  const unpaged = (page: {
    result: unknown;
    meta: Record<string, unknown>;
  }) => {
    check(!page.meta.after, "sandbox_incomplete_page");
    return rows(page.result);
  };
  const listPositions = async () =>
    unpaged(await request("GET", "/positions/margined"));
  const execution: SandboxExecution = {
    async submit(intent, clientId) {
      check(
        productPattern.test(intent.product) &&
          clientPattern.test(clientId) &&
          Number.isSafeInteger(intent.size) &&
          intent.size > 0 &&
          intent.size <= 100 &&
          ((intent.action === "open" &&
            intent.side === "buy" &&
            intent.limit !== null &&
            decimal(intent.limit) > 0n) ||
            (intent.action === "close" &&
              intent.side === "sell" &&
              intent.limit === null)),
        "sandbox_terms",
      );
      return receipt(
        (
          await request(
            "POST",
            "/orders",
            {},
            {
              product_id: Number(intent.product),
              side: intent.side,
              size: intent.size,
              client_order_id: clientId,
              order_type:
                intent.limit === null ? "market_order" : "limit_order",
              reduce_only: intent.action === "close",
              ...(intent.limit === null ? {} : { limit_price: intent.limit }),
            },
          )
        ).result,
      );
    },
    async cancel(order) {
      check(
        Number.isSafeInteger(Number(order.id)),
        "sandbox_order_id_unqualified",
      );
      return receipt(
        (
          await request(
            "DELETE",
            "/orders",
            {},
            { id: Number(order.id), product_id: Number(order.product) },
          )
        ).result,
      );
    },
    async lookup(clientId) {
      check(clientPattern.test(clientId), "sandbox_terms");
      return receipt(
        (await request("GET", "/orders/client_order_id/" + clientId)).result,
      );
    },
    async fills(product, orderId) {
      const page = unpaged(
        await request("GET", "/fills", {
          product_ids: product,
          page_size: "100",
        }),
      );

      return page
        .map(object)
        .filter((row) => id(row.order_id) === orderId)
        .map((row) => ({
          id: fillId(row.id),
          orderId,
          product: id(row.product_id),
          side: side(row.side),
          size: integer(row.size),
          price: numeric(row.price),
          fee: numeric(row.commission),
        }));
    },
    async position(product) {
      const positions = (await listPositions())
        .map(object)
        .filter((row) => id(row.product_id) === product);
      check(positions.length <= 1, "sandbox_position_ambiguous");
      return positions.length ? integer(positions[0].size, false) : 0;
    },
  };
  return {
    execution,
    auth,
    async qualify(product: string) {
      check(productPattern.test(product), "sandbox_terms");
      const p = object((await request("GET", "/products/" + product)).result);
      const quote = object(p.quoting_asset).symbol,
        settlement = object(p.settling_asset).symbol;
      check(
        id(p.id) === product &&
          p.contract_type === "perpetual_futures" &&
          p.state === "live" &&
          p.notional_type === "vanilla" &&
          p.is_inverse !== true &&
          p.is_quanto !== true &&
          typeof settlement === "string" &&
          /^[A-Z0-9]{1,12}$/.test(settlement) &&
          quote === settlement &&
          p.contract_unit_currency === object(p.underlying_asset).symbol,
        "sandbox_product_unqualified",
      );
      const tick = numeric(p.tick_size),
        multiplier = numeric(p.contract_value),
        initial = numeric(p.initial_margin),
        maintenance = numeric(p.maintenance_margin),
        maker = numeric(p.maker_commission_rate),
        taker = numeric(p.taker_commission_rate);
      check(
        [tick, multiplier, initial, maintenance].every(
          (x) => decimal(x) > 0n,
        ) &&
          decimal(initial) >= decimal(maintenance) &&
          decimal(maker) >= 0n &&
          decimal(taker) >= 0n,
        "sandbox_product_unqualified",
      );
      const leverage = numeric(
        object(
          (await request("GET", "/products/" + product + "/orders/leverage"))
            .result,
        ).leverage,
      );
      check(decimal(leverage) > 0n, "sandbox_product_unqualified");
      return {
        product,
        settlement,
        tick,
        multiplier,
        initial,
        maintenance,
        maker,
        taker,
        leverage,
        venueMinimum:
          p.min_order_size == null ? null : integer(p.min_order_size),
        venueLot: p.lot_size == null ? null : integer(p.lot_size),
      };
    },
    async flatAndIdle() {
      return (
        (await listPositions())
          .map(object)
          .every((row) => integer(row.size, false) === 0) &&
        unpaged(
          await request("GET", "/orders", {
            state: "open,pending",
            page_size: "50",
          }),
        ).length === 0
      );
    },
    async balance(settlement: string) {
      const entries = unpaged(await request("GET", "/wallet/balances"))
        .map(object)
        .filter((row) => row.asset_symbol === settlement);
      check(entries.length === 1, "sandbox_balance_unqualified");
      return numeric(entries[0].available_balance);
    },
  };
}
