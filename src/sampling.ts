import type { Scenario, Score } from "./sampling-scenarios.ts";

export const samplingVersion = "sampling-lab-v1";
export const epsilon = 1e-12;
const uintSize = 4294967296;
export const limits = {
  temperature: [0, 200],
  topK: [0, 8],
  topP: [1, 100],
  penalty: [100, 200],
  seed: [0, uintSize - 1],
  max: [1, 32],
} as const;
export type Field = keyof typeof limits;
export type Params = Readonly<{ temperature: number; topK: number; topP: number; penalty: number }>;
export const leftDefault: Params = { temperature: 100, topK: 0, topP: 100, penalty: 100 };
export const rightDefault: Params = { ...leftDefault, temperature: 50 };
const scaled = new Set<Field>(["temperature", "topP", "penalty"]);
export function checkNumber(field: Field, value: number) {
  const [low, high] = limits[field];
  if (!Number.isSafeInteger(value) || value < low || value > high)
    throw new Error(`${field}: 超出范围或不是规范整数`);
  return value;
}
export function parseControl(field: Field, input: string) {
  if (input.length > 20 || !(scaled.has(field) ? /^\d+(?:\.\d{1,2})?$/ : /^\d+$/).test(input))
    throw new Error(`${field}: 请输入有效数字，按控件精度填写`);
  if (!scaled.has(field)) return checkNumber(field, Number(input));
  const [whole, frac = ""] = input.split(".");
  return checkNumber(field, Number(whole) * 100 + Number(frac.padEnd(2, "0")));
}
export function controlText(field: Field, n: number) {
  return scaled.has(field) ? (n / 100).toFixed(2) : String(n);
}
export function nextRandom(state: number) {
  checkNumber("seed", state);
  const after = (Math.imul(1664525, state) + 1013904223) >>> 0;
  return { before: state, after, u: after / uintSize };
}

export function validateScenario(s: Scenario) {
  if (!s.id || !s.tokens.length || s.tokens.length > 64)
    throw new Error("tokens: empty or too many");
  const ids = new Set<number>();
  for (const { id, label } of s.tokens) {
    if (!Number.isSafeInteger(id) || id < 0 || ids.has(id) || !label)
      throw new Error("tokens.id: invalid or duplicate");
    ids.add(id);
  }
  if (s.eos !== null && !ids.has(s.eos)) throw new Error("eos: unknown");
  if (s.prefix.length > 32 || s.prefix.some((id) => !ids.has(id) || id === s.eos))
    throw new Error("prefix: invalid history");
  const stationary = Object.hasOwn(s.rows, "*");
  if (
    stationary
      ? Object.keys(s.rows).length !== 1 || s.eos !== null
      : !Object.hasOwn(s.rows, "start")
  )
    throw new Error("rows: invalid entry");
  for (const [key, row] of Object.entries(s.rows)) {
    if (
      !stationary &&
      key !== "start" &&
      (!ids.has(Number(key)) || String(Number(key)) !== key || Number(key) === s.eos)
    )
      throw new Error(`rows.${key}: unknown state`);
    if (!row.length) throw new Error(`rows.${key}: empty`);
    const seen = new Set<number>();
    for (const { id, logit } of row) {
      if (!ids.has(id) || seen.has(id) || !Number.isFinite(logit))
        throw new Error(`rows.${key}: invalid candidate`);
      if (!stationary && id !== s.eos && !Object.hasOwn(s.rows, String(id)))
        throw new Error(`rows.${key}: missing transition`);
      seen.add(id);
    }
  }
  if (!stationary && s.prefix.length && !Object.hasOwn(s.rows, String(s.prefix.at(-1))))
    throw new Error("prefix: unknown current state");
}
const ranked = (input: readonly Score[]) =>
  [...input].sort((a, b) => (a.logit === b.logit ? a.id - b.id : a.logit > b.logit ? -1 : 1));
