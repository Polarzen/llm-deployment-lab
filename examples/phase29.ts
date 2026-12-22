import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { architectureRules } from "../src/architecture-evidence.ts";
import { decodeExperiment, type Experiment, encodeExperiment } from "../src/experiment.ts";
import { gpuPlacementRule } from "../src/gpu-sharding.ts";
import {
  compareMultiGpuReports,
  multiGpuComparisonText,
} from "../src/multi-gpu-report-comparison.ts";
import {
  type MultiGpuSweepPlan,
  multiGpuWorkloadRules,
  proportionalLayers,
  readMultiGpuSweepPlan,
} from "../src/multi-gpu-sweep-plan.ts";
import {
  multiGpuReportJson,
  multiGpuReportMarkdown,
  readMultiGpuReport,
} from "../src/multi-gpu-sweep-report.ts";
import { bindMultiGpuSweep } from "../src/multi-gpu-sweep-run.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import type { SchedulingInput } from "../src/scheduling-evidence.ts";
import { createSchedulingRecord } from "../src/scheduling-record.ts";
import { captureSchedulingFacts } from "../src/scheduling-source.ts";
import { sharedPrefixRule } from "../src/shared-prefix.ts";
import { planRules } from "../src/sweep-plan.ts";
import type { Action } from "../src/workspace.ts";
import { schedulingReference } from "./phase19.ts";

