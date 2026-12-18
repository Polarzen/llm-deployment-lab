import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { architectureRules } from "../src/architecture-evidence.ts";
import { defaultConfig } from "../src/domain.ts";
import { decodeExperiment, type Experiment, encodeExperiment } from "../src/experiment.ts";
import { inferenceRules } from "../src/inference-frameworks.ts";
import { Lab } from "../src/lab.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { compareReports, reviewSummaryText } from "../src/report-comparison.ts";
import { readReviewReport } from "../src/report-review.ts";
import { sweepReportJson } from "../src/sweep-report.ts";
import { bindSweep } from "../src/sweep-run.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

async function prefixReport(
  values: number[],
  axis: "parallel" | "context" = "parallel",
  unavailable = false,
  multiple = false,
  hostId?: string,
) {
  const workspace = createReferenceWorkspace();
  assert(
    workspace.dispatch({
      id: "phase19-baseline",
      source: "GUI",
      type: "INSTALL_VIRTUAL_SOFTWARE",
      target: "os",
      software: "vllm",
    }).ok,
  );
  if (unavailable)
    assert(
      workspace.dispatch({
        id: "phase20-fault",
        source: "GUI",
        type: "PUT_FAULT",
        fault: {
          id: "unavailable",
          kind: "gpu-unavailable",
          enabled: true,
          duration: "run",
          target: "gpu",
        },
      }).ok,
    );
  const shell = new WorkspaceShell(workspace);
  if (multiple) {
    shell.execute("fault add vram-pressure same-gpu-a gpu 123");
    shell.execute("fault add vram-pressure same-gpu-b gpu 456");
  }
  for (const line of [
    "engine set vllm",
    "model select lab:moe-mla-4b",
    "config set context 8192",
    "config set parallel 2",
    "config set sharedPrefixTokens 4096",
  ])
    shell.execute(line);
  const experiment: Experiment = {
    projectId: "phase19-baseline",
    name: "Phase 19 baseline",
    createdAt: "2000-01-01T00:00:00.000Z",
    active: "A",
    a: { workspace, positions: new Map() },
  };
  const original = JSON.parse(encodeExperiment(experiment));
  if (hostId) {
    const rewrite = (value: unknown): unknown =>
      typeof value === "string"
        ? value === "host"
          ? hostId
          : value
        : Array.isArray(value)
          ? value.map(rewrite)
          : value && typeof value === "object"
            ? Object.fromEntries(
                Object.entries(value).map(([k, v]) => [k, k === "kind" ? v : rewrite(v)]),
              )
            : value;
    Object.assign(experiment, decodeExperiment(JSON.stringify(rewrite(original))));
  }
  return sweepReportJson(
    await bindSweep(
      experiment,
      JSON.stringify({
        kind: "llmlab-sweep",
        version: 4,
        projectSchema: 6,
        scene: "A",
        resourceRule: inferenceRules.vllm,
        kvLayout: "f16-f16",
        axis,
        values,
        budget: { maxPoints: values.length },
        architectureRules,
        sharedPrefixRule: "shared-prefix-v1",
        sharedPrefixTokens: 4096,
      }),
      0,
    ).run({ yieldPoint: async () => {} }),
  );
}

test("P19-01: reject removal of modeled evidence without treating a genuine unknown as zero", async () => {
  const original = await prefixReport([1, 2, 3]);
  const intact = readReviewReport(original);
  assert.equal(intact.points[0]?.status, "ready");
  const input = JSON.parse(original);
  const row = input.points[0];
  assert.equal(row.resources.gpu.requiredBytes, 8_301_989_888);
  assert.equal(row.resources.gpu.differenceBytes, 287_944_704);
  row.weightsBytes = null;
  row.comparedWithSource.weightsBytes = null;
  for (const pool of ["gpu", "ram"]) {
    for (const key of ["requiredBytes", "effectivePressureBytes", "budgetBytes", "differenceBytes"])
      row.resources[pool][key] = null;
    row.resources[pool].committedBytes = 0;
    row.comparedWithSource[pool === "gpu" ? "gpuBytes" : "ramBytes"] = null;
  }
  assert.throws(() => readReviewReport(JSON.stringify(input)), /required|evidence/i);
});

