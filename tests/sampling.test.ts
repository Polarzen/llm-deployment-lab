import assert from "node:assert/strict";
import { test } from "node:test";
import {
  counts,
  difference,
  distribution,
  finish,
  firstDifferences,
  leftDefault,
  nextRandom,
  parseControl,
  preview,
  selectToken,
  start,
  step,
  validateScenario,
} from "../src/sampling.ts";
import { type Scenario, scenarios } from "../src/sampling-scenarios.ts";

const { "weather-v1": weather, "repeat-v1": repeat, "story-v1": story } = scenarios;
const approx = (a: number, b: number) => assert.ok(Math.abs(a - b) <= 1e-12, `${a} != ${b}`);
const weatherDist = (p: Partial<typeof leftDefault> = {}) =>
  distribution(weather, [], { ...leftDefault, ...p });
const byId = (x: ReturnType<typeof weatherDist>) => x.rows.map((r) => r.final);
const independent = (seed: number, n: number) => {
  let state = BigInt(seed);
  const counts = [0, 0, 0, 0];
  for (let i = 0; i < n; i++) {
    state = (1664525n * state + 1013904223n) % 4294967296n;
    counts[state < 2147483648n ? 0 : state < 3221225472n ? 1 : state < 3758096384n ? 2 : 3]++;
  }
  return counts;
};

