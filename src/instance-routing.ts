import {
  deriveRoutingGroup,
  type RoutingFacts,
  routingInteger,
  routingRule,
  routingSafe,
} from "./instance-routing-source.ts";
export const routingStrategies = ["round-robin", "least-requests", "resource-aware"] as const;
export type RoutingStrategy = (typeof routingStrategies)[number];
export type RoutingRequest = {
  id: string;
  model: string;
  arrivalStep: number;
  inputTokens: number;
  outputTokens: number;
};
export type RoutingOffline = { instance: string; step: number };
export type RoutingInput = { requests: RoutingRequest[]; offline: RoutingOffline[] };
type Group = ReturnType<typeof deriveRoutingGroup>;
type CardTrial = {
  deviceId: string;
  before: number;
  added: number;
  after: number;
  available: number;
  shortage: number;
};
type Score = { numerator: number; denominator: number; devices: string[] };
type Trial = {
  instance: string;
  active: number;
  parallel: number;
  slots: number | null;
  permanent: string[];
  temporary: string[];
  cards: CardTrial[];
  score: Score | null;
};
type Attempt = {
  number: 1 | 2;
  instance: string;
  start: number;
  end: number | null;
  reason: "complete" | "offline" | null;
  slots: number;
  executed: number;
};
type Wait = {
  start: number;
  end: number;
  reasons: string[];
  blocker: string | null;
  candidates: Trial[];
};
type RequestState = {
  input: RoutingRequest;
  row: number;
  status: "not-arrived" | "waiting" | "running" | "complete" | "rejected" | "failed";
  attempts: Attempt[];
  waits: Wait[];
  terminal: number | null;
  reason: string | null;
};
type Event = {
  step: number;
  order: number;
  kind:
    | "resident"
    | "complete"
    | "offline"
    | "interrupt"
    | "arrival"
    | "dispatch"
    | "reject"
    | "fail"
    | "waiting"
    | "teardown";
  request?: string;
  instance?: string;
  attempt?: number;
  candidates?: Trial[];
  reason?: string;
  used: { deviceId: string; bytes: number }[];
  pools: { deviceId: string; projectBytes: number; otherBytes: number; unknown: boolean }[];
  active: { instance: string; requests: string[]; online: boolean }[];
  queues: { model: string; requests: string[] }[];
};
const exactKeys = (value: unknown, keys: string[], field: string) => {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    keys.some((k) => !Object.hasOwn(value, k))
  )
    throw new Error(`${field}: invalid fields`);
};
export function validateRoutingInput(facts: RoutingFacts, input: RoutingInput) {
  exactKeys(input, ["requests", "offline"], "input");
  if (!Array.isArray(input.requests) || input.requests.length < 1 || input.requests.length > 32)
    throw new Error("requests: 1–32");
  if (!Array.isArray(input.offline) || input.offline.length > facts.instances.length)
    throw new Error("offline: too many events");
  const models = new Map(facts.models.map((m) => [m.definition.id, m.definition]));
  const ids = new Set<string>();
  for (const r of input.requests) {
    exactKeys(r, ["id", "model", "arrivalStep", "inputTokens", "outputTokens"], "request");
    if (typeof r.id !== "string" || !/^[A-Za-z0-9_-]{1,32}$/.test(r.id) || ids.has(r.id))
      throw new Error("request.id: invalid or repeated ID");
    ids.add(r.id);
    const model = models.get(r.model);
    if (!model) throw new Error(`${r.id}: unknown model`);
    routingInteger(r.arrivalStep, 0, 4096, `${r.id}.arrival`);
    routingInteger(r.inputTokens, 1, model.maxContext, `${r.id}.input`);
    routingInteger(r.outputTokens, 1, 512, `${r.id}.output`);
    if (BigInt(r.inputTokens) + BigInt(r.outputTokens) > BigInt(model.maxContext))
      throw new Error(`${r.id}: exceeds model context`);
  }
  ids.clear();
  for (const e of input.offline) {
    exactKeys(e, ["instance", "step"], "offline");
    if (!facts.instances.some((i) => i.engineDeviceId === e.instance) || ids.has(e.instance))
      throw new Error("offline.instance: missing or repeated");
    ids.add(e.instance);
    routingInteger(e.step, 0, 4096, "offline.step");
  }
  return structuredClone({
    ...input,
    offline: [...input.offline].sort(
      (a, b) =>
        a.step - b.step ||
        facts.instances.findIndex((i) => i.engineDeviceId === a.instance) -
          facts.instances.findIndex((i) => i.engineDeviceId === b.instance),
    ),
  });
}
const fraction = (a: Score, b: Score) => {
  const d =
    BigInt(a.numerator) * BigInt(b.denominator) - BigInt(b.numerator) * BigInt(a.denominator);
  return d < 0n ? -1 : d > 0n ? 1 : 0;
};
function run(group: Group, input: RoutingInput, strategy: RoutingStrategy) {
  const states: RequestState[] = input.requests.map((r, row) => ({
    input: r,
    row,
    status: "not-arrived",
    attempts: [],
    waits: [],
    terminal: null,
    reason: null,
  }));
  const ordered = [...states].sort(
    (a, b) => a.input.arrivalStep - b.input.arrivalStep || a.row - b.row,
  );
  const cards = group.bills
    .filter((p) => p.kind === "gpu")
    .map((p) => {
      if (p.available === null) throw new Error("unavailable card reached routing");
      return {
        deviceId: p.id,
        available: p.available,
        weights: p.required,
        used: p.required,
        peak: p.required,
        peakStep: 0,
        peakOrder: 0,
      };
    });
  const runtimes = group.instances.map((i) => ({
    definition: i,
    online: true,
    active: [] as RequestState[],
    started: 0,
    completed: 0,
    interrupted: 0,
    peakActive: 0,
    work: 0,
    requests: [] as string[],
  }));
  const byCard = new Map(cards.map((c) => [c.deviceId, c]));
  const queues = () => {
    const map = new Map<string, RequestState[]>();
    for (const r of ordered)
      if (r.status === "waiting") {
        const q = map.get(r.input.model) ?? [];
        q.push(r);
        map.set(r.input.model, q);
      }
    return [...map].map(([model, requests]) => ({ model, requests }));
  };
  const cursor = new Map<string, number>();
  const events: Event[] = [];
  let step = 0,
    delivered = 0,
    discarded = 0;
  const emit = (
    kind: Event["kind"],
    details: Partial<
      Pick<Event, "request" | "instance" | "attempt" | "candidates" | "reason">
    > = {},
  ) => {
    const order = events.at(-1)?.step === step ? (events.at(-1)?.order ?? -1) + 1 : 0;
    events.push({
      step,
      order,
      kind,
      ...details,
      used: cards.map((c) => ({ deviceId: c.deviceId, bytes: c.used })),
      pools: group.bills.map((b) => ({
        deviceId: b.id,
        projectBytes: kind === "teardown" ? 0 : (byCard.get(b.id)?.used ?? b.required),
        otherBytes: b.other,
        unknown: b.unknown,
      })),
      active: runtimes.map((i) => ({
        instance: i.definition.engineDeviceId,
        requests: i.active.map((r) => r.input.id),
        online: i.online,
      })),
      queues: queues().map((q) => ({
        model: q.model,
        requests: q.requests.map((r) => r.input.id),
      })),
    });
    for (const c of cards) {
      const expected =
        kind === "teardown"
          ? 0
          : runtimes.reduce(
              (sum, i) =>
                sum +
                BigInt(i.definition.cards.find((x) => x.deviceId === c.deviceId)?.perSlot ?? 0) *
                  BigInt(i.active.reduce((n, r) => n + (r.attempts.at(-1)?.slots ?? 0), 0)),
              BigInt(c.weights),
            );
      if (BigInt(c.used) !== BigInt(expected) || c.used < 0 || c.used > c.available)
        throw new Error(`ledger invariant ${c.deviceId} at ${step}`);
      if (c.used > c.peak) {
        c.peak = c.used;
        c.peakStep = step;
        c.peakOrder = order;
      }
    }
    const event = events.at(-1);
    if (
      !event ||
      event.pools.some(
        (p, i) =>
          p.otherBytes !== group.bills[i].other ||
          p.projectBytes < 0 ||
          (kind === "teardown"
            ? p.projectBytes !== 0
            : p.projectBytes > (group.bills[i].available ?? 0)),
      )
    )
      throw new Error("independent pool invariant");
    const active = runtimes.flatMap((i) => i.active);
    if (
      new Set(active).size !== active.length ||
      states.some((r) => (r.status === "running") !== active.includes(r)) ||
      runtimes.some((i) => i.active.length > i.definition.parallel)
    )
      throw new Error(`ownership invariant at ${step}`);
  };
  const candidates = (r: RequestState): Trial[] =>
    runtimes.map((i) => {
      const d = i.definition;
      const permanent: string[] = [],
        temporary: string[] = [];
      if (d.model !== r.input.model) permanent.push("wrong-model");
      if (!i.online) permanent.push("offline");
      const logical = r.input.inputTokens + r.input.outputTokens;
      if (logical > d.context) permanent.push("context");
      if (d.model !== r.input.model)
        return {
          instance: d.engineDeviceId,
          active: i.active.length,
          parallel: d.parallel,
          slots: null,
          permanent,
          temporary,
          cards: [],
          score: null,
        };
      const unit = d.engine === "vllm" ? 16 : 1;
      const slots = Math.ceil(logical / unit) * unit;
      const bills = d.cards.map((cost) => {
        const c = byCard.get(cost.deviceId);
        if (!c) throw new Error("missing trial card");
        const added = routingSafe(BigInt(cost.perSlot) * BigInt(slots), "trial");
        const after = routingSafe(BigInt(c.used) + BigInt(added), "trial after");
        if (BigInt(c.weights) + BigInt(added) > BigInt(c.available))
          permanent.push(`alone-memory:${c.deviceId}`);
        if (after > c.available) temporary.push(`memory:${c.deviceId}`);
        return {
          deviceId: c.deviceId,
          before: c.used,
          added,
          after,
          available: c.available,
          shortage: Math.max(0, after - c.available),
        };
      });
      if (i.active.length >= d.parallel) temporary.push("parallel");
      let score: Score | null = null;
      if (!permanent.length && !temporary.length)
        for (const c of bills) {
          if (c.available <= 0) throw new Error("invalid score denominator");
          const next = { numerator: c.after, denominator: c.available, devices: [c.deviceId] };
          if (!score || fraction(next, score) > 0) score = next;
          else if (fraction(next, score) === 0) score.devices.push(c.deviceId);
        }
      return {
        instance: d.engineDeviceId,
        active: i.active.length,
        parallel: d.parallel,
        slots,
        permanent,
        temporary,
        cards: bills,
        score,
      };
    });
  const select = (r: RequestState, trials: Trial[]) => {
    const valid = trials.filter((t) => !t.permanent.length && !t.temporary.length);
    if (!valid.length) return null;
    if (strategy === "least-requests")
      return valid.reduce((a, b) => (a.active <= b.active ? a : b));
    if (strategy === "resource-aware")
      return valid.reduce((a, b) => {
        if (!a.score || !b.score) throw new Error("missing score");
        return fraction(a.score, b.score) <= 0 ? a : b;
      });
    const pool = group.instances.filter((i) => i.model === r.input.model);
    const start = cursor.get(r.input.model) ?? 0;
    for (let n = 0; n < pool.length; n++) {
      const at = (start + n) % pool.length;
      const winner = valid.find((t) => t.instance === pool[at].engineDeviceId);
      if (winner) {
        cursor.set(r.input.model, (at + 1) % pool.length);
        return winner;
      }
    }
    throw new Error("round-robin feasibility");
  };
  const release = (r: RequestState, reason: "complete" | "offline") => {
    const a = r.attempts.at(-1);
    if (!a || a.end !== null) throw new Error("missing current attempt");
    const i = runtimes.find((i) => i.definition.engineDeviceId === a.instance);
    if (!i || !i.active.includes(r)) throw new Error("missing attempt owner");
    a.end = step;
    a.executed = step - a.start;
    a.reason = reason;
    for (const cost of i.definition.cards) {
      const c = byCard.get(cost.deviceId);
      if (!c) throw new Error("missing release card");
      c.used -= routingSafe(BigInt(cost.perSlot) * BigInt(a.slots), "release");
    }
    i.active = i.active.filter((x) => x !== r);
    i.work += a.executed;
    if (reason === "complete") {
      r.status = "complete";
      r.terminal = step;
      i.completed++;
      delivered += r.input.outputTokens;
      emit("complete", { instance: a.instance, request: r.input.id, attempt: a.number });
    } else {
      i.interrupted++;
      discarded += a.executed;
      if (a.number === 2) {
        r.status = "failed";
        r.terminal = step;
        r.reason = "retry-exhausted";
      } else r.status = "waiting";
      emit("interrupt", {
        instance: a.instance,
        request: r.input.id,
        attempt: a.number,
        reason: r.reason ?? "offline",
      });
    }
  };
  function terminate(r: RequestState, trials: Trial[]) {
    const same = trials.filter((t) => !t.permanent.includes("wrong-model"));
    r.reason = !same.length
      ? "no-instance"
      : same.every((t) => t.permanent.includes("offline"))
        ? "all-offline"
        : r.attempts.length
          ? "no-retry-instance"
          : same
                .filter((t) => !t.permanent.includes("offline"))
                .every((t) => t.permanent.includes("context"))
            ? "context"
            : "alone-memory";
    r.status = r.attempts.length ? "failed" : "rejected";
    r.terminal = step;
    emit(r.status === "failed" ? "fail" : "reject", {
      request: r.input.id,
      candidates: trials,
      reason: r.reason,
    });
  }
  emit("resident");
  while (states.some((r) => r.terminal === null)) {
    // Phase order: completion, batch offline mark, interruption, arrival, then dispatch.
    for (const r of ordered)
      if (r.status === "running" && step === (r.attempts.at(-1)?.start ?? 0) + r.input.outputTokens)
        release(r, "complete");
    if (states.every((r) => r.terminal !== null)) break;
    const offline = runtimes.filter((i) =>
      input.offline.some((e) => e.instance === i.definition.engineDeviceId && e.step === step),
    );
    for (const i of offline) i.online = false;
    for (const i of offline) emit("offline", { instance: i.definition.engineDeviceId });
    for (const i of offline) for (const r of [...i.active]) release(r, "offline");
    for (const r of ordered)
      if (r.status === "not-arrived" && r.input.arrivalStep === step) {
        r.status = "waiting";
        emit("arrival", { request: r.input.id });
      }
    for (const r of ordered)
      if (r.status === "waiting") {
        const trial = candidates(r);
        if (trial.every((t) => t.permanent.length)) terminate(r, trial);
      }
    // Try one feasible head at a time; all other candidates have been read from the same pre-commit snapshot.
    while (true) {
      let dispatched = false;
      for (const q of queues()) {
        const r = q.requests[0];
        const trials = candidates(r);
        const winner = select(r, trials);
        if (!winner) continue;
        const i = runtimes.find((i) => i.definition.engineDeviceId === winner.instance);
        if (!i || winner.slots === null || r.attempts.length > 1)
          throw new Error("invalid dispatch");
        for (const bill of winner.cards) {
          const c = byCard.get(bill.deviceId);
          if (!c || c.used !== bill.before) throw new Error("stale trial");
          c.used = bill.after;
        }
        const a: Attempt = {
          number: r.attempts.length ? 2 : 1,
          instance: winner.instance,
          start: step,
          end: null,
          reason: null,
          slots: winner.slots,
          executed: 0,
        };
        r.attempts.push(a);
        r.status = "running";
        i.active.push(r);
        i.started++;
        i.peakActive = Math.max(i.peakActive, i.active.length);
        if (!i.requests.includes(r.input.id)) i.requests.push(r.input.id);
        emit("dispatch", {
          request: r.input.id,
          instance: a.instance,
          attempt: a.number,
          candidates: trials,
          reason: strategy,
        });
        dispatched = true;
        break;
      }
      if (!dispatched) break;
    }
    if (states.every((r) => r.terminal !== null)) break;
    const nextSteps = [
      ...states.flatMap((r) =>
        r.status === "not-arrived"
          ? [r.input.arrivalStep]
          : r.status === "running"
            ? [(r.attempts.at(-1)?.start ?? 0) + r.input.outputTokens]
            : [],
      ),
      ...input.offline.filter((e) => e.step > step).map((e) => e.step),
    ].filter((t) => t > step);
    if (!nextSteps.length || Math.min(...nextSteps) > 36864)
      throw new Error(`unresolvable wait at ${step}`);
    const next = Math.min(...nextSteps);
    for (const q of queues()) {
      const head = q.requests[0];
      const trial = candidates(head);
      for (const r of q.requests) {
        const blocker = r === head ? null : head.input.id;
        const reasons = blocker
          ? ["fifo"]
          : Array.from(
              new Set(trial.filter((t) => !t.permanent.length).flatMap((t) => t.temporary)),
            );
        r.waits.push({
          start: step,
          end: next,
          reasons,
          blocker,
          candidates: blocker ? [] : trial,
        });
        emit("waiting", {
          request: r.input.id,
          reason: blocker ? `fifo:${blocker}` : reasons.join(","),
        });
      }
    }
    step = next;
  }
  const end = Math.max(0, ...states.map((r) => r.terminal ?? 0));
  if (states.some((r) => r.terminal === null) || runtimes.some((i) => i.active.length))
    throw new Error("incomplete terminal");
  for (const c of cards) c.used = 0;
  emit("teardown");
  const result = states.map((r) => ({
    ...r,
    wait: r.waits.reduce((n, w) => n + w.end - w.start, 0),
  }));
  const attempts = result.flatMap((r) => r.attempts);
  if (runtimes.reduce((n, i) => n + i.work, 0) !== delivered + discarded)
    throw new Error("output conservation");
  return {
    strategy,
    result,
    events,
    end,
    cards,
    pools: group.bills.map((b) => ({
      deviceId: b.id,
      initial: b.required,
      final: 0,
      other: b.other,
      unknown: b.unknown,
    })),
    instances: runtimes.map(({ definition, active: _, ...i }) => ({
      ...i,
      id: definition.engineDeviceId,
    })),
    totals: {
      complete: result.filter((r) => r.status === "complete").length,
      rejected: result.filter((r) => r.status === "rejected").length,
      failed: result.filter((r) => r.status === "failed").length,
      attempts: attempts.length,
      retried: attempts.filter((a) => a.number === 2).length,
      retryCompleted: attempts.filter((a) => a.number === 2 && a.reason === "complete").length,
      interrupted: attempts.filter((a) => a.reason === "offline").length,
      delivered,
      discarded,
      wait: result.reduce((n, r) => n + r.wait, 0),
      maxWait: Math.max(...result.map((r) => r.wait)),
    },
  };
}
export function compareRouting(facts: RoutingFacts, input: RoutingInput) {
  const snapshot = structuredClone(facts);
  const checked = validateRoutingInput(snapshot, input);
  const group = deriveRoutingGroup(snapshot);
  if (!group.ok) return { rule: routingRule, status: "blocked" as const, group, results: [] };
  return {
    rule: routingRule,
    status: "complete" as const,
    group,
    results: routingStrategies.map((s) => run(group, checked, s)),
  };
}

/** One complete strategy per yield; a cancelled comparison never returns partial rankings. */
export async function compareRoutingAsync(
  facts: RoutingFacts,
  input: RoutingInput,
  control: { current: () => boolean; yieldPoint: () => Promise<void> },
): Promise<ReturnType<typeof compareRouting> | null> {
  const snapshot = structuredClone(facts);
  const checked = validateRoutingInput(snapshot, input);
  const group = deriveRoutingGroup(snapshot);
  if (!control.current()) return null;
  if (!group.ok) return { rule: routingRule, status: "blocked", group, results: [] };
  const results: ReturnType<typeof run>[] = [];
  for (const strategy of routingStrategies) {
    await control.yieldPoint();
    if (!control.current()) return null;
    results.push(run(group, checked, strategy));
  }
  if (!control.current()) return null;
  return { rule: routingRule, status: "complete", group, results };
}
