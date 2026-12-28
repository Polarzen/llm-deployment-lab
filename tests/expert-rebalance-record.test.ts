import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readStrictJson } from "../src/config-draft.ts";
import { decodeExperiment, encodeExperiment } from "../src/experiment.ts";
import { compareRebalance } from "../src/expert-rebalance.ts";
import { rebalanceExample } from "../src/expert-rebalance-examples.ts";
import {
  captureRebalanceSetup,
  createRebalanceRecord,
  openRebalanceSetup,
  previewRebalanceRecord,
  type RebalanceRecord,
  readRebalanceRecord,
  verifyRebalanceRecord,
  verifyRebalanceRecordAsync,
} from "../src/expert-rebalance-record.ts";
import { projectLimit } from "../src/project-file.ts";

function cleanProject() {
  return decodeExperiment(
    readFileSync(new URL("../examples/phase2-migration/single-v2.llmlab", import.meta.url), "utf8"),
  );
}

function withRecord(record: RebalanceRecord) {
  return encodeExperiment(
    {
      ...cleanProject(),
      rebalance: { version: 1, setups: [], records: [record] },
    },
    false,
  );
}

test("RB01 end observation and a legal tied observation difference survive v17 reopening", async () => {
  const { source } = rebalanceExample("RB01");
  const comparison = compareRebalance(source);
  const step = comparison.runs[0].batches[5].run.result.end;
  assert(step !== null);
  const normal = createRebalanceRecord("RB01", "hotspot shift", "A", comparison, {
    column: "static",
    batch: 6,
    step,
  });
  assert.equal(normal.expected[0].summary.worstBatch, 3);
  assert.deepEqual(
    normal.expected[0].batches.slice(2).map(({ imbalance }) => {
      assert(imbalance);
      return imbalance[0] / imbalance[1];
    }),
    [2, 2, 2, 2],
  );
  const tied = structuredClone(normal);
  tied.expected[0].summary.worstBatch = 4;
  const reopened = decodeExperiment(withRecord(tied)).rebalance?.records[0];
  assert(reopened);
  assert.deepEqual(reopened, tied);
  const verification = await verifyRebalanceRecordAsync(reopened, () => false);
  assert.equal(verification.status, "different");
  assert.equal(verification.differenceCount, 1);
  assert.deepEqual(verification.firstDifference, {
    path: "RB01.expected[static].summary.worstBatch",
    column: "static",
    batch: 3,
    template: "Y",
    expected: 4,
    actual: 3,
  });
  assert.equal(verifyRebalanceRecord(normal).status, "consistent");

  let cancelled = false;
  const replay = verifyRebalanceRecordAsync(reopened, () => cancelled);
  setTimeout(() => {
    cancelled = true;
  }, 0);
  await assert.rejects(replay, { name: "AbortError" });
  assert.deepEqual(reopened, tied);
});

test("v17 rejects unfinished comparisons, impossible window and approval facts, and invalid choice owners", () => {
  const { source } = rebalanceExample("RB01");
  const comparison = compareRebalance(source);
  const normal = createRebalanceRecord("RB01", "window and order", "A", comparison);
  type Edit = (record: RebalanceRecord) => void;
  const cases: [Edit, RegExp][] = [
    [
      (record) => {
        record.expected[0].batches.pop();
      },
      /rebalance batches/,
    ],
    [
      (record) => {
        record.expected.pop();
      },
      /rebalance columns/,
    ],
    [
      (record) => {
        record.source.sequence[0] = "missing";
      },
      /unknown template/,
    ],
    [
      (record) => {
        record.expected[0].summary.worstBatch = 1;
      },
      /does not attain/,
    ],
    [
      (record) => {
        record.expected[0].summary.worstBatch = 7;
      },
      /worst batch/,
    ],
    [
      (record) => {
        record.expected[0].batches[2].window[3]++;
      },
      /window, imbalance/,
    ],
    [
      (record) => {
        const score = record.expected[0].batches[2].imbalance;
        assert(score);
        score[0]++;
      },
      /window, imbalance/,
    ],
    [
      (record) => {
        const approved = record.expected[2].batches.find(({ reason }) => reason === "approved");
        assert(approved);
        approved.effective = approved.index;
      },
      /approval order/,
    ],
    [
      (record) => {
        record.expected[2].batches[5].effective = 7;
      },
      /approval order/,
    ],
    [
      (record) => {
        const winner = record.expected[2].keys.winner;
        assert(winner);
        winner.actual.point.owner = winner.baseline.point.owner;
      },
      /choice winner/,
    ],
    [
      (record) => {
        const packet = record.expected[0].keys.packet;
        assert(packet);
        packet.end++;
      },
      /packet interval/,
    ],
    [
      (record) => {
        const packet = record.expected[0].keys.packet;
        assert(packet);
        packet.direction = "missing";
      },
      /packet direction/,
    ],
  ];
  const text = withRecord(normal);
  for (const [mutate, error] of cases) {
    const record = structuredClone(normal);
    mutate(record);
    assert.throws(() => readRebalanceRecord(record, false), error);
    const file = JSON.parse(text);
    file.rebalance.records = [record];
    assert.throws(() => decodeExperiment(JSON.stringify(file)), error);
  }
  comparison.runs[1].batches.pop();
  assert.throws(
    () => createRebalanceRecord("prefix", "unfinished", "A", comparison),
    /rebalance batches/,
  );
});