test("P7-02: canonical controls reject invalid text and preserve bounded decimal steps", () => {
  for (const [field, min, max, low, high] of [
    ["temperature", "0.00", "2.00", 0, 200],
    ["topP", "0.01", "1.00", 1, 100],
    ["penalty", "1.00", "2.00", 100, 200],
    ["topK", "0", "8", 0, 8],
    ["seed", "0", "4294967295", 0, 4294967295],
    ["max", "1", "32", 1, 32],
  ] as const) {
    assert.equal(parseControl(field, min), low);
    assert.equal(parseControl(field, max), high);
    for (const text of ["", "-1", "NaN", "Infinity", "2e0", " 1", "1.001", "9999999999999999999"])
      assert.throws(() => parseControl(field, text));
  }
  assert.throws(() => parseControl("seed", "4294967296"));
  assert.throws(() => parseControl("topK", "2.0"));
  assert.throws(() => parseControl("topP", "0.00"));
  assert.throws(() => parseControl("temperature", "2.01"));
});
test("P7-03: validate volatile scenarios before executing and preserve reordering invariance", () => {
  for (const s of [
    { ...weather, rows: { "*": [] } },
    { ...weather, tokens: [...weather.tokens, weather.tokens[0]] },
    { ...weather, prefix: [29] },
    { ...story, rows: { ...story.rows, start: [{ id: 8, logit: 1 }] } },
    { ...weather, rows: { "*": [{ id: 0, logit: Infinity }] } },
  ])
    assert.throws(() => validateScenario(s));
  assert.deepEqual(
    distribution({ ...weather, rows: { "*": [...weather.rows["*"]].reverse() } }, [], leftDefault),
    weatherDist(),
  );
  assert.throws(() => distribution(weather, [12], leftDefault), /history/);
});
test("P7-04: stable, shifted and degenerate inputs with entropy", () => {
  const make = (nums: number[]): Scenario => ({
    ...weather,
    rows: { "*": nums.map((logit, id) => ({ logit, id })) },
  });
  const eq = distribution(make([0, 0, 0, 0]), [], leftDefault);
  assert.deepEqual(byId(eq), [0.25, 0.25, 0.25, 0.25]);
  approx(eq.finalEntropy, 2);
  const one = distribution(make([10000]), [], { ...leftDefault, temperature: 1 });
  approx(one.finalEntropy, 0);
  assert.equal(selectToken(one, 0.9), 0);
  const extreme = distribution(make([10000, -10000, 9999]), [], { ...leftDefault, temperature: 1 });
  for (const key of ["base", "temperatureP", "afterK", "final"] as const) {
    const vals = extreme.rows.map((r) => r[key]).filter((x): x is number => x !== null);
    assert.ok(vals.every((x) => Number.isFinite(x) && x >= 0));
    approx(
      vals.reduce((s, x) => s + x, 0),
      1,
    );
  }
  const shifted = distribution(make(weather.rows["*"].map((x) => x.logit + 128)), [], leftDefault);
  byId(shifted).forEach((v, i) => {
    approx(v ?? -1, byId(weatherDist())[i] ?? -1);
  });
});
test("P7-05/06: default temperature math, greedy after penalty, fixed tie order", () => {
  for (const [temperature, w, entropy, id] of [
    [50, [16, 4, 1, 1], 1.186704345983607, 0],
    [100, [4, 2, 1, 1], 1.75, 1],
    [200, [2, Math.SQRT2, 1, 1], 1.936751794650389, 1],
  ] as const) {
    const d = weatherDist({ temperature });
    const wanted = w.map((x) => x / w.reduce<number>((a, b) => a + b, 0));
    byId(d).forEach((x, i) => {
      approx(x ?? -1, wanted[i]);
    });
    const h = wanted.reduce((r, p) => r - p * Math.log2(p), 0);
    assert.ok(Math.abs(h - entropy) < 2e-9);
    approx(d.finalEntropy, h);
    assert.deepEqual(d.order, [0, 1, 2, 3]);
    assert.equal(selectToken(d, nextRandom(1000).u), id);
  }
  const g = distribution(repeat, repeat.prefix, {
    temperature: 0,
    topK: 3,
    topP: 20,
    penalty: 200,
  });
  assert.equal(g.kCount, null);
  assert.equal(g.pCut, null);
  assert.equal(selectToken(g, null), 1);
  const tied: Scenario = {
    ...weather,
    rows: {
      "*": [
        { id: 3, logit: 1 },
        { id: 2, logit: 1 },
      ],
    },
  };
  assert.equal(selectToken(distribution(tied, [], { ...leftDefault, temperature: 0 }), null), 2);
});
test("P7-07/08/09: K before P, exact cutoff, repeat sign and deduplication", () => {
  for (const [k, order] of [
    [0, [0, 1, 2, 3]],
    [1, [0]],
    [3, [0, 1, 2]],
    [8, [0, 1, 2, 3]],
  ] as const)
    assert.deepEqual(weatherDist({ topK: k }).order, order);
  const p = weatherDist({ topP: 65 });
  assert.deepEqual(p.order, [0, 1]);
  approx(p.rows[0].final ?? -1, 2 / 3);
  assert.deepEqual(weatherDist({ topP: 65, topK: 2 }).order, [0]);
  for (const [topP, order] of [
    [1, [0]],
    [75, [0, 1]],
    [76, [0, 1, 2]],
    [100, [0, 1, 2, 3]],
  ] as const)
    assert.deepEqual(weatherDist({ topP }).order, order);
  assert.equal(p.rows[2].why, "top-p");
  const r = distribution(repeat, repeat.prefix, { ...leftDefault, penalty: 200 });
  assert.deepEqual(
    r.rows.map((x) => x.penalized),
    [1, 1.5, 0, -2],
  );
  assert.deepEqual([...repeat.prefix], [0, 3, 0]);
  assert.equal(r.order[0], 1);
  assert.equal(distribution(repeat, [2], { ...leftDefault, penalty: 200 }).rows[2].penalized, 0);
});
test("P7-10/11/12: unsigned generator vectors, strict CDF splits and repeated observed counts", () => {
  for (const [seed, expected] of [
    [0, [1013904223, 1196435762, 3519870697]],
    [42, [1083814273, 378494188, 2479403867]],
    [1000, [2678429223, 4219084122, 2266909937]],
    [1500, [3510691723, 1435441006, 3787913205]],
  ] as const) {
    let st: number = seed;
    assert.deepEqual(
      expected.map(() => {
        st = nextRandom(st).after;
        return st;
      }),
      expected,
    );
  }
  assert.equal(nextRandom(4294967295).after, 1012239698);
  const d = weatherDist();
  assert.deepEqual(
    [0, 0.5, 0.75, 0.875, 1 - 2 ** -32].map((u) => selectToken(d, u)),
    [0, 1, 2, 3, 3],
  );
  assert.throws(() => selectToken(d, 1));
  for (const [seed, want] of [
    [0, [508, 270, 113, 109]],
    [42, [487, 255, 127, 131]],
    [1000, [498, 236, 117, 149]],
  ] as const)
    assert.deepEqual(
      counts(d, seed, 1000).map((x) => x.count),
      want,
    );
  for (const n of [100, 1000, 10000] as const)
    assert.deepEqual(
      counts(d, 1000, n).map((x) => x.count),
      independent(1000, n),
    );
  approx(counts(d, 1000, 1000)[3].deltaPP, 2.4);
  const a = start(weather);
  counts(preview(a, "left")?.dist ?? d, a.seed, 10000);
  const b = step(a);
  assert.equal(a.left.state, 1000);
  assert.equal(b.left.steps[0].id, 1);
  assert.equal(b.right.steps[0].id, 0);
});
test("P7-13/15: branch without model, EOS outranks simultaneous length and stopped sides freeze", () => {
  const a = finish(start(story, 1500));
  assert.deepEqual(
    a.left.steps.map((s) => s.id),
    [1, 3, 4, 6, 7],
  );
  assert.deepEqual(
    a.right.steps.map((s) => s.id),
    [0, 2, 4, 6, 7],
  );
  assert.equal(a.left.steps[3].random?.u, a.right.steps[3].random?.u);
  assert.ok(a.left.steps[3].random);
  assert.equal(a.left.stop, "eos");
  assert.equal(a.right.stop, "eos");
  assert.deepEqual(firstDifferences(a), { distribution: 1, selection: 1, conditions: 2 });
  assert.equal(finish(start(story, 1500, 3)).left.stop, "limit");
  assert.equal(finish(start(story, 1500, 5)).left.stop, "eos");
  const mixed = finish(start(story, 1000, 12, leftDefault, { ...leftDefault, temperature: 0 }));
  assert.equal(mixed.right.steps.length, 5);
  assert.ok(mixed.left.steps.length > 5);
  assert.equal(mixed.right.state, 1000);
  assert.equal(step(mixed), mixed);
  const copied = finish(start(story, 1500, 12, leftDefault, leftDefault));
  assert.deepEqual(copied.left, copied.right);
  const samePick = step(start(weather, 42, 12, leftDefault, { ...leftDefault, temperature: 200 }));
  assert.ok(difference(samePick.left.steps[0], samePick.right.steps[0]).probs);
  const bothGreedy = finish(
    start(story, 0, 12, { ...leftDefault, temperature: 0 }, { ...leftDefault, temperature: 0 }),
  );
  assert.deepEqual(
    bothGreedy.left.steps.map((s) => s.id),
    [0, 2, 4, 6, 7],
  );
});
