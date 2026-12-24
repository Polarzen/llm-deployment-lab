import {
  type ClusterFacts,
  type ClusterLink,
  type ClusterRequest,
  clusterMaxStep,
  deriveCluster,
  transferDuration,
  transferredBytes,
  tuple,
} from "./cluster-source.ts";
import { routingSafe } from "./instance-routing-source.ts";
export const clusterStrategies = [
  "round-robin",
  "least-requests",
  "resource-aware",
  "network-cost",
] as const;
export type ClusterStrategy = (typeof clusterStrategies)[number];
type Group = ReturnType<typeof deriveCluster>;
type Definition = Group["nodes"][number]["group"]["instances"][number];
type Interval = { start: number; end: number };
export type ClusterAttempt = {
  number: number;
  node: string;
  instance: string;
  slots: number;
  admitted: number;
  input: Interval | null;
  inputBytes: number;
  compute: Interval | null;
  computed: number;
  outputQueued: number | null;
  output: Interval | null;
  outputBytes: number;
  release: number | null;
  end: number | null;
  outcome: "delivered" | "interrupted" | null;
};
export type ClusterTrial = {
  node: string;
  instance: string;
  active: number;
  slots: number;
  permanent: string[];
  temporary: string[];
  cards: {
    device: string;
    before: number;
    delta: string;
    after: string;
    available: number;
    shortage: string;
  }[];
  score: { numerator: string; denominator: number; devices: string[] } | null;
  inputSteps: number | null;
  returnSteps: number | null;
  inputBytes: number;
  returnBytes: number;
};
type Status =
  | "pending"
  | "waiting"
  | "input"
  | "computing"
  | "return-queue"
  | "returning"
  | "delivered"
  | "rejected"
  | "failed";
