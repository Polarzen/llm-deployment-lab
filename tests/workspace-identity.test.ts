import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_ADAPTER_BUDGET,
  defaultAdapterPlan,
  estimateAdapterMemory,
} from "../src/adapter-memory.ts";
import { compareDiagnosis, poolStatus } from "../src/deployment-diagnosis.ts";
import { workspaceModels } from "../src/model-registry.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import type { Action } from "../src/workspace.ts";
import {
  deviceLabels,
  deviceOptionLabels,
  modelOptions,
  parameterScale,
} from "../src/workspace-identity.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

type Input<T = Action> = T extends Action ? Omit<T, "id" | "source"> : never;
function fixture() {
  const workspace = createReferenceWorkspace();
  const shell = new WorkspaceShell(workspace);
  const act = (action: Input) => {
    const result = workspace.dispatch({ ...action, id: "example", source: "GUI" });
    assert(result.ok, JSON.stringify(result));
  };
  return { workspace, act, run: (command: string) => shell.execute(command) };
}

test("P14-01..03 display identity is stable across order and cropping", () => {
  const devices = [
    { id: "G", name: "GPU" },
    { id: "g", name: " gPu " },
    { id: "x".repeat(80), name: "中".repeat(120) },
    { id: `${"z".repeat(74)}xxxxxx`, name: `${"中".repeat(60)}A${"中".repeat(59)}` },
    { id: "model-A-123456", name: "本地模型" },
    { id: "model-B-123456", name: "本地模型" },
    { id: "fake", name: "[123456#1] 本地模型" },
    { id: "G-1", name: "GPU" },
    { id: "f", name: "RAM" },
  ];
  const labels = deviceLabels(devices);
  assert.deepEqual(deviceLabels([...devices].reverse()), labels);
  assert.equal(labels.get("f"), "RAM");
  assert.equal(
    new Set([...labels.values()].map((s) => s.toLowerCase().replace(/\s/g, ""))).size,
    devices.length,
  );
  assert.match(labels.get("model-B-123456") ?? "", /^\[123456#2\]/);
  assert([...labels.values()].every((s) => s.length < 25));
});
test("P14-12..13 active simulation context follows accepted actions only", () => {
  const { workspace: w, act, run } = fixture();
  act({ type: "UPDATE_DEVICE", target: "ram", patch: { capacityBytes: 2 ** 32 } });
  run("config set context 8192");
  act({ type: "STEP_SIMULATION" });
  const epoch = w.runEpoch;
  for (const type of [
    "STEP_SIMULATION",
    "RESUME_SIMULATION",
    "TICK_SIMULATION",
    "PAUSE_SIMULATION",
  ] as const)
    act({ type });
  assert.equal(w.runEpoch, epoch);
  act({ type: "RESET_SIMULATION" });
  assert.equal(w.diagnoses.length, 0);
  run("simulate");
  const first = w.runEpoch;
  run("llama-server --model /models/gqa.gguf -c 4096 --gpu-layers 0");
  assert.equal(w.runEpoch, first + 1);
  assert.deepEqual(
    w.diagnoses.map((r) => [r.serial, r.events.at(-1)?.id, r.events.at(-1)?.type]),
    [
      [1, 6, "GPU_MEMORY_EXCEEDED"],
      [2, 6, "SYSTEM_MEMORY_EXCEEDED"],
    ],
  );
  assert.equal(w.diagnoses[1].accounts[1].margin, -4241903616);
  assert.throws(() => run("llama-server --invalid"), /UNKNOWN_ARGUMENT/);
  assert.equal(w.runEpoch, first + 1);
  assert.equal(w.diagnoses.length, 2);
});
test("P14-14 pool state depends on real evidence and preserves the raw event", () => {
  const { workspace: w, act, run } = fixture();
  act({ type: "UPDATE_DEVICE", target: "gpu", patch: { capacityBytes: 9073741824 } });
  run("config set context 8192");
  run("simulate");
  const [gpu, ram] = w.diagnoses[0].accounts;
  assert.equal(poolStatus(gpu, false), "恰满");
  assert.equal(ram.weights, 0);
  assert.match(poolStatus({ ...gpu, unavailable: true }, false), /设备不可用/);
  assert.match(poolStatus({ ...gpu, result: undefined }, false), /未检查/);
  assert.match(poolStatus({ ...gpu, pool: "storage" }, true), /文件大小/);
  run("service stop");
  run("config set gpuLayers 0");
  act({ type: "DISCONNECT_DEVICES", target: "has-gpu" });
  run("simulate");
  const unbound = w.diagnoses[1].accounts[0];
  assert.equal(unbound.result?.availableBytes, 0);
  assert.equal(unbound.margin, null);
  assert.match(poolStatus(unbound, false), /未挂载/);
});
test("P14-15..16 latch removals including subsequent loss of a shared dependency", () => {
  for (const shared of [false, true]) {
    const { workspace: w, act, run } = fixture();
    act({ type: "UPDATE_DEVICE", target: "ram", patch: { capacityBytes: 2 ** 32 } });
    run("config set gpuLayers 0");
    run("simulate");
    act({ type: "DISCONNECT_DEVICES", target: "has-gpu" });
    if (shared) {
      act({ type: "DELETE_DEVICE", target: "gpu" });
      act({
        type: "CREATE_DEVICE",
        device: { id: "gpu", name: "gpu", kind: "gpu", enabled: true, capacityBytes: 2 ** 33 },
      });
      act({ type: "DISCONNECT_DEVICES", target: "has-cpu" });
      act({
        type: "CONNECT_DEVICES",
        connection: { id: "has-cpu", kind: "CONTAINS", from: "host", to: "cpu" },
      });
    }
    act({
      type: "CONNECT_DEVICES",
      connection: {
        id: shared ? "has-gpu" : "replacement",
        kind: "CONTAINS",
        from: "host",
        to: "gpu",
      },
    });
    run("simulate");
    const [a, b] = w.diagnoses;
    assert(a.stale);
    const [gpu, ram] = compareDiagnosis(a, b).differences;
    assert.equal(gpu.delta, null);
    assert.equal(gpu.capacity, null);
    assert.equal(ram.delta, shared ? null : 0);
    assert.equal(ram.capacity, shared ? null : 0);
    assert.deepEqual([a.accounts[1].margin, b.accounts[1].margin], [-4241903616, -4241903616]);
    assert.equal(compareDiagnosis({ ...a, limited: true }, b).differences[1].capacity, null);
    assert.equal(compareDiagnosis({ ...a, checkRule: undefined }, b).differences[1].delta, null);
  }
});
test("P14-21..22 model identity and parameter basis", () => {
  const custom = [
    "本地模型",
    "local-7.5b",
    "local-8b",
    "verylong-name-aaaaa-end",
    "verylong-name-bbbbb-end",
  ].map((id) => ({ id, parameters: 7500000000 }));
  const entries = modelOptions([...workspaceModels, ...custom]);
  assert.deepEqual(
    entries.map((e) => e.id),
    [...workspaceModels, ...custom].map((e) => e.id),
  );
  assert.equal(new Set(entries.map((e) => e.label)).size, entries.length);
  assert(entries.every((e) => e.label.endsWith("B")));
  assert(entries.some((e) => e.label === "Qwen3-0.6B" && e.parameters === 751632384));
  assert(entries.some((e) => e.label === "本地模型 · 7.5B"));
  assert(!entries.some((e) => /8b.*7\.5B/i.test(e.label)));
  assert.equal(parameterScale(1), "0.000000001B");
  for (const [id, scale] of [
    ["wide-gqa-v1", "约 5.8B"],
    ["small-mha-v1", "约 0.000484B"],
  ] as const) {
    for (const method of ["lora", "qlora"] as const) {
      const plan = { ...defaultAdapterPlan(id, method), rank: 4, lastLayer: 1 };
      const r = estimateAdapterMemory(id, plan, DEFAULT_ADAPTER_BUDGET);
      assert.equal(parameterScale(r.base.baseParameters), scale);
    }
  }
});

test("final option captions distinguish literal status and genuine disabled status", () => {
  const devices = [
    { id: "cpu-alpha-123456", name: "CPU", enabled: false },
    { id: "cpu-beta-123456", name: "CPU（禁用）", enabled: true },
    { id: "cpu-charlie", name: "[cpu]", enabled: true },
  ];
  const labels = deviceOptionLabels(devices);
  assert.notEqual(labels.get(devices[0].id), labels.get(devices[1].id));
  assert.match(labels.get(devices[0].id) ?? "", /^\[.*\] CPU（禁用）$/u);
  assert.deepEqual(deviceOptionLabels([...devices].reverse()), labels);
  assert(
    deviceOptionLabels(devices.map((d) => ({ ...d, enabled: true })))
      .get(devices[0].id)
      ?.includes("CPU"),
  );
});
