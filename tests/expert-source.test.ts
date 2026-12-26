import assert from "node:assert/strict";
import { test } from "node:test";
import { standardClusterNode } from "../src/cluster-examples.ts";
import { type EditableNode, exportNodeSetup, importNodeSetup } from "../src/cluster-setup.ts";
import { simulateDeployment } from "../src/deployment.ts";
import { expertExample } from "../src/expert-examples.ts";
import {
  captureExpert,
  expertDirection,
  expertOwners,
  expertPlans,
  readExpertSource,
} from "../src/expert-source.ts";
import type { ExpertSource } from "../src/expert-types.ts";
import type { Action } from "../src/workspace.ts";

type ActionInput<T = Action> = T extends Action ? Omit<T, "id" | "source"> : never;

function send(node: EditableNode, action: ActionInput) {
  const result = node.workspace.dispatch({
    ...action,
    id: "expert-source-test",
    source: "INTERNAL",
  });
  assert.equal(result.ok, true, JSON.stringify(result));
}

test("EP01 freezes inputs and apportions all model weights and per-card buffers", () => {
  const { nodes, source } = expertExample("EP01");
  const snapshots = nodes.map((n) => n.workspace.snapshot);
  const settings = structuredClone(source.settings);
  const captured = captureExpert(nodes, settings);
  assert.deepEqual(captured, source);
  settings.requests[0].choices[0].expert = 3;
  settings.members.reverse();
  assert.deepEqual(
    nodes.map((n) => n.workspace.snapshot),
    snapshots,
  );
  assert.deepEqual(captured, source);
  assert.deepEqual(readExpertSource(JSON.parse(JSON.stringify(captured))), source);

  const plans = expertPlans(captured);
  assert.deepEqual(
    plans.map((p) => p.column),
    ["replica", "linear", "round-robin", "manual"],
  );
  assert.deepEqual(
    plans.map((p) => p.cards.reduce((sum, r) => sum + r.weight, 0)),
    [16_000_000_000, 9_600_000_000, 9_600_000_000, 9_600_000_000],
  );
  for (const plan of plans) {
    assert.deepEqual(plan.blockers, []);
    assert.equal(plan.vector, 8192);
    assert.deepEqual(
      plan.cards.map((r) => [r.buffer, r.kvPerSlot]),
      [
        [65536, 131072],
        [65536, 131072],
      ],
    );
    assert.deepEqual(
      plan.requests.map((r) => [r.home, r.slots, r.bytes]),
      [
        [0, 4, 548864],
        [0, 4, 548864],
        [1, 4, 548864],
        [1, 4, 548864],
      ],
    );
    assert.equal(plan.pools.filter((pool) => pool.kind === "storage").length, 2);
    assert.deepEqual(
      plan.pools.filter((pool) => pool.kind === "storage").map((p) => p.required),
      [null, null],
    );
    assert.deepEqual(
      plan.pools.filter((pool) => pool.kind === "ram").map((p) => p.required),
      [0, 0],
    );
  }
  assert.deepEqual(
    plans[1].cards.map((r) => r.experts),
    [
      [0, 1, 2, 3],
      [4, 5, 6, 7],
    ],
  );
  assert.deepEqual(
    plans[2].cards.map((r) => r.experts),
    [
      [0, 2, 4, 6],
      [1, 3, 5, 7],
    ],
  );
  plans[1].requests[0].bytes = 0;
  plans[1].pools[0].available = 0;
  plans[1].cards[0].experts.pop();
  assert.equal(plans[2].requests[0].bytes, 548864);
  assert.equal(plans[2].pools[0].available, 64 * 1024 ** 3);
  assert.deepEqual(plans[2].cards[0].experts, [0, 2, 4, 6]);

  const replicaBlocked = expertPlans(expertExample("EP01-replica-blocked").source);
  assert.match(replicaBlocked[0].blockers[0], /1557614592 B resident shortage/);
  assert.ok(replicaBlocked.slice(1).every((p) => p.blockers.length === 0));
  const manualBlocked = expertPlans(expertExample("EP01-manual-blocked").source);
  assert.ok(manualBlocked.slice(1, 3).every((p) => p.blockers.length === 0));
  assert.match(manualBlocked[3].blockers[0], /757614592 B resident shortage/);
});

