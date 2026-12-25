import assert from "node:assert/strict";
import { test } from "node:test";
import { standardClusterNode } from "../src/cluster-examples.ts";
import type { EditableNode } from "../src/cluster-setup.ts";
import { tensorExample } from "../src/tensor-examples.ts";
import { compareTensor } from "../src/tensor-scheduling.ts";
import {
  captureTensor,
  readTensorSource,
  tensorBudget,
  tensorGeometry,
} from "../src/tensor-source.ts";
import type { TensorSettings } from "../src/tensor-types.ts";
import type { Action } from "../src/workspace.ts";

const GiB = 1024 ** 3;
type ActionInput<T = Action> = T extends Action ? Omit<T, "id" | "source"> : never;

function send(node: EditableNode, input: ActionInput) {
  const result = node.workspace.dispatch({
    ...input,
    id: "tensor-source-test",
    source: "INTERNAL",
  });
  assert.equal(result.ok, true, JSON.stringify(result));
}

function settings(nodes: EditableNode[], cards: number, modelId = "gqa"): TensorSettings {
  const members = nodes.flatMap(({ id: node }) =>
    Array.from({ length: cards }, (_, i) => ({ node, gpu: `gpu-${i}`, multiplier: 1 })),
  );
  return {
    modelId,
    engine: "sglang",
    context: 8192,
    ffn: modelId === "dense" ? 4608 : 6656,
    attention: 16,
    feedForward: 16,
    members,
    bindings: nodes.map(({ id: node }) => ({
      node,
      engineDeviceId: "engine-0",
      modelDeviceId: "model-0",
    })),
    links: [
      ...members.flatMap((a) =>
        members
          .filter((b) => a.node === b.node && a.gpu !== b.gpu)
          .map((b) => ({
            from: a.node,
            to: b.node,
            fromGpu: a.gpu,
            toGpu: b.gpu,
            bandwidth: 4096,
            latency: 0,
            enabled: true,
          })),
      ),
      ...nodes.flatMap((a) =>
        nodes
          .filter((b) => a.id !== b.id)
          .map((b) => ({
            from: a.id,
            to: b.id,
            fromGpu: null,
            toGpu: null,
            bandwidth: 4096,
            latency: 0,
            enabled: true,
          })),
      ),
    ],
    requests: [{ id: "A", arrivalStep: 0, inputTokens: 3, outputTokens: 1 }],
    offline: [],
  };
}

test("TP01 conserves split and replicated weights, KV, and per-rank buffers", () => {
  const nodes = [standardClusterNode("H1", "TP01", ["gqa"], 8 * GiB, 1, 4)];
  const draft = settings(nodes, 4);
  [draft.members[0], draft.members[1]] = [draft.members[1], draft.members[0]];
  const original = nodes[0].workspace.snapshot;
  const source = captureTensor(nodes, draft);
  assert.deepEqual(nodes[0].workspace.snapshot, original);
  assert.deepEqual(readTensorSource(JSON.parse(JSON.stringify(source))), source);
  assert.deepEqual(tensorGeometry(source), {
    attention: 1342177280,
    mlp: 2617245696,
    split: 3959422976,
    replicated: 40577024,
    vector: 8192,
  });

  const weights = [8000000000, 4040577024, 2060865536];
  const groupWeights = [8000000000, 8081154048, 8243462144];
  const kv = [131072, 65536, 32768];
  const scratch = [0, 4096, 2048];
  for (const [i, p] of [1, 2, 4].entries()) {
    const budget = tensorBudget(source, p);
    assert.deepEqual(budget.blockers, []);
    assert.deepEqual(
      budget.cards.map((c) => [c.rank, c.gpu]),
      [
        [0, "gpu-1"],
        [1, "gpu-0"],
        [2, "gpu-2"],
        [3, "gpu-3"],
      ].slice(0, p),
    );
    assert.equal(
      budget.cards.reduce((total, card) => total + card.weight, 0),
      groupWeights[i],
    );
    for (const card of budget.cards)
      assert.deepEqual(
        [card.weight, card.kvPerSlot, card.activation, card.scratch],
        [weights[i], kv[i], 8192, scratch[i]],
      );
    assert.deepEqual(budget.pools, [
      { node: "H1", id: "ram", kind: "ram", available: 64 * GiB, required: 0 },
      { node: "H1", id: "disk", kind: "storage", available: 128 * GiB, required: 8000000064 },
    ]);
  }
  draft.members[0].multiplier = 8;
  assert.equal(source.settings.members[0].multiplier, 1);

  const mha = [standardClusterNode("H1", "MHA", ["dense"], 8 * GiB, 1, 2)];
  const dense = captureTensor(mha, settings(mha, 2, "dense"));
  assert.deepEqual(tensorGeometry(dense), {
    attention: 2147483648,
    mlp: 1811939328,
    split: 3959422976,
    replicated: 40577024,
    vector: 8192,
  });
  assert.equal(tensorBudget(dense, 2).cards[0].kvPerSlot, 262144);
});

