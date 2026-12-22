import assert from "node:assert/strict";
import { test } from "node:test";
import { schedulingReference } from "../examples/phase19.ts";
import { architectureRules } from "../src/architecture-evidence.ts";
import type { Experiment } from "../src/experiment.ts";
import { decodeExperiment, encodeExperiment } from "../src/experiment.ts";
import { gpuPlacementRule } from "../src/gpu-sharding.ts";
import {
  expandMultiGpuGrid,
  multiGpuWorkloadRules,
  proportionalLayers,
  readMultiGpuSweepPlan,
} from "../src/multi-gpu-sweep-plan.ts";
import { multiGpuReportJson, readMultiGpuReport } from "../src/multi-gpu-sweep-report.ts";
import { bindMultiGpuSweep, rankMultiGpuGroup } from "../src/multi-gpu-sweep-run.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { sharedPrefixRule } from "../src/shared-prefix.ts";
import { planRules, readSweepPlan } from "../src/sweep-plan.ts";
import type { Action } from "../src/workspace.ts";

type Input<T = Action> = T extends Action ? Omit<T, "id" | "source"> : never;
function fixture(g0 = 8589934592, g1 = 4294967296, pressure = 0, useScheduling = false) {
  const workspace = useScheduling
    ? schedulingReference("sglang", 4096, 2, "lab:moe-mla-4b", 0)
    : createReferenceWorkspace();
  const dispatch = (input: Input) => {
    const result = workspace.dispatch({ ...input, id: "phase29-fixture", source: "INTERNAL" });
    assert(result.ok, !result.ok ? result.message : undefined);
  };
  dispatch({ type: "UPDATE_DEVICE", target: "gpu", patch: { capacityBytes: g0 } });
  dispatch({
    type: "CREATE_DEVICE",
    device: {
      id: "second-gpu",
      kind: "gpu",
      name: "same synthetic name",
      enabled: true,
      capacityBytes: g1,
    },
  });
  dispatch({
    type: "CONNECT_DEVICES",
    connection: { id: "host-second", from: "host", to: "second-gpu", kind: "CONTAINS" },
  });
  const original = workspace.snapshot.deployment;
  assert(original);
  const { status: _, events: __, ...settings } = original;
  dispatch({
    type: "CONFIGURE_DEPLOYMENT",
    settings: {
      ...settings,
      context: useScheduling ? 4096 : 8192,
      parallel: useScheduling ? 2 : 1,
      gpuPlacement: {
        rule: gpuPlacementRule,
        shards: [
          { deviceId: "gpu", layers: 16 },
          { deviceId: "second-gpu", layers: 16 },
        ],
      },
    },
  });
  if (pressure)
    dispatch({
      type: "PUT_FAULT",
      fault: {
        id: "p29-pressure",
        kind: "vram-pressure",
        enabled: true,
        target: "second-gpu",
        duration: "run",
        bytes: pressure,
      },
    });
  const project: Experiment = {
    projectId: "phase29",
    name: "Synthetic",
    createdAt: "2026-12-22T00:00:00.000Z",
    active: "A",
    a: { workspace, positions: new Map() },
  };
  const plan = {
    kind: "llmlab-sweep",
    version: 5,
    projectSchema: 8,
    scene: "A",
    ...planRules(workspace.snapshot),
    architectureRules,
    sharedPrefixRule,
    sharedPrefixTokens: 0,
    placementRule: gpuPlacementRule,
    deviceIds: ["gpu", "second-gpu"],
    gpuLayers: 32,
    grid: {
      contexts: [4096, 8192],
      parallels: [1, 2],
      layerSplits: [
        [16, 16],
        [17, 15],
        [20, 12],
      ],
    },
    workload: null,
    budget: { maxPoints: 12 },
  };
  return { project, workspace, plan, dispatch };
}
const text = (o: unknown) => JSON.stringify(o);
const noYield = () => Promise.resolve();

test("P29 B01 plan strictly validates and preserves source coordinate indices", () => {
  const { plan } = fixture();
  const original = readMultiGpuSweepPlan(text(plan));
  assert.equal(expandMultiGpuGrid(original).length, 12);
  const shuffled = readMultiGpuSweepPlan(
    text({
      ...plan,
      grid: {
        contexts: [8192, 4096],
        parallels: [2, 1],
        layerSplits: [
          [20, 12],
          [17, 15],
          [16, 16],
        ],
      },
    }),
  );
  assert.deepEqual(
    expandMultiGpuGrid(original).map((p) => p.coordinate),
    expandMultiGpuGrid(shuffled).map((p) => p.coordinate),
  );
  assert.deepEqual(expandMultiGpuGrid(shuffled)[0].inputIndices, [1, 1, 2]);
  assert.deepEqual(proportionalLayers(32, [2, 1]), [21, 11]);
  assert.deepEqual(proportionalLayers(32, [1, 1, 1]), [11, 11, 10]);
  assert.throws(() => proportionalLayers(3, [100, 1]), /zero/);
  assert.throws(
    () =>
      readMultiGpuSweepPlan(
        text({
          ...plan,
          grid: {
            ...plan.grid,
            layerSplits: [
              [16, 16],
              [16, 16],
            ],
          },
        }),
      ),
    /duplicate/,
  );
  assert.throws(
    () => readMultiGpuSweepPlan(text({ ...plan, grid: { ...plan.grid, layerSplits: [[16, 15]] } })),
    /sum/,
  );
  assert.throws(
    () => readMultiGpuSweepPlan(text({ ...plan, budget: { maxPoints: 11 } })),
    /12 exceeds/,
  );
  assert.throws(
    () => readMultiGpuSweepPlan(text(plan).replace('"gpuLayers":32', '"gpuLayers":3.2e1')),
    /exponent/,
  );
  assert.throws(
    () => readMultiGpuSweepPlan(text(plan).replace('"version":5', '"version":5,"version":5')),
    /duplicate/i,
  );
  assert.throws(() => readSweepPlan(text(plan)));
});