export function softmax(input: readonly Score[]) {
  if (!input.length || input.some((x) => !Number.isFinite(x.logit)))
    throw new Error("softmax: invalid scores");
  const max = Math.max(...input.map((x) => x.logit));
  const weights = input.map((x) => Math.exp(x.logit - max));
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!Number.isFinite(sum) || sum <= 0) throw new Error("softmax: invalid mass");
  return weights.map((n) => n / sum);
}
export function entropy(values: readonly number[]) {
  return values.reduce((acc, p) => (p > 0 ? acc - p * Math.log2(p) : acc), 0);
}
type Why = "unavailable" | "greedy" | "top-k" | "top-p" | "zero-mass" | null;
type Row = {
  id: number;
  label: string;
  original: number | null;
  base: number | null;
  hit: boolean;
  penalized: number | null;
  scaled: number | null;
  temperatureP: number | null;
  afterK: number | null;
  cumK: number | null;
  final: number | null;
  range: readonly [number, number] | null;
  why: Why;
};
export type Distribution = {
  rows: readonly Row[];
  order: readonly number[];
  greedy: boolean;
  baseEntropy: number;
  finalEntropy: number;
  count: number;
  kCount: number | null;
  pCut: number | null;
  pMass: number | null;
};
export function distribution(s: Scenario, history: readonly number[], p: Params): Distribution {
  validateScenario(s);
  for (const k of ["temperature", "topK", "topP", "penalty"] as const) checkNumber(k, p[k]);
  if (
    history.length > 64 ||
    history.some((id) => !s.tokens.some((t) => t.id === id) || id === s.eos)
  )
    throw new Error("history: unknown token");
  const source = s.rows["*"] ?? s.rows[history.length ? String(history.at(-1)) : "start"];
  if (!source) throw new Error("state: no candidates");
  const scores = ranked(source),
    hits = new Set(history);
  const rows = s.tokens
    .map(
      ({ id, label }): Row => ({
        id,
        label,
        original: null,
        base: null,
        hit: false,
        penalized: null,
        scaled: null,
        temperatureP: null,
        afterK: null,
        cumK: null,
        final: null,
        range: null,
        why: "unavailable",
      }),
    )
    .sort((a, b) => a.id - b.id);
  const map = new Map(rows.map((r) => [r.id, r]));
  const base = softmax(scores);
  const transformed = ranked(
    scores.map(({ id, logit }, i) => {
      const row = map.get(id) as Row;
      const hit = hits.has(id),
        r = p.penalty / 100;
      const score = hit ? (logit >= 0 ? logit / r : logit * r) : logit;
      if (!Number.isFinite(score)) throw new Error("penalty: non-finite");
      Object.assign(row, {
        original: logit,
        base: base[i],
        hit,
        penalized: score,
        why: null,
        final: 0,
      });
      return { id, logit: score };
    }),
  );
  const common = { rows, baseEntropy: entropy(base), count: scores.length };
  if (p.temperature === 0) {
    const winner = transformed[0].id;
    for (const x of transformed) {
      const r = map.get(x.id) as Row;
      r.why = x.id === winner ? null : "greedy";
    }
    const row = map.get(winner) as Row;
    row.final = 1;
    row.range = [0, 1];
    return {
      ...common,
      order: [winner],
      greedy: true,
      finalEntropy: 0,
      kCount: null,
      pCut: null,
      pMass: null,
    };
  }
  // Positive scaling preserves the order; keep the pre-scale comparison to avoid rounded ties.
  const ordered = transformed.map((x) => ({ id: x.id, logit: x.logit / (p.temperature / 100) }));
  const temperature = softmax(ordered);
  const countK = p.topK === 0 ? ordered.length : Math.min(p.topK, ordered.length);
  const k = ordered.slice(0, countK),
    pk = softmax(k);
  let sum = 0,
    cut = 0;
  for (const [i, { id, logit }] of ordered.entries()) {
    const row = map.get(id) as Row;
    row.scaled = logit;
    row.temperatureP = temperature[i];
    if (i >= countK) row.why = "top-k";
    else {
      sum += pk[i];
      if (i === countK - 1) sum = 1;
      row.afterK = pk[i];
      row.cumK = sum;
      if (!cut && Math.round(sum * 1e12) >= p.topP * 1e10) cut = i + 1;
    }
  }
  const countP = p.topP === 100 ? countK : cut || countK;
  const keep = k.slice(0, countP),
    final = softmax(keep);
  const pMass = (map.get(keep.at(-1)?.id ?? -1) as Row).cumK;
  for (const { id } of k.slice(countP)) (map.get(id) as Row).why = "top-p";
  const order: number[] = [];
  const lastPositive = final.findLastIndex((n) => n > 0);
  let lower = 0;
  for (const [i, { id }] of keep.entries()) {
    const row = map.get(id) as Row;
    row.final = final[i];
    const end = i === lastPositive ? 1 : Math.min(1, lower + final[i]);
    if (final[i] > 0 && end > lower) {
      row.range = [lower, end];
      order.push(id);
      lower = end;
    } else row.why = final[i] > 0 ? null : "zero-mass";
  }
  return {
    ...common,
    order,
    greedy: false,
    finalEntropy: entropy(final),
    kCount: countK,
    pCut: countP,
    pMass,
  };
}
export function selectToken(d: Distribution, u: number | null) {
  if (d.greedy) {
    if (u !== null) throw new Error("greedy: random not applicable");
    return d.order[0];
  }
  if (u === null || !Number.isFinite(u) || u < 0 || u >= 1) throw new Error("u: outside [0,1)");
  for (const id of d.order) {
    const range = d.rows.find((x) => x.id === id)?.range;
    if (range && u >= range[0] && u < range[1]) return id;
  }
  throw new Error("CDF: no interval");
}