test("TP06 preserves 1 B of physical pressure and rejects atomically", () => {
  const nodes = [standardClusterNode("H1", "TP06", ["gqa"], 4 * GiB, 1, 2)];
  const draft = settings(nodes, 2);
  draft.requests[0].inputTokens = 3880;
  const source = captureTensor(nodes, draft);
  assert.match(tensorBudget(source, 1).blockers[0], /3705032704 B weight shortage/);
  const pressure = (bytes: number) => {
    send(nodes[0], {
      type: "PUT_FAULT",
      fault: {
        id: "pressure",
        target: "gpu-1",
        enabled: true,
        duration: "run",
        kind: "vram-pressure",
        bytes,
      },
    });
    return captureTensor(nodes, draft);
  };
  const exact = pressure(32768);
  assert.deepEqual(
    tensorBudget(exact, 2).cards.map((c) => c.available),
    [4294967296, 4294934528],
  );
  const exactRun = compareTensor(exact).runs[1];
  assert.equal(exactRun.rows[0].status, "delivered");
  assert.deepEqual(
    exactRun.ranks.map((r) => r.peak),
    [4294934528, 4294934528],
  );
  send(nodes[0], { type: "REMOVE_FAULT", target: "pressure" });
  const failed = compareTensor(pressure(32769)).runs[1];
  assert.deepEqual(failed.rows[0].shortages, [0, 1]);
  assert.equal(failed.rows[0].status, "rejected");
  assert.equal(failed.sent, 0);
  assert.deepEqual(
    failed.ranks.map((r) => r.peak),
    [4040577024, 4040577024],
  );
  send(nodes[0], { type: "REMOVE_FAULT", target: "pressure" });
  const aligned = compareTensor(captureTensor(nodes, { ...draft, engine: "vllm" })).runs[1].rows[0];
  assert.equal(aligned.slots, 3888);
  assert.deepEqual(aligned.shortages, [425984, 425984]);
});

test("TP07 separates divisibility, invalid input and per-column blockers", () => {
  const nodes = [standardClusterNode("H1", "TP07", ["gqa"], 8 * GiB, 1, 4)];
  const draft = settings(nodes, 4);
  const odd = captureTensor(nodes, { ...draft, ffn: 6658 });
  assert.deepEqual(tensorBudget(odd, 2).blockers, []);
  assert.deepEqual(tensorBudget(odd, 4).blockers, ["FFN 6658 / 4 remainder 2"]);
  assert.equal(tensorBudget(odd, 4).cards.length, 0);
  assert.throws(() => captureTensor(nodes, { ...draft, ffn: 8192 }), /parameter budget exceeded/);
  send(nodes[0], {
    type: "UPDATE_DEVICE",
    target: "gpu-3",
    patch: { enabled: false, capacityBytes: 1 },
  });
  const closed = draft.links.find((link) => link.fromGpu === "gpu-3" && link.toGpu === "gpu-0");
  assert.ok(closed);
  closed.enabled = false;
  const withoutFourth = compareTensor(captureTensor(nodes, draft));
  assert.deepEqual(
    withoutFourth.runs.slice(0, 2).map((r) => r.end),
    [1024, 640],
  );
  assert.match(
    withoutFourth.runs[2].blockers.join(" "),
    /Missing enabled direction.*unavailable GPU.*2060865535 B weight shortage/,
  );

  const unsupported = [standardClusterNode("H1", "MLA", ["lab:moe-mla-4b"], 8 * GiB, 1, 2)];
  assert.throws(
    () => captureTensor(unsupported, settings(unsupported, 2, "lab:moe-mla-4b")),
    /MLA attention.*MoE experts/,
  );
});

