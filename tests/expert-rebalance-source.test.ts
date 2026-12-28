import assert from "node:assert/strict";
import { test } from "node:test";
import { balanceExample } from "../src/expert-balance-examples.ts";
import {
  batchSource,
  initialRebalance,
  loadRebalanceFlow,
  readRebalanceSource,
} from "../src/expert-rebalance-source.ts";
import type { RebalanceSource } from "../src/expert-rebalance-types.ts";
import { plannedHeat, planReplication } from "../src/expert-replication.ts";

test("LB05 materializes the selected initial layout from independent LB facts", () => {
  const { source: lb } = balanceExample("LB05");
  const original = structuredClone(lb);
  const primary = initialRebalance(lb, "primary");
  const manual = initialRebalance(lb);
  const auto = initialRebalance(lb, "auto");
  assert.deepEqual(primary.base.copies, []);
  assert.deepEqual(manual.base, lb);
  assert.deepEqual(auto.base.copies, planReplication(lb).copies);
  assert.notDeepEqual(
    auto.base.copies,
    planReplication({ ...lb, heat: plannedHeat(lb.source) }).copies,
  );
  assert.deepEqual(auto.sequence, ["A"]);

  const template = auto.templates[0];
  template.requests[0].choices[0].expert = 0;
  const rebalance = readRebalanceSource(auto);
  assert.deepEqual(rebalance.base, auto.base);
  assert.notDeepEqual(rebalance.templates[0].requests, auto.base.source.settings.requests);

  const batch = batchSource(rebalance, "A", []);
  assert.deepEqual(batch.copies, []);
  assert.deepEqual(batch.source.settings.requests, template.requests);
  batch.source.settings.requests[0].choices[0].expert = 2;
  assert.equal(rebalance.templates[0].requests[0].choices[0].expert, 0);
  assert.deepEqual(lb, original);
  assert.throws(() => batchSource(rebalance, "B", []), /unknown template/);
  assert.throws(() => readRebalanceSource({ ...manual, initial: "primary" }), /cannot have copies/);
});

test("flow load preserves target facts and validates model and exact physical identities", () => {
  const history = initialRebalance(balanceExample("LB10").source);
  const current = initialRebalance(balanceExample("LB09").source, "primary");
  current.base.source.settings.members.reverse();
  current.base.source.settings.links[0].bandwidth = 2048;
  current.policy.period = 4;
  history.templates[0].id = "history";
  history.sequence = ["history", "history"];
  const before = structuredClone(current);

  const loaded = loadRebalanceFlow(current, history);
  assert.deepEqual(loaded, { ...before, templates: history.templates, sequence: history.sequence });
  assert.deepEqual(batchSource(loaded, "history", []).source.settings.offline, [
    { node: "N1", gpu: null, step: 7 },
  ]);
  loaded.templates[0].requests[0].home.gpu = "no-card";
  assert.notEqual(history.templates[0].requests[0].home.gpu, "no-card");
  assert.deepEqual(current, before);
  assert.throws(
    () => loadRebalanceFlow(current, initialRebalance(balanceExample("LB08").source)),
    /incompatible model/,
  );
  assert.throws(
    () => loadRebalanceFlow(initialRebalance(balanceExample("LB02").source), history),
    /participating physical card/,
  );
});

