import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { validateExperiment } from "../desktop/experiment-validation.ts";
import { decodeExperiment } from "../src/experiment.ts";
import { tripleExample } from "../src/triple-examples.ts";
import {
  createTripleRecord,
  readTripleArchive,
  type TripleArchive,
  type TripleRecord,
  verifyTripleRecord,
} from "../src/triple-record.ts";
import { compareTriple } from "../src/triple-scheduling.ts";

const exampleIds = [
  "TR01",
  "TR02",
  "TR03",
  "TR04",
  "TR05",
  "TR06",
  "TR07",
  "TR08",
  "TR09",
  "TR10",
  "TR11",
  "TR12",
] as const;
const recordOf = (id: (typeof exampleIds)[number]) =>
  createTripleRecord(id, id, "A", compareTriple(tripleExample(id)));
const archive = (record: TripleRecord) => ({
  version: 1 as const,
  setups: [],
  records: [record],
});

test("all built-in comparisons round-trip compact evidence and verify independently", () => {
  for (const id of exampleIds) {
    const record = recordOf(id);
    const saved = readTripleArchive(JSON.parse(JSON.stringify(archive(record))), false);
    assert.deepEqual(saved, archive(record), id);
    const before = structuredClone(saved.records[0]);
    const { comparison, difference } = verifyTripleRecord(saved.records[0]);
    assert.equal(difference, null, id);
    for (const [index, column] of record.expected.entries()) {
      assert.equal(Object.hasOwn(column, "events"), false);
      assert.equal(Object.hasOwn(column, "packets"), false);
      assert.equal(column.eventCount, comparison.runs[index].events.length);
      assert.equal(column.packetCount, comparison.runs[index].packets.length);
    }
    assert.deepEqual(saved.records[0], before, id);
  }
});

test("rejects malformed archive metadata and rejects restoring runtime state", () => {
  const record = recordOf("TR01");
  const setup = { scene: "A", source: record.source };
  assert.deepEqual(readTripleArchive({ version: 1, setups: [setup], records: [] }, false).setups, [
    setup,
  ]);
  for (const invalid of [
    { version: 1, setups: [], records: [] },
    { version: 2, setups: [setup], records: [] },
    { version: 1, setups: [setup, setup], records: [] },
    { version: 1, setups: [{ ...setup, scene: "B" }], records: [] },
    { ...archive(record), records: [record, record] },
    {
      ...archive(record),
      records: [record, { ...record, id: "other" }, { ...record, id: "third" }],
    },
    archive({ ...record, id: "../../example" }),
    archive({ ...record, name: "test\u0000" }),
    archive({ ...record, expected: record.expected.slice(0, 2) }),
    {
      ...archive(record),
      records: [
        {
          ...record,
          expected: [{ ...record.expected[0], packets: [] }, ...record.expected.slice(1)],
        },
      ],
    },
  ]) {
    assert.throws(() => readTripleArchive(invalid, false), /triple\./);
  }
  const fromB = { ...record, scene: "B" as const };
  assert.throws(() => readTripleArchive(archive(fromB), false), /scene/);
  assert.deepEqual(readTripleArchive(archive(fromB), true).records, [fromB]);
});

test("rejects impossible layout, memory, accounting, delivery and terminal clocks", () => {
  const record = recordOf("TR01");
  type Run = TripleRecord["expected"][number];
  const mutations: [(run: Run) => void, RegExp][] = [
    [
      (run) => {
        run.cards[0].gpu = "gpu-99";
      },
      /cards/,
    ],
    [
      (run) => {
        run.cards[0].available++;
      },
      /cards/,
    ],
    [
      (run) => {
        run.cards[0].released++;
      },
      /cards/,
    ],
    [
      (run) => {
        run.cards[0].peak++;
      },
      /cards/,
    ],
    [
      (run) => {
        run.tpBytes = Number.MAX_SAFE_INTEGER;
      },
      /tpBytes/,
    ],
    [
      (run) => {
        run.busy[0] = Number.MAX_SAFE_INTEGER;
      },
      /busy/,
    ],
    [
      (run) => {
        run.eventCount = -1;
      },
      /eventCount/,
    ],
    [
      (run) => {
        run.packetCount = 0;
      },
      /packetCount/,
    ],
    [
      (run) => {
        run.deliveries[0].row = "unknown";
      },
      /deliveries/,
    ],
    [
      (run) => {
        run.deliveries[0].token++;
      },
      /deliveries/,
    ],
    [
      (run) => {
        run.end = null;
      },
      /end/,
    ],
  ];
  for (const [mutate, error] of mutations) {
    const edited = structuredClone(record);
    mutate(edited.expected[0]);
    assert.throws(() => readTripleArchive(archive(edited), false), error);
  }
});