test("EP02 rank order follows physical request homes, directions, pressure and offline targets", () => {
  const { source } = expertExample("EP02-physical-target");
  const reordered = expertPlans(source)[1];
  assert.deepEqual(source.settings.manual, [1, 1, 0, 0, 0, 0, 1, 1]);
  assert.deepEqual(
    reordered.cards.map((r) => [r.node, r.gpu, r.available]),
    [
      ["N1", "gpu-0", 8 * 1024 ** 3],
      ["N0", "gpu-0", 7 * 1024 ** 3],
    ],
  );
  assert.equal(reordered.requests[0].home, 1);
  assert.deepEqual(source.settings.offline, [{ node: "N0", gpu: "gpu-0", step: 7 }]);
  assert.equal(expertDirection(reordered.cards[1], reordered.cards[0]), '["N0",null,"N1",null]');
  const local = expertPlans(expertExample("EP02-local").source)[1];
  assert.equal(expertDirection(local.cards[0], local.cards[1]), '["N0","gpu-0","N0","gpu-1"]');
  assert.equal(local.pools.filter((pool) => pool.kind === "storage").length, 1);
});

test("EP04 preflight reports the first required transfer, including a missing return", () => {
  const { source } = expertExample("EP04-disabled");
  const plans = expertPlans(source);
  assert.deepEqual(
    plans.slice(0, 2).map((p) => p.blockers),
    [[], []],
  );
  assert.match(
    plans[2].blockers[0],
    /\["N1",null,"N0",null\].*combine.*request A, token 1, layer 1, choice 2/,
  );
  assert.equal(plans[2].blockers.length, 1);

  const missing = expertExample("EP04-return-missing").source;
  missing.settings.context = 1; // This row will reject, and its planned directions still matter.
  const plansWithRejection = expertPlans(readExpertSource(missing));
  assert.deepEqual(
    plansWithRejection.slice(0, 2).map((p) => p.blockers),
    [[], []],
  );
  assert.match(plansWithRejection[2].blockers[0], /combine.*request A, token 1, layer 1, choice 2/);

  const sparse = expertExample("EP08").source;
  sparse.settings.links = [];
  sparse.settings.overrides = [
    {
      request: "A",
      token: 1,
      layer: 1,
      choices: [
        { expert: 0, weight: 6000 },
        { expert: 1, weight: 4000 },
      ],
    },
  ];
  const [replica, linear] = expertPlans(readExpertSource(sparse));
  assert.deepEqual(replica.blockers, []);
  assert.equal(linear.blockers.length, 2);
  assert.match(linear.blockers[0], /dispatch.*layer 3, choice 2/);
  assert.match(linear.blockers[1], /combine.*layer 3, choice 2/);
});

test("EP05 checks byte boundaries, MLA cache geometry and vLLM padding", () => {
  const near = expertPlans(expertExample("EP05").source)[1];
  assert.match(near.blockers[0], /Rank 1.*1 B resident shortage/);
  const exact = expertPlans(expertExample("EP05-residency-fit").source)[1];
  assert.deepEqual(exact.blockers, []);
  assert.equal(exact.cards[1].available, exact.cards[1].weight + exact.cards[1].buffer);
  const row = expertPlans(expertExample("EP05-rejected").source)[1];
  assert.deepEqual(row.blockers, []);
  assert.equal(
    row.cards[0].available - row.cards[0].weight - row.cards[0].buffer - row.requests[0].bytes,
    -1,
  );

  const mla = expertPlans(expertExample("EP05-mla").source)[1];
  assert.equal(mla.cards[0].kvPerSlot, 36864);
  assert.equal(mla.requests[0].bytes, 172032);
  const vllm = expertPlans(expertExample("EP05-vllm").source)[1];
  assert.equal(vllm.requests[0].slots, 16);
  assert.equal(vllm.requests[0].bytes, 2121728);
  const alignment = expertPlans(expertExample("EP05-vllm-context").source)[1];
  assert.deepEqual(
    alignment.requests.map((r) => r.slots),
    [16, 32, 32],
  );
});

