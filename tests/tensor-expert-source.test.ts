import assert from "node:assert/strict";
import { test } from "node:test";
import { expertExample } from "../src/expert-examples.ts";
import { expertPlans, readExpertSource } from "../src/expert-source.ts";
import { tensorExpertExample } from "../src/tensor-expert-examples.ts";
import { compareTensorExpert } from "../src/tensor-expert-scheduling.ts";
import {
  fromExpert,
  loadTensorExpertFlow,
  readTensorExpertSource,
  tensorExpertPlans,
} from "../src/tensor-expert-source.ts";

test("TE01 budgets all physical members and reserves request bytes only for its home group", () => {
  const source = tensorExpertExample("TE01");
  const plans = tensorExpertPlans(source);
  assert.deepEqual(
    plans.map(({ degree, groups }) => [degree, groups]),
    [
      [1, 4],
      [2, 2],
      [4, 1],
    ],
  );
  assert.deepEqual(
    plans.map(({ cards }) => cards.map(({ weight }) => weight)),
    [
      [896, 896, 896, 896],
      [704, 704, 704, 704],
      [608, 608, 608, 608],
    ],
  );
  assert.deepEqual(
    plans.map(({ cards }) => cards.reduce((total, card) => total + card.weight, 0)),
    [3584, 2816, 2432],
  );
  assert.deepEqual(
    plans.map(({ cards }) =>
      cards.map(({ buffer, scratch, resident, kvPerSlot }) => [
        buffer,
        scratch,
        resident,
        kvPerSlot,
      ]),
    ),
    [
      Array.from({ length: 4 }, () => [64, 0, 960, 16]),
      Array.from({ length: 4 }, () => [64, 32, 800, 8]),
      Array.from({ length: 4 }, () => [64, 16, 688, 4]),
    ],
  );
  assert.deepEqual(
    plans.map(({ requests }) => requests),
    [
      [{ id: "A", home: 0, slots: 4, bytes: 112 }],
      [{ id: "A", home: 0, slots: 4, bytes: 80 }],
      [{ id: "A", home: 0, slots: 4, bytes: 64 }],
    ],
  );
  for (const { degree, cards, blockers, pools } of plans) {
    assert.deepEqual(blockers, []);
    assert.deepEqual(
      pools.filter(({ kind }) => kind === "storage").map(({ required }) => required),
      [null, null],
    );
    assert.deepEqual(
      cards.map(({ node, gpu }) => ({ node, gpu })),
      source.expert.settings.members.map(({ node, gpu }) => ({ node, gpu })),
    );
    for (const { rank, group, lane } of cards) assert.equal(group * degree + lane, rank);
  }

  const withoutReplication = tensorExpertPlans(tensorExpertExample("TE05-no-replica"));
  assert.deepEqual(
    withoutReplication.map(({ cards }) => cards[0].weight),
    [896, 640, 512],
  );
  assert.deepEqual(
    withoutReplication.map(({ requests }) => requests),
    plans.map(({ requests }) => requests),
  );
});

test("TE04 projects manual anchors after reordering while preserving physical references", () => {
  const source = tensorExpertExample("TE04-manual");
  const plans = tensorExpertPlans(source);
  const middle = plans[1];
  assert.deepEqual(middle.owners, [0, 1, 0, 1]);
  assert.deepEqual(
    middle.cards.map(({ node, gpu, experts }) => [node, gpu, experts]),
    [
      ["N0", "gpu-0", [0, 2]],
      ["N1", "gpu-0", [0, 2]],
      ["N0", "gpu-1", [1, 3]],
      ["N1", "gpu-1", [1, 3]],
    ],
  );
  assert.deepEqual(tensorExpertPlans(tensorExpertExample("TE04"))[1].owners, [0, 0, 1, 1]);
  const rotated = fromExpert(source.expert, "round-robin");
  assert.deepEqual(tensorExpertPlans(rotated)[0].owners, [0, 1, 2, 3]);
  assert.deepEqual(tensorExpertPlans(rotated)[1].owners, [0, 1, 0, 1]);
  source.expert.settings.requests[0].home = { node: "N0", gpu: "gpu-1" };
  assert.deepEqual(
    tensorExpertPlans(source).map(({ requests }) => requests[0].home),
    [2, 1, 0],
  );
  assert.deepEqual(
    tensorExpertPlans(tensorExpertExample("TE08")).map(({ degree }) => degree),
    [1, 2],
  );
  assert.deepEqual(
    tensorExpertPlans(tensorExpertExample("TE12")).map(({ cards, groups }) => [
      cards.length,
      groups,
    ]),
    [
      [8, 8],
      [8, 4],
      [8, 2],
    ],
  );
});

