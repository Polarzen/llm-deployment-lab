import assert from "node:assert/strict";
import { test } from "node:test";
import { standardClusterNode } from "../src/cluster-examples.ts";
import type { EditableNode } from "../src/cluster-setup.ts";
import type { ModelProfile } from "../src/domain.ts";
import {
  captureHybrid,
  hybridDirection,
  hybridPlans,
  readHybridSource,
} from "../src/hybrid-source.ts";
import type { HybridSettings } from "../src/hybrid-types.ts";
import { routingSettings } from "../src/instance-routing-source.ts";
import { captureTensor, tensorBudget } from "../src/tensor-source.ts";
import type { Action } from "../src/workspace.ts";

const GiB = 1024 ** 3;
type ActionInput<T = Action> = T extends Action ? Omit<T, "id" | "source"> : never;

function send(node: EditableNode, input: ActionInput) {
  const result = node.workspace.dispatch({
    ...input,
    id: "hybrid-source-test",
    source: "INTERNAL",
  });
  assert.equal(result.ok, true, JSON.stringify(result));
}

function nodes(count = 2, cards = 2, capacity = 8 * GiB) {
  return Array.from({ length: count }, (_, index) => {
    const id = `H${index + 1}`;
    return standardClusterNode(id, id, ["gqa"], capacity, 1, cards);
  });
}

