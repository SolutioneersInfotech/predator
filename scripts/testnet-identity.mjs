// Owner-operated read-only check. Accept only piped input, never argv or an echoed prompt.
import {verifyTestnetIdentity} from "../src/testnet/identity.ts";

try {
  if (process.stdin.isTTY || process.argv.length !== 2 || process.env.TA_TESTNET_ARMED === "1") throw Error();
  let input = "";
  process.stdin.setEncoding("utf8");
  for await (const part of process.stdin) {
    input += part;
    if (input.length > 4096) throw Error();
  }
  const {apiKey, apiSecret} = JSON.parse(input);
  if (![apiKey, apiSecret].every(v => typeof v === "string" && /^[!-~]+$/.test(v))) throw Error();
  const result = await verifyTestnetIdentity({apiKey, apiSecret});
  if (!result.ok) process.exitCode = 1;
  console.log(result.ok ? "TESTNET preferences and wallet identities verified." : result.error);
} catch {
  console.error("Disarm TESTNET and supply the two locally prompted fields via stdin.");
  process.exitCode = 1;
}