test("capture uses node identity for allocation IDs, storage and offline targets", () => {
  const nodes = ["H1", "H2"].map((id) => standardClusterNode(id, id, ["gqa"], 8 * GiB));
  for (const [i, node] of nodes.entries()) {
    send(node, {
      type: "CREATE_DEVICE",
      device: { id: "other", name: "other", enabled: true, kind: "engine" },
    });
    send(node, {
      type: "ALLOCATE",
      allocations: [
        {
          id: "other-use",
          ownerId: "other",
          deviceId: "gpu-0",
          kind: "MODEL_WEIGHTS",
          requestedBytes: i + 1,
          method: "configured",
        },
      ],
    });
  }
  send(nodes[1], { type: "UPDATE_DEVICE", target: "disk", patch: { capacityBytes: 8000000063 } });
  const draft = settings(nodes, 1);
  draft.offline = [{ node: "H1", gpu: "gpu-0", step: 640 }];
  draft.members.reverse();
  const source = captureTensor(nodes, draft);
  const budget = tensorBudget(source, 2);
  assert.deepEqual(
    budget.cards.map((c) => [c.node, c.gpu, c.available]),
    [
      ["H2", "gpu-0", 8 * GiB - 2],
      ["H1", "gpu-0", 8 * GiB - 1],
    ],
  );
  assert.deepEqual(budget.blockers, ["H2/disk: 1 B resident shortage"]);
  assert.deepEqual(source.settings.offline, [{ node: "H1", gpu: "gpu-0", step: 640 }]);
  assert.equal(source.nodes[0].pools[0].owners[0].id, source.nodes[1].pools[0].owners[0].id);
  send(nodes[0], {
    type: "ALLOCATE",
    allocations: [
      {
        id: "active",
        ownerId: "engine-0",
        deviceId: "gpu-0",
        kind: "MODEL_WEIGHTS",
        requestedBytes: 1,
        method: "configured",
      },
    ],
  });
  assert.throws(() => captureTensor(nodes, draft), /H1: residual selected-engine allocation/);
});

test("catalog projection width differs from hidden width and storage can be unknown", () => {
  const model = "qwen3-0.6b";
  const nodes = [standardClusterNode("H1", model, [model], 8 * GiB, 1, 2)];
  const source = captureTensor(nodes, { ...settings(nodes, 2, model), ffn: 3072 });
  const geometry = tensorGeometry(source);
  assert.equal(geometry.vector, 2048);
  assert.equal(geometry.attention, 176160768);
  assert.equal(tensorBudget(source, 2).pools.find((p) => p.kind === "storage")?.required, null);
  const forged = structuredClone(source);
  forged.model.definition.hidden = 2048;
  assert.throws(() => readTensorSource(forged), /model definition or revision differs/);
});

test("source validates references, exact types, and the largest valid candidate clock", () => {
  const nodes = [standardClusterNode("H1", "Topology", ["gqa"], 8 * GiB, 1, 4)];
  const draft = settings(nodes, 4);
  const source = captureTensor(nodes, draft);
  for (const [change, message] of [
    [
      (s: typeof source) => {
        s.settings.links[1] = s.settings.links[0];
      },
      /duplicate direction/,
    ],
    [
      (s: typeof source) => {
        s.settings.links[0].toGpu = null;
      },
      /invalid or duplicate direction/,
    ],
    [
      (s: typeof source) => {
        s.nodes[0].node = "other";
      },
      /unexpected or duplicate node/,
    ],
    [
      (s: typeof source) => {
        s.settings.members[1] = s.settings.members[0];
      },
      /duplicate physical member/,
    ],
    [
      (s: typeof source) => {
        s.settings.requests[0].arrivalStep = 0.5;
      },
      /arrival: expected integer/,
    ],
    [
      (s: typeof source) => {
        Object.assign(s.settings.requests[0], { extra: true });
      },
      /invalid fields/,
    ],
  ] as const) {
    const forged = structuredClone(source);
    change(forged);
    assert.throws(() => readTensorSource(forged), message);
  }
  const slow = draft.links.find((link) => link.fromGpu === "gpu-2" && link.toGpu === "gpu-3");
  assert.ok(slow);
  slow.bandwidth = 1;
  draft.offline = [{ node: "H1", gpu: null, step: 1025 }];
  assert.doesNotThrow(() => captureTensor(nodes, draft));
  assert.throws(
    () => captureTensor(nodes, { ...draft, ffn: 6658 }),
    /offline.step: expected integer 0.1024/,
  );
  draft.offline[0].step = 1024;
  assert.doesNotThrow(() => captureTensor(nodes, { ...draft, ffn: 6658 }));
  send(nodes[0], { type: "DISCONNECT_DEVICES", target: "host-gpu-3" });
  assert.throws(() => captureTensor(nodes, draft), /gpu-3: invalid host ownership/);
  send(nodes[0], { type: "DISCONNECT_DEVICES", target: "loads-0" });
  assert.throws(() => captureTensor(nodes, draft), /LOADS requires exactly one binding/);
});

test("P33-03 reports missing framework software on the bound OS without changing the source", () => {
  const node = standardClusterNode("H1", "Missing framework", ["gqa"], 8 * GiB, 1, 2);
  const draft = settings([node], 2);
  send(node, { type: "UNINSTALL_VIRTUAL_SOFTWARE", target: "os", software: "sglang" });
  const snapshot = node.workspace.snapshot;
  assert.throws(
    () => captureTensor([node], draft),
    /H1: software Install the selected virtual engine/,
  );
  assert.deepEqual(node.workspace.snapshot, snapshot);
});