function draft(entries: EditableNode[]): HybridSettings {
  const members = entries.flatMap(({ id: node, workspace }) =>
    workspace.snapshot.devices
      .filter((device) => device.kind === "gpu")
      .map((device) => ({ node, gpu: device.id, multiplier: 1 })),
  );
  return {
    modelId: "gqa",
    engine: "sglang",
    context: 8192,
    ffn: 6656,
    ffnSource: "teaching",
    attention: 16,
    feedForward: 16,
    members,
    bindings: entries.map(({ id: node }) => ({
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
      ...entries.flatMap((a) =>
        entries
          .filter((b) => a.id !== b.id)
          .map((b) => ({
            from: a.id,
            to: b.id,
            fromGpu: null,
            toGpu: null,
            bandwidth: 2048,
            latency: 1,
            enabled: true,
          })),
      ),
    ],
    requests: [{ id: "A", arrivalStep: 0, inputTokens: 3, outputTokens: 1 }],
    offline: [],
    layers: [16, 16],
    degree: 2,
    window: 2,
  };
}

function custom(entries: EditableNode[], model: ModelProfile, ffn: number): HybridSettings {
  for (const node of entries) {
    send(node, { type: "REGISTER_MODEL", metadata: model });
    send(node, {
      type: "CONFIGURE_DEPLOYMENT",
      settings: routingSettings(
        {
          engineDeviceId: "engine-0",
          modelDeviceId: "model-0",
          engine: "sglang",
          model: model.id,
          context: Math.min(model.maxContext, 8192),
          precision: "fp16",
          parallel: 1,
          sharedPrefixTokens: 0,
          shards: [{ deviceId: "gpu-0", layers: model.layers }],
        },
        model,
      ),
    });
    node.instances = [];
  }
  return {
    ...draft(entries),
    modelId: model.id,
    context: Math.min(model.maxContext, 8192),
    ffn,
    ffnSource: "manual",
  };
}

test("HP01 captures the workspace and preserves segment geometry, physical identity and weights", () => {
  const entries = nodes();
  const input = draft(entries);
  const original = entries.map((entry) => entry.workspace.snapshot);
  const source = captureHybrid(entries, input);
  const plans = hybridPlans(source);
  assert.deepEqual(
    entries.map((entry) => entry.workspace.snapshot),
    original,
  );
  assert.deepEqual(readHybridSource(JSON.parse(JSON.stringify(source))), source);
  assert.deepEqual(
    plans.map(({ column, degree, window, layers, blockers, bound }) => ({
      column,
      degree,
      window,
      layers,
      blockers,
      bound,
    })),
    [
      { column: "hybrid-serial", degree: 2, window: 1, layers: [16, 16], blockers: [], bound: 780 },
      {
        column: "hybrid-pipeline",
        degree: 2,
        window: 2,
        layers: [16, 16],
        blockers: [],
        bound: 780,
      },
      { column: "tp-only", degree: 4, window: 1, layers: [32], blockers: [], bound: 2560 },
      { column: "pp-only", degree: 1, window: 2, layers: [8, 8, 8, 8], blockers: [], bound: 1035 },
    ],
  );
  const plan = plans[1];
  assert.equal(plan.geometry.split, 3_959_422_976);
  assert.equal(plan.geometry.replicated, 40_577_024);
  assert.deepEqual(
    plan.cards.map(({ stage, rank, global, node, gpu }) => [stage, rank, global, node, gpu]),
    [
      [0, 0, 0, "H1", "gpu-0"],
      [0, 1, 1, "H1", "gpu-1"],
      [1, 0, 2, "H2", "gpu-0"],
      [1, 1, 3, "H2", "gpu-1"],
    ],
  );
  for (const card of plan.cards) {
    assert.equal(card.split, 1_979_711_488);
    assert.equal(card.replicated, 20_288_512);
    assert.equal(card.weight, 2_020_288_512);
    assert.equal(card.kvPerSlot, 32_768);
    assert.equal(card.activation, 8192);
    assert.equal(card.scratch, 4096);
    assert.equal(4 * card.kvPerSlot + card.activation + card.scratch, 143_360);
  }
  assert.equal(
    plan.cards.reduce((sum, card) => sum + card.weight, 0),
    8_081_154_048,
  );
  assert.equal(
    plan.cards.reduce((sum, card) => sum + card.kvPerSlot, 0),
    131_072,
  );
  assert.equal(
    plans[3].cards.reduce((sum, card) => sum + card.weight, 0),
    8_000_000_000,
  );
  assert.ok(plans[3].cards.every((card) => card.scratch === 0));

  const { layers, degree, window, ffnSource, ...tensor } = input;
  const tpBudget = tensorBudget(captureTensor(entries, tensor), 4);
  assert.deepEqual(
    plans[2].cards.map(({ stage, global, split, replicated, ...card }) => card),
    tpBudget.cards,
  );
  assert.deepEqual(plans[2].pools, tpBudget.pools);
  assert.deepEqual(plans[2].geometry, tpBudget.geometry);
});

test("HP04 layer boundaries stay fixed when ranks move and physical directions are recomputed", () => {
  const entries = nodes();
  const input = draft(entries);
  input.layers = [8, 24];
  input.members[1].multiplier = 2;
  const grouped = hybridPlans(captureHybrid(entries, input))[1];
  assert.deepEqual(
    grouped.cards.map(({ weight }) => weight),
    [1_010_144_256, 1_010_144_256, 3_030_432_768, 3_030_432_768],
  );
  assert.equal(grouped.bound, 908);

  [input.members[1], input.members[2]] = [input.members[2], input.members[1]];
  const mixed = hybridPlans(captureHybrid(entries, input))[1];
  assert.deepEqual(mixed.layers, [8, 24]);
  assert.deepEqual(
    mixed.cards.map(({ multiplier }) => multiplier),
    [1, 1, 2, 1],
  );
  assert.deepEqual(mixed.blockers, []);
  assert.equal(mixed.bound, 1669);
  assert.equal(hybridDirection(input.members[0], input.members[1]), '["H1",null,"H2",null]');
  assert.equal(hybridDirection(input.members[0], input.members[2]), '["H1","gpu-0","H1","gpu-1"]');
});

test("HP05 exact byte pressure applies to one physical GPU and storage is per node", () => {
  const entries = nodes(2, 2, 2 * GiB);
  const input = draft(entries);
  for (const [i, entry] of entries.entries()) {
    send(entry, {
      type: "CREATE_DEVICE",
      device: { id: "other", name: "Other", kind: "engine", enabled: true },
    });
    send(entry, {
      type: "ALLOCATE",
      allocations: [
        {
          id: "existing",
          ownerId: "other",
          deviceId: "gpu-0",
          kind: "MODEL_WEIGHTS",
          requestedBytes: i + 1,
          method: "configured",
        },
      ],
    });
  }
  const facts = (bytes: number) => {
    send(entries[1], {
      type: "PUT_FAULT",
      fault: {
        id: "pressure",
        target: "gpu-1",
        duration: "run",
        enabled: true,
        kind: "vram-pressure",
        bytes,
      },
    });
    const captured = captureHybrid(entries, input);
    send(entries[1], { type: "REMOVE_FAULT", target: "pressure" });
    return captured;
  };
  for (const [pressure, remaining] of [
    [126_908_416, 286_720],
    [126_908_417, 286_719],
    [127_051_776, 143_360],
    [127_051_777, 143_359],
  ]) {
    const source = facts(pressure);
    const hybrid = hybridPlans(source)[1];
    assert.deepEqual(hybrid.blockers, []);
    assert.equal(hybrid.cards[0].available, 2 * GiB - 1);
    assert.equal(hybrid.cards[2].available, 2 * GiB - 2);
    assert.equal(hybrid.cards[3].available - hybrid.cards[3].weight, remaining);
    assert.equal(source.nodes[0].pools[0].owners[0].id, source.nodes[1].pools[0].owners[0].id);
  }

  const same = nodes(1, 4);
  const sameDraft = draft(same);
  const storage = (capacityBytes: number) => {
    send(same[0], { type: "UPDATE_DEVICE", target: "disk", patch: { capacityBytes } });
    return hybridPlans(captureHybrid(same, sameDraft))[1];
  };
  const enough = storage(8_000_000_064);
  assert.deepEqual(
    enough.pools.filter((pool) => pool.kind === "storage"),
    [
      {
        node: "H1",
        id: "disk",
        kind: "storage",
        available: 8_000_000_064,
        required: 8_000_000_064,
      },
    ],
  );
  assert.deepEqual(enough.blockers, []);
  assert.deepEqual(storage(8_000_000_063).blockers, ["H1/disk: 1 B resident shortage"]);
});

test("HP08 distributes the replicated parameter remainder by cumulative layer boundaries", () => {
  const entries = nodes(3);
  const baseline = captureHybrid(entries, { ...draft(entries), layers: [11, 10, 11] });
  const input = custom(
    entries,
    {
      ...baseline.model.definition,
      id: "custom-gqa",
      parameters: 4_000_000_001,
    },
    6656,
  );
  input.layers = [11, 10, 11];
  const [serial, pipeline, tp, pp] = hybridPlans(captureHybrid(entries, input));
  assert.deepEqual(serial.blockers, []);
  assert.deepEqual(pipeline.blockers, []);
  assert.deepEqual(
    pipeline.cards
      .filter((card) => card.rank === 0)
      .map((card) => [card.replicated, card.weight, card.kvPerSlot]),
    [
      [13_948_352, 1_388_948_352, 22_528],
      [12_680_320, 1_262_680_320, 20_480],
      [13_948_353, 1_388_948_354, 22_528],
    ],
  );
  assert.equal(
    pipeline.cards.reduce((sum, card) => sum + card.weight, 0),
    8_081_154_052,
  );
  assert.ok(
    pipeline.pools
      .filter((pool) => pool.kind === "storage")
      .every((pool) => pool.required === null),
  );
  for (const ref of [tp, pp]) {
    assert.equal(ref.bound, null);
    assert.deepEqual(ref.cards, []);
    assert.deepEqual(ref.blockers, ["Reference requires exactly 4 physical cards"]);
  }

  const large = custom(
    entries,
    {
      ...baseline.model.definition,
      id: "large-parameter-count",
      parameters: 3_999_999_999_999_997,
    },
    6656,
  );
  large.layers = input.layers;
  const [precision] = hybridPlans(captureHybrid(entries, large));
  assert.deepEqual(
    precision.cards.filter((card) => card.rank === 0).map((card) => card.weight),
    [2_749_998_638_948_348, 2_499_998_762_680_320, 2_749_998_638_948_350],
  );
});

test("HP08 isolates missing directions, divisibility and weight shortages by column", () => {
  const entries = nodes();
  const input = draft(entries);
  const widths = hybridPlans(captureHybrid(entries, { ...input, ffn: 6658, ffnSource: "manual" }));
  assert.deepEqual(
    widths.map(({ blockers }) => blockers),
    [[], [], ["FFN 6658 / 4 remainder 2"], []],
  );

  const reverse = input.links.find(
    (link) => link.from === "H1" && link.fromGpu === "gpu-1" && link.toGpu === "gpu-0",
  );
  assert.ok(reverse);
  reverse.enabled = false;
  const missing = hybridPlans(captureHybrid(entries, input));
  assert.deepEqual(
    missing.map(({ bound }) => bound),
    [null, null, 2560, 1035],
  );
  assert.match(missing[0].blockers.join(" "), /Missing enabled direction.*stage 0 ring Rank 1 → 0/);
  assert.equal(missing[0].cards.length, 4);
  reverse.enabled = true;

  send(entries[1], {
    type: "UPDATE_DEVICE",
    target: "gpu-1",
    patch: { capacityBytes: 2_020_575_232 },
  });
  const limited = hybridPlans(captureHybrid(entries, input));
  assert.deepEqual(
    limited.map(({ blockers }) => blockers),
    [[], [], ["stage 0 Rank 3 (H2/gpu-1): 40290304 B weight shortage"], []],
  );
  assert.equal(limited[2].bound, 2560);

  const noReturn = hybridPlans(
    captureHybrid(entries, {
      ...input,
      links: input.links.filter((link) => link.from !== "H2" || link.to !== "H1"),
    }),
  );
  assert.deepEqual(
    noReturn.map(({ bound }) => bound),
    [null, null, null, null],
  );
  assert.match(noReturn[1].blockers.join(" "), /feedback stage 1 → 0 Rank 0/);
  assert.match(noReturn[2].blockers.join(" "), /stage 0 ring Rank 3 → 0/);
});

test("PP reference enforces its layer minimum and odd KV heads affect only divided columns", () => {
  const entries = nodes();
  const m = {
    id: "small-mha",
    architecture: "mha",
    parameters: 4096,
    layers: 3,
    hidden: 8,
    heads: 4,
    kvHeads: 4,
    headDim: 2,
    maxContext: 64,
  } as const;
  const mha = hybridPlans(captureHybrid(entries, { ...custom(entries, m, 8), layers: [1, 2] }));
  assert.deepEqual(
    mha.map(({ blockers }) => blockers),
    [[], [], [], ["PP reference requires at least 4 model layers"]],
  );

  const odd = custom(
    entries,
    {
      ...m,
      id: "odd-gqa",
      architecture: "gqa",
      layers: 4,
      hidden: 12,
      heads: 6,
      kvHeads: 3,
    },
    8,
  );
  odd.layers = [2, 2];
  const gqa = hybridPlans(captureHybrid(entries, odd));
  assert.match(gqa[0].blockers.join(" "), /KV heads 3 \/ 2 remainder 1/);
  assert.match(gqa[2].blockers.join(" "), /KV heads 3 \/ 4 remainder 3/);
  assert.deepEqual(gqa[3].blockers, []);
});

test("capture validates actual checkpoint geometry and model identity across nodes", () => {
  const modelId = "qwen3-0.6b";
  const catalog = ["H1", "H2"].map((id) => standardClusterNode(id, id, [modelId], 8 * GiB, 1, 2));
  const source = captureHybrid(catalog, {
    ...draft(catalog),
    modelId,
    ffnSource: "manual",
    ffn: 3072,
    layers: [14, 14],
  });
  const [plan] = hybridPlans(source);
  assert.equal(plan.geometry.vector, 2048);
  assert.equal(plan.geometry.attention, 176_160_768);
  assert.equal(plan.cards[0].kvPerSlot, 28_672);
  assert.equal(plan.pools.find((pool) => pool.kind === "storage")?.required, null);

  const entries = nodes();
  const profile = {
    id: "conflict-gqa",
    architecture: "gqa",
    parameters: 4096,
    layers: 4,
    hidden: 8,
    heads: 4,
    kvHeads: 2,
    headDim: 2,
    maxContext: 64,
  } as const;
  custom([entries[0]], profile, 8);
  custom([entries[1]], { ...profile, parameters: 4097 }, 8);
  const original = entries.map((entry) => entry.workspace.snapshot);
  const input: HybridSettings = {
    ...draft(entries),
    modelId: profile.id,
    context: 64,
    ffn: 8,
    ffnSource: "manual",
    layers: [2, 2],
  };
  assert.throws(
    () => captureHybrid(entries, input),
    /H2: conflicting model definition or revision/,
  );
  assert.deepEqual(
    entries.map((entry) => entry.workspace.snapshot),
    original,
  );
});

test("capture rejects bad topology without changing workspace and restores only validated facts", () => {
  const entries = nodes();
  const input = draft(entries);
  const source = captureHybrid(entries, input);
  assert.doesNotThrow(() => captureHybrid(entries, { ...input, context: 1 }));
  assert.throws(
    () => captureHybrid(entries, { ...input, ffn: 8192, ffnSource: "manual" }),
    /parameter budget exceeded/,
  );
  for (const [change, error] of [
    [
      (s: typeof source) => {
        s.rule = "forged" as typeof s.rule;
      },
      /unsupported hybrid/,
    ],
    [
      (s: typeof source) => {
        s.settings.layers[0] = 0;
      },
      /stage 0.layers/,
    ],
    [
      (s: typeof source) => {
        s.settings.layers[0]--;
      },
      /must cover all/,
    ],
    [
      (s: typeof source) => {
        s.settings.members.pop();
      },
      /members: expected/,
    ],
    [
      (s: typeof source) => {
        s.settings.members[1] = s.settings.members[0];
      },
      /duplicate physical member/,
    ],
    [
      (s: typeof source) => {
        s.settings.links[0].bandwidth = 0;
      },
      /bandwidth/,
    ],
    [
      (s: typeof source) => {
        s.settings.links[1] = s.settings.links[0];
      },
      /duplicate direction/,
    ],
    [
      (s: typeof source) => {
        s.settings.requests[0].inputTokens = 32768;
      },
      /A.input/,
    ],
    [
      (s: typeof source) => {
        s.settings.requests[0].arrivalStep = 0.5;
      },
      /A.arrival/,
    ],
    [
      (s: typeof source) => {
        s.settings.window = 9;
      },
      /window/,
    ],
    [
      (s: typeof source) => {
        s.settings.offline = [{ node: "H1", gpu: "unused", step: 0 }];
      },
      /invalid or duplicate offline target/,
    ],
    [
      (s: typeof source) => {
        s.settings.ffn = 6658;
      },
      /teaching width/,
    ],
    [
      (s: typeof source) => {
        s.nodes[0].pools[0].id = "forged";
      },
      /invalid local pool/,
    ],
  ] as const) {
    const forged = structuredClone(source);
    change(forged);
    assert.throws(() => readHybridSource(forged), error);
  }

  send(entries[0], { type: "UNINSTALL_VIRTUAL_SOFTWARE", target: "os", software: "sglang" });
  const original = entries[0].workspace.snapshot;
  assert.throws(() => captureHybrid(entries, input), /H1: software/);
  assert.deepEqual(entries[0].workspace.snapshot, original);
});

test("fault step bound comes from sum of individual messages and only derivable columns", () => {
  const entries = nodes();
  const input = draft(entries);
  input.requests.push({ ...input.requests[0], id: "B", arrivalStep: 100 });
  input.offline = [{ node: "H2", gpu: "gpu-1", step: 5220 }];
  const source = captureHybrid(entries, input);
  assert.deepEqual(
    hybridPlans(source).map(({ bound }) => bound),
    [1660, 1660, 5220, 2170],
  );
  input.offline[0].step++;
  assert.throws(() => captureHybrid(entries, input), /offline.step: expected integer 0.5220/);
  source.settings.offline[0].step++;
  assert.throws(() => readHybridSource(source), /offline.step: expected integer 0.5220/);

  input.ffn = 6658;
  input.ffnSource = "manual";
  input.offline[0].step = 2170;
  assert.doesNotThrow(() => captureHybrid(entries, input));
  input.offline[0].step++;
  assert.throws(() => captureHybrid(entries, input), /offline.step: expected integer 0.2170/);

  input.links = [];
  input.offline[0].step = 0;
  assert.throws(() => captureHybrid(entries, input), /no column has a derivable clock bound/);
  assert.doesNotThrow(() => captureHybrid(entries, { ...input, offline: [] }));
});

test("HP12 accepts all sixty directions and a serial bound greater than 32 bits", () => {
  const max = nodes(4, 4);
  const all = draft(max);
  assert.equal(all.links.length, 60);
  assert.equal(
    hybridPlans(captureHybrid(max, { ...all, degree: 4, layers: [8, 8, 8, 8] }))[1].cards.length,
    16,
  );

  const entries = nodes(2, 4, 1024 * GiB);
  const input = custom(
    entries,
    {
      id: "long-gqa",
      architecture: "gqa",
      parameters: 2_216_404_451_328,
      layers: 256,
      hidden: 65536,
      heads: 512,
      kvHeads: 4,
      headDim: 128,
      maxContext: 8192,
    },
    4,
  );
  input.degree = 4;
  input.layers = [128, 128];
  input.links = input.links.map((link) => ({ ...link, bandwidth: 1, latency: 64 }));
  input.requests = [{ id: "A", arrivalStep: 4096, inputTokens: 1, outputTokens: 64 }];
  input.offline = [{ node: "H2", gpu: null, step: 25_853_845_760 }];
  const result = captureHybrid(entries, input);
  const long = hybridPlans(result)[1];
  assert.equal(long.bound, 25_853_845_760);
  assert.equal(long.cards[0].weight, 554_101_112_832);
  assert.equal(long.cards[0].kvPerSlot, 65_536);
  assert.equal(long.cards[0].scratch, 32_768);
  assert.deepEqual(long.blockers, []);
  assert.doesNotThrow(() => readHybridSource(JSON.parse(JSON.stringify(result))));
  input.offline[0].step++;
  assert.throws(
    () => captureHybrid(entries, input),
    /offline.step: expected integer 0.25853845760/,
  );
});
