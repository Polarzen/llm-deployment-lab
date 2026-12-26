import assert from "node:assert/strict";
import { test } from "node:test";
import { schedulingReference } from "../examples/phase19.ts";
import { architectureRules } from "../src/architecture-evidence.ts";
import type { Experiment } from "../src/experiment.ts";
import { copyBaseline, decodeExperiment, encodeExperiment } from "../src/experiment.ts";
import { expertExample } from "../src/expert-examples.ts";
import { captureExpertSetup } from "../src/expert-record.ts";
import { gpuPlacementRule } from "../src/gpu-sharding.ts";
import { hybridExample } from "../src/hybrid-examples.ts";
import { captureHybridSetup } from "../src/hybrid-record.ts";
import { compareMultiGpuReports } from "../src/multi-gpu-report-comparison.ts";
import {
  expandMultiGpuGrid,
  multiGpuWorkloadRules,
  proportionalLayers,
  readMultiGpuSweepPlan,
} from "../src/multi-gpu-sweep-plan.ts";
import { multiGpuReportJson, readMultiGpuReport } from "../src/multi-gpu-sweep-report.ts";
import { bindMultiGpuSweep, rankMultiGpuGroup } from "../src/multi-gpu-sweep-run.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { virtualStorageEvidence } from "../src/resource-evidence.ts";
import { createSchedulingRecord } from "../src/scheduling-record.ts";
import { captureSchedulingFacts } from "../src/scheduling-source.ts";
import { sharedPrefixRule } from "../src/shared-prefix.ts";
import { planRules, readSweepPlan } from "../src/sweep-plan.ts";
import { bindSweep } from "../src/sweep-run.ts";
import { tensorExample } from "../src/tensor-examples.ts";
import { captureTensorSetup } from "../src/tensor-record.ts";
import type { Action } from "../src/workspace.ts";

