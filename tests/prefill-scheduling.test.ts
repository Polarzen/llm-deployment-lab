import assert from "node:assert/strict";
import { test } from "node:test";
import { action, request, schedulingReference } from "../examples/phase19.ts";
import {
  comparePrefill,
  type PrefillRun,
  prefillAt,
  prefillReference,
  prefillWaits,
} from "../src/prefill-scheduling.ts";
import {
  compareScheduling,
  referenceRequests,
  sameArrivalNeighbor,
  schedulingSource,
  waitingIntervals,
} from "../src/request-scheduling.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

const sourceFor = (
  engine: "sglang" | "vllm" = "sglang",
  context = 8192,
  parallel = 3,
  prefix = 0,
) =>
  schedulingSource(
    schedulingReference(engine, context, parallel, "lab:moe-mla-4b", prefix).snapshot,
  );
const source = sourceFor();

test("P20-03/04: stable numeric groups and historical trial retain verified origin and pre-admission bill", () => {
  const rows = [
    { ...request("A", 3, 1), arrivalStep: "0" },
    { ...request("B", 3, 1, 1), arrivalStep: "1" },
    { ...request("C", 3, 1), arrivalStep: "00" },
  ];
  const index = sameArrivalNeighbor(rows, 2, -1);
  assert.equal(index, 0);
  [rows[index], rows[2]] = [rows[2], rows[index]];
  const result = compareScheduling(
    sourceFor("sglang", 8192, 1),
    rows.map((row) => ({ ...row, arrivalStep: Number(row.arrivalStep) })),
  );
  assert.deepEqual(
    result.continuous.requests.map((row) => [row.id, row.kind === "completed" ? row.start : null]),
    [
      ["C", 0],
      ["B", 2],
      ["A", 1],
    ],
  );
  const s = compareScheduling(source, referenceRequests, 384, { workspace: "test", scene: "A" });
  const v = compareScheduling(sourceFor("vllm"), referenceRequests, 384);
  assert.deepEqual(s.difference, v.difference);
  assert.equal(s.origin.engine, "sglang");
  assert.deepEqual(s.origin.identity, { workspace: "test", scene: "A" });
  assert.equal(v.origin.engine, "vllm");
  const blocked = compareScheduling(source, referenceRequests, 0);
  const wait = waitingIntervals(blocked.continuous, "B")[0];
  assert.equal(wait.before?.required, 8_301_989_888);
  assert.equal(wait.attempt?.remaining, -14_045_184);
});

test("P20-08 through 16: hand-calculated allocations, timing, exact bills, and first output included", () => {
  const { whole, chunked, difference } = comparePrefill(source, prefillReference, 4);
  assert(whole);
  const samples = [
    [[], ["A:4/0"], 0, [], ["A:4/0"], 0],
    [["B", "C"], ["A:0/1"], 3, ["C"], ["A:0/1", "B:3/0"], 0],
    [["B", "C"], ["A:0/1"], 3, [], ["A:0/1", "B:1/0", "C:1/0"], 1],
    [["B", "C"], ["A:0/1"], 3, [], ["A:0/1", "B:0/1"], 2],
    [["B", "C"], ["A:0/1"], 3, [], ["A:0/1"], 3],
    [["C"], ["B:4/0"], 0, [], [], null],
    [[], ["B:0/1", "C:1/0"], 2, [], [], null],
  ];
  for (const [t, expected] of samples.entries()) {
    const summary = (run: PrefillRun) => {
      const now = prefillAt(run, t);
      return [
        now.waiting.map((row) => row.id),
        now.allocations.map((row) => row.id + ":" + row.input + "/" + row.decode),
        now.unused,
      ];
    };
    assert.deepEqual([...summary(whole), ...summary(chunked)], expected);
  }
  for (const [run, timeline, expected] of [
    [
      whole,
      [
        [0, 1, 5],
        [5, 6, 7],
        [6, 7, 7],
      ],
      [7, 14, 9, 4, 6, 0, 9, 8_000_331_776],
    ],
    [
      chunked,
      [
        [0, 1, 5],
        [1, 3, 4],
        [2, 3, 3],
      ],
      [5, 6, 1, 5 / 3, 2, 2, 17, 8_000_626_688],
    ],
  ] as const) {
    assert.deepEqual(
      run.requests.map((row) =>
        row.kind === "completed" ? [row.start, row.first, row.end] : null,
      ),
      timeline,
    );
    const s: PrefillRun["summary"] = run.summary;
    assert.deepEqual(
      [
        run.end,
        s.unused,
        s.totalQueue,
        s.averageFirst,
        s.maxFirst,
        s.peak?.step,
        s.peak?.bill.slots,
        s.peak?.bill.required,
      ],
      expected,
    );
    assert.deepEqual([s.input, s.decode, s.output], [9, 5, 8]);
    assert.equal(prefillAt(run, run.end).bill.required, 0);
  }
  assert.deepEqual(
    prefillAt(chunked, 3).events.map((event) => event.kind),
    ["first", "first", "complete"],
  );
  assert.equal(prefillAt(whole, 1).waiting[0].missingTokens, 1);
  assert.equal(prefillAt(whole, 1).waiting[1].ahead, "B");
  assert.equal(prefillAt(chunked, 2).active.find((row) => row.id === "B")?.input, 3);
  assert.deepEqual(difference, { last: -2, first: -7 / 3, maxFirst: -4, queue: -8, peak: 294912 });
  assert.throws(() => comparePrefill(source, prefillReference, 0), /预算/);
  assert.throws(() => comparePrefill(source, prefillReference, 32769), /预算/);
  assert.equal(comparePrefill(source, prefillReference, 32768).budget, 32768);
  assert.throws(() => comparePrefill(source, prefillReference, 4, 2), /C.*前缀/);
});

