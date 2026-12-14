import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { decodeExperiment } from "../src/experiment.ts";
import { replayTrace } from "../src/run-trace.ts";

const fixtures = [
  ["single-v2", "d1a176570cba873512520f1ecb5e1e08bfc9b7c924bcbb55647b3e2075a60c0c"],
  ["frozen-ab-v2", "ad76b528c6b947f752908178586e4fa96e3970928e1798b75d0bdb14f2cf3f79"],
  ["traced-ab-v2", "110057be87e8ec4c04fb87ffc6f6d32302574c1d2ed6a73a4e98e0a8fd97ebec"],
] as const;

test("original Phase 2 snapshots open idle, preserve inputs and replay both historical traces", () => {
  for (const [name, hash] of fixtures) {
    const bytes = readFileSync(
      new URL(`../examples/phase2-migration/${name}.llmlab`, import.meta.url),
    );
    assert.equal(createHash("sha256").update(bytes).digest("hex"), hash);
    const doc = decodeExperiment(bytes.toString("utf8"));
    const isAB = name !== "single-v2";
    const traced = name === "traced-ab-v2";
    assert.equal(doc.active, isAB ? "B" : "A");
    assert.equal(doc.a.workspace.inputsFrozen, isAB);
    assert.equal(doc.a.workspace.snapshot.deployment?.context, 4096);
    assert.equal(
      doc.a.workspace.snapshot.files.find((f) => f.path === "/config/migration.txt")?.text,
      "baseline",
    );
    if (isAB) {
      assert.ok(doc.b);
      assert.equal(doc.b.workspace.inputsFrozen, false);
      assert.equal(
        doc.b.workspace.snapshot.files.find((f) => f.path === "/config/migration.txt")?.text,
        "candidate",
      );
      assert.equal(doc.b.workspace.snapshot.faults?.[0]?.id, "migration-pressure");
    } else {
      assert.equal(doc.b, undefined);
    }
    for (const scene of [doc.a, doc.b].filter((s) => s !== undefined)) {
      const before = scene.workspace.snapshot;
      assert.equal(before.deployment?.status, "idle");
      assert.equal(before.allocations.length, 0);
      if (traced) {
        assert.ok(scene.importedTrace);
        assert.equal(scene.importedTrace.expected.status, scene === doc.a ? "ready" : "failed");
        assert.equal(replayTrace(scene.importedTrace).ok, true);
        assert.deepEqual(scene.workspace.snapshot, before);
      } else {
        assert.equal(scene.importedTrace, undefined);
      }
    }
  }
});
