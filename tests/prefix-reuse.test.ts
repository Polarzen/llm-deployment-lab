import assert from "node:assert/strict";
import { test } from "node:test";
import { coverageSource, request } from "../examples/phase21.ts";
import { verifyPrefixReuseExamples } from "../examples/phase22.ts";
import { bindKvCoverage } from "../src/kv-coverage.ts";
import {
  comparePrefill,
  comparePrefixReuse,
  prefillAt,
  prefixReuseReference,
} from "../src/prefill-scheduling.ts";

test("P22-08 to P22-23: reference times, exact budgets, pages, and releases", () => {
  verifyPrefixReuseExamples();
});

test("budget waits do not report input work before a prefix lookup", () => {
  const result = comparePrefixReuse(
    coverageSource("sglang", 8192, 2),
    [request("A", 6, 1), request("B", 6, 1, 5), request("C", 6, 1, 5)],
    2,
    4,
  );
  const waiting = prefillAt(result.warm, 5);
  assert.deepEqual(waiting.waiting, [{ id: "C", reason: "budget", remainingTokens: 0 }]);
  assert.deepEqual(
    waiting.events.flatMap((event) => (event.kind === "lookup" ? [event.id] : [])),
    ["B"],
  );
  const admitted = prefillAt(result.warm, 6);
  assert.deepEqual(admitted.allocations, [{ id: "C", input: 2, decode: 0 }]);
  assert.deepEqual(result.warm.reuse?.lookups.C, {
    step: 6,
    hit: 4,
    work: 2,
    reason: "hit",
    source: { id: "A", step: 3 },
  });
  assert.deepEqual(prefillAt(result.cold, 5).waiting, [
    { id: "C", reason: "budget", neededTokens: 6, remainingTokens: 0, missingTokens: 6 },
  ]);
});

test("P22-06/08/09/10/19/20/22: legacy equivalence, same-step causality and misses", () => {
  const source = coverageSource("sglang", 8192, 2);
  const original = comparePrefill(source, prefixReuseReference, 4, 4).chunked;
  const fresh = () => comparePrefixReuse(source, prefixReuseReference, 4, 4);
  assert.deepEqual(fresh().cold, original);
  assert.deepEqual(fresh().warm, fresh().warm);
  const same = comparePrefixReuse(source, [request("A", 6, 2), request("B", 6, 2)], 8, 4);
  assert.equal(same.warm.reuse?.lookups.B.hit, 0);
  assert.equal(same.warm.reuse?.lookups.B.work, 6);
  assert.deepEqual(
    prefillAt(same.warm, 1).allocations.map((x) => [x.id, x.input, x.decode]),
    [
      ["A", 0, 1],
      ["B", 4, 0],
    ],
  );
  const queued = comparePrefixReuse(
    { ...source, parallel: 1 },
    [request("A", 6, 1), request("B", 6, 1)],
    4,
    4,
  );
  assert.deepEqual(
    prefillAt(queued.warm, 2).events.map((x) => x.kind),
    ["first", "publish", "complete", "admit", "lookup"],
  );
  assert.deepEqual([queued.cold.end, queued.warm.end, queued.warm.reuse?.lookups.B.hit], [4, 3, 4]);
  const noEarlier = comparePrefixReuse(source, [request("A", 6, 2), request("B", 6, 2, 5)], 8, 4);
  assert.deepEqual([noEarlier.cold.end, noEarlier.warm.end, noEarlier.warm.reuse?.hits], [7, 7, 4]);
  for (const [engine, length, hit] of [
    ["sglang", 16, 15],
    ["sglang", 1, 0],
    ["vllm", 16, 0],
  ] as const) {
    const x = comparePrefixReuse(
      coverageSource(engine),
      [request("A", length, 1), request("B", length, 1, 5)],
      16,
      length,
    );
    assert.equal(x.warm.reuse?.lookups.B.hit, hit);
    assert.equal(x.warm.reuse?.lookups.B.work, length - hit);
    assert.equal(x.warm.end, 6);
  }
  const large = coverageSource("sglang", 16384, 2);
  const budget = 8_000_000_000 + 16003 * 36864;
  const late = comparePrefixReuse(
    { ...large, budget },
    [request("A", 6, 2), request("Z", 16003, 1, 9)],
    4,
    4,
  );
  assert.equal(late.warm.summary.last, 3);
  assert.equal(late.warm.end, 9);
  assert.equal(late.warm.reuse?.lookups.Z, undefined);
  assert.equal(bindKvCoverage(late).chunked.at(8).cleared, 4);
  const all = comparePrefixReuse({ ...large, budget }, [request("Z", 16003, 1, 9)], 4, 4);
  assert.equal(all.warm.reuse?.publication, null);
  assert.equal(all.warm.summary.peak, null);
});

