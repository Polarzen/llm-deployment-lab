import assert from "node:assert/strict";
import test from "node:test";
import { queryContextCapacity } from "../src/context-capacity.ts";
import { defaultConfig, GiB, models } from "../src/domain.ts";
import type { Fault, FaultRun } from "../src/faults.ts";
import type { Phase3KvProfile } from "../src/lab.ts";
import { Lab } from "../src/lab.ts";

const model = models.find((m) => m.id === "gqa");
assert.ok(model);
const config = {
  ...defaultConfig,
  model: model.id,
  context: 8192,
  hardware: { ...defaultConfig.hardware, vram: 8 * GiB, ram: 16 * GiB, storage: null },
};
const targets = { engine: "engine", model: "model", gpu: "gpu", ram: "ram" };
const pressure = (bytes: number): FaultRun => ({
  targets,
  engineVersion: "v1.1.1",
  plan: [
    { id: "pressure", kind: "vram-pressure", duration: "run", target: "gpu", enabled: true, bytes },
  ],
});
const profile = (layout: Phase3KvProfile["layout"]): Phase3KvProfile => ({
  layout,
  basis: "synthetic-equal-width-full-window",
});
const check = (context: number, kvProfile: Phase3KvProfile, faultRun?: FaultRun) => {
  const lab = new Lab({ ...config, context }, [model], undefined, faultRun, kvProfile);
  lab.run();
  return lab.state;
};
test("P3-06: bisection N and N+1 independently run through the Lab queue", () => {
  for (const [layout, n, headroom, deficit] of [
    ["f16-f16", 4500, 110592, 20480],
    ["q8_0-f16", 5878, 65536, 34816],
    ["q8_0-q8_0", 8472, 12288, 57344],
  ] as const) {
    const kvProfile = profile(layout);
    const result = queryContextCapacity({ config, model, storageFileBytes: null, kvProfile });
    assert.equal(result.status, "bounded");
    if (result.status !== "bounded") return assert.fail("Expected capacity bound");
    assert.equal(result.scope, "memory-only");
    assert.equal(result.max.context, n);
    assert.equal(result.next?.context, n + 1);
    assert.deepEqual(result.limitedBy, ["gpu"]);
    assert.equal(
      result.max.capacity.gpu.availableBytes - result.max.capacity.gpu.requiredBytes,
      headroom,
    );
    assert.equal(
      (result.next?.capacity.gpu.requiredBytes ?? 0) -
        (result.next?.capacity.gpu.availableBytes ?? 0),
      deficit,
    );
    assert.equal(check(n, kvProfile).status, "ready");
    assert.equal(check(n + 1, kvProfile).status, "failed");
    assert.deepEqual(check(n, kvProfile).capacity, result.max.capacity);
    assert.deepEqual(check(n + 1, kvProfile).capacity, result.next?.capacity);
  }
});
test("P3-07: real queue pressure moves the limit only after the one-byte failure", () => {
  const kvProfile = profile("q8_0-q8_0");
  for (const [bytes, n, slack] of [
    [12288, 8472, 0],
    [12289, 8471, -1],
    [0, 8472, 12288],
  ] as const) {
    const faultRun = bytes ? pressure(bytes) : undefined;
    const result = queryContextCapacity({
      config,
      model,
      storageFileBytes: null,
      kvProfile,
      faultRun,
    });
    assert.equal(result.status, "bounded");
    if (result.status !== "bounded") return assert.fail("Expected capacity bound");
    assert.equal(result.max.context, n);
    const gpu = check(8472, kvProfile, faultRun).capacity?.gpu;
    assert.ok(gpu);
    assert.equal(gpu.availableBytes - gpu.requiredBytes, slack);
  }
});
test("P3-09: non-memory blockers remain distinct and no context stays distinct from model limit", () => {
  const baseFault = { id: "fault", duration: "run", enabled: true } as const;
  const cases: [Fault, string][] = [
    [{ ...baseFault, kind: "gpu-unavailable", target: "gpu" }, "gpu-unavailable"],
    [
      { ...baseFault, kind: "engine-conflict", target: "engine", version: "v0.0.1" },
      "engine-conflict",
    ],
    [
      { ...baseFault, kind: "metadata-missing", target: "model", field: "kvHeads" },
      "metadata-missing",
    ],
  ];
  for (const [fault, reason] of cases) {
    const value = queryContextCapacity({
      config,
      model,
      storageFileBytes: null,
      faultRun: { targets, engineVersion: "v1.1.1", plan: [fault] },
    });
    assert.equal(value.status, "indeterminate");
    if (value.status === "indeterminate") assert.equal(value.reason, reason);
  }
  assert.equal(
    queryContextCapacity({
      config: { ...config, hardware: { ...config.hardware, vram: 1 } },
      model,
      storageFileBytes: null,
    }).status,
    "no-feasible-context",
  );
  const capped = queryContextCapacity({
    config,
    model: { ...model, maxContext: 30 },
    storageFileBytes: null,
  });
  if (capped.status !== "bounded") return assert.fail("Expected model bound");
  assert.deepEqual(capped.limitedBy, ["model-limit"]);
  assert.equal(capped.max.context, 30);
  assert.equal(capped.next, null);
  const storage = queryContextCapacity({
    config: { ...config, hardware: { ...config.hardware, storage: 41 } },
    model,
    storageFileBytes: 42,
  });
  assert.equal(storage.status, "indeterminate");
  if (storage.status === "indeterminate") assert.equal(storage.reason, "storage-capacity");
});

test("bounded search matches a small independent exhaustive two-pool calculation", () => {
  // 3 layers, 32 wide, FP16 5 parameters = 10 B weights.
  // Q8_0 K and V are each 34 B per layer and token: 204 B in total at parallel=1.
  const small = {
    ...model,
    parameters: 5,
    layers: 3,
    heads: 1,
    kvHeads: 1,
    headDim: 32,
    hidden: 32,
    maxContext: 8,
  };
  const kvProfile = profile("q8_0-q8_0");
  for (const gpuLayers of [0, 1, 3])
    for (const parallel of [1, 2, 3]) {
      const totalAtThree = 204 * parallel * 3;
      const gpuAtThree =
        Math.floor((10 * gpuLayers) / 3) + Math.floor((totalAtThree * gpuLayers) / 3);
      const ramAtThree = 10 + totalAtThree - gpuAtThree;
      for (const diff of [-1, 0, 1]) {
        const g = gpuAtThree === 0 ? 0 : gpuAtThree + diff;
        const r = ramAtThree === 0 ? 0 : ramAtThree + diff;
        const testing = {
          ...config,
          context: 1,
          gpuLayers,
          parallel,
          hardware: { ...config.hardware, vram: g, ram: r },
        };
        const pass: number[] = [];
        for (let n = 1; n <= 8; n++) {
          const total = 204 * parallel * n;
          const gpu = Math.floor((10 * gpuLayers) / 3) + Math.floor((total * gpuLayers) / 3);
          const ram = 10 + total - gpu;
          if (gpu <= g && ram <= r) pass.push(n);
        }
        const out = queryContextCapacity({
          config: testing,
          model: small,
          storageFileBytes: null,
          kvProfile,
        });
        assert.equal(out.status === "bounded" ? out.max.context : 0, pass.at(-1) ?? 0);
        if (gpuLayers === 1 && diff === 0 && out.status === "bounded") {
          assert.deepEqual(out.limitedBy, ["gpu", "ram"]);
        }
      }
    }
});