test("plausible saved queue evidence remains intact and replay reports the first difference", () => {
  const record = recordOf("TR01");
  const shared = record.expected[2];
  const actual = shared.queued;
  shared.queued = actual + 1;
  const saved = readTripleArchive(archive(record), false).records[0];
  assert.equal(saved.expected[2].queued, actual + 1);
  assert.deepEqual(verifyTripleRecord(saved).difference, {
    path: "TR01.expected[shared].queued",
    expected: actual + 1,
    actual,
  });
  assert.deepEqual(saved, record);
});

test("fault and blocked boundaries preserve only entered cohort memory and committed deliveries", () => {
  const source = tripleExample("TR06");
  source.rows[1].input = 120;
  source.fault = 0;
  const atZero = createTripleRecord("zero", "At zero", "A", compareTriple(source));
  for (const run of atZero.expected) {
    assert.equal(run.status, "interrupted");
    assert.equal(run.end, 0);
    assert.equal(run.eventCount, 0);
    assert.equal(run.packetCount, 0);
    assert.equal(run.deliveries.length, 0);
    assert(run.cards.every(({ peak, released }) => peak === 0 && released === 0));
  }
  const forged = structuredClone(atZero);
  forged.expected[0].cards[0].peak = forged.expected[0].cards[0].released = 896;
  assert.throws(() => readTripleArchive(archive(forged), false), /cards.*peak/);

  source.fault = null;
  const full = compareTriple(source);
  const cutoff = full.runs[0].deliveries[0].step;
  source.fault = cutoff;
  const atDelivery = createTripleRecord("at-delivery", "At delivery", "A", compareTriple(source));
  const serial = atDelivery.expected[0];
  assert.equal(serial.status, "interrupted");
  assert.deepEqual(serial.deliveries, [{ row: "A", token: 1, step: cutoff }]);
  assert.equal(serial.cards[0].peak, 896);
  assert.equal(verifyTripleRecord(atDelivery).difference, null);

  source.rows.pop();
  const final = createTripleRecord("final", "At final delivery", "A", compareTriple(source));
  assert(final.expected.every(({ status }) => status === "completed"));

  const blocked = recordOf("TR05");
  assert(blocked.expected.every(({ status, end }) => status === "blocked" && end === null));
  blocked.expected[0].busy[0] = 1;
  assert.throws(() => readTripleArchive(archive(blocked), false), /busy/);
});

test("domain and desktop validation reject impossible handoff bytes and delivery steps", () => {
  type SavedRun = TripleRecord["expected"][number];
  const cases: ["TR07" | "TR02", (run: SavedRun) => void, RegExp][] = [
    [
      "TR07",
      (run) => {
        assert.equal(run.ppBytes, 8);
        run.ppBytes = 31;
      },
      /ppBytes/,
    ],
    [
      "TR02",
      (run) => {
        assert.equal(run.end, 68);
        assert.deepEqual(run.busy, [31, 31]);
        run.end = 63;
        run.deliveries[0].step = 63;
      },
      /deliveries.*step/,
    ],
  ];
  for (const [id, mutate, error] of cases) {
    const text = readFileSync(
      new URL(`../examples/phase40-reference/${id}.llmlab`, import.meta.url),
      "utf8",
    );
    validateExperiment(text);
    decodeExperiment(text);
    const raw: { triple: TripleArchive } = JSON.parse(text);
    mutate(raw.triple.records[0].expected[0]);
    assert.throws(() => readTripleArchive(raw.triple, false), error);
    const edited = JSON.stringify(raw);
    assert.throws(() => decodeExperiment(edited), error);
    assert.throws(() => validateExperiment(edited), error);
  }
});