test("P29 B01 twelve independent deployments and component ledger", async () => {
  const { project, workspace, plan } = fixture();
  const before = structuredClone(workspace.snapshot);
  const bound = bindMultiGpuSweep(project, text(plan), 1);
  const result = await bound.run({ yieldPoint: noYield });
  assert.equal(result.status, "complete");
  assert.equal(result.extraBaseline, false);
  assert.equal(result.points.length, 12);
  assert.equal(result.points.filter((p) => p.status === "ready").length, 8);
  assert.equal(result.points.filter((p) => p.status === "failed").length, 4);
  const expected = [
    26531840, 293309056, 1093640704, -241903616, 41650816, 892314112, -241903616, 41650816,
    892314112, -778774528, -461665664, 489660928,
  ];
  for (const [i, row] of result.points.entries()) {
    assert(row.status === "ready" || row.status === "failed");
    const card = row.cards[1];
    assert.equal(card.marginBytes, expected[i]);
    const perLayer = 250000000 + 4096 * row.coordinate.context * row.coordinate.parallel;
    assert.equal(card.requiredBytes, perLayer * row.coordinate.layers[1]);
    assert.equal(card.committed.total, row.status === "ready" ? card.requiredBytes : 0);
    assert.equal(
      row.cards[0].committed.total,
      row.status === "ready" ? row.cards[0].requiredBytes : 0,
    );
  }
  assert.deepEqual(workspace.snapshot, before);
  const persisted = decodeExperiment(encodeExperiment(project, false));
  assert.equal(persisted.fileSchema, 8);
  assert.equal(
    (await bindMultiGpuSweep(persisted, text(plan), 2).run({ yieldPoint: noYield })).status,
    "complete",
  );
  const selected = { context: 8192, parallel: 2, layers: [20, 12] };
  bound.preview(project, 1, selected);
  bound.discardPreview();
  assert.throws(() => bound.apply(project, 1), /预览/);
  bound.preview(project, 1, selected);
  bound.apply(project, 1);
  assert.equal(workspace.snapshot.deployment?.status, "idle");
  assert.equal(workspace.snapshot.deployment?.parallel, 2);
  assert.deepEqual(
    workspace.snapshot.deployment?.gpuPlacement?.shards.map((r) => r.layers),
    [20, 12],
  );
  assert.throws(() => bound.apply(project, 1), /失效|预览/);
});

test("P29 B02 exact ratio ranking and B07 cancel keeps all coordinates", async () => {
  const { project, plan } = fixture();
  const ranked = await bindMultiGpuSweep(
    project,
    text({
      ...plan,
      grid: {
        contexts: [8192],
        parallels: [1],
        layerSplits: [
          [20, 12],
          [21, 11],
          [22, 10],
          [23, 9],
        ],
      },
    }),
    1,
  ).run({ yieldPoint: noYield });
  assert.equal(ranked.status, "complete");
  assert.equal(ranked.extraBaseline, true);
  assert(ranked.baseline);
  const points = ranked.points.filter((p) => p.status !== "not-run");
  assert.deepEqual(
    rankMultiGpuGroup(points).map((r) => r.coordinate.layers),
    [
      [22, 10],
      [21, 11],
      [23, 9],
      [20, 12],
    ],
  );
  const controller = new AbortController();
  const cancelled = await bindMultiGpuSweep(project, text(plan), 1).run({
    yieldPoint: noYield,
    signal: controller.signal,
    progress: (p) => {
      if (p.completed === 5) controller.abort();
    },
  });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.points.filter((p) => p.status === "not-run").length, 7);
});