test("P19-02: all Lab configuration entry points reject nonzero prefix without a compatible framework", () => {
  const active = { ...defaultConfig, context: 4096, parallel: 2, sharedPrefixTokens: 1024 };
  assert.throws(() => new Lab(active), /sharedPrefixTokens/);
  const legacy = new Lab({ ...active, sharedPrefixTokens: 0 });
  assert.throws(() => legacy.reset(active), /sharedPrefixTokens/);
  assert.throws(() => legacy.update({ sharedPrefixTokens: 1024 }), /sharedPrefixTokens/);
  assert.equal(legacy.config.sharedPrefixTokens, 0);
  const compatible = new Lab(active, undefined, undefined, undefined, undefined, "sglang");
  compatible.run();
  assert.equal(compatible.state.kvBytes, 939_524_096);
});

test("P19-03: legacy summary shape omits prefix, and empty comparisons are uncomputed", async () => {
  const legacy = (file: string) => readReviewReport(readFileSync(file, "utf8"));
  const old = compareReports(
    legacy("examples/report-review/phase4-a-context.json"),
    legacy("examples/report-review/phase4-b-context.json"),
  );
  assert.equal(old.version, 1);
  assert(!Object.hasOwn(old.conditions.left.fixed, "sharedPrefixTokens"));
  assert(!Object.hasOwn(old.conditions.right.fixed, "sharedPrefixTokens"));
  const newer = compareReports(
    readReviewReport(await prefixReport([1])),
    readReviewReport(await prefixReport([3])),
  );
  assert.equal(newer.comparedValues, 0);
  assert.match(reviewSummaryText(newer, "md"), /First conclusion change: not calculated/);
  assert.match(reviewSummaryText(newer, "md"), /First event change: not calculated/);
});

test("P19-03: mixed comparison preserves evidenced legacy zeros without inventing physical slots", async () => {
  const legacy = readReviewReport(
    readFileSync("examples/report-review/phase4-a-context.json", "utf8"),
  );
  const newer = readReviewReport(await prefixReport([8192], "context"));
  const comparison = compareReports(legacy, newer);
  assert(comparison.incompatible);
  const sample = comparison.rows.find((row) => row.value === 8192);
  assert(sample);
  for (const name of ["declared", "eligible", "savedSlots", "savedKvBytes"]) {
    const metric: (typeof sample.measured)[number] | undefined = sample.measured.find(
      (entry) => entry.name === name,
    );
    assert(metric, name);
    assert.equal(metric.left, 0);
    assert.equal(metric.difference, null);
  }
  const physical = sample.measured.find((entry) => entry.name === "physicalSlots");
  assert(physical);
  assert.equal(physical.left, null);
  assert.equal(physical.right, 12288);
});

test("P19-05: forward-run both maximums and their next point; reopen and actually run at S=0", () => {
  for (const [engine, max] of [
    ["vllm", 10048],
    ["sglang", 10049],
  ] as const) {
    const workspace = createReferenceWorkspace();
    const action = { id: "phase19-prefix-capacity", source: "GUI" } as const;
    assert(
      workspace.dispatch({
        ...action,
        type: "INSTALL_VIRTUAL_SOFTWARE",
        target: "os",
        software: engine,
      }).ok,
    );
    const shell = new WorkspaceShell(workspace);
    const settings = [
      `engine set ${engine}`,
      "model select lab:moe-mla-4b",
      "config set parallel 2",
      "config set sharedPrefixTokens 4096",
    ];
    for (const line of settings) shell.execute(line);
    const expected = [true, false];
    for (const [i, context] of [max, max + 1].entries()) {
      shell.execute(`config set context ${context}`);
      assert(workspace.dispatch({ ...action, type: "RUN_SIMULATION" }).ok);
      assert.equal(workspace.snapshot.deployment?.status, expected[i] ? "ready" : "failed");
      assert.equal(
        workspace.snapshot.allocations.some((row) => row.deviceId === "gpu"),
        expected[i],
      );
      assert(workspace.dispatch({ ...action, type: "STOP_SIMULATION" }).ok);
      assert.equal(workspace.snapshot.allocations.length, 0);
    }
    shell.execute("config set context 8192");
    const ex: Experiment = {
      projectId: "phase19-reopen",
      name: "Phase 19 reopen",
      createdAt: "2000-01-01T00:00:00.000Z",
      active: "A",
      a: { workspace, positions: new Map() },
    };
    const reopened = decodeExperiment(encodeExperiment(ex, false)).a.workspace;
    assert.equal(reopened.snapshot.deployment?.sharedPrefixTokens, 4096);
    new WorkspaceShell(reopened).execute("config set sharedPrefixTokens 0");
    assert(reopened.dispatch({ ...action, type: "RUN_SIMULATION" }).ok);
    assert.equal(reopened.snapshot.deployment?.status, "failed");
    assert.equal(reopened.snapshot.allocations.length, 0);
  }
});