test("P20-09/17/18: independent strategies, restoration, parallel limit, and T below P", () => {
  const three = comparePrefill(source, prefillReference, 3);
  assert.equal(three.whole, null);
  assert.deepEqual(three.wholeUnavailable, {
    rows: [
      { id: "A", needed: 4 },
      { id: "B", needed: 4 },
    ],
    minimum: 4,
  });
  assert(Object.values(three.difference).every((value) => value === null));
  assert.equal(three.chunked.end, 6);
  assert.deepEqual(
    three.chunked.requests.map((row) => row.kind === "completed" && row.first),
    [2, 3, 4],
  );
  const five = comparePrefill(source, prefillReference, 5);
  assert.equal(five.whole?.end, 5);
  assert.equal(five.chunked.end, 5);
  assert.deepEqual(
    comparePrefill(source, prefillReference, 4),
    comparePrefill(source, prefillReference, 4),
  );
  const serial = comparePrefill(sourceFor("sglang", 8192, 1), prefillReference, 4);
  assert.deepEqual(
    serial.chunked.requests.map((row) => row.kind === "completed" && row.first),
    [1, 6, 8],
  );
  assert.equal(serial.whole?.end, 8);
  const thin = comparePrefill(
    source,
    ["A", "B", "C"].map((id) => request(id, 3, 2)),
    1,
  );
  assert.deepEqual(
    thin.chunked.requests.map((row) => row.kind === "completed" && [row.first, row.end]),
    [
      [1, 2],
      [3, 4],
      [5, 6],
    ],
  );
  assert(thin.chunked.boundaries.every((row) => row.allocations.length <= 1));
});

test("P20-19/20: shared slots, vLLM alignment, and byte-exact wait boundaries", () => {
  const shared = comparePrefill(source, prefillReference, 4, 1);
  assert.deepEqual(
    [
      shared.chunked.summary.peak?.bill.slots,
      shared.chunked.summary.peak?.bill.required,
      shared.chunked.summary.input,
    ],
    [15, 8_000_552_960, 9],
  );
  const block = comparePrefill(sourceFor("vllm"), prefillReference, 4);
  assert.deepEqual(
    [block.whole?.summary.peak?.bill.slots, block.chunked.summary.peak?.bill.slots],
    [32, 48],
  );
  const limited = comparePrefill({ ...source, budget: 8_000_552_960 }, prefillReference, 4);
  assert.equal(prefillAt(limited.chunked, 1).bill.remaining, 0);
  const wait = prefillAt(limited.chunked, 2).waiting[0];
  assert.deepEqual(
    [wait.id, wait.reason, wait.before?.remaining, wait.attempt?.remaining],
    ["C", "memory", 0, -73728],
  );
  assert.equal(limited.chunked.summary.peak?.bill.remaining, 0);
  const less = comparePrefill({ ...source, budget: 8_000_552_959 }, prefillReference, 4);
  assert.equal(prefillAt(less.chunked, 1).waiting[0].attempt?.remaining, -1);
  assert.notEqual(less.chunked.summary.peak?.bill.required, 8_000_552_960);
  assert.equal(prefillWaits(less.chunked, "B")[0].start, 1);
});

