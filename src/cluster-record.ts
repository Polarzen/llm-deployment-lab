import {
  type ClusterComparison,
  type ClusterRun,
  clusterStrategies,
  compareCluster,
} from "./cluster-scheduling.ts";
import { type ClusterSetup, readClusterSetup } from "./cluster-setup.ts";
import {
  type ClusterFacts,
  clusterArray,
  clusterFields,
  clusterMaxStep,
  readClusterFacts,
  tuple,
} from "./cluster-source.ts";
import { routingInteger } from "./instance-routing-source.ts";

export const clusterRecordVersion = 1 as const;
function compactRun(run: ClusterRun) {
  return {
    strategy: run.strategy,
    end: run.end,
    totals: run.totals,
    requests: run.result.map((r) => ({
      id: r.input.id,
      status: r.status,
      terminal: r.terminal,
      reason: r.reason,
      wait: r.wait,
      returnWait: r.returnWait,
      attempts: r.attempts.map((a) => ({ ...a })),
      waits: r.waits.map(
        (w) =>
          [
            w.start,
            w.end,
            w.blocker,
            w.blocker
              ? []
              : w.candidates
                  .filter((c) => !c.permanent.includes("wrong-model"))
                  .flatMap((c) =>
                    [...c.permanent, ...c.temporary].map((reason) => [c.node, c.instance, reason]),
                  ),
          ] as const,
      ),
    })),
    cards: run.cards.map((c) => ({
      node: c.node,
      device: c.device,
      available: c.available,
      resident: c.resident,
      peak: c.peak,
      peakStep: c.peakStep,
      peakOrder: c.peakOrder,
    })),
    pools: run.pools,
    decisions: run.events
      .filter((e) => ["dispatch", "reject", "fail"].includes(e.kind))
      .map(
        (e) =>
          [
            e.step,
            e.order,
            e.kind,
            e.request ?? null,
            e.node ?? null,
            e.instance ?? null,
            e.reason ?? null,
          ] as const,
      ),
    nodePeaks: run.nodePeaks,
    aggregatePeak: run.aggregatePeak,
    links: run.links.map((l) => ({
      from: l.from,
      to: l.to,
      sent: l.sent,
      completeInput: l.completeInput,
      deliveredOutput: l.deliveredOutput,
      interruptedInput: l.interruptedInput,
      intervals: l.intervals,
    })),
  };
}
type CompactRun = ReturnType<typeof compactRun>;
export type ClusterOrigin = {
  sourceRevision: number | null;
  draftRevision: number | null;
  session: number | null;
};
export type ClusterRecord = {
  id: string;
  name: string;
  scene: "A" | "B";
  origin: ClusterOrigin;
  source: ClusterFacts;
  expected: CompactRun[];
};
export type ClusterArchive = {
  version: typeof clusterRecordVersion;
  setups: ClusterSetup[];
  records: ClusterRecord[];
};
export function createClusterRecord(
  id: string,
  name: string,
  scene: "A" | "B",
  comparison: ClusterComparison,
  origin: ClusterOrigin = { sourceRevision: null, draftRevision: null, session: null },
): ClusterRecord {
  if (comparison.status !== "complete" || comparison.results.length !== 4)
    throw new Error("record requires completed cluster comparison");
  return readClusterRecord(
    {
      id,
      name,
      scene,
      origin,
      source: structuredClone(comparison.group.source),
      expected: comparison.results.map(compactRun),
    },
    scene === "B",
  );
}
function integer(value: unknown, label: string, max = Number.MAX_SAFE_INTEGER, min = 0) {
  return routingInteger(value, min, max, label);
}
function step(v: unknown, label: string) {
  return integer(v, label, clusterMaxStep);
}
function interval(v: unknown, label: string) {
  if (v === null) return;
  const r = clusterFields(v, ["start", "end"], label);
  const start = step(r.start, `${label}.start`),
    end = step(r.end, `${label}.end`);
  if (end < start) throw new Error(`${label}: reversed interval`);
}
function objectPeak(v: unknown, label: string) {
  const p = clusterFields(v, ["bytes", "step", "order"], label);
  if (typeof p.bytes !== "string" || !/^(0|[1-9][0-9]{0,18})$/.test(p.bytes))
    throw new Error(`${label}: bytes`);
  step(p.step, `${label}.step`);
  integer(p.order, `${label}.order`, 2048);
}
function sameUnique(actual: string[], expected: string[], label: string) {
  if (
    actual.length !== expected.length ||
    new Set(actual).size !== actual.length ||
    actual.some((x) => !expected.includes(x))
  )
    throw new Error(`${label}: reference set`);
}
function readRun(raw: unknown, source: ClusterFacts, index: number): CompactRun {
  const run = clusterFields(
    raw,
    [
      "strategy",
      "end",
      "totals",
      "requests",
      "cards",
      "pools",
      "decisions",
      "nodePeaks",
      "aggregatePeak",
      "links",
    ],
    "run",
  );
  if (run.strategy !== clusterStrategies[index]) throw new Error("cluster strategy order");
  step(run.end, "run.end");
  const total = clusterFields(
    run.totals,
    [
      "delivered",
      "rejected",
      "failed",
      "attempts",
      "remote",
      "retried",
      "retryDelivered",
      "output",
      "discarded",
      "work",
      "wait",
      "returnWait",
      "sent",
    ],
    "run.totals",
  );
  for (const [k, v] of Object.entries(total)) integer(v, `totals.${k}`);
  const requests = clusterArray(
    run.requests,
    source.requests.length,
    source.requests.length,
    "run.requests",
  );
  for (const [i, raw] of requests.entries()) {
    const r = clusterFields(
      raw,
      ["id", "status", "terminal", "reason", "wait", "returnWait", "attempts", "waits"],
      "request",
    );
    if (
      r.id !== source.requests[i].id ||
      !["delivered", "failed", "rejected"].includes(String(r.status)) ||
      (r.reason !== null && typeof r.reason !== "string")
    )
      throw new Error("invalid request evidence");
    step(r.terminal, "terminal");
    integer(r.wait, "wait", clusterMaxStep);
    integer(r.returnWait, "returnWait", clusterMaxStep);
    const a = clusterArray(r.attempts, 0, 2, "attempts");
    for (const [idx, value] of a.entries()) {
      const x = clusterFields(
        value,
        [
          "number",
          "node",
          "instance",
          "slots",
          "admitted",
          "input",
          "inputBytes",
          "compute",
          "computed",
          "outputQueued",
          "output",
          "outputBytes",
          "release",
          "end",
          "outcome",
        ],
        "attempt",
      );
      const n = source.nodes.find((n) => n.id === x.node);
      if (
        !n?.facts.instances.some((i) => i.engineDeviceId === x.instance) ||
        x.number !== idx + 1 ||
        !["delivered", "interrupted"].includes(String(x.outcome))
      )
        throw new Error("invalid attempt reference");
      integer(x.slots, "slots", 32768, 1);
      step(x.admitted, "admitted");
      interval(x.input, "input");
      interval(x.compute, "compute");
      interval(x.output, "output");
      integer(x.inputBytes, "input bytes", 131072);
      integer(x.outputBytes, "output bytes", 2048);
      integer(x.computed, "computed", 512);
      if (x.outputQueued !== null) step(x.outputQueued, "outputQueued");
      step(x.release, "release");
      step(x.end, "attempt.end");
    }
    for (const w of clusterArray(r.waits, 0, 1024, "waits")) {
      if (
        !Array.isArray(w) ||
        w.length !== 4 ||
        (w[2] !== null && !source.requests.some((q) => q.id === w[2]))
      )
        throw new Error("invalid wait reference");
      if (step(w[1], "wait end") <= step(w[0], "wait start"))
        throw new Error("invalid wait interval");
      for (const raw of clusterArray(w[3], 0, 128, "wait reasons")) {
        if (
          !Array.isArray(raw) ||
          raw.length !== 3 ||
          !source.nodes.some(
            (n) => n.id === raw[0] && n.facts.instances.some((i) => i.engineDeviceId === raw[1]),
          ) ||
          typeof raw[2] !== "string" ||
          raw[2].length > 128
        )
          throw new Error("invalid wait reason");
      }
    }
  }
  const cardKeys = source.nodes.flatMap((n) =>
    n.facts.pools.filter((p) => p.kind === "gpu").map((p) => tuple(n.id, p.id)),
  );
  const cards = clusterArray(run.cards, cardKeys.length, cardKeys.length, "cards").map((raw) => {
    const c = clusterFields(
      raw,
      ["node", "device", "available", "resident", "peak", "peakStep", "peakOrder"],
      "card",
    );
    if (typeof c.node !== "string" || typeof c.device !== "string")
      throw new Error("invalid card reference");
    integer(c.available, "available");
    integer(c.resident, "resident");
    integer(c.peak, "peak");
    step(c.peakStep, "peakStep");
    integer(c.peakOrder, "peakOrder", 2048);
    return tuple(c.node, c.device);
  });
  sameUnique(cards, cardKeys, "cards");
  const poolKeys = source.nodes.flatMap((n) => n.facts.pools.map((p) => tuple(n.id, p.id)));
  const pools = clusterArray(run.pools, poolKeys.length, poolKeys.length, "pools").map((raw) => {
    const p = clusterFields(
      raw,
      [
        "node",
        "device",
        "kind",
        "capacity",
        "reserved",
        "other",
        "pressure",
        "available",
        "resident",
        "unknown",
        "final",
      ],
      "pool",
    );
    if (
      typeof p.node !== "string" ||
      typeof p.device !== "string" ||
      !source.nodes.some(
        (n) => n.id === p.node && n.facts.pools.some((x) => x.id === p.device && x.kind === p.kind),
      ) ||
      typeof p.unknown !== "boolean"
    )
      throw new Error("invalid pool reference");
    for (const k of ["capacity", "reserved", "other", "pressure", "resident", "final"])
      integer(p[k], k);
    if (p.available !== null) integer(p.available, "available");
    return tuple(p.node, p.device);
  });
  sameUnique(pools, poolKeys, "pools");
  for (const raw of clusterArray(run.decisions, 0, 128, "decisions")) {
    if (
      !Array.isArray(raw) ||
      raw.length !== 7 ||
      !["dispatch", "reject", "fail"].includes(raw[2]) ||
      !source.requests.some((r) => r.id === raw[3]) ||
      (raw[6] !== null && typeof raw[6] !== "string")
    )
      throw new Error("invalid decision");
    step(raw[0], "decision.step");
    integer(raw[1], "decision.order", 2048);
    if (raw[2] === "dispatch") {
      if (
        !source.nodes.some(
          (n) => n.id === raw[4] && n.facts.instances.some((i) => i.engineDeviceId === raw[5]),
        )
      )
        throw new Error("invalid dispatch target");
    } else if (raw[4] !== null || raw[5] !== null) throw new Error("invalid non-dispatch target");
  }
  const nkeys = clusterArray(
    run.nodePeaks,
    source.nodes.length,
    source.nodes.length,
    "node peaks",
  ).map((raw) => {
    const p = clusterFields(raw, ["node", "bytes", "step", "order"], "node peak");
    if (typeof p.node !== "string") throw new Error("invalid peak node");
    objectPeak({ bytes: p.bytes, step: p.step, order: p.order }, "node peak");
    return p.node;
  });
  sameUnique(
    nkeys,
    source.nodes.map((n) => n.id),
    "node peaks",
  );
  objectPeak(run.aggregatePeak, "aggregate");
  const lkeys = clusterArray(run.links, source.links.length, source.links.length, "links").map(
    (raw) => {
      const l = clusterFields(
        raw,
        ["from", "to", "sent", "completeInput", "deliveredOutput", "interruptedInput", "intervals"],
        "direction",
      );
      if (typeof l.from !== "string" || typeof l.to !== "string")
        throw new Error("invalid direction reference");
      for (const k of ["sent", "completeInput", "deliveredOutput", "interruptedInput"])
        integer(l[k], k);
      for (const raw of clusterArray(l.intervals, 0, 128, "direction.intervals")) {
        const x = clusterFields(
          raw,
          ["request", "attempt", "kind", "start", "end", "planned", "sent", "interrupted"],
          "transfer",
        );
        if (
          !source.requests.some((q) => q.id === x.request) ||
          !["input", "output"].includes(String(x.kind)) ||
          typeof x.interrupted !== "boolean"
        )
          throw new Error("invalid transfer reference");
        integer(x.attempt, "attempt", 2, 1);
        interval({ start: x.start, end: x.end }, "transfer");
        integer(x.planned, "planned", 131072, 1);
        integer(x.sent, "sent", 131072);
      }
      return tuple(l.from, l.to);
    },
  );
  sameUnique(
    lkeys,
    source.links.map((l) => tuple(l.from, l.to)),
    "links",
  );
  return structuredClone(raw) as CompactRun;
}
export function readClusterRecord(value: unknown, hasB: boolean): ClusterRecord {
  const r = clusterFields(
    value,
    ["id", "name", "scene", "origin", "source", "expected"],
    "cluster record",
  );
  if (
    typeof r.id !== "string" ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(r.id) ||
    typeof r.name !== "string" ||
    !r.name.trim() ||
    r.name.length > 64
  )
    throw new Error("invalid cluster record identity");
  if (r.scene !== "A" && (r.scene !== "B" || !hasB)) throw new Error("cluster record scene");
  const metadata = clusterFields(
    r.origin,
    ["sourceRevision", "draftRevision", "session"],
    "record.origin",
  );
  const origin = {
    sourceRevision:
      metadata.sourceRevision === null ? null : integer(metadata.sourceRevision, "sourceRevision"),
    draftRevision:
      metadata.draftRevision === null ? null : integer(metadata.draftRevision, "draftRevision"),
    session: metadata.session === null ? null : integer(metadata.session, "session"),
  };
  const source = readClusterFacts(r.source);
  const expected = clusterArray(r.expected, 4, 4, "strategies").map((raw, index) =>
    readRun(raw, source, index),
  );
  return { id: r.id, name: r.name, scene: r.scene, origin, source, expected };
}
export function readClusterArchive(value: unknown, hasB: boolean): ClusterArchive {
  const r = clusterFields(value, ["version", "setups", "records"], "cluster envelope");
  if (r.version !== clusterRecordVersion) throw new Error("unknown cluster record rule");
  const setups = clusterArray(r.setups, 0, 2, "setups").map((v) => readClusterSetup(v, hasB));
  const records = clusterArray(r.records, 0, 2, "records").map((v) => readClusterRecord(v, hasB));
  if (!setups.length && !records.length) throw new Error("empty cluster envelope");
  if (
    new Set(setups.map((s) => s.scene)).size !== setups.length ||
    new Set(records.map((r) => r.id)).size !== records.length
  )
    throw new Error("duplicate cluster setup or record");
  return { version: clusterRecordVersion, setups, records };
}
export function verifyClusterRecord(record: ClusterRecord) {
  const r = readClusterRecord(record, record.scene === "B"),
    computed = compareCluster(r.source);
  if (computed.status !== "complete")
    return { status: "unverifiable" as const, differences: [], computed };
  const differences: { path: string; expected: unknown; actual: unknown }[] = [];
  const visit = (expected: unknown, actual: unknown, path: string) => {
    if (expected === actual) return;
    if (
      expected &&
      actual &&
      typeof expected === "object" &&
      typeof actual === "object" &&
      Array.isArray(expected) === Array.isArray(actual)
    ) {
      const a = expected as Record<string, unknown>,
        b = actual as Record<string, unknown>;
      const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
      for (const key of keys) {
        const item = b[key] ?? a[key];
        let label = key;
        if (Array.isArray(actual) && item && typeof item === "object" && !Array.isArray(item)) {
          const x = item as Record<string, unknown>;
          label += x.strategy
            ? `[${x.strategy}]`
            : x.from && x.to
              ? `[${x.from}→${x.to}]`
              : x.node && x.device
                ? `[${x.node}/${x.device}]`
                : x.id
                  ? `[${x.id}]`
                  : x.node
                    ? `[${x.node}]`
                    : "";
        }
        visit(a[key], b[key], `${path}.${label}`);
      }
      return;
    }
    differences.push({ path, expected, actual });
  };
  visit(r.expected, computed.results.map(compactRun), r.id);
  return {
    status: differences.length ? ("different" as const) : ("consistent" as const),
    differences,
    computed,
  };
}