test("P19-04: two diagnoses retain their own prefix geometry and actual allocations", () => {
  const workspace = createReferenceWorkspace();
  const action = { id: "p19-history", source: "GUI" } as const;
  for (const software of ["vllm", "sglang"] as const)
    assert(
      workspace.dispatch({ ...action, type: "INSTALL_VIRTUAL_SOFTWARE", target: "os", software })
        .ok,
    );
  const shell = new WorkspaceShell(workspace);
  for (const line of [
    "engine set vllm",
    "model select lab:moe-mla-4b",
    "config set context 8192",
    "config set parallel 2",
    "config set sharedPrefixTokens 381",
  ])
    shell.execute(line);
  assert(workspace.dispatch({ ...action, type: "RUN_SIMULATION" }).ok);
  assert(workspace.dispatch({ ...action, type: "RESET_SIMULATION" }).ok);
  shell.execute("engine set sglang");
  assert(workspace.dispatch({ ...action, type: "RUN_SIMULATION" }).ok);
  assert(workspace.dispatch({ ...action, type: "STOP_SIMULATION" }).ok);
  shell.execute("config set sharedPrefixTokens 384");
  const history = workspace.diagnoses.map((run) => {
    const gpu = run.accounts.find((account) => account.pool === "gpu");
    const cache = run.frameworkEvidence;
    return [
      run.settings.engine,
      cache?.prefix?.declared,
      cache?.prefix?.eligible,
      cache?.prefix?.physicalSlots,
      cache?.prefix?.savedSlots,
      gpu?.result?.requiredBytes,
      gpu?.added,
    ];
  });
  assert.deepEqual(history, [
    ["vllm", 381, 368, 16016, 368, 8590413824, 0],
    ["sglang", 381, 381, 16003, 381, 8589934592, 8589934592],
  ]);
});

test("P20-01: genuine GPU-unavailable report preserves unknown pressure", async () => {
  const original = await prefixReport([1], "parallel", true);
  const report = readReviewReport(original);
  assert(report.baselinePoint);
  assert.equal(report.baselinePoint.conclusion, "device-unavailable");
  assert.equal(report.baselinePoint.resources.gpu.budgetBytes, 0);
  assert.equal(report.baselinePoint.resources.gpu.effectivePressureBytes, null);
  for (const key of ["requiredBytes", "budgetBytes", "differenceBytes"]) {
    const edited = JSON.parse(original);
    edited.baselinePoint.resources.gpu[key] = null;
    assert.throws(
      () => readReviewReport(JSON.stringify(edited)),
      /evidence|operands|does not match/i,
    );
  }
});

test("P20-02: deleting the stage does not make missing weights optional", async () => {
  const input = JSON.parse(await prefixReport([1]));
  const row = input.points[0];
  assert.equal(readReviewReport(JSON.stringify(input)).points[0]?.status, "ready");
  row.events = row.events.filter((e: { stage: string }) => e.stage !== "WEIGHTS_MEMORY_ESTIMATED");
  row.weightsBytes = null;
  row.comparedWithSource.weightsBytes = null;
  row.modelEvidence.experts = null;
  assert.throws(() => readReviewReport(JSON.stringify(input)), /evidence/i);
});

