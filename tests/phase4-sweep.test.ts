import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeExperiment } from "../src/experiment.ts";
import { readSweepPlan, sweepPlanText } from "../src/sweep-plan.ts";
import { readSweepReport, sweepReportJson, sweepReportMarkdown } from "../src/sweep-report.ts";
import { bindSweep } from "../src/sweep-run.ts";

import type { Workspace, WorkspaceSnapshot } from "../src/workspace.ts";

const load = (name: string) =>
  readFileSync(new URL(`../examples/${name}`, import.meta.url), "utf8");
const reference = () => decodeExperiment(load("phase3-resource-reference.llmlab"));
const delay = () => Promise.resolve();
const planText = load("phase4-b-context.llmplan");

test("P4 reference batches: 14 independent forward dispatches and hand-calculated results", async () => {
  const expected = [
    ["phase4-a-context", [8_589_824_000, 8_589_955_072, 9_073_741_824], [0, 0, 0]],
    ["phase4-b-context", [8_570_425_344, 8_589_922_304, 8_589_991_936], [0, 0, 0]],
    ["phase4-b-parallel", [8_570_425_344, 9_140_850_688, 10_281_701_376], [0, 0, 0]],
    [
      "phase4-a-offload",
      [0, 4_536_870_912, 8_506_632_960, 8_790_187_392, 9_073_741_824],
      [9_073_741_824, 4_536_870_912, 567_108_864, 283_554_432, 0],
    ],
  ] as const;
  const project = reference();
  let passes = 0;
  for (const [name, gpu, ram] of expected) {
    const batch = bindSweep(project, load(`${name}.llmplan`), 0);
    const ws: Workspace | undefined = (batch.plan.scene === "A" ? project.a : project.b)?.workspace;
    assert.ok(ws);
    const before = ws.snapshot;
    const history = ws.lastRun;
    const result = await batch.run({ yieldPoint: delay });
    assert.equal(result.status, "complete", result.reason ?? undefined);
    assert.equal(result.points.length, gpu.length);
    for (const [index, point] of result.points.entries()) {
      assert.notEqual(point.status, "not-run");
      if (point.status === "not-run") throw new Error("Expected a completed point");
      assert.equal(point.resources.gpu.requiredBytes, gpu[index]);
      assert.equal(point.resources.gpu.differenceBytes, 8_589_934_592 - gpu[index]);
      assert.equal(point.resources.ram.requiredBytes, ram[index]);
      const check: Workspace = ws.forkIdle();
      assert.ok(before.deployment);
      const { status: _s, events: _e, ...settings } = before.deployment;
      assert.ok(
        check.dispatch({
          type: "CONFIGURE_DEPLOYMENT",
          source: "GUI",
          id: "direct-p4",
          settings: { ...settings, [batch.plan.axis]: point.value },
        }).ok,
      );
      assert.ok(check.dispatch({ type: "RUN_SIMULATION", source: "GUI", id: "direct-p4" }).ok);
      const snapshot: WorkspaceSnapshot = check.snapshot;
      assert.equal(point.status, snapshot.deployment?.status);
      assert.deepEqual(
        point.events.map(({ stage }) => stage),
        snapshot.deployment?.events.map(({ type }) => type),
      );
      for (const pool of ["gpu", "ram"] as const) {
        const allocated = snapshot.allocations
          .filter((r) => r.deviceId === pool)
          .reduce((a, r) => a + r.allocatedBytes, 0);
        assert.equal(point.resources[pool].committedBytes, allocated);
      }
      assert.ok(check.dispatch({ type: "STOP_SIMULATION", source: "GUI", id: "direct-p4" }).ok);
      assert.deepEqual(check.snapshot.allocations, before.allocations);
      if (point.status === "ready") {
        passes++;
        assert.equal(point.conclusion, "memory-only-pass");
      }
    }
    assert.deepEqual(ws.snapshot, before);
    assert.deepEqual(ws.lastRun, history);
  }
  assert.equal(passes, 7);
});

test("P4 plan rejection, cancellation at two points, canonical rerun and isolated apply", async () => {
  const plan = readSweepPlan(planText);
  const project = { ...reference(), active: "B" as const };
  const ws = project.b?.workspace;
  assert.ok(ws);
  const frozen = project.a.workspace.snapshot;
  const before = ws.snapshot;
  for (const invalid of [
    planText.replace('"version": 1', '"version":1,"version":1'),
    planText.replace('"version": 1', '"version": 2'),
    JSON.stringify({ ...plan, path: "C:/should-not-be-read" }),
    JSON.stringify({ ...plan, values: [1, 1] }),
    JSON.stringify({ ...plan, values: [1.5] }),
    planText.replace("8472", "8472.0"),
    planText.replace("8472", "8472e0"),
    JSON.stringify({ ...plan, values: ["1"] }),
    JSON.stringify({ ...plan, values: [1, 2, 3, 4] }),
    JSON.stringify({
      ...plan,
      values: Array.from({ length: 65 }, (_, i) => i + 1),
      budget: { maxPoints: 64 },
    }),
    planText + " ".repeat(16384),
    JSON.stringify({ ...plan, values: [1, Number.MAX_SAFE_INTEGER] }),
  ])
    assert.throws(() => bindSweep(project, invalid, 1));
  assert.deepEqual(ws.snapshot, before);
  const cancelled = bindSweep(
    project,
    sweepPlanText({
      ...plan,
      values: Array.from({ length: 64 }, (_, i) => i + 1),
      budget: { maxPoints: 64 },
    }),
    0,
  );
  const controller = new AbortController();
  const cut = await cancelled.run({
    yieldPoint: delay,
    signal: controller.signal,
    progress: ({ completed }) => {
      if (completed === 2) controller.abort();
    },
  });
  assert.equal(cut.status, "cancelled");
  assert.equal(cut.points.filter(({ status }) => status !== "not-run").length, 2);
  assert.equal(readSweepReport(sweepReportJson(cut)).incomplete, true);
  assert.equal(
    (await cancelled.run({ yieldPoint: delay })).points.filter(({ status }) => status !== "not-run")
      .length,
    64,
  );
  const batch = bindSweep(project, planText, 8);
  const result = await batch.run({ yieldPoint: delay });
  assert.equal(result.provenContextMaximum, 8472);
  assert.equal(sweepReportJson(result), sweepReportJson(await batch.run({ yieldPoint: delay })));
  const markdown = sweepReportMarkdown(readSweepReport(sweepReportJson(result)));
  assert.match(markdown, /12288 B/);
  assert.match(markdown, /Simulation/);
  batch.preview(project, 8, 8472);
  batch.discardPreview();
  assert.throws(() => batch.apply(project, 8), /Preview/);
  batch.preview(project, 8, 8472);
  assert.throws(() => batch.apply(project, 9), /stale/);
  assert.deepEqual(ws.snapshot, before);
  batch.preview(project, 8, 8472);
  batch.apply(project, 8);
  assert.equal(ws.snapshot.deployment?.context, 8472);
  assert.equal(ws.snapshot.deployment?.status, "idle");
  assert.deepEqual(project.a.workspace.snapshot, frozen);
  assert.ok(ws.dispatch({ type: "RUN_SIMULATION", source: "GUI", id: "manual" }).ok);
  assert.equal(
    ws.snapshot.deployment?.events.at(-1)?.after.capacity?.gpu.availableBytes,
    8_589_934_592,
  );
  assert.equal(
    ws.snapshot.deployment?.events.at(-1)?.after.capacity?.gpu.requiredBytes,
    8_589_922_304,
  );
});