test("v17 rejects reverse paths without matching owners and peaks below admitted KV", () => {
  const { source } = rebalanceExample("RB01");
  const normal = createRebalanceRecord(
    "RB01",
    "physical observations",
    "A",
    compareRebalance(source),
  );
  const reversed = structuredClone(normal);
  const { directions } = reversed.expected[0].batches[2].actual;
  assert.deepEqual(
    directions.map(([lane]) => lane),
    [1, 2],
  );
  directions[0][0] = 0;
  directions[1][0] = 3;
  assert.throws(() => readRebalanceRecord(reversed, false), /direction.*physical assignments/);

  const undervalued = structuredClone(normal);
  const { ranks } = undervalued.expected[0].batches[0].actual;
  assert.equal(ranks[0][0], 4_801_163_264);
  assert.equal(ranks[0][3], 3);
  ranks[0][0] = 4_800_614_400;
  ranks[0][3] = 1;
  assert.throws(() => readRebalanceRecord(undervalued, false), /peak.*admitted KV/);
});

test("v17 admits a replacement at the same step that a request releases its KV", () => {
  const { source } = rebalanceExample("RB01");
  source.base.source.settings.window = 1;
  const template = source.templates[0];
  template.requests = template.requests.slice(0, 2);
  source.templates = [template];
  source.sequence = [template.id];
  const comparison = compareRebalance(source);
  const record = createRebalanceRecord("same-step", "release and admission", "A", comparison);
  const { rows, ranks } = record.expected[0].batches[0].actual;
  assert.equal(rows[0][1], rows[1][0]);
  assert.equal(ranks[0][3], 1);
  assert.deepEqual(decodeExperiment(withRecord(record)).rebalance?.records, [record]);
});

test("RB08 closed fault archive validates partial logical contribution conservation", () => {
  const { source } = rebalanceExample("RB08-partial");
  const template = source.templates.find(({ id }) => id === source.sequence[1]);
  assert(template);
  for (const fault of template.offline) fault.step = 920;
  const comparison = compareRebalance(source);
  const normal = createRebalanceRecord("RB08", "closed fault", "A", comparison);
  assert.equal(verifyRebalanceRecord(normal).status, "consistent");
  const failure = normal.expected[0].batches[1];
  assert(!failure.valid);
  assert.equal(failure.actual.fault, 920);
  assert.equal(failure.window[2], 1);
  const extraSample = structuredClone(normal);
  extraSample.expected[0].batches[1].window[2]++;
  assert.throws(() => readRebalanceRecord(extraSample, false), /window, imbalance/);
  const forged = structuredClone(normal);
  const invalid = forged.expected[0].batches[1].actual;
  const delivered = invalid.delivered;
  assert(delivered);
  const computed = invalid.computed ?? invalid.assigned;
  const shares = comparison.runs[0].batches[1].run.shares;
  const donor = delivered.findIndex((count) => count > 0);
  assert(donor >= 0);
  const receiving = computed.findIndex(
    (count, i) => shares[i].expert !== shares[donor].expert && count > delivered[i],
  );
  assert(receiving >= 0);
  delivered[donor]--;
  delivered[receiving]++;
  assert.throws(() => readRebalanceRecord(forged, false), /logical delivery conservation/);
});