test("template structure is strict and direction availability belongs to each batch execution", () => {
  const rebalance = initialRebalance(balanceExample("LB07").source);
  rebalance.templates[0].requests[0].inputTokens = rebalance.base.source.settings.context;
  assert.doesNotThrow(() => readRebalanceSource(rebalance));

  const rejects: Array<[edit: (source: RebalanceSource) => void, expected: RegExp]> = [
    [(source) => Object.assign(source, { extras: [] }), /invalid fields/],
    [(source) => Object.assign(source.templates[0], { cache: [] }), /invalid fields/],
    [
      (source) => {
        source.templates[0].id = "bad template";
      },
      /invalid template ID/,
    ],
    [(source) => source.templates.push(source.templates[0]), /duplicate template/],
    [
      (source) => {
        source.sequence = [];
      },
      /expected 1–32 entries/,
    ],
    [
      (source) => {
        source.templates = [];
      },
      /expected 1–8 entries/,
    ],
    [(source) => source.sequence.push("missing"), /unknown template/],
    [
      (source) => source.templates[0].requests.push(source.templates[0].requests[0]),
      /duplicate request/,
    ],
    [
      (source) => {
        source.templates[0].requests[0].choices[0].weight = 1;
      },
      /weights must sum/,
    ],
    [
      (source) => {
        const choices = source.templates[0].requests[0].choices;
        choices[1].expert = choices[0].expert;
      },
      /duplicate expert/,
    ],
    [
      (source) => source.templates[0].offline.push({ node: "missing", gpu: null, step: 0 }),
      /offline target/,
    ],
    [
      (source) =>
        source.templates[0].overrides.push({
          request: source.templates[0].requests[0].id,
          token: 2,
          layer: 1,
          choices: source.templates[0].requests[0].choices,
        }),
      /token/,
    ],
    [
      (source) => {
        source.templates[0].requests[0].outputTokens = 65;
      },
      /output/,
    ],
  ];
  for (const [edit, expected] of rejects) {
    const invalid = structuredClone(rebalance);
    edit(invalid);
    assert.throws(() => readRebalanceSource(invalid), expected);
  }
});

test("maximum library, sequence, output and coverage stay independently bounded", () => {
  const rebalance = initialRebalance(balanceExample("LB12-grid").source);
  const template = rebalance.templates[0];
  assert.equal(template.requests.length, 16);
  assert.equal(
    template.requests.reduce((sum, row) => sum + row.outputTokens, 0),
    64,
  );
  assert.equal(template.overrides.length, 256);
  assert.doesNotThrow(() => readRebalanceSource(rebalance));

  const requests = template.requests
    .slice(0, 8)
    .map((request) => ({ ...request, outputTokens: 1 }));
  const overrides = requests.flatMap(({ id, choices }) =>
    [1, 2, 3, 4].map((layer) => ({ request: id, token: 1, layer, choices })),
  );
  rebalance.templates = Array.from({ length: 8 }, (_, i) => ({
    id: String(i),
    requests,
    overrides,
    offline: [],
  }));
  rebalance.sequence = Array.from({ length: 32 }, (_, i) => String(i % 8));
  assert.equal(readRebalanceSource(rebalance).base.copies.length, 64);
  assert.throws(
    () =>
      readRebalanceSource({
        ...rebalance,
        templates: [...rebalance.templates, { ...template, id: "extra" }],
      }),
    /expected 1–8 entries/,
  );
  assert.throws(
    () =>
      readRebalanceSource({
        ...rebalance,
        sequence: [...rebalance.sequence, "0"],
      }),
    /expected 1–32 entries/,
  );

  const extraCoverage = structuredClone(rebalance);
  extraCoverage.templates[0].overrides.push({ ...overrides[0], layer: 5 });
  assert.throws(() => readRebalanceSource(extraCoverage), /total coverage exceeds 256/);

  const extraOutput = structuredClone(rebalance);
  extraOutput.templates[0].requests[0].outputTokens = 2;
  extraOutput.sequence = [
    "0",
    ...extraOutput.sequence.slice(1).map((id) => (id === "0" ? "1" : id)),
  ];
  assert.throws(() => readRebalanceSource(extraOutput), /total output positions exceed 256/);

  const extraBatchOutput = structuredClone(rebalance);
  extraBatchOutput.templates[0].requests[0].outputTokens = 58;
  assert.throws(() => readRebalanceSource(extraBatchOutput), /total output limit is 64/);
});

test("each policy setting accepts inclusive integral bounds", () => {
  const source = initialRebalance(balanceExample("LB02").source);
  const bounds = {
    window: [1, 8],
    period: [1, 32],
    threshold: [10001, 80000],
    consecutive: [1, 8],
    cooldown: [0, 31],
    minGain: [0, 10000],
  };
  for (const [key, [min, max]] of Object.entries(bounds)) {
    for (const value of [min, max])
      assert.doesNotThrow(() =>
        readRebalanceSource({
          ...source,
          policy: { ...source.policy, [key]: value },
        }),
      );
    for (const value of [min - 1, max + 1, min + 0.5])
      assert.throws(
        () =>
          readRebalanceSource({
            ...source,
            policy: { ...source.policy, [key]: value },
          }),
        new RegExp(`policy\\.${key}`),
      );
  }
});
