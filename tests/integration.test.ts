import assert from "node:assert/strict";
import test from "node:test";
import { legion } from "../examples/legion.ts";
import { defaultConfig, GiB } from "../src/domain.ts";
import { Lab } from "../src/lab.ts";
import { Shell } from "../src/shell.ts";

test("Simulation | Legion: shell context crosses the GPU limit, API resize restores readiness", () => {
  const lab = new Lab({ ...defaultConfig, hardware: legion });
  const shell = new Shell(lab);
  assert.equal(lab.run().at(-1)?.type, "SIMULATED_SERVICE_READY");
  assert.equal(lab.state.kvBytes, GiB / 2);
  assert.equal(lab.state.allocatedBytes.gpu, 8_000_000_000 + GiB / 2);
  shell.execute("config set context 8192");
  assert.equal(lab.run().at(-1)?.type, "GPU_MEMORY_EXCEEDED");
  assert.equal(lab.state.kvBytes, GiB);
  const failed = lab.events;
  const snapshot = lab.config;
  assert.throws(() => shell.execute("llama-server -m virtual-model.gguf -ngl 0 -c 32769"));
  assert.deepEqual(lab.config, snapshot);
  assert.deepEqual(lab.events, failed);
  lab.update({ hardware: { ...legion, vram: 12 * GiB } });
  const hardware = JSON.parse(shell.execute("hardware show").split("\n").slice(1).join("\n"));
  assert.equal(hardware.vram, 12 * GiB);
  const summary = shell.execute("simulate");
  assert.match(summary, /SIMULATED_SERVICE_READY/);
  assert.ok(summary.includes(`GPU ${8_000_000_000 + GiB} / ${12 * GiB}`));
  lab.reset(snapshot);
  assert.deepEqual(lab.run(), failed);
});

test("Simulation | the exact byte limit fits and changing it by one byte invalidates the run", () => {
  const bytes = 8_000_000_000 + GiB / 2;
  const lab = new Lab({ ...defaultConfig, hardware: { ...legion, vram: bytes } });
  assert.equal(lab.run().at(-1)?.type, "SIMULATED_SERVICE_READY");
  lab.update({ hardware: { ...legion, vram: bytes - 1 } });
  assert.equal(lab.state.allocatedBytes.gpu, 0);
  assert.equal(lab.run().at(-1)?.type, "GPU_MEMORY_EXCEEDED");
});

test("Simulation | Legion: uniform INT8 changes weights only, parallel CPU requests exhaust RAM", () => {
  const lab = new Lab({ ...defaultConfig, hardware: legion });
  const shell = new Shell(lab);
  shell.execute("llama-server -m virtual-model.gguf -ngl 32 -c 8192");
  assert.equal(lab.run().at(-1)?.type, "GPU_MEMORY_EXCEEDED");
  shell.execute("config set precision int8");
  assert.equal(lab.run().at(-1)?.type, "SIMULATED_SERVICE_READY");
  assert.equal(lab.state.weightBytes, 4_000_000_000);
  assert.equal(lab.state.kvBytes, GiB);
  shell.execute("model select dense");
  shell.execute("config set gpuLayers 0");
  assert.equal(lab.run().at(-1)?.type, "SIMULATED_SERVICE_READY");
  assert.equal(lab.state.allocatedBytes.ram, 4_000_000_000 + 4 * GiB);
  shell.execute("config set parallel 4");
  assert.equal(lab.run().at(-1)?.type, "SYSTEM_MEMORY_EXCEEDED");
  assert.equal(lab.state.capacity?.ram.requiredBytes, 4_000_000_000 + 16 * GiB);
  assert.deepEqual(lab.state.allocatedBytes, { gpu: 0, ram: 0 });
});
