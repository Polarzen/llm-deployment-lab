import {
  type EditableNode,
  exportNodeSetup,
  importNodeSetup,
  type StoredClusterNode,
} from "./cluster-setup.ts";
import { clusterArray, clusterFields } from "./cluster-source.ts";
import { routingInteger } from "./instance-routing-source.ts";
import { comparePipeline, type Interval, type PipelineRun } from "./pipeline-scheduling.ts";
import {
  capturePipeline,
  type PipelineSource,
  pipelineTiming,
  readPipelineSource,
  type StageSelection,
} from "./pipeline-source.ts";
export type PipelineSetup = {
  scene: "A" | "B";
  nodes: StoredClusterNode[];
  source: PipelineSource;
};
export type PipelineRecord = {
  id: string;
  name: string;
  scene: "A" | "B";
  source: PipelineSource;
  origin: { session: number | null; sourceRevision: number | null; draftRevision: number | null };
  selected: { request: string; token: number } | null;
  expected: CompactRun[];
};
export type PipelineArchive = { version: 1; setups: PipelineSetup[]; records: PipelineRecord[] };
const max = Number.MAX_SAFE_INTEGER;
const integer = (v: unknown, path: string, limit = max) => routingInteger(v, 0, limit, path);
const scene = (s: unknown, hasB: boolean): "A" | "B" => {
  if (s !== "A" && (s !== "B" || !hasB)) throw Error("invalid pipeline scene");
  return s;
};
const exact = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const selections = (s: PipelineSource): StageSelection[] =>
  s.stages.map(({ node, engineDeviceId, modelDeviceId, shards, stepsPerLayer }) => ({
    node,
    engineDeviceId,
    modelDeviceId,
    shards,
    stepsPerLayer,
  }));
