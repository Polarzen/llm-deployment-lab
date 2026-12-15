import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeExperiment } from "../src/experiment.ts";
import { compareReports, reviewSummaryText } from "../src/report-comparison.ts";
import { ReportReviewError, readReviewReport } from "../src/report-review.ts";
import { applyLayout, previewLayout } from "../src/resource-actions.ts";
import { readSweepReport, sweepReportJson } from "../src/sweep-report.ts";
import { bindSweep } from "../src/sweep-run.ts";
import type { Workspace } from "../src/workspace.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

const a = readFileSync("examples/report-review/phase4-a-context.json", "utf8");
const b = readFileSync("examples/report-review/phase4-b-context.json", "utf8");
test("historical v1 export bytes are unchanged; common 8192 has correct independent deltas", () => {
  for (const [text, hash] of [
    [a, "c81e9a02a5e974d0fe439775d902521ed4dfb43d12a2a4b39532bdaf17b7b06a"],
    [b, "cb4c58a7f99528d4b606ecb4ca7241fe0ee681e81a7436a235540dc6873ef346"],
  ])
    assert.equal(createHash("sha256").update(text).digest("hex"), hash);
  const left = readReviewReport(a),
    right = readReviewReport(b);
  const comparison = compareReports(left, right);
  assert.equal(comparison.commonValues, 1);
  assert.deepEqual(
    comparison.rows.map((x) => x.value),
    [4500, 4501, 8192, 8472, 8473],
  );
  const margin = (x: typeof comparison) =>
    x.rows
      .find((row) => row.value === 8192)
      ?.resources[0].fields.find((f) => f.field === "differenceBytes");
  assert.equal(margin(comparison)?.difference, 503316480);
  assert.equal(margin(compareReports(right, left))?.difference, -503316480);
  assert.equal(margin(compareReports(right, right))?.difference, 0);
});
test("five Phase 4 reader gaps are reproduced and rejected by external review", () => {
  for (const [key, replacement, field] of [
    ["differenceBytes", 12289, "differenceBytes"],
    ["committedBytes", "8589922304", "committedBytes"],
    ["kvBytes", 589922305, "kvBytes"],
    ["conclusion", "invented", "conclusion"],
    ["provenContextMaximum", 9999, "provenContextMaximum"],
  ] as const) {
    const v = JSON.parse(b);
    const row = v.points.find((p: { value: number }) => p.value === 8472);
    if (key === "provenContextMaximum") v[key] = replacement;
    else if (key === "differenceBytes" || key === "committedBytes")
      row.resources.gpu[key] = replacement;
    else row[key] = replacement;
    const changed = JSON.stringify(v);
    assert.doesNotThrow(() => readSweepReport(changed));
    assert.throws(
      () => readReviewReport(changed),
      (e: unknown) => e instanceof ReportReviewError && e.field.endsWith(field),
    );
  }
  assert.throws(
    () => readReviewReport(b.replace('"version": 1', '"version": 1e0')),
    ReportReviewError,
  );
});

const readFixture = (name: string) =>
  readReviewReport(readFileSync(`examples/report-review/${name}.json`, "utf8"));
test("teaching samples: 1 B threshold, sparse proof, model ceiling and two cancellation boundaries", () => {
  const left = readFixture("pressure-left"),
    right = readFixture("pressure-right"),
    exact = compareReports(left, right);
  assert.equal(exact.firstNumericDifference, 8471);
  assert.equal(exact.firstConclusionChange, 8472);
  const g = exact.rows[1].resources[0];
  const values = g.fields.map((f) => [f.field, f.left, f.right, f.difference]);
  assert.deepEqual(
    values.find((v) => v[0] === "budgetBytes"),
    ["budgetBytes", 8589922304, 8589922303, -1],
  );
  assert.deepEqual(
    values.find((v) => v[0] === "requiredBytes"),
    ["requiredBytes", 8589922304, 8589922304, 0],
  );
  assert.deepEqual(
    values.find((v) => v[0] === "differenceBytes"),
    ["differenceBytes", 0, -1, -1],
  );
  assert.equal(g.cause, "budget-only");
  assert.deepEqual([left.provenContextMaximum, right.provenContextMaximum], [8472, 8471]);
  const full = readReviewReport(b),
    sparse = compareReports(readFixture("sparse-left"), full);
  assert.deepEqual(
    [sparse.commonValues, sparse.comparedValues, sparse.firstNumericDifference],
    [2, 2, null],
  );
  assert.equal(sparse.rows.at(-1)?.state, "right-only");
  assert.deepEqual(
    [sparse.left.bound.sampled, sparse.left.bound.claimed, sparse.right.bound.claimed],
    [8472, null, 8472],
  );
  const model = compareReports(readFixture("model-limit"), full);
  assert.equal(model.left.bound.evidence, "model-bound");
  assert.equal(model.right.bound.evidence, "adjacent-resource-shortfall");
  assert.equal(model.commonValues, 1);
  const end = readFixture("model-limit").points.at(-1);
  assert.ok(end && end.status === "ready");
  assert.equal(end.resources.gpu.differenceBytes, 6898167808);
  const partial = readFixture("partial"),
    extra = readFixture("before-extra-source");
  assert.equal(compareReports(partial, left).rows.at(-1)?.state, "left-not-run");
  assert.equal(partial.provenContextMaximum, null);
  assert.equal(extra.completedPoints, 3);
  assert.equal(extra.baselinePoint, null);
  assert.equal(extra.extraBaseline, true);
  assert.equal(extra.status, "cancelled");
});

