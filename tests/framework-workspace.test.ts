import assert from "node:assert/strict";
import { test } from "node:test";
import { workspaceContextCapacity } from "../src/deployment.ts";
import {
  copyBaseline,
  decodeExperiment,
  type Experiment,
  encodeExperiment,
} from "../src/experiment.ts";
import {
  type FrameworkDraft,
  previewFramework,
  referencePreflight,
} from "../src/framework-preflight.ts";
import {
  inferenceRules,
  type NewEngine,
  simulationEngineVersions,
} from "../src/inference-frameworks.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { compareReports } from "../src/report-comparison.ts";
import { readReviewReport } from "../src/report-review.ts";
import { makeTrace, replayTrace, validateTrace } from "../src/run-trace.ts";
import { reportObject } from "../src/sweep-report.ts";
import { bindSweep } from "../src/sweep-run.ts";
import type { Action, Workspace } from "../src/workspace.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

const meta = { id: "framework-test", source: "GUI" } as const;
type Payload<T = Action> = T extends Action ? Omit<T, "source" | "id"> : never;
function apply(ws: Workspace, action: Payload) {
  const result = ws.dispatch({ ...meta, ...action });
  assert(result.ok, !result.ok ? result.message : "");
}
function prepare(engine: NewEngine, context = 4497, parallel = 1) {
  const ws = createReferenceWorkspace();
  apply(ws, { type: "INSTALL_VIRTUAL_SOFTWARE", target: "os", software: "vllm" });
  apply(ws, { type: "INSTALL_VIRTUAL_SOFTWARE", target: "os", software: "sglang" });
  const shell = new WorkspaceShell(ws);
  shell.execute(`engine set ${engine}`);
  shell.execute(`config set context ${context}`);
  shell.execute(`config set parallel ${parallel}`);
  return { ws, shell };
}
function draft(
  engine: FrameworkDraft["engine"],
  patch: Partial<FrameworkDraft> = {},
): FrameworkDraft {
  return {
    engine,
    engineDeviceId: "engine",
    modelDeviceId: "model",
    model: "gqa",
    context: "4497",
    parallel: "1",
    gpuLayers: "32",
    precision: "fp16",
    ...patch,
  };
}
function project(workspace: Workspace): Experiment {
  return {
    projectId: "phase16-fixture",
    name: "Inference framework example",
    createdAt: "2026-12-17T00:00:00.000Z",
    active: "A",
    a: { workspace, positions: new Map() },
  };
}
function runEvidence(ws: Workspace) {
  const plan = ws.snapshot.deployment;
  assert(plan);
  const gpu = plan.events.find((e) => e.type === "RESOURCE_CHECK_COMPLETED")?.after.capacity?.gpu;
  const kv = plan.events.find((e) => e.type === "KV_CACHE_ESTIMATED");
  assert(gpu && kv);
  return {
    status: plan.status,
    required: gpu.requiredBytes,
    margin: gpu.availableBytes - gpu.requiredBytes,
    kv: kv.after.kvBytes,
    rule: kv.diagnostic.rule,
    added: ws.snapshot.allocations
      .filter((a) => a.ownerId === "engine")
      .reduce((n, a) => n + a.allocatedBytes, 0),
  };
}
test("P16-03/04/05/06: linked OS registration, strict config and read-only previews", () => {
  const ws = createReferenceWorkspace(),
    shell = new WorkspaceShell(ws);
  const bad = {
    rule: "phase3-resource-v1",
    kvLayout: "q8_0-f16",
    source: "GUI",
    location: "kvLayout",
  };
  apply(ws, { type: "SET_RESOURCE_PROFILE", profile: bad });
  const before = encodeExperiment(project(ws));
  const start = ws.snapshot.revision;
  const preview = previewFramework(
    ws.snapshot,
    draft("vllm", { gpuLayers: "12", precision: "int8" }),
  );
  assert.equal(preview.kind, "simulation");
  assert.deepEqual(
    preview.issues.map((i) => i.field),
    ["gpuLayers", "precision", "kvLayout"],
  );
  assert.equal(ws.snapshot.revision, start);
  assert.equal(encodeExperiment(project(ws)), before);
  for (const id of ["deepinfer", "tensorrt-llm", "other"])
    assert.throws(() => shell.execute(`engine set ${id}`));
  const path = "/vllm.json";
  const config = {
    engine: "vllm",
    engineVersion: simulationEngineVersions.vllm,
    model: "gqa",
    context: 4497,
    parallel: 1,
    gpuLayers: 32,
    precision: "fp16",
    kvLayout: "f16-f16",
  };
  const write = (json: object) =>
    apply(ws, { type: "EDIT_VIRTUAL_FILE", mode: "write", path, text: JSON.stringify(json) });
  write({ ...config, engineVersion: "future" });
  assert.match(shell.execute(`config validate ${path}`), /UNSUPPORTED_VERSION.*engineVersion/);
  write({ ...config, hostCommand: "ignored" });
  assert.match(shell.execute(`config validate ${path}`), /UNKNOWN_ARGUMENT.*hostCommand/);
  write({ ...config, engine: "deepinfer", engineVersion: undefined });
  assert.match(shell.execute(`config validate ${path}`), /reference-only/);
  write(config);
  assert.match(shell.execute(`config diff ${path}`), /v0\.35\.0/);
  apply(ws, {
    type: "CREATE_DEVICE",
    device: { id: "other-os", kind: "os", name: "os", enabled: true },
  });
  assert.throws(() => shell.execute(`config apply ${path}`), /CONFLICT/);
  apply(ws, {
    type: "CONFIGURE_VIRTUAL_OS",
    target: "other-os",
    platform: "linux",
    hostname: "lab",
    version: null,
  });
  apply(ws, { type: "INSTALL_VIRTUAL_SOFTWARE", target: "other-os", software: "vllm" });
  shell.execute(`config diff ${path}`);
  assert.match(shell.execute(`config apply ${path}`), /not started/);
  assert.equal(ws.snapshot.deployment?.engine, "vllm");
  assert.equal(ws.snapshot.configOrigin?.engineVersion, simulationEngineVersions.vllm);
  const unbound = previewFramework(ws.snapshot, draft("vllm"));
  assert.equal(unbound.kind, "simulation");
  assert.equal(unbound.binding?.ok, false);
  assert.equal(unbound.binding?.ok === false && unbound.binding.issue.device?.id, "os");
  const history = ws.diagnoses.length;
  assert.throws(() => shell.execute("simulate"), /linked operating system/);
  assert.equal(ws.diagnoses.length, history);
  apply(ws, { type: "INSTALL_VIRTUAL_SOFTWARE", target: "os", software: "vllm" });
  apply(ws, { type: "INSTALL_VIRTUAL_SOFTWARE", target: "os", software: "vllm" });
  assert.equal(
    ws.snapshot.environments
      .find((x) => x.deviceId === "os")
      ?.software.filter((x) => x.id === "vllm").length,
    1,
  );
});
test("P16-07/08/09: real source matches only builtin references, never virtual fixture names", () => {
  const ws = createReferenceWorkspace();
  assert(ws.snapshot.devices.some((d) => d.kind === "gpu"));
  const model = {
    id: "deepseek-v4.1-flash",
    architecture: "gqa",
    parameters: 4000000000,
    layers: 32,
    hidden: 4096,
    heads: 32,
    kvHeads: 8,
    headDim: 128,
    maxContext: 32768,
  };
  apply(ws, { type: "REGISTER_MODEL", metadata: model });
  apply(ws, { type: "UPDATE_DEVICE", target: "gpu", patch: { name: "NVIDIA SM100" } });
  const before = encodeExperiment(project(ws));
  for (const id of ["gqa", "qwen3-4b", model.id]) {
    const v = referencePreflight(ws.snapshot, "deepinfer", { ...draft("deepinfer"), model: id });
    assert(!v.rows[0].verdict.startsWith("资料条目匹配"));
    assert.match(v.rows[1].verdict, /未知/);
  }
  const gpu = referencePreflight(ws.snapshot, "deepinfer", draft("deepinfer"), "gpu");
  const npu = referencePreflight(ws.snapshot, "deepinfer", draft("deepinfer"), "npu");
  assert.match(gpu.rows[1].verdict, /匹配/);
  assert.equal(gpu.rows[2].verdict, "不适用");
  assert.match(npu.rows[2].verdict, /两项/);
  assert.match(npu.rows[2].evidence, /aarch64/);
  for (const v of [gpu, npu]) assert.match(v.final, /仅预检/);
  assert.match(
    referencePreflight(ws.snapshot, "tensorrt-llm", draft("tensorrt-llm")).rows[0].verdict,
    /未知/,
  );
  assert.equal(encodeExperiment(project(ws)), before);
  apply(ws, { type: "UPDATE_DEVICE", target: "gpu", patch: { enabled: false } });
  assert.match(
    referencePreflight(ws.snapshot, "tensorrt-llm", draft("tensorrt-llm")).rows[0].verdict,
    /缺少设备/,
  );
});
test("P16-13/14/15: isolated 4497 results, inverse boundaries, exact byte threshold and fault-free 12 GiB", () => {
  for (const [engine, pass, required, margin, cap1, cap2] of [
    ["vllm", false, 8591396864, -1462272, 4496, 2240],
    ["sglang", true, 8589430784, 503808, 4500, 2250],
  ] as const) {
    const { ws, shell } = prepare(engine);
    const preview = previewFramework(ws.snapshot, draft(engine));
    assert.equal(preview.kind, "simulation");
    assert.equal(preview.evidence.margin, margin);
    for (const [parallel, max] of [
      [1, cap1],
      [2, cap2],
    ]) {
      const ix = prepare(engine, 4497, parallel);
      const bound = workspaceContextCapacity(ix.ws.snapshot);
      assert.equal(bound.status, "bounded");
      assert.equal(bound.max.context, max);
      assert.equal(bound.next?.context, max + 1);
      ix.shell.execute(`config set context ${max}`);
      ix.shell.execute("simulate");
      assert.equal(runEvidence(ix.ws).status, "ready");
      ix.shell.execute("service stop");
      ix.shell.execute(`config set context ${max + 1}`);
      ix.shell.execute("simulate");
      assert.equal(runEvidence(ix.ws).status, "failed");
    }
    shell.execute("simulate");
    assert.deepEqual(runEvidence(ws), {
      status: pass ? "ready" : "failed",
      required,
      margin,
      kv: required - 8000000000,
      rule: inferenceRules[engine],
      added: pass ? required : 0,
    });
    for (const adjust of [-1, 0, 1]) {
      const ix = prepare(engine);
      apply(ix.ws, {
        type: "UPDATE_DEVICE",
        target: "gpu",
        patch: { capacityBytes: required + adjust },
      });
      if (adjust === 0) {
        ix.shell.execute("config set kvLayout f16-f16");
        ix.shell.execute("config kv confirm");
      }
      ix.shell.execute("simulate");
      assert.equal(runEvidence(ix.ws).margin, adjust);
      assert.equal(runEvidence(ix.ws).added, adjust < 0 ? 0 : required);
    }
    const wide = prepare(engine, 8192);
    wide.shell.execute("gpu set --vram 12GiB");
    wide.shell.execute("simulate");
    assert.equal(runEvidence(wide.ws).margin, 3811160064);
  }
});
test("P16-17/18/19/20/21: mixed stored projects, recorded evidence and strict legacy wrappers", () => {
  const mixed = copyBaseline(project(createReferenceWorkspace()));
  assert(mixed.b);
  const b = mixed.b.workspace;
  apply(b, { type: "INSTALL_VIRTUAL_SOFTWARE", target: "os", software: "sglang" });
  const shell = new WorkspaceShell(b);
  shell.execute("engine set sglang");
  shell.execute("config set context 4497");
  shell.execute("simulate");
  assert(b.lastRun);
  assert.equal(makeTrace(b.lastRun).versions.schemaVersion, 3);
  const encoded = encodeExperiment(mixed, true);
  const restored = decodeExperiment(encoded);
  assert.equal(restored.sourceSchema, 4);
  assert.equal(restored.a.workspace.snapshot.deployment?.engine, "llama.cpp");
  assert.equal(restored.b?.workspace.snapshot.deployment?.status, "idle");
  assert.equal(restored.b?.workspace.snapshot.allocations.length, 0);
  const trace = restored.b?.importedTrace;
  assert(trace && replayTrace(trace).ok);
  const raw = JSON.parse(encoded);
  const bad = structuredClone(raw);
  bad.rules.inference.sglang = "other";
  assert.throws(() => decodeExperiment(JSON.stringify(bad)), /rule reference/);
  const old = JSON.parse(encodeExperiment(project(createReferenceWorkspace())));
  old.a = raw.b;
  delete old.a.trace;
  assert.throws(() => decodeExperiment(JSON.stringify(old)), /Legacy project/);
  assert.throws(
    () =>
      decodeExperiment(
        encoded.replace('"schemaVersion": 4', '"schemaVersion": 4, "schemaVersion": 4'),
      ),
    /uplicate/,
  );
  const corrupted = structuredClone(trace);
  const observed = corrupted.expected.events.find((e) => e.type === "KV_CACHE_ESTIMATED");
  assert(observed);
  observed.after.kvBytes = 123;
  assert.equal(replayTrace(validateTrace(corrupted)).ok, false);
  shell.execute("service stop");
  shell.execute("engine set vllm");
  // A failed legacy command must roll its engine change back.
  assert.throws(() => shell.execute("ollama run gqa"), /linked operating system/);
  assert.equal(b.snapshot.deployment?.engine, "vllm");
});
test("P16-22: both four-point sweeps, deterministic reconstruction, strict rule and byte evidence", async () => {
  const reports: ReturnType<typeof readReviewReport>[] = [];
  for (const [engine, expected] of [
    ["vllm", ["ready", "failed", "failed", "failed"]],
    ["sglang", ["ready", "ready", "ready", "failed"]],
  ] as const) {
    const { ws } = prepare(engine);
    const plan = {
      kind: "llmlab-sweep",
      version: 2,
      projectSchema: 4,
      scene: "A",
      resourceRule: inferenceRules[engine],
      kvLayout: "f16-f16",
      axis: "context",
      values: [4496, 4497, 4500, 4501],
      budget: { maxPoints: 4 },
    };
    const result = await bindSweep(project(ws), JSON.stringify(plan), 0).run();
    assert.deepEqual(
      result.points.map((x) => x.status),
      expected,
    );
    const raw = reportObject(result);
    const verified = readReviewReport(JSON.stringify(raw));
    reports.push(verified);
    assert.equal(verified.version, 2);
    const corrupt = structuredClone(raw);
    const first = corrupt.points[0];
    assert(first.status !== "not-run" && first.kvBytes !== null);
    first.kvBytes++;
    assert.throws(() => readReviewReport(JSON.stringify(corrupt)));
    assert.equal(verified.baseline.settings.engine, engine);
    assert.equal(verified.plan.resourceRule, inferenceRules[engine]);
    assert.throws(() => readReviewReport(JSON.stringify({ ...raw, version: 1 })));
    assert.throws(
      () =>
        readReviewReport(
          JSON.stringify({
            ...raw,
            baseline: {
              ...raw.baseline,
              settings: { ...raw.baseline.settings, engineVersion: "v0" },
            },
          }),
        ),
      /Engine reference/,
    );
    assert.throws(
      () =>
        bindSweep(
          project(ws),
          JSON.stringify({ ...plan, axis: "gpuLayers", values: [1], budget: { maxPoints: 1 } }),
          0,
        ),
      /all|outside framework|gpuLayers/i,
    );
  }
  const separation = compareReports(reports[0], reports[1]);
  assert.match(separation.incompatible ?? "", /Different framework/);
  assert.equal(separation.firstNumericDifference, null);
  const row = separation.rows.find((r) => r.value === 4497);
  assert(row);
  const kv = row.measured.find((m) => m.name === "kvBytes");
  assert.deepEqual(kv, {
    name: "kvBytes",
    left: 591396864,
    right: 589430784,
    difference: null,
    reason: "different-framework-rules",
  });
});