test("P20-21/22: rejected outliers do not obstruct, late rejections and long snapshots are precise", () => {
  const big = sourceFor("sglang", 16384);
  const late = comparePrefill(big, [request("X", 16004, 1, 9), request("A", 2, 1)], 4);
  assert.deepEqual(
    [late.whole?.summary.last, late.whole?.end, late.chunked.summary.rejected],
    [1, 9, 1],
  );
  const only = comparePrefill(big, [request("X", 16004, 1, 9)], 4);
  assert.deepEqual(
    [only.chunked.summary.peak, only.chunked.summary.averageFirst, only.difference.peak],
    [null, null, null],
  );
  const lonely = comparePrefill(big, [request("A", 2, 1, 5)], 1);
  assert.equal(prefillAt(lonely.chunked, 4).bill.cache, 0);
  assert.equal(lonely.chunked.summary.last, 6);
  const rows = Array.from({ length: 32 }, (_, i) => request("X" + i, 8703, 512, 4096));
  const long = comparePrefill({ ...big, parallel: 1 }, rows, 1);
  assert.equal(long.wholeUnavailable?.minimum, 8191);
  assert.equal(long.end, 282560);
  assert(long.chunked.boundaries.length < 160);
  const snapshot = prefillAt(long.chunked, 20481);
  assert.equal(snapshot.active[0]?.input, 7683);
  assert.equal(prefillAt(long.chunked, 282049).active[0]?.output, 1);
  assert.deepEqual(prefillAt(long.chunked, 20481), snapshot);
  assert.equal(prefillAt(long.chunked, long.end).bill.required, 0);
  assert.equal(long.chunked.summary.input, 32 * 8191);
  assert.equal(long.chunked.summary.decode, 32 * 511);
});

test("P20-24: simulation does not modify applied deployment, formal history, or resources", () => {
  const ws = schedulingReference("sglang", 8192, 3, "lab:moe-mla-4b", 0);
  assert(ws.dispatch({ ...action, type: "RUN_SIMULATION" }).ok);
  assert(ws.dispatch({ ...action, type: "STOP_SIMULATION" }).ok);
  const before = JSON.stringify([ws.snapshot, ws.diagnoses]);
  const current = schedulingSource(ws.snapshot);
  comparePrefill(current, prefillReference, 4);
  comparePrefill(current, prefillReference, 3);
  assert.throws(() => comparePrefill(current, prefillReference, 0));
  assert.equal(JSON.stringify([ws.snapshot, ws.diagnoses]), before);
  new WorkspaceShell(ws).execute("config set parallel 2");
  assert.notEqual(schedulingSource(ws.snapshot).revision, current.revision);
});

test("P20-06: source and real simulation agree on version conflict and independent storage", () => {
  const workspace = schedulingReference("sglang", 8192, 3, "lab:moe-mla-4b", 0);
  assert.equal(schedulingSource(workspace.snapshot).scope, "memory-only");
  assert(workspace.dispatch({ ...action, type: "RUN_SIMULATION" }).ok);
  assert.equal(workspace.snapshot.deployment?.status, "failed"); // P=3 preallocates full-window KV.
  assert(workspace.dispatch({ ...action, type: "STOP_SIMULATION" }).ok);
  new WorkspaceShell(workspace).execute("config set parallel 1");
  assert(workspace.dispatch({ ...action, type: "RUN_SIMULATION" }).ok);
  assert.equal(workspace.snapshot.deployment?.status, "ready");
  assert(workspace.dispatch({ ...action, type: "STOP_SIMULATION" }).ok);
  assert(
    workspace.dispatch({
      ...action,
      type: "PUT_FAULT",
      fault: {
        id: "conflict",
        target: "engine",
        enabled: true,
        kind: "engine-conflict",
        version: "v99.0.0",
        duration: "run",
      },
    }).ok,
  );
  assert.throws(() => schedulingSource(workspace.snapshot), /conflicts with/);
  assert(workspace.dispatch({ ...action, type: "RUN_SIMULATION" }).ok);
  assert(workspace.snapshot.deployment?.events.some((e) => e.type === "ENGINE_PROFILE_CONFLICT"));
  assert(workspace.dispatch({ ...action, type: "STOP_SIMULATION" }).ok);
  assert(
    workspace.dispatch({ ...action, type: "SET_FAULT_ENABLED", target: "conflict", enabled: false })
      .ok,
  );
  assert(
    workspace.dispatch({
      ...action,
      type: "CREATE_DEVICE",
      device: {
        kind: "storage",
        name: "tiny virtual storage",
        id: "tiny",
        enabled: true,
        capacityBytes: 1,
      },
    }).ok,
  );
  assert(
    workspace.dispatch({
      ...action,
      type: "CONNECT_DEVICES",
      connection: {
        id: "has-tiny",
        kind: "CONTAINS",
        from: "host",
        to: "tiny",
      },
    }).ok,
  );
  new WorkspaceShell(workspace).execute("model select gqa");
  assert.throws(() => schedulingSource(workspace.snapshot), /storage requirement/);
  assert(workspace.dispatch({ ...action, type: "RUN_SIMULATION" }).ok);
  assert(workspace.snapshot.deployment?.events.some((e) => e.type === "STORAGE_CAPACITY_EXCEEDED"));
});