test("aligned values preserve unknown storage and exclude separate source from common counts", () => {
  const first = readFixture("pressure-left"),
    second = readReviewReport(b);
  const result = compareReports(first, second);
  assert.equal(result.commonValues, 2);
  assert.equal(result.rows.find((x) => x.value === 8192)?.state, "right-only");
  const row = result.rows.find((x) => x.value === 8472);
  assert.equal(row?.resources[2].fields.find((x) => x.field === "requiredBytes")?.difference, null);
  assert.equal(row?.resources[1].fields.find((x) => x.field === "requiredBytes")?.difference, 0);
});

test("untrusted descriptions and evidence strings cannot reach either summary format", () => {
  const input = JSON.parse(b);
  input.limits[0] = "https://example.invalid/private-token TESTSECRET";
  input.points[1].events[0].basis = "<img src='file:///c:/private-token'> TESTSECRET";
  const r = readReviewReport(JSON.stringify(input));
  const cmp = compareReports(r, readReviewReport(a));
  for (const format of ["json", "md"] as const) {
    const text = reviewSummaryText(cmp, format);
    assert.doesNotMatch(text, /TESTSECRET|example\.invalid|private-token|<img/);
    assert.match(text, /Simulation/);
  }
});

test("reject incongruent source, proof and rule data, repeated keys, depth, fragment and unsafe lexical form", () => {
  for (const bad of [
    b.replace('"version": 1', '"version": 1, "version": 1'),
    JSON.stringify({ kind: "llmlab-sweep-report", version: 2, mode: "Simulation" }),
    JSON.stringify(JSON.parse(b).points),
    `${"[".repeat(22)}0${"]".repeat(22)}`,
    b.replace('"committedBytes": 8570425344', '"committedBytes": 8570425344.0'),
    b.replace('"reason": null', '"reason": "impossible"'),
    b.replace('"extraBaseline": false', '"extraBaseline": true'),
    b.replace('"pointCount": 3', '"pointCount": 4'),
    b.replace('"comparedWithSource": {', '"comparedWithSource": { "unexpected": 0,'),
    b.replace('"source": "synthetic-catalog"', '"source": "invented"'),
    " ".repeat(1024 * 1024) + b,
  ])
    assert.throws(() => readReviewReport(bad), ReportReviewError);
});

type Intent = Parameters<Workspace["dispatch"]>[0];
const fixtureSource = readFileSync("examples/phase3-resource-reference.llmlab", "utf8");
function mutate(
  ws: Workspace,
  action:
    | Omit<Extract<Intent, { type: "UPDATE_DEVICE" }>, "id" | "source">
    | Omit<Extract<Intent, { type: "PUT_FAULT" }>, "id" | "source">
    | Omit<Extract<Intent, { type: "CREATE_DEVICE" }>, "id" | "source">
    | Omit<Extract<Intent, { type: "CONNECT_DEVICES" }>, "id" | "source">
    | Omit<Extract<Intent, { type: "CONFIGURE_DEPLOYMENT" }>, "id" | "source">
    | Omit<Extract<Intent, { type: "ALLOCATE" }>, "id" | "source">,
) {
  const outcome = ws.dispatch({ ...action, id: "phase5-independent-test", source: "INTERNAL" });
  if (!outcome.ok) throw Error(outcome.message);
}
async function generate(
  axis: "context" | "parallel" | "gpuLayers",
  values: number[],
  edit?: (ws: Workspace) => void,
) {
  const project = decodeExperiment(fixtureSource);
  assert.ok(project.b);
  edit?.(project.b.workspace);
  const p = {
    ...JSON.parse(readFileSync("examples/phase4-b-context.llmplan", "utf8")),
    kvLayout: project.b.workspace.snapshot.resourceProfile?.kvLayout ?? "f16-f16",
    axis,
    values,
    budget: { maxPoints: values.length },
  };
  const result = await bindSweep(project, JSON.stringify(p), 0).run({ yieldPoint: async () => {} });
  return readReviewReport(sweepReportJson(result));
}

