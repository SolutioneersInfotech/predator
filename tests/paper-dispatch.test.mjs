import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { paperDispatcher, subscribePaper } from "../src/derivatives/continuous/dispatch.ts";
import { continuousManifest } from "../src/derivatives/futuresRunner.ts";
import { syntheticEvent } from "../src/derivatives/continuous/tape.ts";
import { fixtureManifest, fixtureTape } from "../src/derivatives/marketPaper/fixture.ts";

const manifest = continuousManifest("TA-001.futures@1", "synthetic.crypto.1", "5m");
const job = (id, tenantId = "tenant") => ({
  scope: { tenantId, memberId: "member", accountId: "anchor" },
  id,
  state: "running",
});
function setup({ pass, auth = async () => true, limit = 64 } = {}) {
  let now = 10000,
    cursor = 1;
  const sources = [],
    calls = [],
    controller = new AbortController();
  const runtime = {
    async status() {
      return { state: "running", manifest, cursor };
    },
    async pass(scope, id, count, trigger) {
      calls.push({ scope, id, count, trigger });
      if (pass) return pass(trigger);
      return 1;
    },
  };
  const dispatch = paperDispatcher(
    runtime,
    auth,
    controller.signal,
    (m, n, send) => {
      const sub = {
        n,
        send,
        closed: false,
        emit(patch = {}) {
          send({ cursor: n, event: syntheticEvent(m, n), received: now, ...patch });
        },
      };
      sources.push(sub);
      return () => {
        sub.closed = true;
      };
    },
    () => now,
    limit,
  );
  return {
    dispatch,
    calls,
    sources,
    controller,
    advance(ms) {
      now += ms;
    },
    restore(n) {
      cursor = n;
    },
  };
}

test("only the expected scoped closed cut wakes PAPER; duplicates and prior subscriptions cannot replay", async () => {
  const f = setup(),
    bots = [job("a")];
  await f.dispatch.reconcile(bots);
  const old = f.sources[0],
    bar = syntheticEvent(manifest, 1);
  old.emit({ cursor: 0 });
  old.emit({ cursor: 2 });
  for (const patch of [
    { at: bar.closesAt - 1 },
    { at: bar.closesAt + 4000 },
    { source: "ticker" },
    { revision: "other" },
  ])
    old.emit({ event: { ...bar, ...patch } });
  await flush();
  assert.equal(f.calls.length, 0);
  for (let i = 0; i < 500; i++) old.emit();
  await f.dispatch.reconcile(bots);
  await flush();
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].trigger.event.kind, "bar");
  assert.equal(f.sources[1].n, 2);
  assert.ok(old.closed);
  old.emit();
  f.sources[1].emit();
  await flush();
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].trigger.event.kind, "quote");
  await f.dispatch.close();
});

test("two workers bound concurrent admission; each wallet has one pending cut and shutdown fences queued work", async () => {
  const gate = Promise.withResolvers();
  const f = setup({
    pass: async () => {
      await gate.promise;
      return 1;
    },
  });
  const bots = [job("same", "t1"), job("same", "t2"), job("other")];
  await f.dispatch.reconcile(bots);
  for (const s of f.sources) {
    s.emit();
    s.emit();
  }
  await flush();
  assert.deepEqual(
    f.calls.map((c) => c.scope.tenantId),
    ["t1", "t2"],
  );
  f.controller.abort();
  assert.ok(f.sources.every((s) => s.closed));
  assert.ok(f.calls.every((c) => !c.trigger.current()));
  gate.resolve();
  await f.dispatch.close();
  assert.equal(f.calls.length, 2);
});

test("stale queue age, disconnect, claim loss and restart recover from durable cursor only", async () => {
  const f = setup({ pass: async () => 0 }),
    bots = [job("a")];
  await f.dispatch.reconcile(bots);
  f.sources[0].emit({ received: 8000 });
  await flush();
  assert.equal(f.calls.length, 0);
  await f.dispatch.reconcile(bots);
  f.sources[1].emit();
  f.sources[1].send(null);
  await flush();
  assert.equal(f.calls.length, 0);
  await f.dispatch.reconcile(bots);
  f.sources[2].emit();
  await flush();
  f.restore(7);
  await f.dispatch.reconcile(bots);
  assert.equal(f.sources.at(-1).n, 7);
  f.advance(5100);
  await f.dispatch.reconcile(bots);
  assert.ok(f.sources[3].closed);
  assert.equal(f.sources.at(-1).n, 7);
  await f.dispatch.close();
});

