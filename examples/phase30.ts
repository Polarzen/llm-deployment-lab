import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { type Experiment, encodeExperiment } from "../src/experiment.ts";
import { compareRouting, type RoutingInput } from "../src/instance-routing.ts";
import {
  captureRoutingFacts,
  type RoutingInstance,
  routingSettings,
} from "../src/instance-routing-source.ts";
import { referenceRequests } from "../src/request-scheduling.ts";
import { createRoutingRecord } from "../src/routing-record.ts";
import { createSchedulingRecord } from "../src/scheduling-record.ts";
import { captureSchedulingFacts } from "../src/scheduling-source.ts";
import type { Action } from "../src/workspace.ts";
import { schedulingReference } from "./phase19.ts";

const M = "lab:moe-mla-4b",
  N = "lab:moe-gqa-4b",
  GiB = 1024 ** 3;
type Input<T = Action> = T extends Action ? Omit<T, "source" | "id" | "expectedRevision"> : never;
export function routingFixture(
  kind: "dual" | "mixed" | "shared" | "overlap" | "fault" | "four" = "dual",
  pressure = 0,
) {
  const workspace = schedulingReference("sglang", 16384, 2, M, 0);
  const send = (input: Input) => {
    const r = workspace.dispatch({ ...input, id: "phase30-fixture", source: "INTERNAL" });
    assert(r.ok, !r.ok ? r.message : undefined);
  };
  send({ type: "INSTALL_VIRTUAL_SOFTWARE", target: "os", software: "vllm" });
  const count =
    kind === "four" ? 4 : kind === "mixed" || kind === "overlap" ? 3 : kind === "shared" ? 1 : 2;
  const ids = Array.from({ length: count }, (_, i) => (i === 0 ? "gpu" : `virtual-gpu-${i}`));
  send({
    type: "UPDATE_DEVICE",
    target: "gpu",
    patch: { capacityBytes: (kind === "shared" ? 16 : 8) * GiB, reservedBytes: 0 },
  });
  for (const [index, id] of ids.entries())
    if (index > 0) {
      send({
        type: "CREATE_DEVICE",
        device: { id, kind: "gpu", name: "同名合成GPU", enabled: true, capacityBytes: 8 * GiB },
      });
      send({
        type: "CONNECT_DEVICES",
        connection: { id: `host-card-${index}`, from: "host", to: id, kind: "CONTAINS" },
      });
    }
  if (kind === "mixed") {
    send({
      type: "CREATE_DEVICE",
      device: { id: "model-N", kind: "model", name: "第二模型", enabled: true },
    });
  }
  const num = kind === "four" ? 4 : kind === "mixed" ? 3 : 2;
  const rows: RoutingInstance[] = Array.from({ length: num }, (_, i) => ({
    engineDeviceId: i === 0 ? "engine" : `replica-${i}`,
    modelDeviceId: kind === "mixed" && i === 2 ? "model-N" : "model",
    model: kind === "mixed" && i === 2 ? N : M,
    context: kind === "mixed" && i === 2 ? 8192 : 16384,
    parallel: ["mixed", "shared", "overlap", "fault"].includes(kind) ? 1 : 2,
    engine: "sglang",
    precision: "fp16",
    sharedPrefixTokens: 0,
    shards:
      kind === "overlap"
        ? [
            { deviceId: ids[i], layers: 16 },
            { deviceId: ids[i + 1], layers: 16 },
          ]
        : [{ deviceId: kind === "shared" ? ids[0] : ids[i], layers: 32 }],
  }));
  for (const [index, row] of rows.entries())
    if (index > 0) {
      send({
        type: "CREATE_DEVICE",
        device: {
          id: row.engineDeviceId,
          kind: "engine",
          name: `SGLang 实例 ${index + 1}`,
          enabled: true,
        },
      });
      send({
        type: "CONNECT_DEVICES",
        connection: { id: `runs-${index}`, from: row.engineDeviceId, to: "os", kind: "RUNS_ON" },
      });
      send({
        type: "CONNECT_DEVICES",
        connection: {
          id: `loads-${index}`,
          from: row.engineDeviceId,
          to: row.modelDeviceId,
          kind: "LOADS",
        },
      });
    }
  const primary = workspaceModelsEntry(rows[0].model);
  send({ type: "CONFIGURE_DEPLOYMENT", settings: routingSettings(rows[0], primary) });
  if (pressure)
    send({
      type: "PUT_FAULT",
      fault: {
        id: "one-byte-pressure",
        kind: "vram-pressure",
        target: kind === "overlap" ? ids[1] : ids[0],
        enabled: true,
        duration: "run",
        bytes: pressure,
      },
    });
  const project: Experiment = {
    projectId: `phase30-${kind}`,
    name: `Phase 30 · ${kind}`,
    createdAt: "2026-12-22T00:00:00.000Z",
    active: "A",
    a: { workspace, positions: new Map() },
  };
  const q = (
    id: string,
    arrivalStep: number,
    inputTokens: number,
    outputTokens: number,
    model = M,
  ) => ({ id, arrivalStep, inputTokens, outputTokens, model });
  const requests =
    kind === "mixed"
      ? [q("A", 0, 1, 4), q("B", 0, 1, 2), q("C", 0, 1, 1), q("D", 0, 4095, 1, N)]
      : kind === "shared" || kind === "overlap"
        ? [q("A", 0, 16001, 2), q("B", 0, 16001, 2)]
        : kind === "fault"
          ? [q("A", 0, 1, 4), q("B", 0, 1, 2), q("C", 1, 1, 1)]
          : [q("A", 0, 1, 1), q("B", 0, 1, 3), q("C", 1, 1, 1), q("D", 2, 1, 4), q("E", 2, 1, 1)];
  const input: RoutingInput = {
    requests,
    offline: kind === "fault" ? [{ instance: "engine", step: 2 }] : [],
  };
  return { project, rows, input, send };
}