test("comparison never aligns different axes and never treats source or input index as row identity", async () => {
  const [ordered, reversed, none, parallel] = await Promise.all([
    generate("context", [8192, 8472]),
    generate("context", [8472, 8192], (ws) => {
      const deployed = ws.snapshot.deployment;
      assert.ok(deployed);
      const { status: _status, events: _events, ...settings } = deployed;
      mutate(ws, { type: "CONFIGURE_DEPLOYMENT", settings: { ...settings, context: 8100 } });
    }),
    generate("context", [8100, 8101]),
    generate("parallel", [1, 2]),
  ]);
  const reordered = compareReports(ordered, reversed);
  assert.equal(reordered.comparedValues, 2);
  assert.equal(reordered.rows[0].left?.index, 0);
  assert.equal(reordered.rows[0].right?.index, 1);
  assert.equal(reordered.right.source, 8100);
  assert.equal(reordered.firstNumericDifference, null);
  assert.equal(compareReports(ordered, none).alignment, "no-common-values");
  assert.equal(compareReports(ordered, parallel).alignment, "axis-mismatch");
  assert.equal(compareReports(ordered, parallel).rows.length, 0);
});

test("successful CPU-only, real modeled storage deficit and fault paths remain distinct", async () => {
  const cpu = await generate("gpuLayers", [0]);
  const cpuRow = cpu.points[0];
  assert.ok(cpuRow.status === "ready");
  assert.equal(cpuRow.resources.gpu.requiredBytes, 0);
  assert.equal(cpuRow.resources.storage.requiredBytes, null);
  const storage = await generate("context", [8192], (ws) => {
    mutate(ws, {
      type: "CREATE_DEVICE",
      device: { id: "disk", kind: "storage", capacityBytes: 1, name: "Fixture", enabled: true },
    });
    mutate(ws, {
      type: "CONNECT_DEVICES",
      connection: { id: "mounted", from: "host", to: "disk", kind: "CONTAINS" },
    });
  });
  const st = storage.points[0];
  assert.ok(st.status === "failed");
  assert.equal(st.resources.storage.differenceBytes, -8000000063);
  for (const item of [
    { kind: "gpu-unavailable", target: "gpu", result: "device-unavailable" },
    { kind: "engine-conflict", target: "engine", version: "v0.0.1", result: "engine-conflict" },
    { kind: "metadata-missing", target: "model", field: "layers", result: "missing-evidence" },
  ] as const) {
    const { result, ...fault } = item;
    const report = await generate("context", [8192], (ws) => {
      mutate(ws, {
        type: "PUT_FAULT",
        fault: { ...fault, id: "fault", enabled: true, duration: "run" },
      });
    });
    const row = report.points[0];
    assert.ok(row.status === "failed");
    assert.equal(row.conclusion, result);
    assert.equal(row.resources.gpu.committedBytes, 0);
  }
});

test("alias and order independence does not claim custom model or duplicate fault identity", async () => {
  const report = await generate("context", [8192], (ws) => {
    for (const [id, bytes] of [
      ["a", 12],
      ["b", 9],
    ] as const)
      mutate(ws, {
        type: "PUT_FAULT",
        fault: { id, bytes, enabled: true, duration: "run", target: "gpu", kind: "vram-pressure" },
      });
    mutate(ws, {
      type: "CREATE_DEVICE",
      device: { id: "other", name: "Another engine", kind: "engine", enabled: false },
    });
  });
  const clone = JSON.parse(JSON.stringify(report));
  clone.baseline.devices.reverse();
  clone.baseline.topology.reverse();
  clone.baseline.faults.reverse();
  const reordered = readReviewReport(JSON.stringify(clone));
  assert.deepEqual(compareReports(report, reordered).conditions.changed, []);
  clone.baseline.model.id = "custom-model";
  clone.baseline.model.source = "custom-metadata";
  const unknown = compareReports(report, readReviewReport(JSON.stringify(clone)));
  assert.equal(unknown.conditions.modelIdentityUnverified, true);
  assert.equal(unknown.conditions.uniqueAttributionNotGuaranteed, true);
  assert.deepEqual(unknown.conditions.changed, ["model"]);
});