test("P16-12/15/16/17: registered MQA and MHA, limits, independent reservation, faults and pause/replay", () => {
  for (const [engine, slotCount] of [
    ["vllm", 32],
    ["sglang", 17],
  ] as const) {
    const { ws, shell } = prepare(engine, 17);
    for (const [architecture, heads] of [
      ["mha", 32],
      ["gqa", 8],
      ["mqa", 1],
    ] as const) {
      const id = `fixture-${architecture}`;
      apply(ws, {
        type: "REGISTER_MODEL",
        metadata: {
          id,
          architecture,
          parameters: 4000000000,
          layers: 32,
          hidden: 4096,
          heads: 32,
          kvHeads: heads,
          headDim: 128,
          maxContext: 17,
        },
      });
      shell.execute(`model select ${id}`);
      const bounded = workspaceContextCapacity(ws.snapshot);
      assert.equal(bounded.status, "bounded");
      assert.equal(bounded.max.context, 17);
      assert.equal(bounded.next, null);
      const prior = ws.snapshot;
      assert.throws(() => shell.execute("config set context 18"));
      assert.deepEqual(ws.snapshot, prior);
      shell.execute("simulate");
      assert.equal(runEvidence(ws).kv, slotCount * 32 * heads * 128 * 4);
      shell.execute("service stop");
    }
    shell.execute("model select gqa");
    apply(ws, {
      type: "CREATE_DEVICE",
      device: { id: "peer", kind: "engine", name: "Other virtual service", enabled: true },
    });
    const reserved = {
      id: "peer-gpu",
      ownerId: "peer",
      deviceId: "gpu",
      kind: "MODEL_WEIGHTS",
      requestedBytes: 100,
      method: "analytical",
    } as const;
    apply(ws, { type: "ALLOCATE", allocations: [reserved] });
    shell.execute("fault add vram-pressure pressure gpu 500");
    shell.execute("simulate");
    const continuous = runEvidence(ws);
    assert.equal(continuous.margin, 8589934592 - 100 - 500 - continuous.required);
    shell.execute("service stop");
    assert.deepEqual(
      ws.snapshot.allocations.map((x) => x.id),
      ["peer-gpu"],
    );
    shell.execute("simulation start");
    shell.execute("simulation step");
    shell.execute("simulation pause");
    assert.equal(ws.snapshot.deployment?.status, "paused");
    assert.throws(() => shell.execute("config set context 16"));
    shell.execute("simulation resume");
    shell.execute("simulate");
    assert.deepEqual(runEvidence(ws), continuous);
    assert(ws.lastRun && replayTrace(makeTrace(ws.lastRun)).ok);
    shell.execute("service stop");
    for (const [command, event] of [
      ["fault add metadata-missing geometry model kvHeads", "MODEL_METADATA_MISSING"],
      ["fault add engine-conflict version engine v0.0.1", "ENGINE_PROFILE_CONFLICT"],
    ] as const) {
      shell.execute(command);
      shell.execute("simulate");
      assert.equal(ws.snapshot.deployment?.status, "failed");
      assert(ws.snapshot.deployment?.events.some((e) => e.type === event));
      assert.deepEqual(
        ws.snapshot.allocations.map((x) => x.id),
        ["peer-gpu"],
      );
      shell.execute("simulation reset");
      shell.execute(`fault remove ${command.split(" ")[3]}`);
    }
    apply(ws, { type: "UPDATE_DEVICE", target: "gpu", patch: { capacityBytes: 8000000100 } });
    const noFit = workspaceContextCapacity(ws.snapshot);
    assert.equal(noFit.status, "no-feasible-context");
    assert.equal(noFit.first.context, 1);
  }
});
