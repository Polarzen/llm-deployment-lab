import assert from "node:assert/strict";
import { test } from "node:test";
import { GiB } from "../src/domain.ts";
import { tensorExpertExample } from "../src/tensor-expert-examples.ts";
import { compareTensorExpert, observeTensorExpert } from "../src/tensor-expert-scheduling.ts";
import { tripleExample, tripleExamples } from "../src/triple-examples.ts";
import { readTripleSource, tripleLayer } from "../src/triple-source.ts";

test("TR examples are valid, independent sources", () => {
  for (const id of tripleExamples) {
    const source = tripleExample(id);
    const copy = readTripleSource(source);
    assert.deepEqual(copy, source);
    assert.notEqual(copy, source);
    assert.notEqual(copy.rows, source.rows);
    assert.notEqual(copy.rows[0], source.rows[0]);
    assert.notEqual(copy.capacities, source.capacities);
    assert.notEqual(copy.multipliers, source.multipliers);
    source.rows[0].input = 0;
    source.capacities[0] = 0;
    source.multipliers[0] = 0;
    assert.deepEqual(tripleExample(id), copy);
  }
  assert.equal(tripleExample("TR05").capacities[1], 975);
  assert.equal(tripleExample("TR05-fit").capacities[1], 976);
  const max = tripleExample("TR12");
  assert.deepEqual(
    max.rows.map(({ id, home, input, output }) => [id, home, input, output]),
    Array.from("ABCDEFGH", (id, index) => [id, index % 2, 120, 8]),
  );
});

test("TR source rejects unsupported shape, inherited fields and sparse arrays", () => {
  const base = tripleExample("TR01");
  const { rows, ...fields } = base;
  const sticky = Object.create({ rows });
  Object.assign(sticky, fields);
  const inheritedRow = Object.assign(Object.create({ home: 0 }), rows[0]);
  Reflect.deleteProperty(inheritedRow, "home");
  const sparse = base.capacities.slice();
  Reflect.deleteProperty(sparse, 0);
  const inheritedEntry = Object.assign(Object.create(Array.prototype), { 0: 8 * GiB });
  Object.setPrototypeOf(sparse, inheritedEntry);
  const extra = Object.defineProperty({ ...base }, "extra", { value: true });
  const accessor = Object.defineProperty({ ...base }, "rule", {
    get: () => assert.fail("unexpected field getter call"),
  });
  const computedEntry = Object.defineProperty(base.capacities.slice(), 0, {
    get: () => assert.fail("unexpected array getter call"),
  });
  for (const input of [
    null,
    { ...base, extra: true },
    extra,
    sticky,
    accessor,
    { ...base, capacities: computedEntry },
    { ...base, [Symbol("extra")]: true },
    { ...base, rows: [inheritedRow] },
    { ...base, rows: [{ ...rows[0], extra: true }] },
    { ...base, capacities: sparse },
    { ...base, multipliers: Array(8) },
    { ...base, rows: Array(1) },
    { ...base, rows: Object.assign(rows.slice(), { extra: true }) },
  ]) {
    assert.throws(() => readTripleSource(input), /invalid fields|dense array|expected own entry/);
  }
});

test("TR source enforces bounded fields and unique rows and choices", () => {
  const base = tripleExample("TR01");
  const [row] = base.rows;
  for (const [field, value] of [
    ["rule", "triple-v2"],
    ["handoff", 0],
    ["layers", 17],
    ["cut", 2],
    ["window", 0],
    ["bandwidth", 0],
    ["latency", 65],
    ["ppBandwidth", 65537],
    ["ppLatency", -1],
    ["fault", 1e12 + 1],
    ["fault", NaN],
    ["fault", Infinity],
    ["fault", 0.5],
    ["capacities", [8 * GiB]],
    ["capacities", [8 * GiB + 1, ...base.capacities.slice(1)]],
    ["multipliers", [9, ...base.multipliers.slice(1)]],
    ["rows", [row, row]],
  ] as const) {
    assert.throws(() => readTripleSource({ ...base, [field]: value }), new RegExp(field));
  }
  for (const [field, value] of [
    ["id", "abc"],
    ["id", "ABCDEFGHI"],
    ["id", "A\n"],
    ["home", 2],
    ["input", 121],
    ["output", 9],
    ["first", -1],
    ["second", 0],
    ["second", 4],
    ["weight", 10_000],
  ] as const) {
    assert.throws(
      () => readTripleSource({ ...base, rows: [{ ...row, [field]: value }] }),
      new RegExp(field),
    );
  }
  assert.deepEqual(
    readTripleSource({ ...base, capacities: Array(8).fill(0), fault: 1e12 }).capacities,
    Array(8).fill(0),
  );
});

test("TR layer uses the TE01 degree-two layer and adapts its request and link rates", () => {
  const source = tripleExample("TR01");
  const baseline = compareTensorExpert(tensorExpertExample("TE01"));
  assert.deepEqual(
    tripleLayer(source, source.rows[0], 0),
    observeTensorExpert(baseline.source, baseline.runs[1], 1, 1),
  );

  source.bandwidth = 2;
  source.latency = 4;
  source.multipliers[6] = 7;
  const row = { id: "B", home: 1, input: 120, output: 8, first: 1, second: 3, weight: 4900 };
  const te = tensorExpertExample("TE01");
  const { settings } = te.expert;
  settings.members[2].multiplier = 7;
  settings.requests = [
    {
      id: "B",
      home: { node: "N1", gpu: "gpu-0" },
      inputTokens: 120,
      outputTokens: 1,
      arrivalStep: 0,
      choices: [
        { expert: 1, weight: 4900 },
        { expert: 3, weight: 5100 },
      ],
    },
  ];
  for (const link of settings.links) {
    link.bandwidth = 2;
    link.latency = 4;
  }
  const adapted = compareTensorExpert(te);
  assert.deepEqual(
    tripleLayer(source, row, 1),
    observeTensorExpert(adapted.source, adapted.runs[1], 1, 1),
  );
});

test("TR uses multipliers through 8 and retains the full shifted packet timeline", () => {
  const source = tripleExample("TR01");
  source.multipliers[0] = 8;
  source.multipliers[2] = 6;
  assert.equal(readTripleSource(source).multipliers[0], 8);
  const row = source.rows[0];
  const actual = tripleLayer(source, row, 0);
  const base = tripleLayer(source, row, 1);
  const find = (phase: string) => actual.stages.find((stage) => stage.phase === phase);
  assert.deepEqual(find("common")?.work, [32, 4, 0, 0]);
  assert.deepEqual(find("compute")?.work, [48, 6, 36, 6]);
  assert.deepEqual(find("merge")?.work, [8, 1, 0, 0]);
  assert.equal(actual.end - base.end, 32 - 4 + (48 - 6) + (8 - 1));
  assert.deepEqual(
    actual.stages.flatMap(({ messages }) => messages).map(({ start, end }) => end - start),
    base.stages.flatMap(({ messages }) => messages).map(({ start, end }) => end - start),
  );
});