test("mounted storage without file evidence is Unknown; budget explanation isolates reservations and pressure", async () => {
  const custom = await generate("context", [8192], (ws) => {
    const deployed = ws.snapshot.deployment;
    assert.ok(deployed);
    const model = ws.dispatch({
      id: "fixture-model",
      source: "INTERNAL",
      type: "REGISTER_MODEL",
      metadata: {
        id: "custom-synthetic-test",
        architecture: "gqa",
        parameters: 4_000_000_000,
        layers: 32,
        hidden: 4096,
        heads: 32,
        kvHeads: 8,
        headDim: 128,
        maxContext: 32768,
      },
    });
    assert.ok(model.ok);
    assert.ok(
      ws.dispatch({
        id: "fixture-layout",
        source: "INTERNAL",
        type: "SET_RESOURCE_PROFILE",
        profile: {
          rule: "phase3-resource-v1",
          kvLayout: "f16-f16",
          source: "GUI",
          location: "kvLayout",
        },
      }).ok,
    );
    const { status: _status, events: _events, ...settings } = deployed;
    mutate(ws, {
      type: "CONFIGURE_DEPLOYMENT",
      settings: { ...settings, model: "custom-synthetic-test", gpuLayers: 0 },
    });
    mutate(ws, {
      type: "CREATE_DEVICE",
      device: {
        id: "disk",
        kind: "storage",
        capacityBytes: 16000000000,
        name: "Disk",
        enabled: true,
      },
    });
    mutate(ws, {
      type: "CONNECT_DEVICES",
      connection: { id: "disk-link", kind: "CONTAINS", from: "host", to: "disk" },
    });
  });
  assert.ok(custom.points[0].status === "ready");
  assert.equal(custom.points[0].fileBytes, null);
  assert.equal(custom.points[0].resources.storage.capacityBytes, 16000000000);
  assert.equal(custom.points[0].resources.storage.requiredBytes, null);

  const occupied = await generate("context", [8192], (ws) => {
    mutate(ws, {
      type: "CREATE_DEVICE",
      device: { id: "owner", kind: "engine", name: "Other owner", enabled: true },
    });
    mutate(ws, {
      type: "ALLOCATE",
      allocations: [
        {
          id: "other-weight",
          ownerId: "owner",
          deviceId: "gpu",
          requestedBytes: 23,
          kind: "MODEL_WEIGHTS",
          method: "configured",
        },
      ],
    });
    mutate(ws, { type: "UPDATE_DEVICE", target: "gpu", patch: { reservedBytes: 17 } });
    mutate(ws, {
      type: "PUT_FAULT",
      fault: {
        id: "pressure",
        duration: "run",
        kind: "vram-pressure",
        target: "gpu",
        enabled: true,
        bytes: 7,
      },
    });
  });
  const cmp = compareReports(readReviewReport(b), occupied);
  const row = cmp.rows.find((r) => r.value === 8192);
  assert.ok(row);
  assert.equal(row.resources[0].cause, "budget-only");
  const changes = Object.fromEntries(row.resources[0].fields.map((x) => [x.field, x.difference]));
  assert.deepEqual(
    [
      changes.reservedBytes,
      changes.otherBytes,
      changes.effectivePressureBytes,
      changes.differenceBytes,
    ],
    [17, 23, 7, -47],
  );
  assert.equal(row.resources[0].deltaConserved, true);
});

