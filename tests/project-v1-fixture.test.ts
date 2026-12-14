import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeProject, encodeProject } from "../src/project-file.ts";

test("preserved Phase 1 desktop export opens stopped with zero reservations", () => {
  const text = readFileSync(
    new URL("../examples/phase1-reference-v1.llmlab", import.meta.url),
    "utf8",
  );
  const old = JSON.parse(text);
  const recovered = decodeProject(text);
  assert.equal(recovered.workspace.snapshot.deployment?.status, "idle");
  assert.equal(recovered.workspace.snapshot.deployment?.context, 8192);
  assert.equal(recovered.workspace.snapshot.allocations.length, 0);
  assert.equal(recovered.workspace.snapshot.deployment?.events.length, 0);
  assert.equal(recovered.workspace.snapshot.devices.length, 7);
  const roundtrip = JSON.parse(
    encodeProject(
      recovered.workspace,
      recovered.projectId,
      recovered.name,
      recovered.positions,
      recovered.createdAt,
    ),
  );
  for (const key of [
    "devices",
    "connections",
    "environments",
    "files",
    "customModels",
    "deployment",
    "positions",
  ]) {
    assert.deepEqual(roundtrip[key], old[key]);
  }
});
