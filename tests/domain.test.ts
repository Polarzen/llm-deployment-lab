import assert from "node:assert/strict";
import { test } from "node:test";
import { legion, legionName } from "../examples/legion.ts";
import {
  allocate,
  type Config,
  defaultConfig,
  GiB,
  kvBytes,
  models,
  parseModel,
  validate,
  weightBytes,
} from "../src/domain.ts";

test("synthetic MHA and GQA fixtures normalize into model profiles", () => {
  assert.deepEqual(
    models.map(({ id, architecture, kvHeads }) => [id, architecture, kvHeads]),
    [
      ["dense", "mha", 32],
      ["gqa", "gqa", 8],
    ],
  );
  for (const model of models) {
    assert.deepEqual(parseModel(model), model);
    assert.equal(model.parameters, 4_000_000_000);
    assert.equal(model.layers, 32);
    assert.equal(model.maxContext, 32_768);
  }
});

test("model parser distinguishes missing, unsupported, and invalid metadata", () => {
  const model = validate(defaultConfig);
  const { kvHeads, ...missing } = model;
  assert.throws(() => parseModel(missing), { code: "MODEL_METADATA_MISSING", message: /kvHeads/ });
  assert.throws(() => parseModel({ ...model, architecture: "nonexistent" }), {
    code: "UNSUPPORTED_MODEL_ARCHITECTURE",
  });
  assert.throws(() => parseModel({ ...model, architecture: "mla" }), {
    code: "INVALID_MODEL_METADATA",
  });
  for (const invalid of [
    { ...model, kvHeads: kvHeads + 1 },
    { ...model, architecture: "mha" },
    { ...model, hidden: 1 },
    { ...model, extra: true },
    { ...model, parameters: "4000000000" },
    { ...model, layers: 0 },
  ]) {
    assert.throws(() => parseModel(invalid), { code: "INVALID_MODEL_METADATA" });
  }
});

test("capacity values use exact GiB and the Legion hardware is an optional reference", () => {
  assert.equal(GiB, 1_073_741_824);
  assert.equal(defaultConfig.hardware.vram, 12_884_901_888);
  assert.equal(defaultConfig.hardware.ram, 25_769_803_776);
  assert.equal(legionName, "Legion R9000P 2023");
  assert.equal(legion.vram, 8_589_934_592);
  assert.equal(legion.ram, 17_179_869_184);
  assert.equal(legion.storage, null);
  assert.equal(validate({ ...defaultConfig, hardware: legion }).id, "gqa");
  assert.equal(
    validate({
      ...defaultConfig,
      hardware: { ...legion, vram: 0, storage: GiB },
      gpuLayers: 0,
    }).id,
    "gqa",
  );
});

test("config validation checks all fields, integer bounds, and model limits", () => {
  const hardware = defaultConfig.hardware;
  const invalid: (Config | (Config & { extra: boolean }))[] = [
    { ...defaultConfig, extra: true },
    { ...defaultConfig, model: " " },
    { ...defaultConfig, context: -1 },
    { ...defaultConfig, context: 1.25 },
    { ...defaultConfig, parallel: 0 },
    { ...defaultConfig, parallel: Number.MAX_SAFE_INTEGER + 1 },
    { ...defaultConfig, gpuLayers: 33 },
    { ...defaultConfig, hardware: { ...hardware, cpu: "" } },
    { ...defaultConfig, hardware: { ...hardware, gpu: "" } },
    { ...defaultConfig, hardware: { ...hardware, os: "" } },
    { ...defaultConfig, hardware: { ...hardware, vram: 0.5 } },
    { ...defaultConfig, hardware: { ...hardware, ram: -1 } },
    { ...defaultConfig, hardware: { ...hardware, storage: Infinity } },
  ];
  for (const config of invalid) {
    assert.throws(() => validate(config), { code: "INVALID_ENGINE_ARGUMENT" });
  }
  const extraHardwareField = { ...hardware, extra: true };
  assert.throws(() => validate({ ...defaultConfig, hardware: extraHardwareField }), {
    code: "INVALID_ENGINE_ARGUMENT",
  });
  assert.throws(() => validate({ ...defaultConfig, model: "missing" }), {
    code: "MODEL_METADATA_MISSING",
  });
  assert.throws(() => validate({ ...defaultConfig, context: 32_769 }), {
    code: "CONTEXT_LIMIT_EXCEEDED",
  });
  const unsupported = { ...defaultConfig, precision: "int4" };
  assert.throws(() => validate(unsupported as Config), { code: "UNSUPPORTED_QUANTIZATION" });
  assert.equal(validate({ ...defaultConfig, context: 32_768 }).id, "gqa");
  assert.throws(() => validate({ ...defaultConfig, parallel: 65_537 }), {
    code: "INVALID_ENGINE_ARGUMENT",
    message: /parallel/,
  });
  const maxConfig = { ...defaultConfig, model: "dense", context: 32_768, parallel: 65_536 };
  const maxModel = validate(maxConfig);
  const maxKv = kvBytes(maxConfig, maxModel);
  assert.equal(maxKv, 2 ** 50);
  assert.deepEqual(allocate(maxConfig, maxModel, weightBytes(maxConfig, maxModel), maxKv), {
    gpu: 2 ** 50 + 8_000_000_000,
    ram: 0,
  });
});