test("P20-19: traditional K/V and MLA each use framework slot bytes", () => {
  const classic = schedulingSource(schedulingReference("sglang", 8192, 3, "gqa", 0).snapshot);
  const both = comparePrefill(classic, prefillReference, 4);
  assert(both.whole?.summary.peak);
  assert(both.chunked.summary.peak);
  // Legacy 32 layers, 8 KV heads, head dimension 128, FP16 K and V.
  const perToken = 32 * 8 * 128 * 2 * 2;
  assert.equal(both.whole.summary.peak.bill.cache, 9 * perToken);
  assert.equal(both.chunked.summary.peak.bill.cache, 17 * perToken);
});

test("P20-10/22: compressed horizon matches an independent unit-step oracle", () => {
  // Tiny inputs are always below the reference GPU budget. The oracle does not
  // use event jumping, the phase scheduler, or its in-memory state transitions.
  let seed = 4843;
  const roll = (bound: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % bound;
  };
  for (let trial = 0; trial < 150; trial++) {
    const rows = Array.from({ length: 1 + roll(7) }, (_, i) => ({
      id: `X${i}`,
      arrivalStep: roll(9),
      inputTokens: 1 + roll(9),
      outputTokens: 1 + roll(7),
    }));
    const budget = 1 + roll(9),
      parallel = 1 + roll(4);
    const compare = comparePrefill({ ...source, parallel }, rows, budget);
    for (const run of [compare.whole, compare.chunked]) {
      if (!run) continue;
      const roster = rows
        .map((row) => ({ ...row, doneInput: 0, doneOutput: 0, start: -1, first: -1, end: -1 }))
        .sort((a, b) => a.arrivalStep - b.arrivalStep);
      for (let step = 0; step <= run.end; step++) {
        const model = roster.filter((r) => r.start >= 0 && r.end < 0);
        const members = model.filter((r) => r.doneInput === r.inputTokens);
        const actual: ReturnType<typeof prefillAt> = prefillAt(run, step);
        assert.equal(actual.completed, roster.filter((r) => r.end >= 0).length);
        let left = budget - members.length;
        const oracle = members.map((r) => ({ id: r.id, input: 0, decode: 1 }));
        let residents = model.length;
        if (!actual.ended) {
          for (const r of roster.filter(
            (r) => r.arrivalStep <= step && r.doneInput < r.inputTokens,
          )) {
            if (r.start < 0 && residents === parallel) break;
            const remaining = r.inputTokens - r.doneInput;
            const use = Math.min(left, remaining);
            if (use === 0 || (run.strategy === "whole" && use < remaining)) break;
            if (r.start < 0) {
              r.start = step;
              residents++;
            }
            left -= use;
            oracle.push({ id: r.id, input: use, decode: 0 });
          }
        }
        assert.deepEqual(actual.allocations, oracle);
        assert.equal(actual.unused, actual.ended ? null : left);
        for (const entry of oracle) {
          const r = roster.find((row) => row.id === entry.id);
          assert(r);
          r.doneInput += entry.input;
          r.doneOutput += entry.decode;
          if (r.first < 0 && r.doneInput === r.inputTokens) {
            r.first = step + 1;
            r.doneOutput++;
          }
          if (r.doneOutput === r.outputTokens) r.end = step + 1;
        }
      }
      for (const row of roster) {
        const actual: PrefillRun["requests"][number] | undefined = run.requests.find(
          (item) => item.id === row.id,
        );
        assert(actual?.kind === "completed");
        assert.deepEqual([actual.start, actual.first, actual.end], [row.start, row.first, row.end]);
      }
    }
  }
});
