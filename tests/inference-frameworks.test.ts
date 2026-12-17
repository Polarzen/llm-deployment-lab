import assert from "node:assert/strict";
import { test } from "node:test";
import { assertSettings } from "../src/deployment.ts";
import {
  frameworkCatalog,
  frameworkKv,
  frameworkLimits,
  isSimulationEngine,
  tokenBudget,
} from "../src/inference-frameworks.ts";
import { workspaceModels } from "../src/model-registry.ts";

const model = workspaceModels.find((item) => item.id === "gqa")!;
const settings = {
  engineDeviceId: "engine",
  modelDeviceId: "model",
  model: "gqa",
  context: 4497,
  parallel: 1,
  gpuLayers: 32,
  precision: "fp16",
} as const;

test("P16-01/05/06: six candidates, exact four IDs, and three independent configuration constraints", () => {
  assert.equal(frameworkCatalog.length, 6);
  assert.deepEqual(
    frameworkCatalog.filter((row) => isSimulationEngine(row.id)).map((row) => row.id),
    ["llama.cpp", "ollama", "vllm", "sglang"],
  );
  for (const engine of ["llama.cpp", "ollama", "vllm", "sglang"] as const)
    assertSettings({ ...settings, engine });
  for (const id of ["", "vLLM", "DeepInfer", "deepinfer", "tensorrt-llm", "other"]) {
    assert.equal(isSimulationEngine(id), false);
    assert.throws(() => assertSettings({ ...settings, engine: id as "vllm" }));
  }
  assert.deepEqual(
    frameworkLimits(
      { ...settings, engine: "vllm", gpuLayers: 7, precision: "int8" },
      model,
      "q8_0-f16",
    ).map((p) => p.field),
    ["gpuLayers", "precision", "kvLayout"],
  );
});

test("P16-10/11/13: round independently, not over combined requests; verified byte totals", () => {
  for (const [context, blocks] of [
    [1, 1],
    [15, 1],
    [16, 1],
    [17, 2],
    [4097, 257],
  ] as const) {
    for (const parallel of [1, 2]) {
      const v = frameworkKv("vllm", { context, parallel }, model);
      assert.equal(v.slots, blocks * 16 * parallel);
      assert.equal(v.blocksPerSequence, blocks);
      assert.equal(v.paddingSlots, (16 * blocks - context) * parallel);
      const s = frameworkKv("sglang", { context, parallel }, model);
      assert.equal(s.slots, context * parallel);
      assert.equal(s.paddingSlots, 0);
    }
  }
  const v = frameworkKv("vllm", settings, model);
  const s = frameworkKv("sglang", settings, model);
  assert.equal(v.kvBytes, 591396864);
  assert.equal(s.kvBytes, 589430784);
  assert.equal(v.kvBytes - s.kvBytes, 1966080);
  assert.deepEqual(
    [null, 7999999999, 8000000000, 8589934592].map((a) => tokenBudget(a, 8000000000, 131072)),
    [
      { status: "unknown", slots: null },
      { status: "weights-exceed", slots: null },
      { status: "known", slots: 0 },
      { status: "known", slots: 4500 },
    ],
  );
  assert.throws(
    () => frameworkKv("vllm", { context: Number.MAX_SAFE_INTEGER, parallel: 2 }, model),
    RangeError,
  );
});
