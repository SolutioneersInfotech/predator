import { boundedDeltaResponse, deltaFailure, deltaHmac, deltaTestnetRest } from "../brokers/deltaRead.js";

const preferences = "/v2/users/trading_preferences";
const wallets = "/v2/wallet/balances";

function userId(row: unknown) {
  if (!row || typeof row !== "object" || Array.isArray(row) || !Object.hasOwn(row, "user_id")) return null;
  const id = (row as {user_id?: unknown} | null)?.user_id;
  // boundedDeltaResponse preserves the exact source text of JSON numbers.
  return typeof id === "string" && /^[1-9][0-9]{0,19}$/.test(id) ? id : null;
}

// Delta retired API-key access to /v2/profile. Require two signed sources.
export async function verifyTestnetIdentity(
  input: {apiKey: string; apiSecret: string; accountId?: string},
  transport: typeof fetch = fetch,
  now: () => number = Date.now,
) {
  function failure(error: string, state: "error" | "unauthorized" = "unauthorized") {
    return {ok: false, state, error} as const;
  }

  async function read(path: typeof preferences | typeof wallets) {
    const signal = AbortSignal.timeout(8000);
    let status: number | undefined;
    try {
      const timestamp = Math.floor(now() / 1000).toString();
      const response = await transport(new URL(path, deltaTestnetRest), {
        method: "GET", redirect: "error", signal,
        headers: {
          Accept: "application/json", "User-Agent": "TradeAstra-Testnet/1",
          "api-key": input.apiKey, timestamp, signature: deltaHmac(input.apiSecret, timestamp, path),
        },
      });
      status = response.status;
      const json = await boundedDeltaResponse(response);
      if (status === 200 && json.success === true) return {ok: true, json} as const;
      return failure(`${path} HTTP ${status} ${deltaFailure(json, status)}`,
        status === 401 || status === 403 ? "unauthorized" : "error");
    } catch {
      const reason = signal.aborted ? "timeout" : status === undefined ? "transport_failure" : deltaFailure(null, status);
      return failure(`${path} HTTP ${status ?? "unavailable"} ${reason}`,
        status === 401 || status === 403 ? "unauthorized" : "error");
    }
  }

  const prefs = await read(preferences);
  if (prefs.ok === false) return prefs;
  const id = userId(prefs.json.result);
  if (!id) return failure(preferences + " HTTP 200 missing_or_invalid result.user_id");
  if (input.accountId !== undefined && input.accountId !== id)
    return failure(preferences + " HTTP 200 accountId mismatch");

  const balance = await read(wallets);
  if (balance.ok === false) return balance;
  const rows = balance.json.result;
  if (!Array.isArray(rows) || !rows.length || rows.some(row => !userId(row)))
    return failure(wallets + " HTTP 200 missing_or_invalid result[].user_id");
  if (rows.some(row => userId(row) !== id))
    return failure(wallets + " HTTP 200 identity mismatch with trading_preferences");
  return {ok: true, id, balances: {status: 200, json: balance.json}} as const;
}