type Waiting = Interval & { blocker: string | null; candidates: ClusterTrial[] };
export type ClusterRequestResult = {
  input: ClusterRequest;
  index: number;
  status: Status;
  terminal: number | null;
  reason: string | null;
  attempts: ClusterAttempt[];
  waits: Waiting[];
  wait: number;
  returnWait: number;
};
type Runtime = {
  node: string;
  definition: Definition;
  online: boolean;
  active: ClusterRequestResult[];
};
type Card = {
  node: string;
  device: string;
  available: number;
  resident: number;
  used: number;
  peak: number;
  peakStep: number;
  peakOrder: number;
};
type Transfer = {
  request: ClusterRequestResult;
  attempt: ClusterAttempt;
  kind: "input" | "output";
  bytes: number;
  start: number;
  end: number;
};
type LinkRuntime = {
  link: ClusterLink;
  active: Transfer | null;
  queue: ClusterRequestResult[];
  sent: number;
  completeInput: number;
  deliveredOutput: number;
  interruptedInput: number;
  intervals: {
    request: string;
    attempt: number;
    kind: "input" | "output";
    start: number;
    end: number;
    planned: number;
    sent: number;
    interrupted: boolean;
  }[];
};
type Peak = { bytes: string; step: number; order: number };
export type ClusterEvent = {
  step: number;
  order: number;
  kind: string;
  request?: string;
  node?: string;
  instance?: string;
  direction?: [string, string];
  attempt?: number;
  reason?: string;
  candidates?: ClusterTrial[];
  cards: { node: string; device: string; used: number }[];
  nodes: { node: string; online: boolean }[];
  running: { node: string; instance: string; online: boolean; active: string[] }[];
  links: {
    from: string;
    to: string;
    active: null | {
      request: string;
      kind: "input" | "output";
      start: number;
      end: number;
      bytes: number;
    };
    queue: string[];
    sent: number;
    completeInput: number;
    deliveredOutput: number;
    interruptedInput: number;
  }[];
  requests: { id: string; status: Status }[];
};
function compareFraction(
  a: NonNullable<ClusterTrial["score"]>,
  b: NonNullable<ClusterTrial["score"]>,
) {
  const d =
    BigInt(a.numerator) * BigInt(b.denominator) - BigInt(b.numerator) * BigInt(a.denominator);
  return d < 0n ? -1 : d > 0n ? 1 : 0;
}
function last(r: ClusterRequestResult) {
  const a = r.attempts.at(-1);
  if (!a) throw new Error("missing attempt");
  return a;
}
function* runCluster(group: Group, strategy: ClusterStrategy) {
  const source = group.source;
  const nodes = new Map(source.nodes.map((n, index) => [n.id, { index, online: true }]));
  const runtimes: Runtime[] = group.nodes.flatMap((n) =>
    n.group.instances.map((d) => ({ node: n.id, definition: d, online: true, active: [] })),
  );
  const cards: Card[] = group.nodes.flatMap((n) =>
    n.group.bills
      .filter((b) => b.kind === "gpu")
      .map((b) => {
        if (b.available === null) throw new Error("unavailable pool in running cluster");
        return {
          node: n.id,
          device: b.id,
          available: b.available,
          resident: b.required,
          used: b.required,
          peak: b.required,
          peakStep: 0,
          peakOrder: 0,
        };
      }),
  );
  const cardMap = new Map(cards.map((c) => [tuple(c.node, c.device), c]));
  const links: LinkRuntime[] = [...source.links]
    .sort(
      (a, b) =>
        (nodes.get(a.from)?.index ?? 0) - (nodes.get(b.from)?.index ?? 0) ||
        (nodes.get(a.to)?.index ?? 0) - (nodes.get(b.to)?.index ?? 0),
    )
    .map((link) => ({
      link,
      active: null,
      queue: [],
      sent: 0,
      completeInput: 0,
      deliveredOutput: 0,
      interruptedInput: 0,
      intervals: [],
    }));
  const linkMap = new Map(links.map((l) => [tuple(l.link.from, l.link.to), l]));
  const states: ClusterRequestResult[] = source.requests.map((input, index) => ({
    input,
    index,
    status: "pending",
    terminal: null,
    reason: null,
    attempts: [],
    waits: [],
    wait: 0,
    returnWait: 0,
  }));
  const ordered = [...states].sort(
    (a, b) => a.input.arrivalStep - b.input.arrivalStep || a.index - b.index,
  );
  let step = 0,
    order = 0,
    discarded = 0,
    delivered = 0,
    processed = 0;
  const events: ClusterEvent[] = [];
  const nodePeaks = new Map<string, Peak>();
  let aggregatePeak: Peak = { bytes: "0", step: 0, order: 0 };
  const cursor = new Map<string, number>();
  const emit = (
    kind: string,
    detail: Omit<
      Partial<ClusterEvent>,
      "step" | "order" | "kind" | "cards" | "running" | "links" | "requests" | "nodes"
    > = {},
  ) => {
    const o = order++;
    for (const c of cards)
      if (c.used > c.peak) {
        c.peak = c.used;
        c.peakStep = step;
        c.peakOrder = o;
      }
    for (const n of source.nodes) {
      const used = cards.filter((c) => c.node === n.id).reduce((s, c) => s + BigInt(c.used), 0n);
      const old = nodePeaks.get(n.id);
      if (!old || used > BigInt(old.bytes))
        nodePeaks.set(n.id, { bytes: used.toString(), step, order: o });
    }
    const used = cards.reduce((s, c) => s + BigInt(c.used), 0n);
    if (used > BigInt(aggregatePeak.bytes))
      aggregatePeak = { bytes: used.toString(), step, order: o };
    events.push({
      step,
      order: o,
      kind,
      ...detail,
      cards: cards.map(({ node, device, used }) => ({ node, device, used })),
      nodes: [...nodes].map(([node, state]) => ({ node, online: state.online })),
      running: runtimes.map((i) => ({
        node: i.node,
        instance: i.definition.engineDeviceId,
        online: i.online,
        active: i.active.map((r) => r.input.id),
      })),
      links: links.map((l) => ({
        from: l.link.from,
        to: l.link.to,
        queue: l.queue.map((r) => r.input.id),
        sent: l.sent,
        completeInput: l.completeInput,
        deliveredOutput: l.deliveredOutput,
        interruptedInput: l.interruptedInput,
        active: l.active
          ? {
              request: l.active.request.input.id,
              kind: l.active.kind,
              start: l.active.start,
              end: l.active.end,
              bytes: l.active.bytes,
            }
          : null,
      })),
      requests: states.map((r) => ({ id: r.input.id, status: r.status })),
    });
  };
  const trials = (r: ClusterRequestResult): ClusterTrial[] =>
    runtimes.map((i) => {
      const d = i.definition,
        input = r.input,
        local = i.node === input.entry,
        f = linkMap.get(tuple(input.entry, i.node)),
        b = linkMap.get(tuple(i.node, input.entry)),
        permanent: string[] = [],
        temporary: string[] = [];
      if (d.model !== input.model) permanent.push("wrong-model");
      if (!i.online) permanent.push("offline");
      if (input.inputTokens + input.outputTokens > d.context) permanent.push("context");
      if (!local) {
        if (!f?.link.enabled) permanent.push(f ? "input-disabled" : "input-missing");
        if (!b?.link.enabled) permanent.push(b ? "return-disabled" : "return-missing");
        if (f?.active) temporary.push("input-busy");
      }
      if (i.active.length >= d.parallel) temporary.push("parallel");
      const g = d.engine === "vllm" ? 16 : 1;
      const slots = Math.ceil((input.inputTokens + input.outputTokens) / g) * g;
      let score: ClusterTrial["score"] = null;
      const trialCards = d.cards.map((cost) => {
        const c = cardMap.get(tuple(i.node, cost.deviceId));
        if (!c) throw new Error("missing card");
        const delta = BigInt(cost.perSlot) * BigInt(slots);
        const after = BigInt(c.used) + delta,
          cap = BigInt(c.available);
        if (BigInt(c.resident) + delta > cap) permanent.push(`alone-memory:${c.device}`);
        if (after > cap) temporary.push(`memory:${c.device}`);
        if (c.available > 0) {
          const s = { numerator: after.toString(), denominator: c.available, devices: [c.device] };
          if (!score || compareFraction(s, score) > 0) score = s;
          else if (compareFraction(s, score) === 0) score.devices.push(c.device);
        }
        return {
          device: c.device,
          before: c.used,
          delta: delta.toString(),
          after: after.toString(),
          available: c.available,
          shortage: (after > cap ? after - cap : 0n).toString(),
        };
      });
      const inputBytes = local ? 0 : 4 * input.inputTokens,
        returnBytes = local ? 0 : 4 * input.outputTokens;
      return {
        node: i.node,
        instance: d.engineDeviceId,
        active: i.active.length,
        slots,
        permanent,
        temporary,
        cards: trialCards,
        score,
        inputSteps: local ? 0 : f?.link.enabled ? transferDuration(inputBytes, f.link) : null,
        returnSteps: local ? 0 : b?.link.enabled ? transferDuration(returnBytes, b.link) : null,
        inputBytes,
        returnBytes,
      };
    });
  const choose = (r: ClusterRequestResult, ts: ClusterTrial[]) => {
    const valid = ts.filter((t) => !t.permanent.length && !t.temporary.length);
    if (!valid.length) return null;
    if (strategy === "least-requests")
      return valid.reduce((a, b) => (a.active <= b.active ? a : b));
    if (strategy === "resource-aware")
      return valid.reduce((a, b) => {
        if (!a.score || !b.score) throw new Error("missing score");
        return compareFraction(a.score, b.score) <= 0 ? a : b;
      });
    if (strategy === "network-cost")
      return valid.reduce((a, b) => {
        const score = (t: ClusterTrial) => (t.inputSteps ?? Infinity) + (t.returnSteps ?? Infinity);
        return score(a) < score(b) || (score(a) === score(b) && a.active <= b.active) ? a : b;
      });
    const pool = runtimes.filter((i) => i.definition.model === r.input.model);
    const start = cursor.get(r.input.model) ?? 0;
    for (let n = 0; n < pool.length; n++) {
      const at = (n + start) % pool.length,
        p = pool[at];
      const winner = valid.find(
        (t) => t.node === p.node && t.instance === p.definition.engineDeviceId,
      );
      if (winner) {
        cursor.set(r.input.model, (at + 1) % pool.length);
        return winner;
      }
    }
    throw new Error("round robin invariant");
  };
  const activeOwner = (a: ClusterAttempt) => {
    const i = runtimes.find((i) => i.node === a.node && i.definition.engineDeviceId === a.instance);
    if (!i) throw new Error("missing attempt owner");
    return i;
  };
  const startTransfer = (
    l: LinkRuntime,
    r: ClusterRequestResult,
    kind: Transfer["kind"],
    announce = true,
  ) => {
    if (l.active || !l.link.enabled) throw new Error("busy or disabled direction");
    const a = last(r),
      bytes = 4 * (kind === "input" ? r.input.inputTokens : r.input.outputTokens),
      end = step + transferDuration(bytes, l.link);
    l.active = { request: r, attempt: a, kind, bytes, start: step, end };
    if (kind === "input") {
      a.input = { start: step, end };
      r.status = "input";
    } else {
      a.output = { start: step, end };
      r.status = "returning";
      r.returnWait += step - (a.outputQueued ?? step);
    }
    if (announce)
      emit(kind === "input" ? "input-start" : "return-start", {
        request: r.input.id,
        node: a.node,
        instance: a.instance,
        attempt: a.number,
        direction: [l.link.from, l.link.to],
      });
  };
  const closeTransfer = (l: LinkRuntime, interrupted: boolean) => {
    const t = l.active;
    if (!t) throw new Error("missing transfer");
    const n = interrupted ? transferredBytes(t.bytes, step - t.start, l.link) : t.bytes;
    l.sent += n;
    l.active = null;
    l.intervals.push({
      request: t.request.input.id,
      attempt: t.attempt.number,
      kind: t.kind,
      start: t.start,
      end: step,
      planned: t.bytes,
      sent: n,
      interrupted,
    });
    if (t.kind === "input") {
      t.attempt.input = { start: t.start, end: step };
      t.attempt.inputBytes = n;
      if (interrupted) l.interruptedInput += n;
      else l.completeInput += n;
    } else {
      if (interrupted) throw new Error("return interrupted");
      t.attempt.output = { start: t.start, end: step };
      t.attempt.outputBytes = n;
      l.deliveredOutput += n;
    }
    return t;
  };
  const deliver = (r: ClusterRequestResult, direction?: [string, string]) => {
    const a = last(r);
    r.status = "delivered";
    r.terminal = step;
    a.end = step;
    a.outcome = "delivered";
    delivered += r.input.outputTokens;
    emit("deliver", {
      request: r.input.id,
      node: a.node,
      instance: a.instance,
      attempt: a.number,
      ...(direction ? { direction } : {}),
    });
  };
  const startCompute = (r: ClusterRequestResult, announce = true) => {
    const a = last(r);
    a.compute = { start: step, end: step + r.input.outputTokens };
    r.status = "computing";
    if (announce)
      emit("compute-start", {
        request: r.input.id,
        node: a.node,
        instance: a.instance,
        attempt: a.number,
      });
  };
  const release = (r: ClusterRequestResult) => {
    const a = last(r),
      i = activeOwner(a);
    if (a.release !== null || !i.active.includes(r)) throw new Error("duplicate release");
    a.release = step;
    i.active = i.active.filter((q) => q !== r);
    for (const cost of i.definition.cards) {
      const c = cardMap.get(tuple(i.node, cost.deviceId));
      if (!c) throw new Error("missing release card");
      c.used -= routingSafe(BigInt(cost.perSlot) * BigInt(a.slots), "release");
      if (c.used < c.resident) throw new Error("negative KV");
    }
  };
  const terminate = (r: ClusterRequestResult, reason: string, candidates?: ClusterTrial[]) => {
    r.status = r.attempts.length ? "failed" : "rejected";
    r.terminal = step;
    r.reason = reason;
    emit(r.status === "failed" ? "fail" : "reject", {
      request: r.input.id,
      reason,
      ...(candidates ? { candidates } : {}),
    });
  };
  const queues = () => {
    const heads = new Map<string, ClusterRequestResult[]>();
    for (const r of ordered)
      if (r.status === "waiting") {
        const q = heads.get(r.input.model) ?? [];
        q.push(r);
        heads.set(r.input.model, q);
      }
    return [...heads.values()];
  };
  emit("resident");
  while (states.some((r) => r.terminal === null)) {
    for (const kind of ["output", "input"] as const)
      for (const l of links) {
        if (l.active?.kind !== kind || l.active.end !== step) continue;
        const t = closeTransfer(l, false);
        if (kind === "output") deliver(t.request, [l.link.from, l.link.to]);
        else {
          startCompute(t.request, false);
          emit("input-complete", {
            request: t.request.input.id,
            node: t.attempt.node,
            instance: t.attempt.instance,
            attempt: t.attempt.number,
            direction: [l.link.from, l.link.to],
          });
          emit("compute-start", {
            request: t.request.input.id,
            node: t.attempt.node,
            instance: t.attempt.instance,
            attempt: t.attempt.number,
          });
        }
      }
    for (const r of ordered)
      if (r.status === "computing" && last(r).compute?.end === step) {
        const a = last(r);
        a.computed = r.input.outputTokens;
        processed += a.computed;
        release(r);
        if (a.node === r.input.entry) deliver(r);
        else {
          const l = linkMap.get(tuple(a.node, r.input.entry));
          if (!l?.link.enabled) throw new Error("missing return path");
          a.outputQueued = step;
          r.status = "return-queue";
          l.queue.push(r);
          emit("compute-complete", {
            request: r.input.id,
            node: a.node,
            instance: a.instance,
            attempt: a.number,
            direction: [l.link.from, l.link.to],
          });
        }
      }
    if (states.every((r) => r.terminal !== null)) break;
    const failures = source.offline.filter((f) => f.step === step);
    for (const n of source.nodes)
      if (failures.some((f) => f.node === n.id && f.instance === null)) {
        const state = nodes.get(n.id);
        if (state) state.online = false;
      }
    const lost = runtimes.filter(
      (i) =>
        i.online &&
        failures.some(
          (f) =>
            f.node === i.node &&
            (f.instance === null || f.instance === i.definition.engineDeviceId),
        ),
    );
    for (const i of lost) i.online = false;
    for (const n of source.nodes)
      if (
        failures.some((f) => f.node === n.id && f.instance === null) &&
        !lost.some((i) => i.node === n.id)
      )
        emit("node-offline", { node: n.id, reason: "node" });
    for (const i of lost)
      emit("offline", {
        node: i.node,
        instance: i.definition.engineDeviceId,
        reason: nodes.get(i.node)?.online ? "instance" : "node",
      });
    for (const i of lost)
      for (const r of [...i.active]) {
        const a = last(r);
        if (r.status === "input") {
          const l = linkMap.get(tuple(r.input.entry, a.node));
          if (!l || l.active?.request !== r) throw new Error("input owner differs");
          closeTransfer(l, true);
        } else if (r.status === "computing" && a.compute) {
          a.compute.end = step;
          a.computed = step - a.compute.start;
          processed += a.computed;
          discarded += a.computed;
        } else throw new Error("active stage invariant");
        release(r);
        a.end = step;
        a.outcome = "interrupted";
        r.status = "waiting";
        emit("interrupt", {
          node: a.node,
          instance: a.instance,
          request: r.input.id,
          attempt: a.number,
        });
        if (a.number === 2) terminate(r, "retry-exhausted");
      }
    for (const l of links)
      if (!l.active && l.queue.length) {
        l.queue.sort(
          (a, b) =>
            (last(a).outputQueued ?? 0) - (last(b).outputQueued ?? 0) ||
            a.index - b.index ||
            last(a).number - last(b).number,
        );
        const r = l.queue.shift();
        if (r) startTransfer(l, r, "output");
      }
    for (const r of ordered)
      if (r.status === "pending" && r.input.arrivalStep === step) {
        r.status = "waiting";
        emit("arrival", { request: r.input.id });
      }
    for (const r of ordered)
      if (r.status === "waiting") {
        const ts = trials(r);
        if (ts.every((t) => t.permanent.length)) {
          const same = ts.filter((t) => !t.permanent.includes("wrong-model")),
            online = same.filter((t) => !t.permanent.includes("offline"));
          const reason = !same.length
            ? "no-instance"
            : !online.length
              ? "all-offline"
              : online.every((t) =>
                    t.permanent.some((x) => x.startsWith("input-") || x.startsWith("return-")),
                  )
                ? "unreachable"
                : online.every((t) => t.permanent.includes("context"))
                  ? "context"
                  : "alone-memory";
          terminate(r, r.attempts.length ? `no-retry-instance:${reason}` : reason, ts);
        }
      }
    while (true) {
      let admitted = false;
      for (const q of queues()) {
        const r = q[0],
          ts = trials(r),
          winner = choose(r, ts);
        if (!winner) continue;
        if (r.attempts.length >= 2) throw new Error("retry limit");
        const i = runtimes.find(
          (i) => i.node === winner.node && i.definition.engineDeviceId === winner.instance,
        );
        if (!i) throw new Error("missing winner");
        for (const bill of winner.cards) {
          const c = cardMap.get(tuple(i.node, bill.device));
          if (!c || c.used !== bill.before || BigInt(bill.after) > BigInt(c.available))
            throw new Error("stale card trial");
        }
        for (const bill of winner.cards) {
          const c = cardMap.get(tuple(i.node, bill.device));
          if (c) c.used = routingSafe(BigInt(bill.after), "admit");
        }
        const a: ClusterAttempt = {
          number: r.attempts.length + 1,
          node: i.node,
          instance: i.definition.engineDeviceId,
          slots: winner.slots,
          admitted: step,
          input: null,
          inputBytes: 0,
          compute: null,
          computed: 0,
          outputQueued: null,
          output: null,
          outputBytes: 0,
          release: null,
          end: null,
          outcome: null,
        };
        r.attempts.push(a);
        i.active.push(r);
        const local = i.node === r.input.entry;
        const direction: [string, string] | undefined = local ? undefined : [r.input.entry, a.node];
        if (local) startCompute(r, false);
        else {
          const l = linkMap.get(tuple(r.input.entry, a.node));
          if (!l) throw new Error("missing input link");
          startTransfer(l, r, "input", false);
        }
        emit("dispatch", {
          node: a.node,
          instance: a.instance,
          request: r.input.id,
          attempt: a.number,
          candidates: ts,
          ...(direction ? { direction } : {}),
        });
        emit(local ? "compute-start" : "input-start", {
          node: a.node,
          instance: a.instance,
          request: r.input.id,
          attempt: a.number,
          ...(direction ? { direction } : {}),
        });
        admitted = true;
        break;
      }
      if (!admitted) break;
    }
    if (states.every((r) => r.terminal !== null)) break;
    const future = [
      ...states.filter((r) => r.status === "pending").map((r) => r.input.arrivalStep),
      ...states.filter((r) => r.status === "computing").map((r) => last(r).compute?.end ?? 0),
      ...links.flatMap((l) => (l.active ? [l.active.end] : [])),
      ...source.offline.map((f) => f.step),
    ].filter((t) => t > step);
    const next = Math.min(...future);
    if (!Number.isSafeInteger(next) || next > clusterMaxStep)
      throw new Error("cluster event clock invariant");
    for (const q of queues())
      for (const r of q) {
        const blocker = r === q[0] ? null : q[0].input.id;
        r.waits.push({ start: step, end: next, blocker, candidates: trials(r) });
        r.wait += next - step;
      }
    step = next;
    order = 0;
    yield;
  }
  for (const c of cards) {
    if (c.used !== c.resident) throw new Error("KV not released");
    c.used = 0;
  }
  if (links.some((l) => l.active || l.queue.length) || runtimes.some((i) => i.active.length))
    throw new Error("teardown with active work");
  if (processed !== discarded + delivered) throw new Error("work conservation");
  for (const r of states) {
    const phase = r.attempts.reduce(
      (n, a) =>
        n +
        (a.input ? a.input.end - a.input.start : 0) +
        a.computed +
        (a.output ? a.output.end - a.output.start : 0),
      0,
    );
    if (r.terminal === null || r.terminal - r.input.arrivalStep !== r.wait + r.returnWait + phase)
      throw new Error(`elapsed conservation ${r.input.id}`);
  }
  emit("teardown");
  return {
    strategy,
    end: step,
    result: states,
    events,
    cards,
    pools: group.nodes.flatMap((n) =>
      n.group.bills.map((b) => ({
        node: n.id,
        device: b.id,
        kind: b.kind,
        capacity: b.capacity,
        reserved: b.reserved,
        other: b.other,
        pressure: b.pressure,
        available: b.available,
        resident: b.required,
        unknown: b.unknown,
        final: 0,
      })),
    ),
    nodePeaks: [...nodePeaks].map(([node, peak]) => ({ node, ...peak })),
    aggregatePeak,
    links: links.map((l) => ({
      ...l.link,
      sent: l.sent,
      completeInput: l.completeInput,
      deliveredOutput: l.deliveredOutput,
      interruptedInput: l.interruptedInput,
      intervals: l.intervals,
    })),
    totals: {
      delivered: states.filter((r) => r.status === "delivered").length,
      rejected: states.filter((r) => r.status === "rejected").length,
      failed: states.filter((r) => r.status === "failed").length,
      attempts: states.reduce((n, r) => n + r.attempts.length, 0),
      remote: states.reduce(
        (n, r) => n + r.attempts.filter((a) => a.node !== r.input.entry).length,
        0,
      ),
      retried: states.filter((r) => r.attempts.length === 2).length,
      retryDelivered: states.filter((r) => r.attempts.length === 2 && r.status === "delivered")
        .length,
      output: delivered,
      discarded,
      work: processed,
      wait: states.reduce((n, r) => n + r.wait, 0),
      returnWait: states.reduce((n, r) => n + r.returnWait, 0),
      sent: links.reduce((n, l) => n + l.sent, 0),
    },
  };
}
export type ClusterRun =
  ReturnType<typeof runCluster> extends Generator<unknown, infer R, unknown> ? R : never;