type Input<T = Action> = T extends Action ? Omit<T, "id" | "source"> : never;
export function makePhase29Fixture(
  options: {
    capacities?: number[];
    layers?: number[];
    pressure?: number;
    modern?: boolean;
    context?: number;
    parallel?: number;
  } = {},
) {
  const capacities = options.capacities ?? [8589934592, 4294967296],
    layers = options.layers ?? [16, 16],
    context = options.context ?? 8192,
    parallel = options.parallel ?? 1;
  const workspace = options.modern
    ? schedulingReference("sglang", context, parallel, "lab:moe-mla-4b", 0)
    : createReferenceWorkspace();
  const send = (input: Input) => {
    const r = workspace.dispatch({ ...input, id: "phase29-example", source: "INTERNAL" });
    assert(r.ok, !r.ok ? r.message : undefined);
  };
  const ids = capacities.map((_, i) => (i === 0 ? "gpu" : "virtual-gpu-" + i));
  send({ type: "UPDATE_DEVICE", target: "gpu", patch: { capacityBytes: capacities[0] } });
  for (let i = 1; i < ids.length; i++) {
    send({
      type: "CREATE_DEVICE",
      device: {
        id: ids[i],
        kind: "gpu",
        name: "同名合成 GPU".repeat(6),
        enabled: true,
        capacityBytes: capacities[i],
      },
    });
    send({
      type: "CONNECT_DEVICES",
      connection: { id: "host-card-" + i, from: "host", to: ids[i], kind: "CONTAINS" },
    });
  }
  const deployment = workspace.snapshot.deployment;
  assert(deployment);
  const { status: _, events: __, ...settings } = deployment;
  send({
    type: "CONFIGURE_DEPLOYMENT",
    settings: {
      ...settings,
      context,
      parallel,
      gpuLayers: layers.reduce((a, b) => a + b, 0),
      gpuPlacement: {
        rule: gpuPlacementRule,
        shards: ids.map((deviceId, i) => ({ deviceId, layers: layers[i] })),
      },
    },
  });
  if (options.pressure)
    send({
      type: "PUT_FAULT",
      fault: {
        id: "private-fixture-pressure",
        target: ids[1],
        kind: "vram-pressure",
        enabled: true,
        duration: "run",
        bytes: options.pressure,
      },
    });
  const project: Experiment = {
    projectId: "phase29",
    name: "合成多卡实验",
    createdAt: "2026-12-22T00:00:00.000Z",
    active: "A",
    a: { workspace, positions: new Map() },
  };
  function plan(
    grid: MultiGpuSweepPlan["grid"],
    workload: SchedulingInput | null = null,
    maxPoints = 64,
  ): MultiGpuSweepPlan {
    const rules = planRules(workspace.snapshot);
    return readMultiGpuSweepPlan(
      JSON.stringify({
        kind: "llmlab-sweep",
        version: 5,
        projectSchema: 8,
        scene: "A",
        ...rules,
        architectureRules,
        sharedPrefixRule,
        sharedPrefixTokens: 0,
        placementRule: gpuPlacementRule,
        deviceIds: ids,
        gpuLayers: layers.reduce((a, b) => a + b, 0),
        grid,
        workload,
        ...(workload
          ? { workloadRules: multiGpuWorkloadRules(workload.view, rules.resourceRule) }
          : {}),
        budget: { maxPoints },
      }),
    );
  }
  return { project, plan, send };
}
async function example() {
  const out = "dist/phase29";
  mkdirSync(out, { recursive: true });
  const b01 = makePhase29Fixture();
  const plan = b01.plan(
    {
      contexts: [4096, 8192],
      parallels: [1, 2],
      layerSplits: [
        [16, 16],
        [17, 15],
        [20, 12],
      ],
    },
    null,
    12,
  );
  writeFileSync(out + "/b01.llmlab", encodeExperiment(b01.project, false));
  writeFileSync(out + "/b01.llmplan", JSON.stringify(plan, null, 2));
  writeFileSync(out + "/b01-b.llmplan", JSON.stringify({ ...plan, scene: "B" }, null, 2));
  const run = async (
    name: string,
    fixture: ReturnType<typeof makePhase29Fixture>,
    plan: MultiGpuSweepPlan,
  ) => {
    const bound = bindMultiGpuSweep(fixture.project, JSON.stringify(plan), 0);
    const result = await bound.run({ yieldPoint: () => Promise.resolve() });
    assert.equal(result.status, "complete");
    const text = multiGpuReportJson(result, bound.fixed);
    const report = readMultiGpuReport(text);
    writeFileSync(out + "/" + name + ".json", text);
    writeFileSync(out + "/" + name + ".md", multiGpuReportMarkdown(report));
    return report;
  };
  const report = await run("b01", b01, plan);
  assert.deepEqual([report.stats.ready, report.stats.failed], [8, 4]);
  const b02 = b01.plan({
    contexts: [8192],
    parallels: [1],
    layerSplits: [
      [20, 12],
      [21, 11],
      [22, 10],
      [23, 9],
    ],
  });
  writeFileSync(out + "/b02.llmplan", JSON.stringify(b02, null, 2));
  await run("b02", b01, b02);
  const b03 = makePhase29Fixture({ capacities: [4294967296, 4294967296] });
  const b03plan = b03.plan({
    contexts: [4096, 4500, 4501],
    parallels: [1],
    layerSplits: [[16, 16]],
  });
  writeFileSync(out + "/b03.llmlab", encodeExperiment(b03.project, false));
  writeFileSync(out + "/b03.llmplan", JSON.stringify(b03plan, null, 2));
  const boundary = await run("b03", b03, b03plan);
  assert.equal(boundary.contextBounds[0].verified, 4500);
  for (const pressure of [55173, 55174]) {
    const f = makePhase29Fixture({ capacities: [4294967296, 4294967296], pressure });
    f.send({
      type: "CREATE_DEVICE",
      device: { id: "foreign", kind: "engine", name: "Foreign owner", enabled: true },
    });
    f.send({ type: "UPDATE_DEVICE", target: "virtual-gpu-1", patch: { reservedBytes: 100 } });
    f.send({
      type: "ALLOCATE",
      allocations: [
        {
          id: "foreign-allocation",
          deviceId: "virtual-gpu-1",
          ownerId: "foreign",
          kind: "KV_CACHE",
          requestedBytes: 23,
          method: "analytical",
        },
      ],
    });
    await run(
      pressure === 55173 ? "b03-fit" : "b03-short",
      f,
      f.plan({ contexts: [4500], parallels: [1], layerSplits: [[16, 16]] }),
    );
  }
  const b05 = makePhase29Fixture({ modern: true, context: 4096, parallel: 2, pressure: 294746113 });
  const workload: SchedulingInput = {
    view: "reuse",
    rows: [
      { id: "A", arrivalStep: 0, inputTokens: 6, outputTokens: 2 },
      { id: "B", arrivalStep: 5, inputTokens: 6, outputTokens: 2 },
      { id: "C", arrivalStep: 5, inputTokens: 6, outputTokens: 2 },
    ],
    prefix: 4,
    budget: 4,
  };
  const b05plan = b05.plan(
    {
      contexts: [4096],
      parallels: [2],
      layerSplits: [
        [16, 16],
        [17, 15],
      ],
    },
    workload,
  );
  writeFileSync(out + "/b05.llmlab", encodeExperiment(b05.project, false));
  writeFileSync(out + "/b05.llmplan", JSON.stringify(b05plan, null, 2));
  await run("b05", b05, b05plan);
  const single = schedulingReference("sglang", 4096, 2, "lab:moe-mla-4b", 0);
  const record = (id: string, workspace: typeof single) =>
    createSchedulingRecord(
      { id, name: id, scene: "A", createdAt: "2026-12-22T00:00:00.000Z" },
      captureSchedulingFacts(workspace.snapshot),
      workload,
      null,
    );
  const v9 = {
    ...b05.project,
    schedulingRecords: [
      record("single-history", single),
      record("multi-history", b05.project.a.workspace),
    ],
  };
  const v9Text = encodeExperiment(v9, false);
  const restored = decodeExperiment(v9Text);
  assert.equal(restored.fileBaseSchema, 8);
  assert.equal(restored.fileSchema, 9);
  assert.equal(restored.schedulingRecords?.length, 2);
  writeFileSync(out + "/b05-v9.llmlab", v9Text);
  const b06 = makePhase29Fixture({ modern: true, context: 8192, parallel: 3 });
  const b06plan = b06.plan(
    { contexts: [8192], parallels: [3], layerSplits: [[16, 16]] },
    {
      view: "prefill",
      rows: [
        { id: "A", arrivalStep: 0, inputTokens: 4, outputTokens: 5 },
        { id: "B", arrivalStep: 1, inputTokens: 4, outputTokens: 2 },
        { id: "C", arrivalStep: 1, inputTokens: 1, outputTokens: 1 },
      ],
      prefix: 0,
      budget: 3,
    },
  );
  writeFileSync(out + "/b06.llmlab", encodeExperiment(b06.project, false));
  writeFileSync(out + "/b06.llmplan", JSON.stringify(b06plan, null, 2));
  await run("b06", b06, b06plan);
  // B07 rows with no resource check and B04 unavailable-card evidence for real UI regression.
  const rejected = makePhase29Fixture({ modern: true, context: 8192, parallel: 2 });
  const formal = rejected.project.a.workspace.snapshot.deployment;
  assert(formal);
  const { status: _status, events: _events, ...formalSettings } = formal;
  rejected.send({
    type: "CONFIGURE_DEPLOYMENT",
    settings: { ...formalSettings, sharedPrefixTokens: 384 },
  });
  const rejectPlan = {
    ...rejected.plan({ contexts: [383, 384], parallels: [2], layerSplits: [[16, 16]] }),
    sharedPrefixTokens: 384,
  };
  writeFileSync(out + "/b07-rejected.llmlab", encodeExperiment(rejected.project, false));
  writeFileSync(out + "/b07-rejected.llmplan", JSON.stringify(rejectPlan, null, 2));
  const unavailable = makePhase29Fixture();
  unavailable.send({
    type: "PUT_FAULT",
    fault: {
      id: "fixture-unavailable",
      target: "virtual-gpu-1",
      kind: "gpu-unavailable",
      enabled: true,
      duration: "run",
    },
  });
  const unavailablePlan = unavailable.plan({
    contexts: [8192],
    parallels: [1],
    layerSplits: [[16, 16]],
  });
  writeFileSync(out + "/b04-unavailable.llmlab", encodeExperiment(unavailable.project, false));
  writeFileSync(out + "/b04-unavailable.llmplan", JSON.stringify(unavailablePlan, null, 2));
  const l = await run(
    "b09-left",
    b01,
    b01.plan({
      contexts: [8192],
      parallels: [1],
      layerSplits: [
        [20, 12],
        [16, 16],
        [17, 15],
      ],
    }),
  );
  const r = await run(
    "b09-right",
    b01,
    b01.plan({
      contexts: [8192],
      parallels: [1],
      layerSplits: [
        [17, 15],
        [22, 10],
        [20, 12],
      ],
    }),
  );
  const comparison = compareMultiGpuReports(l, r);
  assert.equal(comparison.common, 2);
  assert.equal(comparison.rows.length, 4);
  writeFileSync(out + "/b09-comparison.json", multiGpuComparisonText(comparison, "json"));
  writeFileSync(out + "/b09-comparison.md", multiGpuComparisonText(comparison, "md"));
  const b07 = bindMultiGpuSweep(b01.project, JSON.stringify(plan), 0),
    abort = new AbortController();
  const partial = await b07.run({
    yieldPoint: () => Promise.resolve(),
    signal: abort.signal,
    progress: (p) => {
      if (p.completed === 5) abort.abort();
    },
  });
  assert.equal(partial.status, "cancelled");
  writeFileSync(out + "/b07-cancelled.json", multiGpuReportJson(partial, b07.fixed));
  const four = makePhase29Fixture({
    modern: true,
    context: 4096,
    parallel: 1,
    capacities: [4294967296, 4294967296, 4294967296, 4294967296],
    layers: proportionalLayers(32, [1, 1, 1, 1]),
  });
  const queue: SchedulingInput = {
    view: "batch",
    rows: Array.from({ length: 32 }, (_, i) => ({
      id: "R" + (i + 1),
      arrivalStep: i % 4,
      inputTokens: 24,
      outputTokens: 2,
    })),
    prefix: 0,
  };
  const largePlan = four.plan(
    {
      contexts: [4096, 8192, 12288, 16384],
      parallels: [1, 2, 3, 4],
      layerSplits: [
        [8, 8, 8, 8],
        [9, 8, 8, 7],
        [7, 8, 8, 9],
        [8, 9, 7, 8],
      ],
    },
    queue,
  );
  writeFileSync(out + "/b04-four.llmlab", encodeExperiment(four.project, false));
  writeFileSync(out + "/large.llmplan", JSON.stringify(largePlan, null, 2));
  const large = await run("large", four, largePlan);
  assert.equal(large.stats.total, 64);
  assert.equal(large.plan.workload?.rows.length, 32);
  const largeComparison = compareMultiGpuReports(large, large);
  assert.equal(largeComparison.common, 64);
  writeFileSync(out + "/large-comparison.json", multiGpuComparisonText(largeComparison, "json"));
  console.log(
    JSON.stringify({
      mode: "Simulation",
      case: "Phase 29",
      b01: report.stats,
      b03: boundary.contextBounds,
      b09: { common: comparison.common, total: comparison.rows.length },
      large: large.stats,
      largeBytes: new TextEncoder().encode(JSON.stringify(large)).length,
    }),
  );
}
await example();