type Stop = "eos" | "limit" | null;
export type Step = {
  id: number;
  n: number;
  history: readonly number[];
  dist: Distribution;
  random: ReturnType<typeof nextRandom> | null;
  stop: Stop;
};
export type Lane = {
  params: Params;
  state: number;
  history: readonly number[];
  steps: readonly Step[];
  stop: Stop;
};
export type Session = {
  scenario: Scenario;
  seed: number;
  max: number;
  left: Lane;
  right: Lane;
  tick: number;
};
export function start(
  scenario: Scenario,
  seed = 1000,
  max = 12,
  left: Params = leftDefault,
  right: Params = rightDefault,
): Session {
  checkNumber("seed", seed);
  checkNumber("max", max);
  const lane = (params: Params): Lane => {
    distribution(scenario, scenario.prefix, params);
    return {
      params: { ...params },
      state: seed,
      history: [...scenario.prefix],
      steps: [],
      stop: null,
    };
  };
  return { scenario, seed, max, left: lane(left), right: lane(right), tick: 0 };
}
export function preview(session: Session, side: "left" | "right") {
  const lane = session[side];
  if (lane.stop) return null;
  const dist = distribution(session.scenario, lane.history, lane.params);
  return { dist, random: dist.greedy ? null : nextRandom(lane.state), history: lane.history };
}
export function step(session: Session): Session {
  const advance = (side: "left" | "right"): Lane => {
    const current = session[side],
      before = preview(session, side);
    if (!before) return current;
    const id = selectToken(before.dist, before.random?.u ?? null),
      n = session.tick + 1;
    const stop: Stop = id === session.scenario.eos ? "eos" : n >= session.max ? "limit" : null;
    const entry = { ...before, id, n, stop };
    return {
      ...current,
      stop,
      state: before.random?.after ?? current.state,
      steps: [...current.steps, entry],
      history: stop === "eos" ? current.history : [...current.history, id],
    };
  };
  if (session.left.stop && session.right.stop) return session;
  return { ...session, left: advance("left"), right: advance("right"), tick: session.tick + 1 };
}
export function finish(session: Session) {
  let next = session;
  while (!(next.left.stop && next.right.stop)) next = step(next);
  return next;
}

export const sampleSizes = [100, 1000, 10000] as const;
export type SampleSize = (typeof sampleSizes)[number];
export function counts(d: Distribution, seed: number, n: SampleSize) {
  checkNumber("seed", seed);
  if (!sampleSizes.includes(n)) throw new Error("samples: unsupported count");
  const tally = new Map(d.rows.map((r) => [r.id, 0]));
  let state = seed;
  for (let i = 0; i < n; i++) {
    const random = d.greedy ? null : nextRandom(state);
    const id = selectToken(d, random?.u ?? null);
    state = random?.after ?? state;
    tally.set(id, (tally.get(id) ?? 0) + 1);
  }
  return d.rows.map(({ id, final }) => {
    const count = tally.get(id) ?? 0,
      p = final ?? 0;
    return {
      id,
      p,
      available: final !== null,
      expected: p * n,
      count,
      frequency: count / n,
      deltaPP: (count / n - p) * 100,
    };
  });
}
export function difference(
  left: Pick<Step, "dist" | "history">,
  right: Pick<Step, "dist" | "history">,
) {
  const r = new Map(right.dist.rows.map((row) => [row.id, row]));
  const probs = left.dist.rows.some(
    (l) => !r.has(l.id) || Math.abs((l.final ?? 0) - (r.get(l.id)?.final ?? 0)) > epsilon,
  );
  const base = left.dist.rows.some((l) => !r.has(l.id) || l.original !== r.get(l.id)?.original);
  const hits = left.dist.rows.some((l) => l.hit !== r.get(l.id)?.hit);
  return { probs, base, hits, prefix: left.history.join(",") !== right.history.join(",") };
}
export function firstDifferences(s: Session) {
  let distribution: number | null = null,
    selection: number | null = null,
    conditions: number | null = null;
  for (const [i, a] of s.left.steps.entries()) {
    const b = s.right.steps[i];
    if (!b) break;
    const comparison = difference(a, b);
    if (distribution === null && comparison.probs) distribution = i + 1;
    if (selection === null && a.id !== b.id) selection = i + 1;
    if (conditions === null && (comparison.base || comparison.hits)) conditions = i + 1;
  }
  return { distribution, selection, conditions };
}
export function firstProcessingChange(left: Distribution, right: Distribution) {
  const stages = [
    ["基础分布", ["original", "base"]],
    ["重复惩罚", ["penalized"]],
    ["温度或贪心", ["scaled", "temperatureP"]],
    ["Top-K", ["afterK"]],
    ["Top-P / 最终", ["final"]],
  ] as const;
  const r = new Map(right.rows.map((row) => [row.id, row]));
  for (const [label, fields] of stages) {
    if (
      left.rows.some((l) =>
        fields.some((k) => {
          const a = l[k],
            b = r.get(l.id)?.[k];
          return a === null || b === null || b === undefined ? a !== b : Math.abs(a - b) > epsilon;
        }),
      )
    )
      return label;
  }
  return null;
}