export function capturePipelineSetup(
  s: "A" | "B",
  nodes: readonly EditableNode[],
  source: PipelineSource,
): PipelineSetup {
  const normalized = readPipelineSource(source);
  const selected = normalized.stages.map((s) => {
    const n = nodes.find((n) => n.id === s.node);
    if (!n) throw Error("missing selected node " + s.node);
    return exportNodeSetup({ ...n, instances: [] });
  });
  return readPipelineSetup({ scene: s, nodes: selected, source: normalized }, s === "B");
}
export function openPipelineSetup(setup: PipelineSetup) {
  return { nodes: setup.nodes.map(importNodeSetup), source: structuredClone(setup.source) };
}
export function readPipelineSetup(value: unknown, hasB: boolean): PipelineSetup {
  const r = clusterFields(value, ["scene", "nodes", "source"], "pipeline.setup");
  const s = scene(r.scene, hasB),
    source = readPipelineSource(r.source);
  const nodes = clusterArray(
    r.nodes,
    source.stages.length,
    source.stages.length,
    "setup.nodes",
  ).map(importNodeSetup);
  const rebuilt = capturePipeline(
    nodes,
    selections(source),
    source.model.definition.id,
    source.engine,
    source.context,
    source.window,
    source.links,
    source.requests,
    source.offline,
  );
  if (!exact(rebuilt, source)) throw Error("pipeline setup raw facts differ from editable nodes");
  return { scene: s, nodes: nodes.map(exportNodeSetup), source: rebuilt };
}
const compactInterval = (x: Interval) => ({ ...x });
function observation(r: PipelineRun, request: string, token: number) {
  return {
    request,
    token,
    stages: r.stages.flatMap((s) =>
      s.intervals.filter((x) => x.request === request && x.token === token).map(compactInterval),
    ),
    directions: r.directions.flatMap((s) =>
      s.intervals.filter((x) => x.request === request && x.token === token).map(compactInterval),
    ),
  };
}
function compactRun(r: PipelineRun, selected: PipelineRecord["selected"]) {
  const first = r.stages[0].intervals[0],
    contention = r.events.find(
      (e) =>
        e.kind === "wait-admission" ||
        e.kind.endsWith("interrupt") ||
        ((e.kind === "compute-start" || e.kind === "transfer-start") &&
          typeof e.details === "object" &&
          e.details &&
          "ready" in e.details &&
          Number(e.details.ready) < e.step),
    );
  const last = [...r.events].reverse().find((e) => e.kind === "delivered");
  return {
    mode: r.mode,
    end: r.end,
    E: r.E,
    window: r.window,
    highestWindow: r.highestWindow,
    totals: r.totals,
    requests: r.requests.map(
      ({
        id,
        status,
        admitted,
        release,
        terminal,
        firstReturn,
        returned,
        slots,
        reason,
        wait,
        computed,
        sent,
      }) => ({
        id,
        status,
        admitted,
        release,
        terminal,
        firstReturn,
        returned,
        slots,
        reason,
        wait,
        computed,
        sent,
      }),
    ),
    stages: r.stages.map(({ node, busy, bubble, successful, discarded, queueWait }) => ({
      node,
      busy,
      bubble,
      successful,
      discarded,
      queueWait,
    })),
    directions: r.directions.map(
      ({ from, to, sent, busy, completeBytes, interruptedBytes, queueWait, longestWait }) => ({
        from,
        to,
        sent,
        busy,
        completeBytes,
        interruptedBytes,
        queueWait,
        longestWait,
      }),
    ),
    cards: r.cards.map(({ node, device, weight, perSlot, buffer, peak, peakStep, peakOrder }) => ({
      node,
      device,
      weight,
      perSlot,
      buffer,
      peak,
      peakStep,
      peakOrder,
    })),
    observations: {
      first: first ? observation(r, first.request, first.token) : null,
      contention:
        contention && contention.request && contention.token
          ? {
              step: contention.step,
              order: contention.order,
              kind: contention.kind,
              lane: contention.lane ?? null,
              ...observation(r, contention.request, contention.token),
            }
          : null,
      last: last ? { step: last.step, request: last.request, token: last.token } : null,
      selected: selected ? observation(r, selected.request, selected.token) : null,
    },
  };
}
type CompactRun = ReturnType<typeof compactRun>;
function readSelection(raw: unknown, source: PipelineSource): PipelineRecord["selected"] {
  if (raw === null) return null;
  const r = clusterFields(raw, ["request", "token"], "selected"),
    q = source.requests.find((x) => x.id === r.request);
  if (!q) throw Error("unknown selected request");
  return { request: q.id, token: routingInteger(r.token, 1, q.outputTokens, "selected.token") };
}
function readExpected(
  value: unknown,
  source: PipelineSource,
  index: number,
  selected: PipelineRecord["selected"],
): CompactRun {
  const r = clusterFields(
    value,
    [
      "mode",
      "end",
      "E",
      "window",
      "highestWindow",
      "totals",
      "requests",
      "stages",
      "directions",
      "cards",
      "observations",
    ],
    "expected run",
  );
  if (r.mode !== (index === 0 ? "serial" : "pipeline")) throw Error("mode order");
  const n = source.stages.length;
  // A historical observation must fit this frozen input, not the looser product-wide maximum.
  const timing = pipelineTiming(source);
  const bound = timing.bound;
  const step = (v: unknown) => integer(v, "step", bound);
  for (const k of ["end", "E"]) step(r[k]);
  routingInteger(r.window, 1, 8, "window");
  integer(r.highestWindow, "highestWindow", 8);
  const totals = clusterFields(
    r.totals,
    [
      "delivered",
      "failed",
      "rejected",
      "output",
      "discardedTokens",
      "discardedCompute",
      "sent",
      "firstReturn",
      "lastDelivery",
      "bubble",
    ],
    "totals",
  );
  for (const k of [
    "delivered",
    "failed",
    "rejected",
    "output",
    "discardedTokens",
    "discardedCompute",
    "sent",
  ])
    integer(totals[k], k);
  for (const k of ["firstReturn", "lastDelivery"]) if (totals[k] !== null) step(totals[k]);
  if (totals.bubble !== null) {
    const b = clusterFields(totals.bubble, ["numerator", "denominator"], "bubble");
    integer(b.numerator, "numerator");
    routingInteger(b.denominator, 1, max, "denominator");
  }
  const checkSame = (keys: string[], expected: string[]) => {
    if (
      keys.length !== expected.length ||
      new Set(keys).size !== keys.length ||
      keys.some((k) => !expected.includes(k))
    )
      throw Error("invalid evidence identity");
  };
  const qs = clusterArray(
    r.requests,
    source.requests.length,
    source.requests.length,
    "requests",
  ).map((raw) => {
    const q = clusterFields(
      raw,
      [
        "id",
        "status",
        "admitted",
        "release",
        "terminal",
        "firstReturn",
        "returned",
        "slots",
        "reason",
        "wait",
        "computed",
        "sent",
      ],
      "request evidence",
    );
    const src = source.requests.find((x) => x.id === q.id);
    if (!src || !["delivered", "failed", "rejected"].includes(String(q.status)))
      throw Error("invalid request evidence");
    step(q.terminal);
    for (const k of ["admitted", "release", "firstReturn"]) if (q[k] !== null) step(q[k]);
    integer(q.returned, "returned", src.outputTokens);
    integer(q.slots, "slots", 32768);
    if (q.reason !== null && typeof q.reason !== "string") throw Error("reason");
    const w = clusterFields(q.wait, ["entry", "stage", "direction", "compute", "transfer"], "wait");
    for (const v of Object.values(w)) integer(v, "wait");
    for (const k of ["computed", "sent"])
      for (const v of clusterArray(q[k], n, n, k)) integer(v, k);
    return src.id;
  });
  checkSame(
    qs,
    source.requests.map((q) => q.id),
  );
  const stages = clusterArray(r.stages, n, n, "stages").map((raw) => {
    const x = clusterFields(
      raw,
      ["node", "busy", "bubble", "successful", "discarded", "queueWait"],
      "stage evidence",
    );
    for (const k of ["busy", "bubble", "successful", "discarded", "queueWait"]) integer(x[k], k);
    return String(x.node);
  });
  checkSame(
    stages,
    source.stages.map((s) => s.node),
  );
  const links = clusterArray(r.directions, n, n, "directions").map((raw) => {
    const x = clusterFields(
      raw,
      [
        "from",
        "to",
        "sent",
        "busy",
        "completeBytes",
        "interruptedBytes",
        "queueWait",
        "longestWait",
      ],
      "direction evidence",
    );
    for (const k of [
      "sent",
      "busy",
      "completeBytes",
      "interruptedBytes",
      "queueWait",
      "longestWait",
    ])
      integer(x[k], k);
    return JSON.stringify([x.from, x.to]);
  });
  checkSame(
    links,
    source.stages.map((s, i) => JSON.stringify([s.node, source.stages[(i + 1) % n].node])),
  );
  const expectedCards = source.stages.flatMap((s) =>
    s.shards.map((c) => JSON.stringify([s.node, c.deviceId])),
  );
  const cards = clusterArray(r.cards, expectedCards.length, expectedCards.length, "cards").map(
    (raw) => {
      const c = clusterFields(
        raw,
        ["node", "device", "weight", "perSlot", "buffer", "peak", "peakStep", "peakOrder"],
        "card evidence",
      );
      for (const k of ["weight", "perSlot", "buffer", "peak", "peakOrder"]) integer(c[k], k);
      step(c.peakStep);
      return JSON.stringify([c.node, c.device]);
    },
  );
  checkSame(cards, expectedCards);
  const o = clusterFields(
    r.observations,
    ["first", "contention", "last", "selected"],
    "observations",
  );
  function obs(raw: unknown, contention = false) {
    if (raw === null) return null;
    const x = clusterFields(
      raw,
      [
        "request",
        "token",
        "stages",
        "directions",
        ...(contention ? ["step", "order", "kind", "lane"] : []),
      ],
      "observation",
    );
    const q = readSelection({ request: x.request, token: x.token }, source);
    if (contention) {
      step(x.step);
      integer(x.order, "order");
      if (
        typeof x.kind !== "string" ||
        ![
          "wait-admission",
          "transfer-interrupt",
          "compute-interrupt",
          "compute-start",
          "transfer-start",
        ].includes(x.kind)
      )
        throw Error("observation.kind");
      if (x.lane !== null) integer(x.lane, "lane", n - 1);
    }
    for (const k of ["stages", "directions"]) {
      const lanes = new Set<number>();
      for (const v of clusterArray(x[k], 0, n, k)) {
        const y = clusterFields(
          v,
          ["request", "token", "lane", "start", "end", "ready", "interrupted", "bytes"],
          "interval",
        );
        if (y.request !== x.request || y.token !== x.token || typeof y.interrupted !== "boolean")
          throw Error("observation identity");
        const lane = integer(y.lane, "lane", n - 1);
        if (lanes.has(lane)) throw Error("duplicate observation lane");
        lanes.add(lane);
        const from = step(y.start),
          to = step(y.end),
          ready = step(y.ready);
        if (ready > from || from > to) throw Error("interval order");
        integer(y.bytes, "bytes", k === "stages" ? 0 : timing.directions[lane].payload);
      }
    }
    return q;
  }
  obs(o.first);
  obs(o.contention, true);
  if (!exact(obs(o.selected), selected)) throw Error("selected observation mismatch");
  if (o.last !== null) {
    const x = clusterFields(o.last, ["step", "request", "token"], "last");
    step(x.step);
    readSelection({ request: x.request, token: x.token }, source);
  }
  return structuredClone(value) as CompactRun;
}
export function createPipelineRecord(
  id: string,
  name: string,
  s: "A" | "B",
  source: PipelineSource,
  selected: PipelineRecord["selected"] = null,
  origin: PipelineRecord["origin"] = { session: null, sourceRevision: null, draftRevision: null },
): PipelineRecord {
  const computed = comparePipeline(source);
  if (computed.status !== "complete") throw Error("cannot archive blocked pipeline");
  return readPipelineRecord(
    {
      id,
      name,
      scene: s,
      source: computed.group.source,
      selected,
      origin,
      expected: computed.runs.map((r) => compactRun(r, selected)),
    },
    s === "B",
  );
}
export function readPipelineRecord(raw: unknown, hasB: boolean): PipelineRecord {
  const r = clusterFields(
    raw,
    ["id", "name", "scene", "source", "origin", "selected", "expected"],
    "pipeline.record",
  );
  if (
    typeof r.id !== "string" ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(r.id) ||
    typeof r.name !== "string" ||
    !r.name.trim() ||
    r.name.length > 64
  )
    throw Error("invalid record ID/name");
  const s = scene(r.scene, hasB),
    source = readPipelineSource(r.source),
    selected = readSelection(r.selected, source);
  const expected = clusterArray(r.expected, 2, 2, "expected").map((v, i) =>
    readExpected(v, source, i, selected),
  );
  const metadata = clusterFields(
    r.origin,
    ["session", "sourceRevision", "draftRevision"],
    "origin",
  );
  const origin = {
    session: metadata.session === null ? null : integer(metadata.session, "session"),
    sourceRevision:
      metadata.sourceRevision === null ? null : integer(metadata.sourceRevision, "sourceRevision"),
    draftRevision:
      metadata.draftRevision === null ? null : integer(metadata.draftRevision, "draftRevision"),
  };
  return { id: r.id, name: r.name, scene: s, source, origin, selected, expected };
}
export function readPipelineArchive(raw: unknown, hasB: boolean): PipelineArchive {
  const r = clusterFields(raw, ["version", "setups", "records"], "pipeline archive");
  if (r.version !== 1) throw Error("unknown pipeline version");
  const setups = clusterArray(r.setups, 0, 2, "setups").map((x) => readPipelineSetup(x, hasB)),
    records = clusterArray(r.records, 0, 2, "records").map((x) => readPipelineRecord(x, hasB));
  if (
    (!setups.length && !records.length) ||
    new Set(setups.map((s) => s.scene)).size !== setups.length ||
    new Set(records.map((r) => r.id)).size !== records.length
  )
    throw Error("empty or duplicate pipeline archive");
  return { version: 1, setups, records };
}
export function verifyPipelineRecord(record: PipelineRecord) {
  const r = readPipelineRecord(record, record.scene === "B"),
    computed = comparePipeline(r.source);
  if (computed.status !== "complete")
    return { status: "unverifiable" as const, differences: [], computed };
  const differences: { path: string; expected: unknown; actual: unknown }[] = [];
  function visit(a: unknown, b: unknown, path: string) {
    if (a === b) return;
    if (
      a &&
      b &&
      typeof a === "object" &&
      typeof b === "object" &&
      Array.isArray(a) === Array.isArray(b)
    ) {
      const aa = a as Record<string, unknown>,
        bb = b as Record<string, unknown>;
      for (const k of new Set([...Object.keys(aa), ...Object.keys(bb)])) {
        const x = (bb[k] ?? aa[k]) as Record<string, unknown> | undefined;
        const label =
          Array.isArray(a) && x && typeof x === "object"
            ? (x.mode ??
              x.id ??
              (x.node && x.device ? x.node + "/" + x.device : x.node) ??
              (x.from && x.to ? x.from + "→" + x.to : ""))
            : "";
        visit(aa[k], bb[k], path + "." + k + (label ? "[" + label + "]" : ""));
      }
      return;
    }
    differences.push({ path, expected: a, actual: b });
  }
  visit(
    r.expected,
    computed.runs.map((x) => compactRun(x, r.selected)),
    record.id,
  );
  return {
    status: differences.length ? ("different" as const) : ("consistent" as const),
    differences,
    computed,
  };
}