export type ClusterComparison = {
  status: "blocked" | "complete";
  group: Group;
  results: ClusterRun[];
};
export function compareCluster(input: ClusterFacts): ClusterComparison {
  const group = deriveCluster(input);
  if (!group.ok) return { status: "blocked", group, results: [] };
  const results = clusterStrategies.map((strategy) => {
    const runner = runCluster(group, strategy);
    let current = runner.next();
    while (!current.done) current = runner.next();
    return current.value;
  });
  return { status: "complete", group, results };
}
export async function compareClusterAsync(
  input: ClusterFacts,
  control: { current: () => boolean; yieldPoint: () => Promise<void> },
): Promise<ClusterComparison | null> {
  const group = deriveCluster(input);
  if (!control.current()) return null;
  if (!group.ok) return { status: "blocked", group, results: [] };
  const results: ClusterRun[] = [];
  for (const strategy of clusterStrategies) {
    const runner = runCluster(group, strategy);
    let current = runner.next(),
      count = 0;
    while (!current.done) {
      if (++count % 8 === 0) {
        await control.yieldPoint();
        if (!control.current()) return null;
      }
      current = runner.next();
    }
    results.push(current.value);
    await control.yieldPoint();
    if (!control.current()) return null;
  }
  return { status: "complete", group, results };
}