test("EP08 assigns non-divisible ranges and keeps the script order", () => {
  const { source } = expertExample("EP08-override");
  const [replica, linear, round, manual] = expertPlans(source);
  assert.deepEqual(expertOwners("replica", 5, 2, []), [-1, -1, -1, -1, -1]);
  assert.deepEqual(expertOwners("linear", 5, 2, []), [0, 0, 1, 1, 1]);
  assert.deepEqual(expertOwners("round-robin", 5, 2, []), [0, 1, 0, 1, 0]);
  assert.deepEqual(
    linear.cards.map((r) => [r.experts, r.weight]),
    [
      [[0, 1], 1280],
      [[2, 3, 4], 1536],
    ],
  );
  assert.deepEqual(
    round.cards.map((r) => [r.experts, r.weight]),
    [
      [[0, 2, 4], 1536],
      [[1, 3], 1280],
    ],
  );
  assert.deepEqual(manual.cards, linear.cards);
  assert.deepEqual(
    replica.cards.map((r) => r.weight),
    [2048, 2048],
  );
  assert.deepEqual(
    [linear.vector, linear.cards[0].buffer, linear.cards[0].kvPerSlot, linear.requests[0].bytes],
    [16, 128, 48, 240],
  );
  assert.deepEqual(source.settings.layers, [1, 3]);
  const { source: ordered } = expertExample("EP10");
  assert.deepEqual(ordered.settings.requests[0].choices, [
    { expert: 1, weight: 6000 },
    { expert: 0, weight: 4000 },
  ]);
});

test("EP08 admits one expert layer with zero shared parameters at K=1 and K=E", () => {
  // N=1024=1×2×512, V=16, and each of the four KV slots costs 4×3×2×2=48 B.
  for (const [kind, choices, buffer, bytes, bound] of [
    ["EP08-one", [0], 64, 224, 24],
    ["EP08-all", [0, 1], 128, 240, 34],
  ] as const) {
    const { nodes, source } = expertExample(kind);
    assert.deepEqual(source.settings.layers, [3]);
    assert.deepEqual(
      source.settings.requests[0].choices.map((choice) => choice.expert),
      choices,
    );
    const [replica, ...partitioned] = expertPlans(source);
    for (const plan of [replica, ...partitioned]) {
      assert.deepEqual(plan.blockers, []);
      assert.equal(plan.bound, bound);
      assert.deepEqual(plan.requests, [{ id: "A", home: 0, slots: 4, bytes }]);
      assert.deepEqual(
        plan.cards.map((card) => [card.buffer, card.kvPerSlot]),
        [
          [buffer, 48],
          [buffer, 48],
        ],
      );
    }
    for (const plan of partitioned) {
      assert.deepEqual(
        plan.cards.map((card) => card.weight),
        [1024, 1024],
      );
    }

    const snapshot = nodes[0].workspace.snapshot;
    assert.ok(snapshot.deployment);
    const old = simulateDeployment(snapshot, { ...snapshot.deployment, context: 4 });
    assert.equal(old.status, "ready");
    assert.deepEqual(
      old.allocations.map(({ kind, requestedBytes }) => [kind, requestedBytes]),
      [
        ["MODEL_WEIGHTS", 2048],
        ["KV_CACHE", 192],
      ],
    );
    assert.deepEqual(
      replica.cards.map(({ weight }) => weight),
      [2048, 2048],
    );
    assert.equal(replica.requests[0].bytes - (choices.length + 1) * 16, 192);
  }
});