test("TE05 distinguishes column residency from request reservations and rejects indivisible geometry", () => {
  const shortage = tensorExpertPlans(tensorExpertExample("TE05-resident-minus"))[1];
  assert.deepEqual(shortage.blockers, ["Rank 1 (N0/gpu-1): 1 B resident shortage"]);
  for (const [name, available, slots, bytes] of [
    ["TE05-resident-fit", 800, 4, 80],
    ["TE05", 879, 4, 80],
    ["TE05-fit", 880, 4, 80],
    ["TE05-vllm-minus", 975, 16, 176],
    ["TE05-vllm-fit", 976, 16, 176],
  ] as const) {
    const plan = tensorExpertPlans(tensorExpertExample(name))[1];
    assert.deepEqual(plan.blockers, []);
    assert.deepEqual(plan.requests, [{ id: "A", home: 0, slots, bytes }]);
    assert.equal(plan.cards[1].available, available);
    assert.equal(plan.cards[1].resident, 800);
  }
  for (const [name, degrees, reason] of [
    ["TE05-uneven-shared", [4], /U .*194 \/ 4 remainder 2/],
    ["TE05-uneven-kv", [4], /J .*2 \/ 4 remainder 2/],
    ["TE05-uneven-expert", [2, 4], /Ne .*191 \/ [24] remainder [13]/],
  ] as const) {
    const plans = tensorExpertPlans(tensorExpertExample(name));
    assert.deepEqual(
      plans.filter(({ blockers }) => blockers.length).map(({ degree }) => degree),
      degrees,
    );
    for (const plan of plans.filter(({ blockers }) => blockers.length)) {
      assert.match(plan.blockers[0], reason);
      assert.deepEqual(plan.cards, []);
      assert.deepEqual(plan.requests, []);
    }
  }
});

test("explicit virtual file storage requires one full copy per participating node", () => {
  const source = { ...tensorExpertExample("TE01"), fileBytes: 100 };
  const disks = source.expert.nodes.map(({ pools }) => {
    const disk = pools.find(({ kind }) => kind === "storage");
    assert.ok(disk);
    disk.capacity = 101;
    disk.reserved = 1;
    return disk;
  });
  const atCapacity = compareTensorExpert(source);
  for (const run of atCapacity.runs) {
    assert.deepEqual(run.plan.blockers, []);
    assert.deepEqual(
      run.plan.pools
        .filter(({ kind }) => kind === "storage")
        .map(({ node, available, required }) => [node, available, required]),
      [
        ["N0", 100, 100],
        ["N1", 100, 100],
      ],
    );
    assert.equal(run.rows[0].outputs.length, 1);
  }
  disks[1].reserved++;
  for (const run of compareTensorExpert(source).runs) {
    assert.deepEqual(run.plan.blockers, ["N1/storage: 1 B resident shortage"]);
    assert.equal(run.sent, 0);
    assert.equal(run.lastDelivery, null);
    assert.deepEqual(run.rounds, []);
  }
});