/** Availability at a specific observed event, for the selected request's token sizes (or minimal 1+1). */
export function clusterServicesAt(group: Group, event: ClusterEvent, selected?: ClusterRequest) {
  const { source } = group;
  const models = [
    ...new Set(source.nodes.flatMap((n) => n.facts.models.map((m) => m.definition.id))),
  ].filter(
    (m) =>
      source.requests.some((r) => r.model === m) ||
      group.nodes.some((n) => n.group.instances.some((i) => i.model === m)),
  );
  return source.nodes.flatMap((entry) =>
    models.map((model) => {
      const deployed = group.nodes.flatMap((n) =>
        n.group.instances
          .filter((i) => i.model === model)
          .map((i) => ({ node: n.id, instance: i })),
      );
      const online = deployed.filter((x) =>
        event.running.some(
          (i) => i.node === x.node && i.instance === x.instance.engineDeviceId && i.online,
        ),
      );
      const reachable = online.filter(
        (x) =>
          x.node === entry.id ||
          (source.links.some((l) => l.from === entry.id && l.to === x.node && l.enabled) &&
            source.links.some((l) => l.from === x.node && l.to === entry.id && l.enabled)),
      );
      const tokens = selected?.model === model ? selected.inputTokens + selected.outputTokens : 2;
      const eligible = reachable.filter((x) => {
        if (tokens > x.instance.context) return false;
        const slots = x.instance.engine === "vllm" ? Math.ceil(tokens / 16) * 16 : tokens;
        return x.instance.cards.every((c) => {
          const bill = group.nodes
            .find((n) => n.id === x.node)
            ?.group.bills.find((b) => b.id === c.deviceId);
          return (
            bill &&
            bill.available !== null &&
            BigInt(bill.required) + BigInt(c.perSlot) * BigInt(slots) <= BigInt(bill.available)
          );
        });
      });
      const ready = eligible.filter((x) => {
        const runtime = event.running.find(
          (i) => i.node === x.node && i.instance === x.instance.engineDeviceId,
        );
        if (
          event.kind === "teardown" ||
          !runtime ||
          runtime.active.length >= x.instance.parallel ||
          tokens > x.instance.context
        )
          return false;
        if (
          x.node !== entry.id &&
          event.links.some((l) => l.from === entry.id && l.to === x.node && l.active)
        )
          return false;
        const slots = x.instance.engine === "vllm" ? Math.ceil(tokens / 16) * 16 : tokens;
        return x.instance.cards.every((c) => {
          const used = event.cards.find((v) => v.node === x.node && v.device === c.deviceId);
          const available = group.nodes
            .find((n) => n.id === x.node)
            ?.group.bills.find((b) => b.id === c.deviceId)?.available;
          return (
            used &&
            available !== null &&
            available !== undefined &&
            BigInt(used.used) + BigInt(c.perSlot) * BigInt(slots) <= BigInt(available)
          );
        });
      });
      return {
        entry: entry.id,
        model,
        deployed: deployed.length,
        online: online.length,
        reachable: reachable.length,
        eligible: eligible.length,
        ready: ready.length,
        tokens,
        state: !deployed.length
          ? "未部署"
          : !online.length
            ? "全部离线"
            : !reachable.length
              ? "入口不可达"
              : !eligible.length
                ? "单请求容量或上下文不足"
                : event.kind === "teardown"
                  ? "本轮已拆除"
                  : !ready.length
                    ? "当前繁忙"
                    : online.length < deployed.length
                      ? "副本减少，仍可服务"
                      : "可服务",
      };
    }),
  );
}