test("EP10 rejects invalid geometry, placement, script, references and field types", () => {
  const { source } = expertExample("EP08-override");
  const cases: [edit: (copy: ExpertSource) => void, error: RegExp][] = [
    [
      (s) => {
        s.settings.layers = [3, 1];
      },
      /layers\[1\].*strictly increasing/,
    ],
    [
      (s) => {
        s.settings.layers = [1, 4];
      },
      /layers\[1\]/,
    ],
    [
      (s) => {
        s.settings.manual[4] = 2;
      },
      /manual\[4\]/,
    ],
    [
      (s) => {
        s.settings.manual.fill(0);
      },
      /every Rank/,
    ],
    [
      (s) => {
        s.settings.manual.pop();
      },
      /manual: expected 5/,
    ],
    [
      (s) => {
        s.settings.overrides.push(s.settings.overrides[0]);
      },
      /overrides\[1\].*duplicate/,
    ],
    [
      (s) => {
        s.settings.overrides[0].layer = 2;
      },
      /overrides\[0\].layer.*expert layer/,
    ],
    [
      (s) => {
        s.settings.overrides[0].token = 2;
      },
      /overrides\[0\].token/,
    ],
    [
      (s) => {
        s.settings.overrides[0].request = "other";
      },
      /overrides\[0\].request/,
    ],
    [
      (s) => {
        s.settings.requests[0].home.gpu = "gpu-3";
      },
      /requests\[0\].home/,
    ],
    [
      (s) => {
        s.settings.requests[0].choices[0].expert = 2;
      },
      /choices\[1\].expert.*duplicate/,
    ],
    [
      (s) => {
        s.settings.requests[0].choices[0].expert = 5;
      },
      /choices\[0\].expert/,
    ],
    [
      (s) => {
        s.settings.requests[0].choices[0].weight = 0;
      },
      /choices\[0\].weight/,
    ],
    [
      (s) => {
        s.settings.requests[0].choices[0].weight = 5999;
      },
      /weights must sum/,
    ],
    [
      (s) => {
        s.settings.requests[0].choices.pop();
      },
      /choices: expected 2/,
    ],
    [
      (s) => {
        s.settings.members[1] = s.settings.members[0];
      },
      /duplicate physical member/,
    ],
    [
      (s) => {
        s.settings.requests[0].arrivalStep = 0.5;
      },
      /arrival: expected integer/,
    ],
    [
      (s) => {
        Object.assign(s.settings, { precision: "int8" });
      },
      /settings: invalid fields/,
    ],
    [
      (s) => {
        s.settings.requests[0].inputTokens = 1024;
      },
      /exceeds model context limit/,
    ],
    [
      (s) => {
        s.model.definition.parameters = 639;
      },
      /Routed expert parameters exceed/,
    ],
    [
      (s) => {
        delete s.model.definition.moe;
      },
      /requires a GQA or MLA MoE/,
    ],
  ];
  for (const [edit, error] of cases) {
    const copy = structuredClone(source);
    edit(copy);
    assert.throws(() => readExpertSource(copy), error);
  }
  const canonical = expertExample("EP01").source;
  if (canonical.model.definition.moe) canonical.model.definition.moe.parametersPerExpert--;
  assert.throws(() => readExpertSource(canonical), /model definition or revision differs/);
});

test("capture checks workspace ownership and conflicting custom model definitions without mutation", () => {
  const { nodes, source } = expertExample("EP01");
  send(nodes[1], {
    type: "CREATE_DEVICE",
    device: { id: "existing", name: "Existing engine", kind: "engine", enabled: true },
  });
  send(nodes[1], {
    type: "ALLOCATE",
    allocations: [
      {
        id: "old-use",
        ownerId: "existing",
        deviceId: "gpu-0",
        kind: "MODEL_WEIGHTS",
        requestedBytes: 1,
        method: "configured",
      },
    ],
  });
  const original = nodes[1].workspace.snapshot;
  const captured = captureExpert(nodes, source.settings);
  assert.deepEqual(captured.nodes[1].pools[0].owners, [
    { id: "old-use", ownerId: "existing", bytes: 1 },
  ]);
  assert.equal(expertPlans(captured)[1].cards[1].available, 8 * 1024 ** 3 - 1);
  assert.deepEqual(nodes[1].workspace.snapshot, original);

  Object.assign(nodes[1].instances[0], { precision: "int8" });
  assert.throws(
    () => captureExpert(nodes, source.settings),
    /N1\/model-0: expert parallelism requires FP16/,
  );
  nodes[1].instances[0].precision = "fp16";
  send(nodes[1], { type: "UNINSTALL_VIRTUAL_SOFTWARE", target: "os", software: "sglang" });
  assert.throws(() => captureExpert(nodes, source.settings), /N1: software/);

  const custom = expertExample("EP08");
  const replacement = standardClusterNode("N1", "N1", [], 8 * 1024 ** 3);
  const definition = structuredClone(custom.source.model.definition);
  if (definition.moe) definition.moe.parametersPerExpert--;
  send(replacement, { type: "REGISTER_MODEL", metadata: definition });
  for (const kind of ["engine", "model"] as const)
    send(replacement, {
      type: "CREATE_DEVICE",
      device: { id: `${kind}-0`, kind, name: kind, enabled: true },
    });
  send(replacement, {
    type: "CONNECT_DEVICES",
    connection: { id: "runs-0", kind: "RUNS_ON", from: "engine-0", to: "os" },
  });
  send(replacement, {
    type: "CONNECT_DEVICES",
    connection: { id: "loads-0", kind: "LOADS", from: "engine-0", to: "model-0" },
  });
  assert.throws(
    () => captureExpert([custom.nodes[0], replacement], custom.source.settings),
    /N1: conflicting model definition or revision/,
  );
});