type Input<T = Action> = T extends Action ? Omit<T, "id" | "source"> : never;
function fixture(
  g0 = 8589934592,
  g1 = 4294967296,
  pressure = 0,
  useScheduling = false,
  engine: "sglang" | "vllm" = "sglang",
) {
  const workspace = useScheduling
    ? schedulingReference(engine, 4096, 2, "lab:moe-mla-4b", 0)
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
  const previousHistory = structuredClone(workspace.diagnoses);
  const previousRun = structuredClone(workspace.lastRun);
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
  assert.deepEqual(workspace.diagnoses, previousHistory);
  assert.deepEqual(workspace.lastRun, previousRun);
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
  const typeMismatch = JSON.parse(json);
  typeMismatch.status = ["complete"];
  assert.throws(() => readMultiGpuReport(text(typeMismatch)), /contract/);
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

test("P29 targeted pressure, reserve and external allocation are counted exactly once", async () => {
  const reports = [];
  for (const pressure of [55173, 55174]) {
    const f = fixture(4294967296, 4294967296, pressure);
    f.dispatch({
      type: "CREATE_DEVICE",
      device: { id: "foreign", kind: "engine", name: "private foreign", enabled: true },
    });
    f.dispatch({ type: "UPDATE_DEVICE", target: "second-gpu", patch: { reservedBytes: 100 } });
    f.dispatch({
      type: "ALLOCATE",
      allocations: [
        {
          id: "private-allocation",
          deviceId: "second-gpu",
          ownerId: "foreign",
          kind: "KV_CACHE",
          requestedBytes: 23,
          method: "analytical",
        },
      ],
    });
    const before = structuredClone(f.workspace.snapshot);
    const plan = { ...f.plan, grid: { contexts: [4500], parallels: [1], layerSplits: [[16, 16]] } };
    const bound = bindMultiGpuSweep(f.project, text(plan), 1);
    const result = await bound.run({ yieldPoint: noYield });
    const point = result.points[0];
    assert(point.status === "ready" || point.status === "failed");
    assert.equal(point.cards[0].marginBytes, 55296);
    assert.equal(point.cards[1].marginBytes, 55173 - pressure);
    assert.deepEqual(f.workspace.snapshot, before);
    reports.push(readMultiGpuReport(multiGpuReportJson(result, bound.fixed)));
  }
  const tamperedRole = JSON.parse(text(reports[0]));
  tamperedRole.source.externalReservations[0].kind = ["KV_CACHE"];
  assert.throws(() => readMultiGpuReport(text(tamperedRole)), /kind/);
  const forward = compareMultiGpuReports(reports[0], reports[1]),
    reverse = compareMultiGpuReports(reports[1], reports[0]);
  assert.deepEqual(
    [
      forward.rows[0].difference?.cards[1].budget,
      forward.rows[0].difference?.cards[1].margin,
      forward.rows[0].difference?.cards[1].demand,
    ],
    [-1, -1, 0],
  );
  assert.equal(reverse.rows[0].difference?.cards[1].budget, 1);
  assert.equal(forward.rows[0].difference?.cards[0].budget, 0);
});
test("P29 exact ties and one-byte ranking, 64 grid and byte-limit plan", async () => {
  for (const pressure of [0, 1]) {
    const f = fixture(8589934592, 8589934592, pressure);
    const plan = {
      ...f.plan,
      grid: {
        contexts: [8192],
        parallels: [1],
        layerSplits: [
          [15, 17],
          [17, 15],
        ],
      },
    };
    const result = await bindMultiGpuSweep(f.project, text(plan), 1).run({ yieldPoint: noYield });
    const ranked = rankMultiGpuGroup(result.points.filter((p) => p.status !== "not-run"));
    if (pressure === 0)
      assert.deepEqual(
        ranked.map((r) => r.rank),
        [1, 1],
      );
    else
      assert.deepEqual(
        ranked.map((r) => r.coordinate.layers),
        [
          [17, 15],
          [15, 17],
        ],
      );
  }
  const { plan } = fixture();
  const json = text({
    ...plan,
    budget: { maxPoints: 64 },
    grid: {
      contexts: [4096, 8192, 12288, 16384],
      parallels: [1, 2, 3, 4],
      layerSplits: [
        [16, 16],
        [17, 15],
        [18, 14],
        [20, 12],
      ],
    },
  });
  assert.equal(expandMultiGpuGrid(readMultiGpuSweepPlan(json)).length, 64);
  assert.throws(
    () =>
      readMultiGpuSweepPlan(
        text({
          ...plan,
          budget: { maxPoints: 64 },
          grid: {
            contexts: Array.from({ length: 65 }, (_, i) => i + 1),
            parallels: [1],
            layerSplits: [[16, 16]],
          },
        }),
      ),
    /64/,
  );
  const padded = json + " ".repeat(16384 - new TextEncoder().encode(json).length);
  assert.equal(readMultiGpuSweepPlan(padded).version, 5);
  assert.throws(() => readMultiGpuSweepPlan(padded + " "));
});
test("P29 B08 frozen A, B-only application, stale ticket", async () => {
  const f = fixture();
  const project = copyBaseline(f.project);
  const original = structuredClone(project.a.workspace.snapshot);
  const a = bindMultiGpuSweep(project, text(f.plan), 1);
  await a.run({ yieldPoint: noYield });
  const selected = { context: 8192, parallel: 2, layers: [20, 12] };
  assert.throws(() => a.preview(project, 1, selected));
  const b = bindMultiGpuSweep(project, text({ ...f.plan, scene: "B" }), 1);
  await b.run({ yieldPoint: noYield });
  b.preview(project, 1, selected);
  const bWorkspace = project.b?.workspace;
  assert(bWorkspace);
  const changed = bWorkspace.dispatch({
    type: "UPDATE_DEVICE",
    source: "GUI",
    id: "stale-p29",
    target: "second-gpu",
    patch: { reservedBytes: 1 },
  });
  assert(changed.ok);
  assert.throws(() => b.apply(project, 1));
  const next = bindMultiGpuSweep(project, text({ ...f.plan, scene: "B" }), 1);
  await next.run({ yieldPoint: noYield });
  next.preview(project, 1, selected);
  next.apply(project, 1);
  assert.equal(bWorkspace.snapshot.deployment?.status, "idle");
  assert.equal(bWorkspace.snapshot.deployment?.parallel, 2);
  assert.deepEqual(project.a.workspace.snapshot, original);
});
test("P29 v9 ordinary history does not authorize a new unsaved sharded base", async () => {
  const f = fixture(8589934592, 4294967296, 0, true);
  const input = {
    view: "batch" as const,
    rows: [{ id: "A", arrivalStep: 0, inputTokens: 8, outputTokens: 1 }],
    prefix: 0,
  };
  const record = createSchedulingRecord(
    { id: "history", name: "multi", scene: "A", createdAt: "2026-12-22T00:00:00.000Z" },
    captureSchedulingFacts(f.workspace.snapshot),
    input,
    null,
  );
  const multi = decodeExperiment(
    encodeExperiment({ ...f.project, schedulingRecords: [record] }, false),
  );
  assert.equal(multi.fileSchema, 9);
  assert.equal(multi.fileBaseSchema, 8);
  assert.equal(
    (await bindMultiGpuSweep(multi, text(f.plan), 1).run({ yieldPoint: noYield })).status,
    "complete",
  );
  const single = schedulingReference("sglang", 4096, 2, "lab:moe-mla-4b", 0);
  const old = decodeExperiment(
    encodeExperiment(
      { ...f.project, a: { workspace: single, positions: new Map() }, schedulingRecords: [record] },
      false,
    ),
  );
  assert.equal(old.fileSchema, 9);
  assert.notEqual(old.fileBaseSchema, 8);
  assert.throws(() => bindMultiGpuSweep(old, text(f.plan), 1));
  const w = old.a.workspace;
  assert(
    w.dispatch({
      type: "CREATE_DEVICE",
      id: "p29-v9",
      source: "GUI",
      device: {
        id: "second-gpu",
        kind: "gpu",
        name: "second",
        enabled: true,
        capacityBytes: 4294967296,
      },
    }).ok,
  );
  assert(
    w.dispatch({
      type: "CONNECT_DEVICES",
      id: "p29-v9",
      source: "GUI",
      connection: { id: "host-second", from: "host", to: "second-gpu", kind: "CONTAINS" },
    }).ok,
  );
  const deployed = w.snapshot.deployment;
  assert(deployed);
  const { status: _, events: __, ...settings } = deployed;
  assert(
    w.dispatch({
      type: "CONFIGURE_DEPLOYMENT",
      source: "GUI",
      id: "p29-v9",
      settings: {
        ...settings,
        gpuPlacement: {
          rule: gpuPlacementRule,
          shards: [
            { deviceId: "gpu", layers: 16 },
            { deviceId: "second-gpu", layers: 16 },
          ],
        },
      },
    }).ok,
  );
  assert.throws(() => bindMultiGpuSweep(old, text(f.plan), 1), /Save As/);
  const updated = decodeExperiment(encodeExperiment(old, false));
  assert.equal(updated.fileBaseSchema, 8);
  assert.equal(
    (await bindMultiGpuSweep(updated, text(f.plan), 1).run({ yieldPoint: noYield })).status,
    "complete",
  );
});

test("P29 B04 RAM suffix and one-byte storage deficits are atomic", async () => {
  const f = fixture();
  const deployed = f.workspace.snapshot.deployment;
  assert(deployed);
  const { status: _, events: __, ...settings } = deployed;
  f.dispatch({
    type: "CONFIGURE_DEPLOYMENT",
    settings: {
      ...settings,
      gpuLayers: 24,
      gpuPlacement: {
        rule: gpuPlacementRule,
        shards: [
          { deviceId: "gpu", layers: 12 },
          { deviceId: "second-gpu", layers: 12 },
        ],
      },
    },
  });
  const plan = {
    ...f.plan,
    gpuLayers: 24,
    grid: {
      contexts: [8192],
      parallels: [1],
      layerSplits: [
        [12, 12],
        [14, 10],
      ],
    },
  };
  let b = bindMultiGpuSweep(f.project, text(plan), 1),
    result = await b.run({ yieldPoint: noYield });
  assert.equal(result.status, "complete");
  for (const p of result.points) {
    assert(p.status === "ready");
    assert.equal(p.ram?.required, 2268435456);
  }
  f.dispatch({ type: "UPDATE_DEVICE", target: "ram", patch: { capacityBytes: 2268435455 } });
  b = bindMultiGpuSweep(f.project, text(plan), 1);
  result = await b.run({ yieldPoint: noYield });
  for (const p of result.points) {
    assert(p.status === "failed");
    assert.equal(p.ram?.margin, -1);
    assert(p.cards.every((c) => c.committed.total === 0));
  }
  f.dispatch({ type: "UPDATE_DEVICE", target: "ram", patch: { capacityBytes: 17179869184 } });
  const file = virtualStorageEvidence(settings.model, 4000000000, settings.precision).bytes;
  assert(file !== null);
  f.dispatch({
    type: "CREATE_DEVICE",
    device: {
      id: "disk",
      kind: "storage",
      name: "Synthetic disk",
      enabled: true,
      capacityBytes: file - 1,
    },
  });
  f.dispatch({
    type: "CONNECT_DEVICES",
    connection: { id: "host-disk", from: "host", to: "disk", kind: "CONTAINS" },
  });
  b = bindMultiGpuSweep(f.project, text(plan), 1);
  result = await b.run({ yieldPoint: noYield });
  for (const p of result.points) {
    assert(p.status === "failed");
    assert.equal(p.storage?.margin, -1);
    assert.equal(p.storage?.file.committed, 0);
    assert(p.cards.every((c) => c.committed.total === 0));
  }
  f.dispatch({ type: "UPDATE_DEVICE", target: "disk", patch: { capacityBytes: file } });
  b = bindMultiGpuSweep(f.project, text(plan), 1);
  result = await b.run({ yieldPoint: noYield });
  for (const p of result.points) {
    assert(p.status === "ready");
    assert.equal(p.storage?.file.committed, file);
    assert.equal(p.scope, "modeled-pools");
  }
  assert.equal(readMultiGpuReport(multiGpuReportJson(result, b.fixed)).stats.ready, 2);
});
test("P29 B06 framework-specific queue outcomes and B07 point rejection", async () => {
  for (const engine of ["sglang", "vllm"] as const) {
    const f = fixture(8589934592, 4294967296, 0, true, engine);
    const deployed = f.workspace.snapshot.deployment;
    assert(deployed);
    const { status: _, events: __, ...settings } = deployed;
    f.dispatch({
      type: "CONFIGURE_DEPLOYMENT",
      settings: { ...settings, context: 8192, parallel: 2, sharedPrefixTokens: 381 },
    });
    const workload = {
      view: "batch",
      rows: [
        { id: "A", arrivalStep: 0, inputTokens: 8188, outputTokens: 4 },
        { id: "B", arrivalStep: 0, inputTokens: 8191, outputTokens: 1 },
        { id: "C", arrivalStep: 1, inputTokens: 8191, outputTokens: 1 },
        { id: "D", arrivalStep: 2, inputTokens: 8190, outputTokens: 2 },
      ],
      prefix: 381,
    };
    const plan = {
      ...f.plan,
      sharedPrefixTokens: 381,
      grid: {
        contexts: [8192],
        parallels: [2],
        layerSplits: [
          [16, 16],
          [17, 15],
        ],
      },
      workload,
      workloadRules: multiGpuWorkloadRules("batch", f.plan.resourceRule),
    };
    const b = bindMultiGpuSweep(f.project, text(plan), 1),
      r = await b.run({ yieldPoint: noYield });
    const [first, second] = r.points;
    assert(first.status !== "not-run" && second.status !== "not-run");
    assert(first.workload.status === "evaluated" && second.workload.status === "evaluated");
    assert.deepEqual(
      [first.workload.left?.last, first.workload.right.last],
      engine === "sglang" ? [6, 4] : [8, 8],
    );
    assert.equal(second.workload.right.last, 4);
    assert.equal(readMultiGpuReport(multiGpuReportJson(r, b.fixed)).stats.total, 2);
  }
  const f = fixture(8589934592, 4294967296, 0, true);
  const d = f.workspace.snapshot.deployment;
  assert(d);
  const { status: _, events: __, ...settings } = d;
  f.dispatch({ type: "CONFIGURE_DEPLOYMENT", settings: { ...settings, sharedPrefixTokens: 384 } });
  const plan = {
    ...f.plan,
    sharedPrefixTokens: 384,
    grid: { contexts: [383, 384, 8192], parallels: [2], layerSplits: [[16, 16]] },
  };
  const b = bindMultiGpuSweep(f.project, text(plan), 1);
  assert(b.ordered[0].rejection);
  const result = await b.run({ yieldPoint: noYield });
  assert.equal(result.status, "complete");
  assert.equal(result.points[0].status, "rejected");
  assert.equal(result.points.filter((p) => p.status === "not-run").length, 0);
  let yields = 0;
  const interrupted = await b.run({
    yieldPoint: async () => {
      if (++yields === 2) throw Error("test internal exception");
    },
  });
  assert.equal(interrupted.status, "interrupted");
  assert.equal(interrupted.points.filter((p) => p.status === "not-run").length, 2);
});

test("P29 whole versus chunked non-applicability, all-rejected queue, overlong input and extra baseline cancel", async () => {
  const f = fixture(8589934592, 4294967296, 0, true);
  const deployment = f.workspace.snapshot.deployment;
  assert(deployment);
  const { status: _, events: __, ...settings } = deployment;
  f.dispatch({
    type: "CONFIGURE_DEPLOYMENT",
    settings: { ...settings, context: 8192, parallel: 3 },
  });
  const rows = [
    { id: "A", arrivalStep: 0, inputTokens: 4, outputTokens: 5 },
    { id: "B", arrivalStep: 1, inputTokens: 4, outputTokens: 2 },
    { id: "C", arrivalStep: 1, inputTokens: 1, outputTokens: 1 },
  ];
  for (const budget of [4, 3]) {
    const workload = { view: "prefill", rows, prefix: 0, budget };
    const plan = {
      ...f.plan,
      grid: { contexts: [8192], parallels: [3], layerSplits: [[16, 16]] },
      workload,
      workloadRules: multiGpuWorkloadRules("prefill", f.plan.resourceRule),
    };
    const b = bindMultiGpuSweep(f.project, text(plan), 1),
      out = await b.run({ yieldPoint: noYield });
    const p = out.points[0];
    assert(p.status !== "not-run" && p.workload.status === "evaluated");
    assert.equal(p.workload.right.last, budget === 4 ? 5 : 6);
    if (budget === 3) assert.equal(p.workload.left, null);
    else assert.equal(p.workload.left?.last, 7);
    assert.equal(readMultiGpuReport(multiGpuReportJson(out, b.fixed)).stats.total, 1);
  }
  const workload = {
    view: "batch",
    rows: [{ id: "A", arrivalStep: 0, inputTokens: 8191, outputTokens: 1 }],
    prefix: 0,
  };
  const b = bindMultiGpuSweep(
    f.project,
    text({
      ...f.plan,
      grid: { contexts: [8192], parallels: [2], layerSplits: [[15, 17]] },
      workload,
      workloadRules: multiGpuWorkloadRules("batch", f.plan.resourceRule),
    }),
    1,
  );
  const out = await b.run({ yieldPoint: noYield });
  const r = out.points[0];
  assert(r.status !== "not-run" && r.workload.status === "evaluated");
  assert.equal(r.workload.right.completed, 0);
  assert.equal(r.workload.right.rejected, 1);
  assert.equal(r.workload.right.last, null);
  const over = {
    view: "batch",
    rows: [{ id: "A", arrivalStep: 0, inputTokens: 4095, outputTokens: 2 }],
    prefix: 0,
  };
  const d = bindMultiGpuSweep(
    f.project,
    text({
      ...f.plan,
      grid: { contexts: [4096, 8192], parallels: [2], layerSplits: [[16, 16]] },
      workload: over,
      workloadRules: multiGpuWorkloadRules("batch", f.plan.resourceRule),
    }),
    1,
  );
  const evaluated = await d.run({ yieldPoint: noYield });
  const [short, long] = evaluated.points;
  assert(short.status !== "not-run" && long.status !== "not-run");
  assert.equal(short.workload.status, "input-incompatible");
  assert(short.workload.status === "input-incompatible");
  assert.deepEqual(short.workload.inputIssue, { row: 1, totalTokens: "4097", limit: 4096 });
  assert.equal(long.workload.status, "evaluated");
  const abort = new AbortController();
  const cancelled = await d.run({
    yieldPoint: noYield,
    signal: abort.signal,
    progress: (p) => {
      if (p.extra) abort.abort();
    },
  });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.baseline, null);
  assert.equal(cancelled.points.filter((p) => p.status === "not-run").length, 0);
  assert.throws(() => d.preview(f.project, 1, { context: 8192, parallel: 2, layers: [16, 16] }));
});
test("P29 report bound 1 MiB, cross-rule mismatch, malformed coordinates and state", async () => {
  const f = fixture();
  const b = bindMultiGpuSweep(f.project, text(f.plan), 1),
    result = await b.run({ yieldPoint: noYield });
  const json = multiGpuReportJson(result, b.fixed);
  const padded = json + " ".repeat(1024 * 1024 - new TextEncoder().encode(json).length);
  assert.equal(readMultiGpuReport(padded).version, 5);
  assert.throws(() => readMultiGpuReport(padded + " "));
  const broken = JSON.parse(json);
  broken.points[0].inputIndices = [0, 1, 0];
  assert.throws(() => readMultiGpuReport(text(broken)), /inputIndices/);
  const ghost = JSON.parse(json);
  ghost.points[0] = {
    coordinate: ghost.points[0].coordinate,
    inputIndices: ghost.points[0].inputIndices,
    status: "not-run",
  };
  assert.throws(() => readMultiGpuReport(text(ghost)), /not-run/);
  const modern = fixture(8589934592, 4294967296, 0, true);
  const mb = bindMultiGpuSweep(modern.project, text(modern.plan), 1);
  const report = readMultiGpuReport(
    multiGpuReportJson(await mb.run({ yieldPoint: noYield }), mb.fixed),
  );
  const compared = compareMultiGpuReports(readMultiGpuReport(json), report);
  assert(compared.incompatible.length > 0);
  assert(compared.rows.every((row) => row.difference === null));
});

