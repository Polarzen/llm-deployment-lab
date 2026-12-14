import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { copyBaseline, decodeExperiment, encodeExperiment } from "../src/experiment.ts";
import { makeTrace, replayTrace, validateTrace } from "../src/run-trace.ts";
import type { Action, Workspace } from "../src/workspace.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

const legacy = readFileSync(
  new URL("../examples/phase1-reference-v1.llmlab", import.meta.url),
  "utf8",
);
function send(workspace: Workspace, type: Action["type"]) {
  const result = workspace.dispatch({ id: "test", source: "GUI", type } as Action);
  assert.equal(result.ok, true, JSON.stringify(result));
}
test("E11: stepped and paused traces match continuous events and virtual ledger", () => {
  const project = decodeExperiment(legacy);
  const ws = project.a.workspace;
  const shell = new WorkspaceShell(ws);
  shell.execute("config set context 4096");
  const created = ws.dispatch({
    type: "CREATE_DEVICE",
    device: { id: "other-engine", kind: "engine", name: "Other", enabled: true },
    id: "owner",
    source: "SHELL",
  });
  assert.ok(created.ok);
  const reservation = ws.dispatch({
    type: "ALLOCATE",
    allocations: [
      {
        id: "other-reservation",
        ownerId: "other-engine",
        deviceId: "gpu",
        kind: "MODEL_WEIGHTS",
        requestedBytes: 123,
        method: "configured",
      },
    ],
    id: "reserve",
    source: "SHELL",
  });
  assert.ok(reservation.ok);
  send(ws, "RUN_SIMULATION");
  assert.equal(ws.snapshot.deployment?.status, "ready");
  assert.ok(ws.lastRun);
  const continuous = makeTrace(ws.lastRun);
  send(ws, "STOP_SIMULATION");
  send(ws, "START_SIMULATION");
  send(ws, "TICK_SIMULATION");
  send(ws, "PAUSE_SIMULATION");
  send(ws, "STEP_SIMULATION");
  send(ws, "RESUME_SIMULATION");
  const isRunning = () => ws.snapshot.deployment?.status === "running";
  for (let i = 0; i < 20 && isRunning(); i += 1) send(ws, "TICK_SIMULATION");
  assert.equal(ws.snapshot.deployment?.status, "ready");
  send(ws, "STOP_SIMULATION");
  assert.equal(ws.snapshot.allocations.length, 1);
  assert.ok(ws.lastRun);
  const stopped = makeTrace(ws.lastRun);
  assert.deepEqual(stopped.expected, continuous.expected);
  assert.equal(stopped.reservations[0]?.requestedBytes, 123);
  assert.equal(stopped.actions.at(-1)?.status, "idle");
  assert.equal(
    stopped.expected.allocations.reduce((n, row) => n + row.allocatedBytes, 0),
    8_536_871_035,
  );
  assert.equal(replayTrace(stopped).ok, true);
  assert.equal(Object.hasOwn(JSON.parse(encodeExperiment(project, false)).a, "trace"), false);
  const text = encodeExperiment(project, true);
  const opened = decodeExperiment(text);
  assert.equal(encodeExperiment(opened), text);
  assert.equal(opened.a.workspace.lastRun, undefined);
  assert.equal(opened.a.workspace.snapshot.deployment?.status, "idle");
  assert.equal(opened.a.workspace.snapshot.allocations.length, 0);
  assert.ok(opened.a.importedTrace);
  const snapshot = opened.a.workspace.snapshot;
  assert.equal(replayTrace(opened.a.importedTrace).ok, true);
  assert.deepEqual(opened.a.workspace.snapshot, snapshot);
  const damaged = structuredClone(opened.a.importedTrace);
  damaged.expected.events[1].diagnostic.rule = "altered";
  assert.deepEqual(replayTrace(damaged), {
    ok: false,
    at: "events[2].diagnostic.rule",
    reason: "Recorded evidence differs from recomputation",
  });
  assert.deepEqual(opened.a.workspace.snapshot, snapshot);
  assert.equal(copyBaseline(opened).b?.importedTrace, undefined);
});
test("trace format rejects action/version/bounds; invalid state never reaches active scene", () => {
  const p = decodeExperiment(legacy);
  send(p.a.workspace, "RUN_SIMULATION");
  const encoded = encodeExperiment(p, true);
  const good = JSON.parse(encoded);
  assert.equal(replayTrace(validateTrace(good.a.trace)).ok, true);
  const malformed = structuredClone(good);
  malformed.a.trace.actions[0].command = { type: "EDIT_VIRTUAL_FILE", path: "not-supported" };
  assert.throws(
    () => decodeExperiment(JSON.stringify(malformed)),
    /trace object|Unknown trace action/,
  );
  const tooMany = structuredClone(good);
  tooMany.a.trace.actions = Array(65).fill(tooMany.a.trace.actions[0]);
  assert.throws(() => decodeExperiment(JSON.stringify(tooMany)), /item count/);
  const unknown = structuredClone(good);
  unknown.a.trace.versions.simulator = "new";
  assert.throws(() => decodeExperiment(JSON.stringify(unknown)), /Unsupported trace rule/);
  const liar = structuredClone(good);
  liar.a.trace.actions[0].status = "ready";
  const opened = decodeExperiment(JSON.stringify(liar));
  assert.ok(opened.a.importedTrace);
  assert.equal(opened.a.workspace.snapshot.deployment?.status, "idle");
  const check = replayTrace(opened.a.importedTrace);
  assert.equal(check.ok, false);
  if (!check.ok) assert.equal(check.at, "actions[1].status");
});
