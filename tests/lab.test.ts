import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultConfig, GiB } from "../src/domain.ts";
import { Lab } from "../src/lab.ts";

test("steps compute and publish each simulation transition in order", () => {
  const lab = new Lab();

  assert.equal(lab.state.status, "idle");
  assert.equal(lab.events.length, 0);
  const validated = lab.step();
  assert.equal(validated?.type, "CONFIG_VALIDATED");
  assert.equal(validated.before.status, "idle");
  assert.equal(validated.after.status, "deploying");
  assert.equal(validated.after.model, null);

  const resolved = lab.step();
  assert.equal(resolved?.type, "MODEL_METADATA_RESOLVED");
  assert.equal(resolved.after.model?.kvHeads, 8);
  assert.equal(resolved.after.weightBytes, null);

  const weights = lab.step();
  assert.equal(weights?.type, "WEIGHTS_MEMORY_ESTIMATED");
  assert.equal(weights.after.weightBytes, 8_000_000_000);
  assert.equal(weights.after.kvBytes, null);

  const cache = lab.step();
  assert.equal(cache?.type, "KV_CACHE_ESTIMATED");
  assert.equal(cache.after.kvBytes, GiB / 2);
  assert.equal(cache.after.capacity, null);
  assert.equal(cache.diagnostic.category, "Analytical Estimate");

  const checked = lab.step();
  assert.equal(checked?.type, "RESOURCE_CHECK_COMPLETED");
  assert.equal(checked.after.capacity?.gpu.fits, true);
  assert.equal(checked.after.capacity.ram.fits, true);
  assert.deepEqual(checked.after.allocatedBytes, { gpu: 0, ram: 0 });
  assert.ok(checked.diagnostic.unknowns?.includes("Tokens/s"));

  const ready = lab.step();
  assert.equal(ready?.type, "SIMULATED_SERVICE_READY");
  assert.equal(ready.after.status, "ready");
  assert.deepEqual(ready.after.allocatedBytes, { gpu: 8_000_000_000 + GiB / 2, ram: 0 });
  assert.equal(lab.step(), undefined);
  const events = lab.events;
  for (const [index, event] of events.entries()) {
    assert.equal(event.mode, "Simulation");
    assert.equal(event.timestamp, index + 1);
    assert.equal(event.id, index + 1);
    assert.ok(event.source);
    assert.ok(event.target);
    if (index > 0) assert.deepEqual(event.before, events[index - 1].after);
  }
});

test("run pauses after the callback's step and resumes the same queue", () => {
  const lab = new Lab();
  const paused = lab.run((event) => {
    if (event.type === "MODEL_METADATA_RESOLVED") lab.pause();
  });
  assert.equal(paused.length, 2);
  assert.equal(lab.step()?.type, "WEIGHTS_MEMORY_ESTIMATED");
  const completed = lab.run();
  assert.deepEqual(completed.slice(0, 2), paused);
  assert.equal(completed.at(-1)?.type, "SIMULATED_SERVICE_READY");
  lab.restart();
  assert.deepEqual(lab.run(), completed);
});

test("config mutations commit atomically and reset restores an isolated snapshot", () => {
  const initial = { ...defaultConfig, context: 8192 };
  const lab = new Lab(initial);
  initial.context = 1;
  const baseline = lab.run();
  assert.equal(lab.config.context, 8192);
  const hardware = lab.config.hardware;
  hardware.vram = 0;
  assert.equal(lab.config.hardware.vram, 12 * GiB);

  assert.throws(() => lab.update({ context: 32_769, precision: "int8" }));
  assert.throws(() => lab.update({ model: "missing" }));
  assert.equal(lab.config.precision, "fp16");
  assert.deepEqual(lab.events, baseline);
  assert.equal(lab.state.status, "ready");
  baseline[0].after.status = "failed";
  assert.equal(lab.events[0].after.status, "deploying");

  lab.update({ context: 1024, hardware });
  hardware.vram = 12 * GiB;
  assert.equal(lab.config.hardware.vram, 0);
  assert.equal(lab.state.status, "idle");
  assert.deepEqual(lab.events, []);
  assert.equal(lab.run().at(-1)?.type, "GPU_MEMORY_EXCEEDED");

  const snapshot = { ...defaultConfig, context: 2048 };
  lab.reset(snapshot);
  snapshot.context = 1;
  assert.equal(lab.config.context, 2048);
  assert.equal(lab.state.status, "idle");
  lab.reset();
  assert.equal(lab.config.context, 8192);
  assert.equal(lab.run().at(-1)?.after.kvBytes, GiB);
});

test("incomplete cloned snapshots never replace configuration, history or pending work", () => {
  const snapshot = structuredClone(defaultConfig);
  Object.defineProperty(snapshot, "context", { enumerable: false });
  assert.throws(() => new Lab(snapshot), /Missing field: context/);

  const lab = new Lab();
  lab.step();
  const prior = lab.events;
  assert.throws(() => lab.reset(snapshot), /Missing field: context/);
  const hardware = lab.config.hardware;
  Object.defineProperty(hardware, "ram", { enumerable: false });
  assert.throws(() => lab.update({ hardware, context: 1024 }), /Missing field: ram/);
  assert.deepEqual(lab.config, defaultConfig);
  assert.deepEqual(lab.events, prior);
  assert.equal(lab.step()?.type, "MODEL_METADATA_RESOLVED");
});

test("capacity failures report both pools and never reserve a partial allocation", () => {
  for (const scenario of [
    { vram: GiB, ram: 24 * GiB, failures: ["GPU_MEMORY_EXCEEDED"] },
    { vram: 12 * GiB, ram: GiB, failures: ["SYSTEM_MEMORY_EXCEEDED"] },
    { vram: GiB, ram: GiB, failures: ["GPU_MEMORY_EXCEEDED", "SYSTEM_MEMORY_EXCEEDED"] },
  ]) {
    const { vram, ram, failures } = scenario;
    const lab = new Lab({
      ...defaultConfig,
      hardware: { ...defaultConfig.hardware, vram, ram },
      gpuLayers: 16,
    });
    const events = lab.run();
    assert.deepEqual(
      events.slice(5).map((event) => event.type),
      failures,
    );
    const requiredBytes = 4_000_000_000 + GiB / 4;
    assert.deepEqual(lab.state.capacity, {
      gpu: { requiredBytes, availableBytes: vram, fits: vram >= requiredBytes },
      ram: { requiredBytes, availableBytes: ram, fits: ram >= requiredBytes },
    });
    assert.deepEqual(events.at(-1)?.diagnostic.inputs, lab.state.capacity);
    assert.deepEqual(lab.state.allocatedBytes, { gpu: 0, ram: 0 });
    assert.equal(lab.state.status, "failed");
  }
});

test("virtual files are inert, scoped to the Lab, and retained when a run resets", () => {
  const lab = new Lab();
  const text = '{"context":8192,"parallel":2}';
  lab.files.write("config.json", text);
  assert.equal(lab.run().at(-1)?.after.kvBytes, GiB / 2);
  lab.reset();
  assert.equal(lab.files.read("config.json"), text);
  assert.deepEqual(new Lab().files.list(), []);
});