test("combined fault and occupied pool do not claim a definitive resource cause", async () => {
  const active = await generate("context", [8192], (ws) => {
    for (const fault of [
      { id: "pressure", kind: "vram-pressure", target: "gpu", bytes: 12289 },
      { id: "mask", kind: "metadata-missing", target: "model", field: "layers" },
    ] as const)
      mutate(ws, { type: "PUT_FAULT", fault: { ...fault, enabled: true, duration: "run" } });
    mutate(ws, { type: "UPDATE_DEVICE", target: "gpu", patch: { reservedBytes: 19 } });
  });
  const result = compareReports(readReviewReport(b), active);
  const at = result.rows.find((x) => x.value === 8192);
  assert.ok(at);
  assert.equal(at.right?.conclusion, "missing-evidence");
  assert.equal(at.resources[0].cause, "insufficient-evidence");
  assert.equal(at.resources[0].fields.find((f) => f.field === "differenceBytes")?.difference, null);
  assert.deepEqual(result.conditions.changed, ["devices", "faults"]);
});

test("P6-01: six pinned catalog exports retain their explicit geometry and terminal results", async () => {
  const exports = [
    ["qwen3-0.6b", "ready"],
    ["qwen3-4b", "ready"],
    ["qwen3-8b", "failed"],
    ["qwen3-14b", "failed"],
    ["qwen3-32b", "failed"],
    ["qwen2.5-72b", "failed"],
  ] as const;
  const failures: string[] = [];
  for (const [id, terminal] of exports) {
    const json = await pinnedReport(id);
    const stock = readSweepReport(json);
    assert.equal(stock.status, "complete");
    assert.equal(stock.points[0].status, terminal);
    try {
      const reviewed = readReviewReport(json);
      assert.deepEqual(reviewed, stock);
    } catch (error) {
      if (!(error instanceof ReportReviewError)) throw error;
      failures.push(`${id}:${error.field}`);
    }
  }
  assert.deepEqual(failures, []);
});

async function pinnedReport(id: string) {
  const project = decodeExperiment(fixtureSource);
  const ws = project.b?.workspace;
  assert.ok(ws);
  applyLayout(ws, previewLayout(ws, "f16-f16", "GUI"), "GUI");
  const shell = new WorkspaceShell(ws);
  shell.execute("config set gpuLayers 28");
  shell.execute(`model select ${id}`);
  assert.equal(ws.snapshot.deployment?.gpuLayers, 28);
  const plan = {
    ...JSON.parse(readFileSync("examples/phase4-b-context.llmplan", "utf8")),
    kvLayout: "f16-f16",
    values: [4096],
    budget: { maxPoints: 1 },
  };
  const result = await bindSweep(project, JSON.stringify(plan), 0).run({
    yieldPoint: async () => {},
  });
  assert.equal(result.baseline.model?.id, id);
  return sweepReportJson(result);
}

test("P6-02: a changed pinned identity or geometry is independently rejected", async () => {
  const original = await pinnedReport("qwen3-8b");
  for (const [field, value, kind] of [
    ["id", "qwen3-unknown", "unsupported"],
    ["referenceRevision", "0".repeat(40), "unsupported"],
    ["source", "synthetic-catalog", "contradiction"],
    ["geometry.layers", 37, "contradiction"],
    ["geometry.headDim", 64, "contradiction"],
    ["geometry.maxContext", 40961, "contradiction"],
  ] as const) {
    const v = JSON.parse(original);
    if (field.startsWith("geometry.")) v.baseline.model.geometry[field.slice(9)] = value;
    else v.baseline.model[field] = value;
    assert.throws(
      () => readReviewReport(JSON.stringify(v)),
      (e: unknown) =>
        e instanceof ReportReviewError && e.kind === kind && e.field === `baseline.model.${field}`,
    );
  }
});

test("P6-02: GPU deficit does not support an invented device-unavailable conclusion", () => {
  const v = readFixture("pressure-right");
  const point = v.points.find((p) => p.value === 8473);
  assert.ok(point && point.status === "failed");
  assert.ok(point.diagnosis.includes("GPU_MEMORY_EXCEEDED"));
  point.conclusion = "device-unavailable";
  assert.throws(
    () => readReviewReport(JSON.stringify(v)),
    (e: unknown) => e instanceof ReportReviewError && e.field.endsWith(".conclusion"),
  );
});
test("claimed synthetic source with an unrecognized identity stays unverified", () => {
  const claim = JSON.parse(b);
  claim.baseline.model.id = "unverified-synthetic";
  const r = readReviewReport(JSON.stringify(claim));
  assert.equal(compareReports(r, readReviewReport(b)).conditions.modelIdentityUnverified, true);
  assert.equal(
    compareReports(r, readReviewReport(b)).conditions.uniqueAttributionNotGuaranteed,
    true,
  );
});
