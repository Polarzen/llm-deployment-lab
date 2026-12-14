import assert from "node:assert/strict";
import { test } from "node:test";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import {
  availableBytes,
  describeManifest,
  manifestExercise,
  tensorPayload,
} from "../src/resource-evidence.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

test("GGML layout uses 32 values with separate scale and payload bytes", () => {
  // 2 blocks / row, 3 rows: Q4_0 uses 2 + 16 bytes; Q8_0 uses 2 + 32 bytes.
  assert.equal(tensorPayload({ shape: [64, 3], encoding: "Q4_0" }).bytes, 108);
  assert.equal(tensorPayload({ shape: [64, 3], encoding: "Q8_0" }).bytes, 204);
  assert.throws(() => tensorPayload({ shape: [48, 2], encoding: "Q4_0" }), /divisible/);
  assert.throws(() => tensorPayload({ shape: [33, 2], encoding: "Q8_0" }), /divisible/);
  assert.equal(tensorPayload({ shape: [64, 3], encoding: "Q5_K" }).confidence, "Unknown");
  assert.throws(
    () => tensorPayload({ shape: [Number.MAX_SAFE_INTEGER, 3], encoding: "FP16" }),
    /safe integer range/,
  );
});

test("mixed tensor payload does not imply file size; explicit synthetic alignment is independent", () => {
  const tensors = [
    { shape: [64, 3], encoding: "Q4_0" },
    { shape: [32, 2], encoding: "Q8_0" },
    { shape: [3, 2], encoding: "FP16" },
  ];
  const evidence = describeManifest({ complete: true, tensors });
  assert.equal(evidence.encodedTensors.bytes, 188); // 108 + 68 + 12
  assert.equal(evidence.containerFile.confidence, "Unknown");
  const synthetic = describeManifest({
    complete: true,
    tensors,
    synthetic: { headerBytes: 77, alignment: 32 },
  });
  assert.equal(synthetic.containerFile.bytes, 352); // 96 + 128 + 96 + 32
  assert.equal(describeManifest({ complete: false, tensors }).encodedTensors.bytes, null);
  assert.throws(
    () =>
      describeManifest({ complete: true, tensors, synthetic: { headerBytes: 77, alignment: 24 } }),
    /power of two/,
  );
});

test("E06: stable manifest exercise separates layout, alignment, and missing information", () => {
  const a = manifestExercise("Q4_0");
  const b = manifestExercise("Q8_0");
  assert.deepEqual(
    a.manifest.tensors.map((row) => row.shape),
    b.manifest.tensors.map((row) => row.shape),
  );
  assert.equal(a.evidence.encodedTensors.bytes, 120); // 2 × 3 × 18 + 6 × 2
  assert.equal(b.evidence.encodedTensors.bytes, 216); // 2 × 3 × 34 + 6 × 2
  assert.equal(a.evidence.containerFile.bytes, 256); // 96 + 128 + 32
  assert.equal(b.evidence.containerFile.bytes, 352); // 96 + 224 + 32
  for (const selection of ["incomplete", "unsupported"] as const) {
    const result = manifestExercise(selection);
    assert.equal(result.evidence.encodedTensors.confidence, "Unknown");
    assert.equal(result.evidence.encodedTensors.bytes, null);
    assert.equal(result.evidence.containerFile.bytes, null);
  }
});

test("pool budgets subtract reserved and other use exactly, with no hidden clipping", () => {
  assert.equal(availableBytes(100, 20, 17), 63);
  assert.equal(availableBytes(100, 20, 80), 0);
  assert.throws(() => availableBytes(100, 20, 81), /range/);
  assert.throws(() => availableBytes(100, -1, 0), /safe integer/);
});

test("an unverified real container does not consume virtual disk or masquerade as complete feasibility", () => {
  const workspace = createReferenceWorkspace();
  const shell = new WorkspaceShell(workspace);
  const base = { id: "storage", source: "GUI" } as const;
  assert.ok(
    workspace.dispatch({
      ...base,
      type: "CREATE_DEVICE",
      device: { id: "disk", kind: "storage", name: "Storage", capacityBytes: 1, enabled: true },
    }).ok,
  );
  assert.ok(
    workspace.dispatch({
      ...base,
      type: "CONNECT_DEVICES",
      connection: { id: "storage-link", kind: "CONTAINS", from: "host", to: "disk" },
    }).ok,
  );
  shell.execute("config set gpuLayers 28");
  shell.execute("model select qwen3-0.6b");
  assert.equal(shell.execute("simulate"), "Simulation\nready");
  const result = workspace.snapshot.deployment?.events.find(
    (e) => e.type === "RESOURCE_CHECK_COMPLETED",
  );
  assert.ok(result);
  assert.equal(result.after.capacity?.storage, undefined);
  assert.match(JSON.stringify(result.diagnostic), /Storage not verified/);
  assert.match(JSON.stringify(result.diagnostic.inputs), /No checkpoint file size/);
  assert.ok(!workspace.snapshot.allocations.some((a) => a.kind === "VIRTUAL_STORAGE"));
});