test("P29 B03 exact capacity boundary and B05 separate workload", async () => {
  const { project, plan } = fixture(4294967296, 4294967296);
  const result = await bindMultiGpuSweep(
    project,
    text({ ...plan, grid: { contexts: [4500, 4501], parallels: [1], layerSplits: [[16, 16]] } }),
    1,
  ).run({ yieldPoint: noYield });
  assert.equal(result.status, "complete");
  const [pass, fail] = result.points;
  assert(pass.status === "ready" && fail.status === "failed");
  assert.deepEqual(
    pass.cards.map((c) => c.marginBytes),
    [55296, 55296],
  );
  assert.deepEqual(
    fail.cards.map((c) => c.marginBytes),
    [-10240, -10240],
  );
  const sched = fixture(8589934592, 4294967296, 294746113, true);
  const workload = {
    view: "reuse",
    rows: [
      { id: "A", arrivalStep: 0, inputTokens: 6, outputTokens: 2 },
      { id: "B", arrivalStep: 5, inputTokens: 6, outputTokens: 2 },
      { id: "C", arrivalStep: 5, inputTokens: 6, outputTokens: 2 },
    ],
    prefix: 4,
    budget: 4,
  };
  const compared = await bindMultiGpuSweep(
    sched.project,
    text({
      ...sched.plan,
      grid: {
        contexts: [4096],
        parallels: [2],
        layerSplits: [
          [16, 16],
          [17, 15],
        ],
      },
      workload,
      workloadRules: multiGpuWorkloadRules("reuse", sched.plan.resourceRule),
    }),
    1,
  ).run({ yieldPoint: noYield });
  assert.equal(compared.status, "complete");
  const [a, b] = compared.points;
  assert(a.status === "failed" && b.status === "ready");
  assert.equal(a.cards[1].marginBytes, -150773761);
  assert(a.workload.status === "evaluated" && b.workload.status === "evaluated");
  assert.equal(a.workload.right.last, 9);
  assert.equal(b.workload.right.last, 7);
});

test("P29 v5 report independently reconstructs grid, hides IDs and rejects per-card tampering", async () => {
  const { project, plan } = fixture();
  const bound = bindMultiGpuSweep(project, text(plan), 1);
  const result = await bound.run({ yieldPoint: noYield });
  const json = multiGpuReportJson(result, bound.fixed);
  assert.equal(json, multiGpuReportJson(result, bound.fixed));
  assert(!json.includes("second-gpu"));
  assert(!json.includes("same synthetic name"));
  const report = readMultiGpuReport(json);
  assert.equal(report.stats.ready, 8);
  assert.equal(report.stats.failed, 4);
  const first = report.points[0];
  assert(first.status === "ready");
  first.cards[0].requiredBytes++;
  first.cards[1].requiredBytes--;
  assert.throws(() => readMultiGpuReport(text(report)), /requiredBytes/);
  const broken = JSON.parse(json);
  broken.stats.ready++;
  assert.throws(() => readMultiGpuReport(text(broken)), /stats.ready/);
  const controller = new AbortController();
  const partial = await bound.run({
    yieldPoint: noYield,
    signal: controller.signal,
    progress: (p) => {
      if (p.completed === 5) controller.abort();
    },
  });
  const reread = readMultiGpuReport(multiGpuReportJson(partial, bound.fixed));
  assert.equal(reread.stats.completed, 5);
  assert.equal(reread.stats.notRun, 7);
  assert.equal(reread.incomplete, true);
});
test("P29 v5 report recalculates short workload and boundary", async () => {
  const f = fixture(8589934592, 4294967296, 294746113, true);
  const workload = {
    view: "reuse",
    rows: [
      { id: "PRIVATEA", arrivalStep: 0, inputTokens: 6, outputTokens: 2 },
      { id: "PRIVATEB", arrivalStep: 5, inputTokens: 6, outputTokens: 2 },
      { id: "PRIVATEC", arrivalStep: 5, inputTokens: 6, outputTokens: 2 },
    ],
    prefix: 4,
    budget: 4,
  };
  const plan = {
    ...f.plan,
    grid: {
      contexts: [4096],
      parallels: [2],
      layerSplits: [
        [16, 16],
        [17, 15],
      ],
    },
    workload,
    workloadRules: multiGpuWorkloadRules("reuse", f.plan.resourceRule),
  };
  const b = bindMultiGpuSweep(f.project, text(plan), 1);
  const result = await b.run({ yieldPoint: noYield });
  const json = multiGpuReportJson(result, b.fixed);
  assert(!json.includes("PRIVATE"));
  assert(!json.includes("p29-pressure"));
  const report = readMultiGpuReport(json);
  const [left, right] = report.points;
  assert(left.status === "failed" && right.status === "ready");
  assert(left.workload.status === "evaluated" && right.workload.status === "evaluated");
  assert.equal(left.workload.right.last, 9);
  assert.equal(right.workload.right.last, 7);
  const g = fixture(4294967296, 4294967296);
  const threshold = bindMultiGpuSweep(
    g.project,
    text({ ...g.plan, grid: { contexts: [4500, 4501], parallels: [1], layerSplits: [[16, 16]] } }),
    1,
  );
  const out = readMultiGpuReport(
    multiGpuReportJson(await threshold.run({ yieldPoint: noYield }), threshold.fixed),
  );
  assert.deepEqual(out.contextBounds, [
    { parallel: 1, layers: [16, 16], sampled: 4500, verified: 4500 },
  ]);
});
