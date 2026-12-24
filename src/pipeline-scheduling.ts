import { routingSafe } from "./instance-routing-source.ts";
import { derivePipeline, type PipelineSource, transferredBytes } from "./pipeline-source.ts";
export type PipelineMode = "serial" | "pipeline";
export type Interval = {
  request: string;
  token: number;
  lane: number;
  start: number;
  end: number;
  ready: number;
  interrupted: boolean;
  bytes: number;
};
export type PipelineEvent = {
  step: number;
  order: number;
  kind: string;
  request?: string;
  token?: number;
  lane?: number;
  node?: string;
  details?: unknown;
};
type Wait = { entry: number; stage: number; direction: number; compute: number; transfer: number };
type State = {
  id: string;
  index: number;
  arrivalStep: number;
  inputTokens: number;
  outputTokens: number;
  status: "pending" | "waiting" | "active" | "return-final" | "delivered" | "rejected" | "failed";
  admitted: number | null;
  release: number | null;
  terminal: number | null;
  firstReturn: number | null;
  returned: number;
  slots: number;
  reason: string | null;
  wait: Wait;
  computed: number[];
  sent: number[];
};
type Work = { r: State; token: number; ready: number; feedback: boolean };
type Running = { work: Work; start: number; end: number };
type Lane = {
  queue: Work[];
  active: Running | null;
  intervals: Interval[];
  cancelledWaits: { request: string; token: number; start: number; end: number }[];
};
type Group = ReturnType<typeof derivePipeline>;
type Card = Group["cards"][number] & {
  used: number;
  peak: number;
  peakStep: number;
  peakOrder: number;
};
const lane = (): Lane => ({ queue: [], active: null, intervals: [], cancelledWaits: [] });
function unionLength(xs: { start: number; end: number }[]) {
  let size = 0,
    end = 0;
  for (const x of [...xs].sort((a, b) => a.start - b.start || a.end - b.end)) {
    if (x.end > end) {
      size += x.end - Math.max(x.start, end);
      end = x.end;
    }
  }
  return size;
}
export function* runPipeline(group: Group, mode: PipelineMode) {
  if (!group.ok) throw Error("blocked pipeline");
  const { source, timing } = group,
    n = source.stages.length,
    P = mode === "serial" ? 1 : source.window;
  const states: State[] = source.requests.map((r, index) => ({
    ...r,
    index,
    status: "pending",
    admitted: null,
    release: null,
    terminal: null,
    firstReturn: null,
    returned: 0,
    slots:
      Math.ceil((r.inputTokens + r.outputTokens) / (source.engine === "vllm" ? 16 : 1)) *
      (source.engine === "vllm" ? 16 : 1),
    reason: null,
    wait: { entry: 0, stage: 0, direction: 0, compute: 0, transfer: 0 },
    computed: Array(n).fill(0) as number[],
    sent: Array(n).fill(0) as number[],
  }));
  const ordered = [...states].sort((a, b) => a.arrivalStep - b.arrivalStep || a.index - b.index);
  const stages = Array.from({ length: n }, lane),
    links = Array.from({ length: n }, lane);
  const cards: Card[] = group.cards.map((c) => ({
    ...c,
    used: c.weight,
    peak: c.weight,
    peakStep: 0,
    peakOrder: 0,
  }));
  const offline = new Set<string>(),
    events: PipelineEvent[] = [];
  let step = 0,
    order = 0,
    highestWindow = 0;
  const emit = (kind: string, w?: Work, lane?: number, details?: unknown, node?: string) => {
    events.push({
      step,
      order: order++,
      kind,
      ...(w ? { request: w.r.id, token: w.token } : {}),
      ...(lane === undefined ? {} : { lane }),
      ...(details === undefined ? {} : { details }),
      ...(node ? { node } : {}),
    });
  };
  const delta = (c: Card, r: State) => BigInt(c.perSlot) * BigInt(r.slots) + BigInt(c.buffer);
  const trial = (r: State, alone = false) =>
    cards.map((c) => {
      const before = alone ? c.weight : c.used,
        need = BigInt(before) + delta(c, r);
      return {
        node: c.node,
        device: c.device,
        before,
        kv: (BigInt(c.perSlot) * BigInt(r.slots)).toString(),
        buffer: c.buffer,
        after: need.toString(),
        available: c.available,
        shortage:
          c.available === null
            ? null
            : (need > BigInt(c.available) ? need - BigInt(c.available) : 0n).toString(),
        fits: c.available !== null && need <= BigInt(c.available),
      };
    });
  const work = (r: State, token = 1, feedback = false): Work => ({
    r,
    token,
    ready: step,
    feedback,
  });
  const occupying = () =>
    states.filter((r) => r.status === "active" || r.status === "return-final").length;
  const release = (r: State) => {
    if (r.release !== null) throw Error("duplicate resource release");
    r.release = step;
    for (const c of cards) {
      c.used -= routingSafe(delta(c, r), "release");
      if (c.used < c.weight) throw Error("negative reserve");
    }
    emit("release", work(r, r.returned + 1));
  };
  const terminal = (
    r: State,
    status: "delivered" | "rejected" | "failed",
    reason: string | null,
  ) => {
    if (r.terminal !== null) throw Error("duplicate terminal");
    if (status === "rejected") r.wait.entry = step - r.arrivalStep;
    r.terminal = step;
    r.status = status;
    r.reason = reason;
    emit(status, work(r, r.returned || 1), undefined, reason);
  };
  const queue = (l: Lane, w: Work) => l.queue.push({ ...w, ready: step });
  const close = (l: Lane, index: number, transfer: boolean, interrupted = false) => {
    const a = l.active;
    if (!a) throw Error("no active interval");
    const w = a.work,
      duration = step - a.start;
    const bytes = transfer
      ? interrupted
        ? transferredBytes(timing.directions[index].payload, duration, timing.directions[index])
        : timing.directions[index].payload
      : 0;
    l.intervals.push({
      request: w.r.id,
      token: w.token,
      lane: index,
      start: a.start,
      end: step,
      ready: w.ready,
      interrupted,
      bytes,
    });
    if (transfer) {
      w.r.sent[index] += bytes;
      w.r.wait.transfer += duration;
    } else {
      w.r.computed[index] += duration;
      w.r.wait.compute += duration;
    }
    l.active = null;
    emit(
      interrupted
        ? transfer
          ? "transfer-interrupt"
          : "compute-interrupt"
        : transfer
          ? "transfer-complete"
          : "compute-complete",
      w,
      index,
      { start: a.start, end: step, bytes },
    );
    return w;
  };
  const launch = (l: Lane, index: number, transfer: boolean) => {
    if (l.active || !l.queue.length) return;
    l.queue.sort(
      (a, b) =>
        a.ready - b.ready ||
        (index === 0 && !transfer ? Number(b.feedback) - Number(a.feedback) : 0) ||
        a.r.index - b.r.index ||
        a.token - b.token,
    );
    const w = l.queue.shift();
    if (!w) throw Error("empty queue");
    if (transfer) w.r.wait.direction += step - w.ready;
    else w.r.wait.stage += step - w.ready;
    const end = step + (transfer ? timing.directions[index].steps : timing.compute[index]);
    l.active = { work: w, start: step, end };
    emit(transfer ? "transfer-start" : "compute-start", w, index, { ready: w.ready, end });
  };
  emit("resident");
  while (states.some((r) => r.terminal === null)) {
    // Return completes first, then the forward directions in stage order.
    for (const i of [n - 1, ...Array.from({ length: n - 1 }, (_, j) => j)]) {
      const l = links[i];
      if (l.active?.end !== step) continue;
      const w = close(l, i, true);
      if (i === n - 1) {
        if (w.token !== w.r.returned + 1) throw Error("autoregressive return order");
        w.r.returned++;
        w.r.firstReturn ??= step;
        emit("token-return", w, i);
        if (w.token === w.r.outputTokens) terminal(w.r, "delivered", null);
        else queue(stages[0], work(w.r, w.token + 1, true));
      } else queue(stages[i + 1], w);
    }
    for (let i = 0; i < n; i++) {
      const s = stages[i];
      if (s.active?.end !== step) continue;
      const w = close(s, i, false);
      if (i === n - 1 && w.token === w.r.outputTokens) {
        release(w.r);
        w.r.status = "return-final";
        emit("final-handoff", w, i);
      }
      queue(links[i], w);
    }
    if (states.every((r) => r.terminal !== null)) break;
    const faults = source.offline
      .filter((f) => f.step === step)
      .sort(
        (a, b) =>
          source.stages.findIndex((x) => x.node === a.node) -
          source.stages.findIndex((x) => x.node === b.node),
      );
    for (const f of faults) {
      offline.add(f.node);
      emit("offline", undefined, undefined, undefined, f.node);
    }
    if (faults.length) {
      const fail = new Set(states.filter((r) => r.status === "active"));
      for (let i = 0; i < n; i++) {
        for (const [l, transfer] of [
          [stages[i], false],
          [links[i], true],
        ] as const) {
          if (l.active && fail.has(l.active.work.r)) close(l, i, transfer, true);
          l.queue = l.queue.filter((w) => {
            if (!fail.has(w.r)) return true;
            if (transfer) w.r.wait.direction += step - w.ready;
            else w.r.wait.stage += step - w.ready;
            l.cancelledWaits.push({ request: w.r.id, token: w.token, start: w.ready, end: step });
            emit(transfer ? "direction-queue-cancel" : "stage-queue-cancel", w, i, {
              start: w.ready,
              end: step,
            });
            return false;
          });
        }
      }
      for (const r of ordered)
        if (fail.has(r)) {
          release(r);
          terminal(r, "failed", "pipeline-offline");
        }
    }
    for (const r of ordered)
      if (r.status === "pending" && r.arrivalStep === step) {
        r.status = "waiting";
        emit("arrival", work(r));
      }
    for (const r of ordered)
      if (r.status === "waiting") {
        const alone = trial(r, true);
        const reason = offline.size
          ? "pipeline-offline"
          : r.inputTokens + r.outputTokens > source.context
            ? "context"
            : alone.some((b) => !b.fits)
              ? "alone-memory"
              : null;
        if (reason) {
          emit("reject-trial", work(r), undefined, alone);
          terminal(r, "rejected", reason);
        }
      }
    for (const r of ordered) {
      if (r.status !== "waiting") continue;
      const b = trial(r);
      if (occupying() >= P || b.some((c) => !c.fits)) {
        emit("wait-admission", work(r), undefined, { window: occupying(), limit: P, cards: b });
        break;
      }
      r.status = "active";
      r.admitted = step;
      r.wait.entry = step - r.arrivalStep;
      for (const c of cards) {
        c.used = routingSafe(BigInt(c.used) + delta(c, r), "admit");
        if (c.used > c.peak) {
          c.peak = c.used;
          c.peakStep = step;
          c.peakOrder = order;
        }
      }
      highestWindow = Math.max(highestWindow, occupying());
      emit("admit", work(r), undefined, b);
      queue(stages[0], work(r));
    }
    for (let i = 0; i < n; i++) launch(links[i], i, true);
    for (let i = 0; i < n; i++) launch(stages[i], i, false);
    if (states.every((r) => r.terminal !== null)) break;
    const future = [
      ...states.filter((r) => r.status === "pending").map((r) => r.arrivalStep),
      ...stages.flatMap((l) => (l.active ? [l.active.end] : [])),
      ...links.flatMap((l) => (l.active ? [l.active.end] : [])),
      ...source.offline.map((f) => f.step),
    ].filter((t) => t > step);
    const next = Math.min(...future);
    if (!Number.isSafeInteger(next) || next > timing.bound)
      throw Error("pipeline event clock invariant");
    step = next;
    order = 0;
    yield;
  }
  if (
    cards.some((c) => c.used !== c.weight) ||
    [...stages, ...links].some((l) => l.active || l.queue.length)
  )
    throw Error("pipeline resource leak");
  for (const r of states) {
    const duration = Object.values(r.wait).reduce((a, b) => a + b, 0);
    if (r.terminal === null || duration !== r.terminal - r.arrivalStep)
      throw Error(
        "request time conservation " +
          r.id +
          ": " +
          duration +
          " / " +
          ((r.terminal ?? 0) - r.arrivalStep),
      );
  }
  const E = unionLength(
    states.flatMap((r) =>
      r.admitted !== null && r.release !== null ? [{ start: r.admitted, end: r.release }] : [],
    ),
  );
  const stageStats = stages.map((s, i) => {
    const busy = s.intervals.reduce((a, x) => a + x.end - x.start, 0),
      successful = states
        .filter((x) => x.status === "delivered")
        .reduce((a, r) => a + r.outputTokens * timing.compute[i], 0);
    const discarded = states
      .filter((x) => x.status === "failed")
      .reduce((a, r) => a + r.computed[i], 0);
    if (busy !== successful + discarded || busy > E) throw Error("compute conservation");
    return {
      node: source.stages[i].node,
      busy,
      bubble: E - busy,
      successful,
      discarded,
      queueWait:
        s.intervals.reduce((a, x) => a + x.start - x.ready, 0) +
        s.cancelledWaits.reduce((a, x) => a + x.end - x.start, 0),
      cancelledWaits: s.cancelledWaits,
      intervals: s.intervals,
    };
  });
  const directions = links.map((l, i) => {
    const sent = l.intervals.reduce((a, x) => a + x.bytes, 0);
    if (sent !== states.reduce((a, r) => a + r.sent[i], 0)) throw Error("byte conservation");
    return {
      ...timing.directions[i],
      sent,
      busy: l.intervals.reduce((a, x) => a + x.end - x.start, 0),
      completeBytes: l.intervals.filter((x) => !x.interrupted).reduce((a, x) => a + x.bytes, 0),
      interruptedBytes: l.intervals.filter((x) => x.interrupted).reduce((a, x) => a + x.bytes, 0),
      queueWait:
        l.intervals.reduce((a, x) => a + x.start - x.ready, 0) +
        l.cancelledWaits.reduce((a, x) => a + x.end - x.start, 0),
      cancelledWaits: l.cancelledWaits,
      longestWait: Math.max(
        0,
        ...l.intervals.map((x) => x.start - x.ready),
        ...l.cancelledWaits.map((x) => x.end - x.start),
      ),
      intervals: l.intervals,
    };
  });
  if (
    stageStats.reduce((a, x) => a + x.queueWait, 0) !==
      states.reduce((a, x) => a + x.wait.stage, 0) ||
    directions.reduce((a, x) => a + x.queueWait, 0) !==
      states.reduce((a, x) => a + x.wait.direction, 0)
  )
    throw Error("queue wait conservation");
  const delivered = states.filter((r) => r.status === "delivered"),
    failed = states.filter((r) => r.status === "failed"),
    rejected = states.filter((r) => r.status === "rejected");
  if (delivered.length + failed.length + rejected.length !== states.length)
    throw Error("terminal conservation");
  for (const c of cards) c.used = 0;
  emit("teardown");
  return {
    mode,
    end: step,
    window: P,
    highestWindow,
    E,
    stages: stageStats,
    directions,
    cards,
    events,
    requests: states,
    totals: {
      delivered: delivered.length,
      failed: failed.length,
      rejected: rejected.length,
      output: delivered.reduce((a, r) => a + r.outputTokens, 0),
      discardedTokens: failed.reduce((a, r) => a + r.returned, 0),
      discardedCompute: stageStats.reduce((a, x) => a + x.discarded, 0),
      sent: directions.reduce((a, x) => a + x.sent, 0),
      firstReturn: states.some((r) => r.firstReturn !== null)
        ? Math.min(...states.flatMap((r) => (r.firstReturn === null ? [] : [r.firstReturn])))
        : null,
      lastDelivery: delivered.length ? Math.max(...delivered.map((r) => r.terminal ?? 0)) : null,
      bubble: E
        ? { numerator: stageStats.reduce((a, x) => a + x.bubble, 0), denominator: E * n }
        : null,
    },
  };
}
export type PipelineRun =
  ReturnType<typeof runPipeline> extends Generator<unknown, infer R, unknown> ? R : never;