test("P29 three-card roles, order-dependent binding and invalidation while running", async () => {
  const f = fixture(4294967296, 4294967296);
  const before = f.workspace.snapshot.deployment;
  assert(before);
  const { status: _, events: __, ...settings } = before;
  f.dispatch({
    type: "CREATE_DEVICE",
    device: {
      id: "third-gpu",
      kind: "gpu",
      name: "same synthetic name",
      enabled: true,
      capacityBytes: 4294967296,
    },
  });
  f.dispatch({
    type: "CONNECT_DEVICES",
    connection: { id: "host-third", from: "host", to: "third-gpu", kind: "CONTAINS" },
  });
  const ids = ["gpu", "second-gpu", "third-gpu"],
    layers = proportionalLayers(32, [1, 1, 1]);
  f.dispatch({
    type: "CONFIGURE_DEPLOYMENT",
    settings: {
      ...settings,
      gpuPlacement: {
        rule: gpuPlacementRule,
        shards: ids.map((deviceId, i) => ({ deviceId, layers: layers[i] })),
      },
    },
  });
  const plan = {
    ...f.plan,
    deviceIds: ids,
    grid: {
      contexts: [8192],
      parallels: [1],
      layerSplits: [
        [11, 11, 10],
        [10, 11, 11],
      ],
    },
  };
  const b = bindMultiGpuSweep(f.project, text(plan), 1),
    result = await b.run({ yieldPoint: noYield });
  assert.equal(result.status, "complete");
  const row = result.points.find((p) => p.coordinate.layers[0] === 11);
  assert(row && row.status === "ready");
  assert.deepEqual(
    row.cards.map((c) => c.requiredBytes),
    [3119098752, 3119098752, 2835544320],
  );
  const invalid = await b.run({ yieldPoint: noYield, current: () => false });
  assert.equal(invalid.status, "invalidated");
  assert.equal(invalid.points.filter((p) => p.status === "not-run").length, 2);
  assert.throws(
    () => bindMultiGpuSweep(f.project, text({ ...plan, deviceIds: [ids[1], ids[0], ids[2]] }), 1),
    /deviceIds/,
  );
  f.dispatch({
    type: "CONFIGURE_DEPLOYMENT",
    settings: {
      ...settings,
      gpuPlacement: {
        rule: gpuPlacementRule,
        shards: [
          { deviceId: ids[1], layers: 11 },
          { deviceId: ids[0], layers: 11 },
          { deviceId: ids[2], layers: 10 },
        ],
      },
    },
  });
  assert.throws(() => bindMultiGpuSweep(f.project, text(plan), 1), /deviceIds/);
});
test("P29 unavailable card is distinct from known zero budget", async () => {
  const f = fixture();
  f.dispatch({
    type: "PUT_FAULT",
    fault: {
      id: "unavailable",
      kind: "gpu-unavailable",
      enabled: true,
      target: "second-gpu",
      duration: "run",
    },
  });
  const b = bindMultiGpuSweep(f.project, text(f.plan), 1),
    result = await b.run({ yieldPoint: noYield });
  assert.equal(result.status, "complete");
  for (const p of result.points) {
    assert(p.status === "failed");
    assert.equal(p.conclusion, "device-unavailable");
    assert.equal(p.cards[1].availableBytes, null);
    assert.equal(p.cards[1].marginBytes, null);
    assert(p.cards.every((c) => c.committed.total === 0));
  }
  assert.equal(readMultiGpuReport(multiGpuReportJson(result, b.fixed)).stats.failed, 12);
  const zero = fixture(8589934592, 4294967296, 4294967297);
  const z = bindMultiGpuSweep(zero.project, text(zero.plan), 1),
    r = await z.run({ yieldPoint: noYield });
  const p = r.points[0];
  assert(p.status === "failed");
  assert.equal(p.cards[1].availableBytes, 0);
  assert.equal(p.cards[1].marginBytes, -p.cards[1].requiredBytes);
});