test("two physical 8192-byte packets require six serial service steps even when the batch stops", () => {
  const { source } = rebalanceExample("RB01");
  const template = source.templates[1];
  template.requests = [
    {
      ...template.requests[2],
      choices: [
        { expert: 2, weight: 6000 },
        { expert: 4, weight: 4000 },
      ],
    },
  ];
  template.offline = [{ node: "N1", gpu: null, step: 17 }];
  source.templates = [template];
  source.sequence = [template.id];
  for (const link of source.base.source.settings.links) {
    link.bandwidth = 6000;
    link.latency = 1;
  }
  const record = createRebalanceRecord("packets", "two packets", "A", compareRebalance(source));
  const [dispatch] = record.expected[0].batches[0].actual.directions;
  assert.deepEqual(dispatch.slice(1), [16384, 6, 0, 2, 2]);
  const file = JSON.parse(withRecord(record));
  file.rebalance.records[0].expected[0].batches[0].actual.directions[0][2] = 5;
  assert.throws(() => decodeExperiment(JSON.stringify(file)), /packet service bounds/);
});

test("RB11 history flow preview preserves editable network and recomputes independently", () => {
  const { source, nodes } = rebalanceExample("RB01");
  const setup = captureRebalanceSetup("A", nodes, source);
  const saved = createRebalanceRecord("rb1", "first", "A", compareRebalance(source));
  const restored = openRebalanceSetup(setup);
  for (const link of restored.source.base.source.settings.links) link.bandwidth = 2048;
  const currentBefore = structuredClone(restored.source);
  const loaded = previewRebalanceRecord(restored.nodes, restored.source, saved);
  assert.deepEqual(restored.source, currentBefore);
  assert.deepEqual(loaded.policy, currentBefore.policy);
  assert.deepEqual(loaded.base.copies, currentBefore.base.copies);
  assert.deepEqual(loaded.templates, saved.source.templates);
  assert.deepEqual(loaded.sequence, saved.source.sequence);
  assert.deepEqual(
    compareRebalance(loaded).runs.map(({ total }) => total),
    [10496, 8704, 7808, 8704],
  );
  assert.deepEqual(
    saved.expected.map(({ summary }) => summary.total),
    [7936, 6656, 6016, 6656],
  );
  assert.equal(verifyRebalanceRecord(saved).status, "consistent");
});

test("strict parser accepts depth 20 and rejects 21", () => {
  const nesting = (depth: number) => `${"[".repeat(depth)}0${"]".repeat(depth)}`;
  assert.doesNotThrow(() => readStrictJson(nesting(20), projectLimit, 20));
  assert.throws(() => readStrictJson(nesting(21), projectLimit, 20), /nesting/);
});

test("RB12 slow, fast and 32-batch archives fit the final v17 UTF-8 limit and replay", (t) => {
  for (const [kind, total, peakWindow] of [
    ["RB12", 51_541_458_944, 262_144],
    ["RB12-fast", 14_434_304, 262_144],
    ["RB12-grid", null, 65_536],
  ] as const) {
    const { source, nodes } = rebalanceExample(kind);
    const setup = captureRebalanceSetup("A", nodes, source);
    const record = createRebalanceRecord(
      kind,
      "\u7d27\u51d1\u91cd\u653e",
      "A",
      compareRebalance(source),
    );
    const file = encodeExperiment(
      {
        ...cleanProject(),
        rebalance: { version: 1, setups: [setup], records: [record] },
      },
      false,
    );
    const bytes = Buffer.byteLength(file);
    assert(bytes <= projectLimit);
    t.diagnostic(`${kind} ${bytes} UTF-8 B`);
    const reopened = decodeExperiment(file);
    assert.equal(reopened.fileSchema, 17);
    assert.deepEqual(reopened.rebalance, { version: 1, setups: [setup], records: [record] });
    const stored = reopened.rebalance?.records[0];
    assert(stored);
    if (total !== null) assert.equal(stored.expected[0].summary.total, total);
    assert.equal(stored.expected[0].batches.at(-1)?.window[3], peakWindow);
    assert.equal(verifyRebalanceRecord(stored).status, "consistent");
  }
});
