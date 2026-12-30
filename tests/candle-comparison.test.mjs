import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("daily card generator covers every version and refuses incomplete benchmark windows", t => {
  const dir = mkdtempSync(join(tmpdir(), "candle-cards-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const generate = () => spawnSync(process.execPath, [
    "--import", "tsx", "scripts/compare-candle-signals.mjs", "--daily", "--cards", dir
  ], { encoding: "utf8" });
  const bars = Array.from({ length: 82 }, (_, i) => {
    const open = Date.UTC(2026, 9, 9 + i);
    return [open, "100.00", "100.00", "100.00", "100.00", "1", open + 86400000 - 1];
  });
  const save = (base, rows) => writeFileSync(join(dir, base + "USDT.json"), JSON.stringify(rows));
  for (const base of "BTC ETH XAU XAG CL BZ NVDA TSLA SPY QQQ BTCDOM ALL USDBRL".split(" ")) save(base, bars);
  const sample = generate();
  assert.equal(sample.status, 0, sample.stderr);
  assert.equal(sample.stdout.match(/"net":0,"drawdown":0,"fills":0/g)?.length, 13 * 7);
  assert.equal(sample.stdout.match(/"grid\.futures@1"/g)?.length, 13);
  assert.equal(sample.stdout.match(/source:"Binance spot"/g)?.length, 2);
  assert.equal(sample.stdout.match(/source:"Binance perpetual"/g)?.length, 11);
  // A duplicate instead of a missing day must fail even with the right row count.
  save("USDBRL", bars.with(50, bars[49]));
  const incomplete = generate();
  assert.notEqual(incomplete.status, 0);
  assert.match(incomplete.stderr, /Invalid or incomplete data/);
  assert.equal(incomplete.stdout, "");
});