test("P21-01: authentic v4 terminal order is required", async () => {
  const original = await prefixReport([1]);
  assert.equal(readReviewReport(original).points[0]?.status, "ready");
  for (const kind of ["early", "duplicate", "missing"]) {
    const report = JSON.parse(original);
    const row = report.points[0];
    const terminal = row.events.pop();
    assert.equal(terminal.stage, "SIMULATED_SERVICE_READY");
    if (kind === "early") row.events.splice(row.events.length - 1, 0, terminal);
    if (kind === "duplicate") row.events.push(terminal, terminal);
    assert.throws(() => readReviewReport(JSON.stringify(report)), /terminal|evidence/i, kind);
  }
});

test("P21-02: a projected GPU failure needs matching application events in both rows", async () => {
  const original = await prefixReport([1], "parallel", true);
  assert.equal(
    readReviewReport(original).baselinePoint?.resources.gpu.effectivePressureBytes,
    null,
  );
  for (const indexes of [[0], [1], [0, 1]]) {
    const report = JSON.parse(original);
    const rows = [report.baselinePoint, report.points[0]];
    for (const index of indexes) {
      const row = rows[index];
      assert(row.events.some((e: { stage: string }) => e.stage === "FAULT_APPLIED"));
      row.events = row.events.filter((e: { stage: string }) => e.stage !== "FAULT_APPLIED");
    }
    assert.throws(
      () => readReviewReport(JSON.stringify(report)),
      /fault|evidence/i,
      indexes.join(","),
    );
  }
});

test("P21-02: legal evidence retains separate applications on one GPU", async () => {
  const original = await prefixReport([1], "parallel", false, true);
  const decoded = readReviewReport(original);
  assert.equal(decoded.baselinePoint?.resources.gpu.effectivePressureBytes, 579);
  const raw = JSON.parse(original);
  for (const row of [raw.baselinePoint, raw.points[0]]) {
    const apps = row.events.filter((event: { stage: string }) => event.stage === "FAULT_APPLIED");
    assert.deepEqual(
      apps.map((event: { target: string }) => event.target),
      ["gpu-1", "gpu-1"],
    );
  }
});

test("P22-01/02: legal reserved-looking host identity, legacy ambiguity and category tampering", async () => {
  for (const hostId of ["alternate-host", "virtual-deployment"]) {
    const native = await prefixReport([1, 2], "parallel", true, false, hostId);
    const baseline = readReviewReport(native);
    assert(
      baseline.baselinePoint?.events.some(
        (e) => e.stage === "GPU_DEVICE_UNAVAILABLE" && e.target === "gpu-1",
      ),
    );
    assert(
      baseline.baselinePoint?.events.some(
        (e) => e.stage === "RESOURCE_CHECK_COMPLETED" && e.target === "virtual-deployment",
      ),
    );
    const altered = JSON.parse(native);
    const rows = [altered.baselinePoint, ...altered.points];
    for (const row of rows)
      row.events.find((e: { stage: string }) => e.stage === "RESOURCE_CHECK_COMPLETED").category =
        "Exact Metadata";
    assert.throws(() => readReviewReport(JSON.stringify(altered)), /category/i);
    const wrong = JSON.parse(native);
    for (const row of [wrong.baselinePoint, ...wrong.points])
      row.events.find((e: { stage: string }) => e.stage === "RESOURCE_CHECK_COMPLETED").target =
        "host-1";
    assert.throws(() => readReviewReport(JSON.stringify(wrong)), /target/i);
    const legacy = JSON.parse(native);
    for (const row of [legacy.baselinePoint, ...legacy.points])
      for (const event of row.events)
        if (event.target === "virtual-deployment") event.target = "host-1";
    assert.deepEqual(readReviewReport(JSON.stringify(legacy)).points, baseline.points);
  }
});
