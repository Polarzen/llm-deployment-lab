import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { architectureRules } from "../src/architecture-evidence.ts";
import { type Experiment, encodeExperiment } from "../src/experiment.ts";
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
  return { project, plan };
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
  await run("b02", b01, b02);
  const b03 = makePhase29Fixture({ capacities: [4294967296, 4294967296] });
  const boundary = await run(
    "b03",
    b03,
    b03.plan({ contexts: [4096, 4500, 4501], parallels: [1], layerSplits: [[16, 16]] }),
  );
  assert.equal(boundary.contextBounds[0].verified, 4500);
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