test("P29 custom model and device labels never enter shareable report", async () => {
  const f = fixture();
  f.dispatch({
    type: "REGISTER_MODEL",
    metadata: {
      id: "private-marker-model",
      architecture: "gqa",
      parameters: 4000000000,
      layers: 32,
      hidden: 4096,
      heads: 32,
      kvHeads: 8,
      headDim: 128,
      maxContext: 32768,
    },
  });
  const d = f.workspace.snapshot.deployment;
  assert(d);
  const { status: _, events: __, ...settings } = d;
  f.dispatch({
    type: "CONFIGURE_DEPLOYMENT",
    settings: { ...settings, model: "private-marker-model" },
  });
  const b = bindMultiGpuSweep(f.project, text(f.plan), 1);
  const json = multiGpuReportJson(await b.run({ yieldPoint: noYield }), b.fixed);
  assert(!json.includes("private-marker-model"));
  assert(!json.includes("same synthetic name"));
  const report = readMultiGpuReport(json);
  assert.equal(report.source.model.id, "custom-model");
  assert.equal(report.source.fileProof.bytes, null);
});

test("P29 copied workload is independent of history, cancellation and stale source retain completed prefix", async () => {
  const f = fixture(8589934592, 4294967296, 0, true);
  const workload = {
    view: "batch" as const,
    rows: [{ id: "A", arrivalStep: 0, inputTokens: 8, outputTokens: 2 }],
    prefix: 0,
  };
  const original = createSchedulingRecord(
    { id: "copy-source", name: "copy", createdAt: "2026-12-22T00:00:00.000Z", scene: "A" },
    captureSchedulingFacts(f.workspace.snapshot),
    workload,
    null,
  );
  const plan = {
    ...f.plan,
    workload: structuredClone(original.input),
    workloadRules: multiGpuWorkloadRules("batch", f.plan.resourceRule),
  };
  const withHistory = { ...f.project, schedulingRecords: [original] };
  const live = bindMultiGpuSweep(withHistory, text(plan), 1);
  const before = structuredClone(withHistory.schedulingRecords);
  const first = await live.run({ yieldPoint: noYield });
  assert.deepEqual(withHistory.schedulingRecords, before);
  const withoutHistory = { ...f.project, schedulingRecords: [] };
  const second = await bindMultiGpuSweep(withoutHistory, text(plan), 1).run({
    yieldPoint: noYield,
  });
  assert.deepEqual(second.points, first.points);
  let current = true;
  const invalidated = await live.run({
    yieldPoint: noYield,
    current: () => current,
    progress: (p) => {
      if (p.completed === 3) current = false;
    },
  });
  assert.equal(invalidated.status, "invalidated");
  assert.equal(invalidated.points.filter((p) => p.status !== "not-run").length, 3);
  assert.throws(() => live.preview(withHistory, 1, first.points[0].coordinate));
});