test("P35-03 rejects an engine linked to a provisioned OS outside the participating host", () => {
  const { nodes, source } = expertExample("EP01");
  const node = nodes[1];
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
  const before = node.workspace.snapshot;
  assert.throws(() => captureExpert(nodes, source.settings), /N1: os /);
  assert.deepEqual(node.workspace.snapshot, before);
});

test("P35-03 rejects a forged external owner when importing an editable source node", () => {
  const { nodes, source } = expertExample("EP01");
  send(nodes[0], {
    type: "CREATE_DEVICE",
    device: { id: "external", name: "External engine", kind: "engine", enabled: true },
  });
  send(nodes[0], {
    type: "ALLOCATE",
    allocations: [
      {
        id: "old-use",
        ownerId: "external",
        deviceId: "gpu-0",
        kind: "MODEL_WEIGHTS",
        requestedBytes: 1,
        method: "configured",
      },
    ],
  });
  const before = nodes[0].workspace.snapshot;
  const stored = exportNodeSetup(nodes[0]);
  const restored = importNodeSetup(stored);
  assert.deepEqual(captureExpert([restored, nodes[1]], source.settings).nodes[0].pools[0].owners, [
    { id: "old-use", ownerId: "external", bytes: 1 },
  ]);
  const forged = structuredClone(stored);
  forged.external[0].ownerId = "missing-owner";
  assert.throws(() => importNodeSetup(forged), /node N0: Device does not exist/);
  forged.external[0].ownerId = "cpu";
  assert.throws(() => importNodeSetup(forged), /node N0: Allocation requires an enabled owner/);
  assert.deepEqual(nodes[0].workspace.snapshot, before);
});

test("P35-03 rejects residual selected-engine allocations and active deployments", () => {
  const { nodes, source } = expertExample("EP01");
  const node = nodes[1];
  send(node, {
    type: "ALLOCATE",
    allocations: [
      {
        id: "residual",
        ownerId: "engine-0",
        deviceId: "gpu-0",
        kind: "MODEL_WEIGHTS",
        requestedBytes: 1,
        method: "configured",
      },
    ],
  });
  const before = node.workspace.snapshot;
  assert.equal(before.deployment?.status, "idle");
  assert.throws(
    () => captureExpert(nodes, source.settings),
    /N1: residual selected-engine allocation/,
  );
  assert.deepEqual(node.workspace.snapshot, before);

  send(node, { type: "RELEASE", target: "engine-0" });
  assert.deepEqual(captureExpert(nodes, source.settings), source);

  send(node, { type: "START_SIMULATION" });
  const running = node.workspace.snapshot;
  assert.equal(running.deployment?.status, "running");
  assert.deepEqual(running.allocations, []);
  assert.throws(() => captureExpert(nodes, source.settings), /N1: stop formal deployment first/);
  assert.deepEqual(node.workspace.snapshot, running);
});

test("EP12 preserves the common clock bound above 32 bits and checks the exact last step", () => {
  const { source } = expertExample("EP12");
  const bound = 17_188_507_648;
  const plans = expertPlans(source);
  assert.ok(plans.every((p) => p.bound === bound));
  assert.equal(plans[1].cards[0].buffer, 4_194_304);
  source.settings.offline = [{ node: "N0", gpu: null, step: bound }];
  assert.equal(readExpertSource(source).settings.offline[0].step, bound);
  source.settings.offline[0].step++;
  assert.throws(() => readExpertSource(source), /offline.step: expected integer 0.*17188507648/);

  const grid = expertExample("EP12-grid").source;
  assert.equal(grid.settings.members.length, 8);
  assert.equal(grid.settings.manual.length, 64);
  assert.equal(grid.settings.overrides.length, 256);
  assert.ok(expertPlans(grid).every((p) => p.blockers.length === 0));
});