test("revocation and stop detach listeners; scheduler retains protection and handles overflow", async () => {
  const f = setup({ auth: async (j) => j.id !== "revoked", limit: 1 });
  await f.dispatch.reconcile([job("revoked"), job("overflow")]);
  f.sources[0].emit();
  await flush();
  assert.deepEqual(
    f.calls.map((c) => c.id),
    ["overflow"],
  );
  await f.dispatch.reconcile([job("normal")]);
  const s = f.sources.at(-1);
  await f.dispatch.reconcile([{ ...job("normal"), state: "stopped" }]);
  assert.ok(s.closed);
  s.emit();
  await flush();
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].trigger, undefined);
  await f.dispatch.close();
});

test("production PAPER source delivers pinned synthetic and normalized fixture events only", async () => {
  const mock = fixtureManifest("TA-001.futures@1", "5m", "up");
  for (const [m, expected] of [
    [manifest, syntheticEvent(manifest, 1)],
    [mock, fixtureTape("5m", "up")[1]],
  ]) {
    const delivery = await new Promise((resolve) => subscribePaper(m, 1, resolve));
    assert.deepEqual(delivery.event, expected);
    assert.equal(delivery.event.kind, "bar");
  }
});

test("overlapping discovery and ambiguous commit recovery never reuse old delivery", async () => {
  let first = true;
  const f = setup({
    pass: async () => {
      if (first) {
        first = false;
        throw Error("receipt lost after commit");
      }
      return 1;
    },
  });
  const jobs = [job("a")];
  await Promise.all([f.dispatch.reconcile(jobs), f.dispatch.reconcile(jobs)]);
  assert.equal(f.sources.length, 1);
  const original = f.sources[0];
  original.emit();
  await flush();
  assert.ok(original.closed);
  f.restore(2);
  await f.dispatch.reconcile(jobs);
  original.emit();
  f.sources[1].emit();
  await flush();
  assert.deepEqual(
    f.calls.map((c) => c.trigger.cursor),
    [1, 2],
  );
  await f.dispatch.close();
});

test("a pause during authorization invalidates the queued entry before admission", async () => {
  const gate = Promise.withResolvers();
  const f = setup({ auth: () => gate.promise });
  await f.dispatch.reconcile([job("a")]);
  f.sources[0].emit();
  await flush();
  await f.dispatch.reconcile([{ ...job("a"), state: "paused" }]);
  gate.resolve(true);
  await flush();
  assert.equal(f.calls.length, 0);
  await f.dispatch.reconcile([{ ...job("a"), state: "paused" }]);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].trigger, undefined);
  await f.dispatch.close();
});

test("new fixture wallet consumes reset and warmup before fresh signals and quotes", async (t) => {
  const manifest = fixtureManifest("TA-001.futures@1", "5m", "up");
  const tape = fixtureTape("5m", "up");
  const delivered = [];
  let emit;
  const dispatch = paperDispatcher(
    {
      async status() { return { state: "running", manifest, cursor: 0 }; },
      async pass(scope, id, count, trigger) {
        delivered.push(trigger.event);
        return 1;
      },
    },
    async () => true,
    new AbortController().signal,
    (m, cursor, send) => { emit = send; return () => {}; },
    () => 10000,
  );
  t.after(() => dispatch.close());
  await dispatch.reconcile([job("new")]);
  assert.equal(tape[0].reset, true);
  assert.equal(tape[14].kind, "bar");
  for (let cursor = 0; cursor < 18; cursor++) {
    const event = tape[cursor];
    if (cursor === 14) {
      emit({ cursor, event: { ...event, at: event.closesAt + 4000 }, received: 10000 });
      await flush();
      assert.equal(delivered.length, cursor);
    }
    emit({ cursor, event, received: 10000 });
    await flush();
    assert.equal(delivered.length, cursor + 1);
  }
  assert.deepEqual(delivered, tape.slice(0, 18));
});
