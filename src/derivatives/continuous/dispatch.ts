import type { AccountScope } from "../../storage/operationalStore.js";
import type { FuturesEvent } from "../futuresRunner.js";
import { policy } from "../futuresSignals.js";
import { fixtureBatch } from "../marketPaper/fixture.js";
import { syntheticEvent } from "./tape.js";
import type { continuousRuntime, Lease } from "./runtime.js";

type Runtime = Pick<ReturnType<typeof continuousRuntime>, "status" | "pass">;
type Manifest = Lease["manifest"];
type Job = { scope: AccountScope; id: string; state: "running" | "paused" | "stopped" };
type Observation = { cursor: number; event: FuturesEvent; received: number };
// EOF is distinct from a transient disconnect (null).
type Delivery = Observation | "complete" | null;
export type PaperTriggerSource = (
  manifest: Manifest,
  cursor: number,
  receive: (value: Delivery) => void,
) => () => void;
const identity = ({ scope, id }: Job) => JSON.stringify([scope.tenantId, scope.memberId, scope.accountId, id]);

// One outstanding delivery per wallet. Request the next pinned observation
// only after the preceding cut commits. Tape time is distinct from queue age.
export const subscribePaper: PaperTriggerSource = (manifest, cursor, receive) => {
  let closed = false;
  let source: ReturnType<typeof fixtureBatch> | undefined;
  async function deliver() {
    try {
      if (manifest.mode !== "PAPER" || !manifest.cadence) throw Error("Unsupported PAPER stream");
      if (manifest.version === "fixture-market.1")
        source = fixtureBatch(manifest.cadence.resolution, manifest.scenario, cursor, 1);
      const event = source
        ? await source.next()
        : manifest.version === "futures-run.1"
          ? syntheticEvent(manifest, cursor)
          : undefined;
      if (!closed) receive(event ? { cursor, event, received: Date.now() } : "complete");
    } catch {
      if (!closed) receive(null);
    } finally {
      source?.close();
    }
  }
  // Preserve the existing simulated playback pacing, not an exchange clock.
  const timer = setTimeout(() => void deliver(), 250);
  return () => {
    closed = true;
    clearTimeout(timer);
    source?.close();
  };
};

type Lane = {
  job: Job;
  cursor: number;
  manifest: Manifest;
  stop?: () => void;
  pending?: Observation;
  since: number;
  generation: number;
};
export function paperDispatcher(
  runtime: Runtime,
  authorized: (job: Job) => Promise<boolean>,
  signal: AbortSignal,
  subscribe: PaperTriggerSource = subscribePaper,
  now = Date.now,
  limit = 64,
) {
  const lanes = new Map<string, Lane>();
  const queue = new Set<Lane>();
  const active = new Map<string, Promise<void>>();
  let scan: Promise<void> | undefined;
  let closed = false;
  const current = (lane: Lane) => !closed && !signal.aborted && lanes.get(identity(lane.job)) === lane;
  function retire(lane: Lane) {
    if (lanes.get(identity(lane.job)) !== lane) return;
    lanes.delete(identity(lane.job));
    queue.delete(lane);
    lane.generation++;
    lane.stop?.();
  }
  function attach(lane: Lane) {
    const generation = ++lane.generation;
    lane.stop?.();
    lane.since = now();
    const stop = subscribe(lane.manifest, lane.cursor, (value) => {
      if (!current(lane) || lane.generation !== generation) return;
      if (!value) {
        retire(lane);
        return;
      }
      if (value === "complete") {
        if (!lane.pending) {
          lane.since = Infinity;
          lane.generation++;
          lane.stop?.();
          lane.stop = undefined;
        }
        return;
      }
      if (value.cursor !== lane.cursor || lane.pending) return;
      const { event } = value;
      const m = lane.manifest;
      if (
        !m.cadence ||
        m.mode !== "PAPER" ||
        event.id !== "continuous:" + lane.cursor ||
        !Number.isSafeInteger(value.received) ||
        !Number.isSafeInteger(event.at) ||
        event.source !== (m.version === "fixture-market.1" ? "fixture-market.1" : "synthetic-raw.1") ||
        (event.revision !== m.initialRevision &&
          (m.version !== "futures-run.1" || event.revision !== m.successors[m.initialRevision]))
      )
        return;
      // consume pins the fixture digest. Reset and historical batches only rebuild
      // the feature window and have no execution-eligible signal close.
      const contextOnly =
        m.version === "fixture-market.1" &&
        event.kind === "bar" &&
        Array.isArray(event.bars) &&
        (event.reset === true
          ? event.bars.length === 0
          : event.bars.length > 0 && event.bars.every((bar) => bar.finalized === true && bar.warmup === true));
      if (
        event.kind === "bar" &&
        !contextOnly &&
        (!Number.isSafeInteger(event.closesAt) ||
          event.at < event.closesAt ||
          event.at - event.closesAt >= policy.signalTTL ||
          event.closesAt - event.opensAt !== m.cadence.step)
      )
        return;
      lane.pending = structuredClone(value);
      queue.add(lane);
      drain();
    });
    if (current(lane) && lane.generation === generation) lane.stop = stop;
    else stop();
  }
  async function evaluate(lane: Lane) {
    const { scope, id } = lane.job;
    const delivery = lane.pending!;
    const valid = () => {
      const age = now() - delivery.received;
      return current(lane) && age >= 0 && age < 2000;
    };
    if (!valid() || !(await authorized(lane.job)) || !valid()) {
      retire(lane);
      return;
    }
    const count = await runtime.pass(scope, id, 1, { ...delivery, current: valid });
    if (!current(lane)) return;
    if (count !== 1) {
      retire(lane);
      return;
    }
    lane.cursor++;
    lane.pending = undefined;
    attach(lane);
  }
  function drain() {
    for (const lane of queue) {
      if (active.size >= 2) return;
      const key = identity(lane.job);
      if (active.has(key)) continue;
      queue.delete(lane);
      const task = Promise.resolve()
        .then(() => evaluate(lane))
        .catch(() => retire(lane))
        .finally(() => {
          active.delete(key);
          drain();
        });
      active.set(key, task);
    }
  }
  function stop() {
    closed = true;
    for (const lane of lanes.values()) retire(lane);
  }
  signal.addEventListener("abort", stop, { once: true });
  async function reconcile(jobs: Job[]) {
    const running = new Set(jobs.filter((j) => j.state === "running").map(identity));
    for (const [key, lane] of lanes) {
      if (!running.has(key) || (!lane.pending && now() - lane.since > 5000)) retire(lane);
    }
    for (const job of jobs) {
      if (closed || signal.aborted) return;
      const key = identity(job);
      if (active.has(key) || lanes.has(key)) continue;
      if (job.state !== "running" || lanes.size >= limit) {
        // Paused/stopped protection and overflow use the original
        // scheduler, never alongside an event lane for this bot.
        if ((await authorized(job)) && !signal.aborted && !closed) await runtime.pass(job.scope, job.id, 1);
        continue;
      }
      const state = await runtime.status(job.scope, job.id);
      if (state.state !== "running" || closed || signal.aborted) continue;
      const lane: Lane = { job, cursor: state.cursor, manifest: state.manifest, since: now(), generation: 0 };
      lanes.set(key, lane);
      attach(lane);
    }
  }
  return {
    // Discovery is single-flight. The next scheduler pass reads current state.
    reconcile(jobs: Job[]) {
      return (scan ??= reconcile(jobs).finally(() => {
        scan = undefined;
      }));
    },
    async close() {
      stop();
      signal.removeEventListener("abort", stop);
      await Promise.allSettled([scan, ...active.values()]);
    },
  };
}