export function pipelineComparison(group: Group, runs: PipelineRun[]) {
  const first = Math.min(...group.source.requests.map((r) => r.arrivalStep)),
    a = runs[0],
    b = runs[1];
  const numerator = (a?.totals.lastDelivery ?? first) - first,
    denominator = (b?.totals.lastDelivery ?? first) - first;
  const speed =
    a &&
    b &&
    a.totals.delivered === group.source.requests.length &&
    b.totals.delivered === group.source.requests.length &&
    a.totals.output === b.totals.output &&
    numerator > 0 &&
    denominator > 0
      ? { numerator, denominator, value: numerator / denominator }
      : null;
  return { status: group.ok ? ("complete" as const) : ("blocked" as const), group, runs, speed };
}
export function comparePipeline(source: PipelineSource) {
  const group = derivePipeline(source),
    runs: PipelineRun[] = [];
  if (group.ok)
    for (const mode of ["serial", "pipeline"] as const) {
      const g = runPipeline(group, mode);
      let r = g.next();
      while (!r.done) r = g.next();
      runs.push(r.value);
    }
  return pipelineComparison(group, runs);
}
export async function comparePipelineAsync(
  source: PipelineSource,
  control: { current: () => boolean; yieldPoint: () => Promise<void> },
) {
  const group = derivePipeline(source),
    runs: PipelineRun[] = [];
  if (!control.current()) return null;
  if (group.ok)
    for (const mode of ["serial", "pipeline"] as const) {
      const g = runPipeline(group, mode);
      let r = g.next(),
        count = 0;
      while (!r.done) {
        if (++count % 32 === 0) {
          await control.yieldPoint();
          if (!control.current()) return null;
        }
        r = g.next();
      }
      runs.push(r.value);
      await control.yieldPoint();
      if (!control.current()) return null;
    }
  return pipelineComparison(group, runs);
}
export type PipelineComparison = ReturnType<typeof comparePipeline>;