test("synthetic weight precision changes weights while the KV cache stays FP16", () => {
  const model = validate(defaultConfig);
  const int8: Config = { ...defaultConfig, precision: "int8" };
  assert.equal(weightBytes(defaultConfig, model), 8_000_000_000);
  assert.equal(weightBytes(int8, model), 4_000_000_000);
  assert.equal(kvBytes(int8, model), GiB / 2);
});

test("KV cache reflects MHA/GQA geometry, context, and concurrent requests", () => {
  const gqa = validate(defaultConfig);
  const denseConfig = { ...defaultConfig, model: "dense" };
  const dense = validate(denseConfig);
  assert.equal(kvBytes(defaultConfig, gqa), GiB / 2);
  assert.equal(kvBytes(denseConfig, dense), 2 * GiB);
  assert.equal(kvBytes({ ...defaultConfig, context: 8192 }, gqa), GiB);
  assert.equal(kvBytes({ ...defaultConfig, parallel: 3 }, gqa), (3 * GiB) / 2);
});

test("GPU and RAM receive layer-proportional demand independently of capacity", () => {
  const config = { ...defaultConfig, hardware: { ...legion, vram: 0, ram: 0 } };
  const model = validate(config);
  const weights = weightBytes(config, model);
  const kv = kvBytes(config, model);
  const total = weights + kv;
  assert.deepEqual(allocate(config, model, weights, kv), { gpu: total, ram: 0 });
  assert.deepEqual(allocate({ ...config, gpuLayers: 0 }, model, weights, kv), {
    gpu: 0,
    ram: total,
  });
  assert.deepEqual(allocate({ ...config, gpuLayers: 8 }, model, weights, kv), {
    gpu: total / 4,
    ram: (3 * total) / 4,
  });
  assert.deepEqual(allocate({ ...config, gpuLayers: 2 }, { ...model, layers: 3 }, 10, 9), {
    gpu: 12,
    ram: 7,
  });
});

test("estimates reject overflow and the layer split stays exact near the byte limit", () => {
  const model = validate(defaultConfig);
  const max = Number.MAX_SAFE_INTEGER;
  assert.deepEqual(allocate({ ...defaultConfig, gpuLayers: 2 }, { ...model, layers: 3 }, max, 0), {
    gpu: 6_004_799_503_160_660,
    ram: 3_002_399_751_580_331,
  });
  assert.throws(() => weightBytes(defaultConfig, { ...model, parameters: max }), {
    code: "RESOURCE_ESTIMATE_OVERFLOW",
  });
  assert.throws(() => kvBytes({ ...defaultConfig, parallel: max }, model), {
    code: "RESOURCE_ESTIMATE_OVERFLOW",
  });
  assert.throws(() => allocate(defaultConfig, model, max, 1), {
    code: "RESOURCE_ESTIMATE_OVERFLOW",
  });
});
