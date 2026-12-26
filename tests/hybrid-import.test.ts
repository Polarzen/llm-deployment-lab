import assert from "node:assert/strict";
import test from "node:test";
import { fromPipeline, fromTensor } from "../src/hybrid-import.ts";
import { compareHybrid } from "../src/hybrid-scheduling.ts";
import { captureHybrid } from "../src/hybrid-source.ts";
import { pipelineExample } from "../src/pipeline-examples.ts";
import { comparePipeline } from "../src/pipeline-scheduling.ts";
import { capturePipeline } from "../src/pipeline-source.ts";
import { tensorExample } from "../src/tensor-examples.ts";

test("PP copy keeps global stages and incomplete ranks, without importing costs or events", () => {
  const { source } = pipelineExample("PP07");
  const frozen = structuredClone(source);
  const d = fromPipeline(source);
  assert.deepEqual(d.layers, [8, 16, 8]);
  assert.equal(d.modelId, "lab:moe-mla-4b");
  assert.equal(d.ffn, 0);
  assert.deepEqual(
    d.members.map((m) => m.gpu),
    ["gpu-0", "", "gpu-0", "gpu-1", "gpu-0", ""],
  );
  assert.equal(d.attention, 16);
  assert.equal(d.requests[0].outputTokens, 1);
  d.links[0].enabled = false;
  d.bindings[0].node = "other";
  assert.deepEqual(source, frozen);
});

test("TP copy retains interleaved physical identities and balances uneven groups without aliasing", () => {
  const { source } = tensorExample("TP05");
  const frozen = structuredClone(source);
  const d = fromTensor(source, 3, 2);
  assert.deepEqual(d.layers, [10, 11, 11]);
  assert.deepEqual(d.members.slice(0, 4), source.settings.members);
  assert.equal(d.members[4].gpu, "");
  d.members[0].multiplier = 3;
  d.links[0].latency = 9;
  assert.deepEqual(source, frozen);
  const two = fromTensor(tensorExample("TP08").source, 2, 2);
  assert.equal(two.offline.length, 0);
  assert.equal(two.members[2].node, "");
  assert.throws(() => fromTensor(source, 1, 4));
});

test("four single-card stages agree with Phase 32 on matching service costs, FIFO and feedback", () => {
  const { nodes, source } = tensorExample("MAX");
  const settings = fromTensor(source, 2, 2);
  settings.attention = 3;
  settings.feedForward = 5;
  settings.requests = [
    { id: "x", arrivalStep: 3, inputTokens: 2, outputTokens: 2 },
    { id: "y", arrivalStep: 4, inputTokens: 1, outputTokens: 1 },
    { id: "z", arrivalStep: 6, inputTokens: 1, outputTokens: 3 },
  ];
  const selections = settings.bindings.map((binding) => ({
    ...binding,
    shards: [{ deviceId: "gpu-0", layers: 8 }],
    stepsPerLayer: 8,
  }));
  const links = nodes.map(({ id }, i) => ({
    from: id,
    to: nodes[(i + 1) % 4].id,
    enabled: true,
    bandwidth: 4096,
    latency: 0,
  }));
  const pp = capturePipeline(
    nodes,
    selections,
    "gqa",
    "sglang",
    settings.context,
    settings.window,
    links,
    settings.requests,
    [],
  );
  const legacy = comparePipeline(pp).runs[1];
  const control = compareHybrid(captureHybrid(nodes, settings)).runs[3];
  assert.deepEqual(control.plan.blockers, []);
  assert.equal(control.end, legacy.end);
  assert.equal(control.sent, legacy.totals.sent);
  assert.equal(control.firstToken, legacy.totals.firstReturn);
  assert.deepEqual(
    control.rows.map((r) => [r.id, r.start, r.release, r.end]),
    legacy.requests.map((r) => [r.id, r.admitted, r.release, r.terminal]),
  );
});