test("P33-03 rejects an engine bound to an OS outside its host without changing the source", () => {
  const node = standardClusterNode("H2", "Wrong OS binding", ["gqa"], 8 * GiB, 1, 2);
  const draft = settings([node], 2);
  send(node, {
    type: "CREATE_DEVICE",
    device: { id: "other-os", name: "Other OS", kind: "os", enabled: true },
  });
  send(node, {
    type: "CONFIGURE_VIRTUAL_OS",
    target: "other-os",
    platform: "linux",
    hostname: "other-os",
    version: "virtual",
  });
  send(node, { type: "INSTALL_VIRTUAL_SOFTWARE", target: "other-os", software: "sglang" });
  send(node, { type: "DISCONNECT_DEVICES", target: "runs-0" });
  send(node, {
    type: "CONNECT_DEVICES",
    connection: { id: "wrong-os", from: "engine-0", to: "other-os", kind: "RUNS_ON" },
  });
  const snapshot = node.workspace.snapshot;
  assert.throws(() => captureTensor([node], draft), /H2: os /);
  assert.deepEqual(node.workspace.snapshot, snapshot);
});

test("P33-03 rejects the same physical GPU twice without changing the source", () => {
  const node = standardClusterNode("H3", "Duplicate card", ["gqa"], 8 * GiB, 1, 2);
  const draft = settings([node], 2);
  draft.members[1] = { ...draft.members[0], multiplier: 2 };
  const snapshot = node.workspace.snapshot;
  assert.throws(() => captureTensor([node], draft), /H3\/gpu-0: duplicate physical member/);
  assert.deepEqual(node.workspace.snapshot, snapshot);
});

test("a one-layer custom GQA uses explicit KV head geometry and matches across nodes", () => {
  function custom(node: string, kvHeads: number, cards: number) {
    const entry = standardClusterNode(node, node, ["gqa"], 8 * GiB, 1, cards);
    send(entry, {
      type: "REGISTER_MODEL",
      metadata: {
        id: "local-gqa",
        architecture: "gqa",
        parameters: 4000000000,
        layers: 1,
        hidden: 4096,
        heads: 32,
        kvHeads,
        headDim: 128,
        maxContext: 32768,
      },
    });
    send(entry, {
      type: "CONFIGURE_DEPLOYMENT",
      settings: {
        engineDeviceId: "engine-0",
        modelDeviceId: "model-0",
        engine: "sglang",
        model: "local-gqa",
        context: 8192,
        precision: "fp16",
        parallel: 1,
        gpuLayers: 1,
      },
    });
    entry.instances[0].model = "local-gqa";
    entry.instances[0].shards = [{ deviceId: "gpu-0", layers: 1 }];
    return entry;
  }
  const single = [custom("H1", 2, 4)];
  const source = captureTensor(single, settings(single, 4, "local-gqa"));
  assert.equal(tensorBudget(source, 2).cards[1].kvPerSlot, 512);
  assert.deepEqual(tensorBudget(source, 4).blockers, ["KV heads 2 / 4 remainder 2"]);
  const pair = [custom("H1", 2, 1), custom("H2", 4, 1)];
  assert.throws(
    () => captureTensor(pair, settings(pair, 1, "local-gqa")),
    /H2: conflicting model definition/,
  );
});

test("a footprint above the safe-integer limit rejects only the row with the exact byte shortage", () => {
  const { source } = tensorExample("TP08");
  source.model = {
    revision: null,
    definition: {
      id: "small-shape",
      architecture: "mha",
      parameters: 4503599627370495,
      layers: 1,
      hidden: 2,
      heads: 2,
      kvHeads: 2,
      headDim: 1,
      maxContext: 2,
    },
  };
  Object.assign(source.settings, {
    modelId: "small-shape",
    context: 2,
    ffn: 2,
    requests: [{ id: "A", arrivalStep: 0, inputTokens: 1, outputTokens: 1 }],
    offline: [],
  });
  for (const pool of source.nodes[0].pools) {
    if (pool.kind === "gpu") pool.capacity = Number.MAX_SAFE_INTEGER;
  }

  const [single, pair] = compareTensor(source).runs;
  assert.equal(single.rows[0].status, "rejected");
  assert.deepEqual(single.rows[0].shortages, [19]);
  assert.equal(pair.rows[0].status, "delivered");
  assert.deepEqual(
    pair.ranks.map(({ peak }) => peak),
    [9007199254740976, 9007199254740976],
  );
});