test("the optional virtual file size is a positive safe integer and an own field", () => {
  const source = tensorExpertExample("TE01");
  assert.equal(Object.hasOwn(readTensorExpertSource(source), "fileBytes"), false);
  for (const fileBytes of [
    undefined,
    null,
    0,
    -1,
    1.5,
    "100",
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    assert.throws(() => readTensorExpertSource({ ...source, fileBytes }), /tensorExpert.fileBytes/);
  }
  const inherited = Object.assign(Object.create({ fileBytes: 100 }), source);
  assert.throws(() => readTensorExpertSource(inherited), /fileBytes: expected own field/);
  assert.equal(
    readTensorExpertSource({ ...source, fileBytes: Number.MAX_SAFE_INTEGER }).fileBytes,
    Number.MAX_SAFE_INTEGER,
  );
});

test("preflight orders node and card blockers by physical order before required directions", () => {
  const source = tensorExpertExample("TE10");
  source.expert.nodes.reverse();
  for (const node of source.expert.nodes) {
    node.faults.push({
      id: "missing-heads",
      target: "model-0",
      enabled: true,
      duration: "run",
      kind: "metadata-missing",
      field: "kvHeads",
    });
    const gpu = node.pools.find(({ kind }) => kind === "gpu");
    assert.ok(gpu);
    gpu.capacity = 799;
  }
  const middle = tensorExpertPlans(readTensorExpertSource(source))[1];
  assert.deepEqual(middle.blockers.slice(0, -1), [
    "N0: metadata-missing kvHeads",
    "N1: metadata-missing kvHeads",
    "Rank 0 (N0/gpu-0): 1 B resident shortage",
    "Rank 2 (N1/gpu-0): 1 B resident shortage",
  ]);
  assert.match(middle.blockers[4], /shared-ring/);
});

test("an indivisible column still reports a required physical direction", () => {
  const source = tensorExpertExample("TE05-uneven-kv");
  const forward = source.expert.settings.links.find(({ from, to }) => from === "N0" && to === "N1");
  assert.ok(forward);
  forward.enabled = false;

  const wide = tensorExpertPlans(readTensorExpertSource(source))[2];
  assert.equal(wide.blockers.length, 2);
  assert.equal(wide.blockers[0], "J (KV heads) 2 / 4 remainder 2");
  assert.match(
    wide.blockers[1],
    /shared-ring, group 0, request A, layer 1, Rank 1 N0\/gpu-1 → Rank 2 N1\/gpu-0/,
  );
  assert.deepEqual(wide.cards, []);
  assert.deepEqual(wide.requests, []);
});

test("TE10 requires only its one-way ring edges and directed exchanges across all overrides", () => {
  const missingShared = tensorExpertPlans(tensorExpertExample("TE10"));
  assert.deepEqual(
    missingShared.map(({ blockers }) => blockers.length),
    [0, 1, 0],
  );
  assert.match(
    missingShared[1].blockers[0],
    /shared-ring, group 0, request A, layer 1, Rank 1 N0\/gpu-1 → Rank 0 N0\/gpu-0/,
  );

  const missingReturn = tensorExpertPlans(tensorExpertExample("TE10-return"));
  assert.deepEqual(
    missingReturn.map(({ blockers }) => blockers.length),
    [1, 1, 1],
  );
  for (const column of missingReturn.slice(0, 2)) {
    assert.match(column.blockers[0], /combine, group [12], request A, token 1, layer 1, choice 2/);
  }
  assert.match(missingReturn[2].blockers[0], /shared-ring/);

  assert.deepEqual(tensorExpertPlans(tensorExpertExample("TE10-empty"))[1].blockers, []);
  const missingExpert = tensorExpertPlans(tensorExpertExample("TE10-override"))[1].blockers;
  assert.equal(missingExpert.length, 2);
  for (const blocker of missingExpert)
    assert.match(blocker, /expert-ring, group 1, request A, token 1, layer 1, choice 2, expert 2/);

  const source = tensorExpertExample("TE10-return");
  source.expert.settings.context = 1; // Admission will reject A. Preflight still checks its paths.
  assert.deepEqual(
    tensorExpertPlans(readTensorExpertSource(source))[1].blockers,
    missingReturn[1].blockers,
  );
});

test("TE uses its own exact offline bound while preserving legacy limits and input ownership", () => {
  const source = tensorExpertExample("TE01");
  const expert = source.expert;
  const fatal = { node: "N1", gpu: "gpu-1", step: 297 };
  expert.settings.offline = [fatal];
  assert.throws(() => readExpertSource(expert), /offline.step/);
  const actual = fromExpert(expert, "linear", 64);
  assert.equal(tensorExpertPlans(actual)[0].bound, 297);
  assert.deepEqual(actual.expert.settings.offline, [fatal]);
  assert.deepEqual(readTensorExpertSource(JSON.parse(JSON.stringify(actual))), actual);
  assert.notEqual(actual.expert.settings.offline[0], fatal);

  fatal.step = 298;
  assert.throws(() => readTensorExpertSource(source), /offline.step.*297/);
  fatal.step = 1.5;
  assert.throws(() => readTensorExpertSource(source), /offline.step/);
  fatal.step = 0;
  expert.settings.offline.push({ ...fatal });
  assert.throws(() => readTensorExpertSource(source), /duplicate offline target/);
  expert.settings.offline.pop();

  expert.settings.links.forEach((link) => {
    link.enabled = false;
  });
  assert.equal(tensorExpertPlans(readTensorExpertSource(source))[2].bound, 7073);
  const large = tensorExpertExample("TE12");
  const largeFault = { node: "N1", gpu: null, step: 326_577_143_808 };
  large.expert.settings.offline.push(largeFault);
  assert.deepEqual(
    tensorExpertPlans(readTensorExpertSource(large)).map(({ bound }) => bound),
    Array(3).fill(326_577_143_808),
  );
  largeFault.step++;
  assert.throws(() => readTensorExpertSource(large), /offline.step.*326577143808/);
});

test("TE rejects invalid copied input without loosening the old EP reader", () => {
  assert.throws(() => fromExpert(expertExample("EP05-mla").source), /requires a GQA MoE/);
  const source = tensorExpertExample("TE01");
  assert.throws(() => readTensorExpertSource({ ...source, extra: true }), /invalid fields/);
  assert.throws(() => readTensorExpertSource({ ...source, placement: "replica" }), /placement/);
  assert.throws(() => readTensorExpertSource({ ...source, replicated: 257 }), /replicated/);
  const { offline, ...missingOffline } = source.expert.settings;
  const inheritedOffline = Object.assign(Object.create({ offline }), missingOffline);
  assert.throws(
    () =>
      readTensorExpertSource({
        ...source,
        expert: { ...source.expert, settings: inheritedOffline },
      }),
    /expert.settings: invalid fields/,
  );
  const badDirection = structuredClone(source);
  badDirection.expert.settings.links[0].fromGpu = null;
  assert.throws(() => readTensorExpertSource(badDirection), /invalid or duplicate direction/);
  const invalid = tensorExpertExample("TE07");
  const { members, overrides, requests } = invalid.expert.settings;
  overrides[0].layer = 2;
  assert.throws(() => readTensorExpertSource(invalid), /expected an expert layer/);
  overrides[0].layer = 3;
  overrides.push(structuredClone(overrides[0]));
  assert.throws(() => readTensorExpertSource(invalid), /duplicate override/);
  overrides.pop();
  requests[0].choices[1].expert = requests[0].choices[0].expert;
  assert.throws(() => readTensorExpertSource(invalid), /duplicate expert/);
  members[1] = { ...members[0] };
  assert.throws(() => readTensorExpertSource(invalid), /duplicate physical member/);
});

test("TE08 T=1 reproduces legacy placed card budgets and TE11 loads only flow", () => {
  const source = tensorExpertExample("TE08");
  const old = expertPlans(source.expert)[1];
  const single = tensorExpertPlans(source)[0];
  assert.deepEqual(single.blockers, old.blockers);
  assert.deepEqual(single.requests, old.requests);
  assert.deepEqual(
    single.cards.map(({ group, lane, scratch, resident, ...card }) => {
      assert.equal(group, card.rank);
      assert.equal(lane, 0);
      assert.equal(scratch, 0);
      assert.equal(resident, card.weight + card.buffer);
      return card;
    }),
    old.cards,
  );

  const current = { ...tensorExpertExample("TE11-slow"), fileBytes: 100 };
  const record = { ...tensorExpertExample("TE09"), fileBytes: 200 };
  const before = structuredClone(current);
  const loaded = loadTensorExpertFlow(current, record);
  const { requests, overrides, offline } = record.expert.settings;
  assert.deepEqual(loaded, {
    ...before,
    expert: {
      ...before.expert,
      settings: { ...before.expert.settings, requests, overrides, offline },
    },
  });
  assert.deepEqual(current, before);
  assert.notEqual(loaded.expert.settings.requests[0], requests[0]);

  const fast = tensorExpertExample("TE01");
  assert.equal(Object.hasOwn(loadTensorExpertFlow(fast, record), "fileBytes"), false);
  const slowerFlow = structuredClone(current);
  slowerFlow.expert.settings.offline.push({ node: "N1", gpu: null, step: 473 });
  assert.doesNotThrow(() => readTensorExpertSource(slowerFlow));
  assert.throws(() => loadTensorExpertFlow(fast, slowerFlow), /offline.step.*297/);
  assert.deepEqual(fast.expert.settings.offline, []);

  const otherFlow = tensorExpertExample("TE07");
  otherFlow.expert.settings.requests[0].home = { node: "N1", gpu: "gpu-1" };
  otherFlow.expert.settings.offline = [{ node: "N1", gpu: "gpu-1", step: 10 }];
  assert.throws(
    () => loadTensorExpertFlow(tensorExpertExample("TE08"), otherFlow),
    /incompatible model revision; incompatible expert layer table; request A: missing physical home N1\/gpu-1; offline: missing physical target N1\/gpu-1/,
  );
});