test("P22-03: cross-page navigation is relative to the observation, including the same interval", () => {
  const side = bindKvCoverage(
    comparePrefill(coverageSource("vllm"), [request("A", 16, 3)], 16),
  ).chunked;
  assert.equal(side.pageChange("A", 1, 1, "start"), 1);
  assert.equal(side.pageChange("A", 1, 1, "write"), null);
  assert.equal(side.pageChange("A", 1, 1, "release"), null);
  assert.equal(side.pageChange("A", 1, -1, "write"), 0);
  assert.equal(side.pageChange("A", 1, -1, "release"), 1);
  assert.equal(side.pageChange("A", 0, 1, "start"), 0);
});

test("P22-06/08/13/15: independent single-step SGLang oracle", () => {
  const base = coverageSource("sglang", 8192, 2);
  const requests = [
    request("A", 7, 3),
    request("B", 5, 2),
    request("C", 9, 3, 3),
    request("D", 5, 1, 8),
  ];
  const s = 4,
    p = 2;
  for (const T of [1, 2, 3, 4, 8, 13]) {
    const real = comparePrefixReuse(base, requests, T, s);
    const side = bindKvCoverage(real).chunked;
    let published = false;
    let pending = [...requests];
    let active: Array<{
      r: (typeof requests)[number];
      newInput: number;
      out: number;
      hit: number;
    }> = [];
    let t = 0;
    for (; t <= 100; t++) {
      for (const a of active) {
        if (a.newInput + a.hit === a.r.inputTokens && a.out === 0) {
          a.out = 1;
          published = true;
        }
      }
      active = active.filter((a) => a.out < a.r.outputTokens);
      if (!active.length && !pending.length) break;
      let left = T;
      const work = new Map<string, [number, number]>();
      for (const a of active)
        if (a.out > 0) {
          work.set(a.r.id, [0, 1]);
          left--;
        }
      function input(a: (typeof active)[number]) {
        const n = Math.min(left, a.r.inputTokens - a.hit - a.newInput);
        work.set(a.r.id, [n, 0]);
        left -= n;
      }
      for (const a of active) if (a.out === 0) input(a);
      while (left > 0 && active.length < p && pending[0]?.arrivalStep <= t) {
        const r = pending[0];
        pending = pending.slice(1);
        const a = { r, newInput: 0, out: 0, hit: published ? Math.min(s, r.inputTokens - 1) : 0 };
        active.push(a);
        input(a);
      }
      const actual = prefillAt(real.warm, t);
      const receipt = side.at(t);
      assert.equal(actual.retained ?? 0, published ? s : 0);
      assert.equal(actual.unused, left);
      assert.deepEqual(
        actual.allocations.map((x) => [x.id, [x.input, x.decode]]),
        [...work],
      );
      assert.deepEqual(
        actual.active.map((x) => [x.id, x.input, x.output, x.hit]),
        active.map((a) => [a.r.id, a.newInput, a.out, a.hit]),
      );
      const positions = new Set<string>();
      if (published) for (let i = 0; i < s; i++) positions.add("public:" + i);
      for (const a of active)
        for (let i = 0; i < a.hit + a.newInput + Math.max(0, a.out - 1); i++)
          positions.add((i < s ? "public" : a.r.id) + ":" + i);
      assert.equal(receipt.start.written, positions.size);
      assert.equal(receipt.start.touched, positions.size);
      assert.equal(
        receipt.start.reserved,
        active.length
          ? s + active.reduce((n, a) => n + a.r.inputTokens + a.r.outputTokens - s, 0)
          : published
            ? s
            : 0,
      );
      for (const a of active) {
        const [i, o] = work.get(a.r.id) ?? [0, 0];
        a.newInput += i;
        a.out += o;
      }
    }
    assert.equal(t, real.warm.end);
  }
});