test("v13 through v15 preserve the v8 sweep binding and its exact v5 report", async () => {
  const { project, plan } = fixture();
  const base = decodeExperiment(encodeExperiment(project, false));
  const { nodes, source } = tensorExample("TP05");
  const setup = captureTensorSetup("A", nodes, source);
  const withTensor = decodeExperiment(
    encodeExperiment(
      {
        ...base,
        tensor: { version: 1, setups: [setup], records: [] },
      },
      false,
    ),
  );
  assert.equal(withTensor.fileSchema, 13);
  assert.equal(withTensor.preTensorSchemaVersion, 8);
  assert.equal(withTensor.fileBaseSchema, 8);
  assert.throws(() => bindSweep(withTensor, text(plan), 1), /单卡工程/);
  const report = async (input: Experiment) => {
    const bound = bindMultiGpuSweep(input, text(plan), 1);
    const output = await bound.run({ yieldPoint: noYield });
    assert.equal(output.status, "complete");
    return multiGpuReportJson(output, bound.fixed);
  };
  const expected = await report(base);
  assert.equal(await report(withTensor), expected);
  const sample = hybridExample("HP03");
  const withHybrid = decodeExperiment(
    encodeExperiment(
      {
        ...withTensor,
        hybrid: {
          version: 1,
          setups: [captureHybridSetup("A", sample.nodes, sample.source)],
          records: [],
        },
      },
      false,
    ),
  );
  assert.equal(withHybrid.fileSchema, 14);
  assert.equal(withHybrid.preHybridSchemaVersion, 13);
  assert.equal(withHybrid.preTensorSchemaVersion, 8);
  assert.equal(withHybrid.fileBaseSchema, 8);
  assert.throws(() => bindSweep(withHybrid, text(plan), 1), /单卡工程/);
  assert.equal(await report(withHybrid), expected);
  const ep = expertExample("EP03");
  const withExpert = decodeExperiment(
    encodeExperiment(
      {
        ...withHybrid,
        expert: { version: 1, setups: [captureExpertSetup("A", ep.nodes, ep.source)], records: [] },
      },
      false,
    ),
  );
  assert.equal(withExpert.fileSchema, 15);
  assert.equal(withExpert.preExpertSchemaVersion, 14);
  assert.throws(() => bindSweep(withExpert, text(plan), 1), /单卡工程/);
  assert.equal(await report(withExpert), expected);
});