import { workspaceModels } from "../src/model-registry.ts";

function workspaceModelsEntry(id: string) {
  const m = workspaceModels.find((m) => m.id === id);
  assert(m);
  return m;
}
if (import.meta.main) {
  mkdirSync("dist/phase30", { recursive: true });
  for (const kind of ["dual", "mixed", "shared", "overlap", "fault", "four"] as const) {
    const { project, rows, input } = routingFixture(kind, kind === "overlap" ? 1 : 0);
    const facts = captureRoutingFacts(project.a.workspace.snapshot, rows);
    const result = compareRouting(facts, input);
    assert.equal(result.status, "complete");
    writeFileSync(`dist/phase30/${kind}.llmlab`, encodeExperiment(project));
    writeFileSync(`dist/phase30/${kind}.json`, JSON.stringify({ rows, input }, null, 2) + "\n");
    console.log(JSON.stringify({ kind, totals: result.results.map((r) => r.totals) }));
  }
  for (const [name, fixture] of [
    ["shared-pressure", routingFixture("shared", 1)],
    ["shared-blocked", routingFixture("shared")],
  ] as const) {
    if (name === "shared-blocked")
      fixture.send({ type: "UPDATE_DEVICE", target: "gpu", patch: { capacityBytes: 8 * GiB } });
    writeFileSync(`dist/phase30/${name}.llmlab`, encodeExperiment(fixture.project));
    writeFileSync(
      `dist/phase30/${name}.json`,
      JSON.stringify({ rows: fixture.rows, input: fixture.input }, null, 2) + "\n",
    );
  }
  const a = routingFixture("overlap", 1),
    b = routingFixture("fault");
  const recordA = createRoutingRecord(
    "R05",
    "重叠分片",
    "A",
    captureRoutingFacts(a.project.a.workspace.snapshot, a.rows),
    a.input,
  );
  const recordB = createRoutingRecord(
    "R07",
    "离线重派",
    "A",
    captureRoutingFacts(b.project.a.workspace.snapshot, b.rows),
    b.input,
  );
  const old = createSchedulingRecord(
    { id: "legacy", name: "历史调度", createdAt: "2026-12-22T00:00:00.000Z", scene: "A" },
    captureSchedulingFacts(a.project.a.workspace.snapshot),
    { view: "batch", rows: [...referenceRequests], prefix: 0 },
    null,
  );
  writeFileSync(
    "dist/phase30/history-v10.llmlab",
    encodeExperiment(
      { ...a.project, schedulingRecords: [old], routingRecords: [recordA, recordB] },
      false,
    ),
  );
}
