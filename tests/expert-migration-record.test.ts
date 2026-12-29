import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { validateExperiment } from "../desktop/experiment-validation.ts";
import { decodeExperiment, encodeExperiment } from "../src/experiment.ts";
import { compareMigration, compareMigrationAsync } from "../src/expert-migration.ts";
import { migrationExample } from "../src/expert-migration-examples.ts";
import {
  createMigrationRecord,
  type MigrationRecord,
  readMigrationRecord,
  verifyMigrationRecord,
  verifyMigrationRecordAsync,
} from "../src/expert-migration-record.ts";
import { modelFacts } from "../src/instance-routing-source.ts";

const base = decodeExperiment(
  readFileSync(new URL("../examples/phase2-migration/single-v2.llmlab", import.meta.url), "utf8"),
);

function projectText(record: MigrationRecord) {
  return encodeExperiment(
    { ...base, migration: { version: 1, setups: [], records: [record] } },
    false,
  );
}

test("frozen WM01 allows a tied maximum, then independent verification identifies the first tied batch", async () => {
  const { source } = migrationExample("WM01");
  const record = createMigrationRecord("wm1", "单次迁移", "A", compareMigration(source), {
    column: "build-first",
    batch: 3,
    phase: "forward",
    transfer: 1,
    packet: "1",
  });
  assert.deepEqual(
    record.expected.map(({ summary }) => summary.total),
    ["5376", "4224", "5760", "5760"],
  );
  assert.equal(record.expected[2].keys.commit, 3);
  assert.equal(record.expected[2].keys.selected?.start, "2304");
  assert.equal(record.expected[2].batches[2].effective, 4);
  assert.equal(record.expected[2].batches[3].net, "-1152");
  assert.equal(record.expected[0].summary.worstBatch, 3);

  const tied = structuredClone(record);
  tied.expected[0].summary.worstBatch = 4;
  const text = projectText(tied);
  validateExperiment(text);
  const saved = decodeExperiment(text).migration?.records[0];
  assert.ok(saved);
  const replay = await verifyMigrationRecordAsync(saved, () => false);
  assert.equal(replay.status, "different");
  assert.equal(replay.differenceCount, 1);
  assert.deepEqual(
    [
      replay.firstDifference?.path,
      replay.firstDifference?.column,
      replay.firstDifference?.batch,
      replay.firstDifference?.expected,
      replay.firstDifference?.actual,
    ],
    ["wm1.expected[static].summary.worstBatch", "static", 3, 4, 3],
  );

  const wrong = structuredClone(record);
  wrong.expected[0].summary.worstBatch = 2;
  assert.throws(() => projectText(wrong), /attain the maximum/);
  const impossible = structuredClone(record);
  const afterCommit = impossible.expected[2].batches[3];
  assert.ok(afterCommit.retained);
  afterCommit.retained.end = 1;
  afterCommit.retained.rows = afterCommit.retained.rows.map(() => [0, 1, null, [1]]);
  afterCommit.realized = -639;
  afterCommit.net = "-2175";
  assert.throws(() => readMigrationRecord(impossible, false), /service time lower bound/);
  let cancelled = false;
  const attempt = verifyMigrationRecordAsync(saved, () => cancelled);
  setTimeout(() => {
    cancelled = true;
  }, 0);
  await assert.rejects(attempt, { name: "AbortError" });
  assert.deepEqual(await verifyMigrationRecordAsync(saved, () => false), replay);
  assert.equal(verifyMigrationRecord(record).status, "consistent");
});

test("domain and Electron reject contradictory service, transfer, rollback and clock evidence", () => {
  const { source } = migrationExample("WM09");
  const record = createMigrationRecord("wm9", "recovery failure", "A", compareMigration(source));
  assert.equal(record.expected[3].batches.length, 3);
  assert.equal(record.expected[3].summary.comparable, false);
  assert.equal(record.expected[3].summary.versusStatic, null);
  assert.equal(record.expected[3].summary.total, "3069");
  assert.equal(record.expected[3].keys.interruption?.step, "3068");
  assert.equal(record.expected[3].batches[2].action.status, "failed");
  assert.equal(verifyMigrationRecord(record).status, "consistent");
  const edit: [description: string, alter: (draft: MigrationRecord) => void, error: RegExp][] = [
    [
      "wrong expert holder",
      (draft) => {
        draft.expected[2].batches[2].action.forward.transfers[0][2] = 1;
      },
      /forward.transfers/,
    ],
    [
      "reverse physical lane",
      (draft) => {
        draft.expected[2].batches[2].action.forward.transfers[0][3] = '["N1",null,"N0",null]';
      },
      /forward.transfers/,
    ],
    [
      "overlapping same-lane copy",
      (draft) => {
        draft.expected[2].batches[2].action.forward.transfers[1][4] = "0";
      },
      /forward.transfers/,
    ],
    [
      "empty appended packet",
      (draft) => {
        draft.expected[2].batches[2].action.forward.transfers[0][10] = "192";
      },
      /forward.transfers/,
    ],
    [
      "forged elapsed steps",
      (draft) => {
        draft.expected[2].batches[2].action.forward.wire = "1527";
      },
      /forward.wire/,
    ],
    [
      "forge byte ledger",
      (draft) => {
        draft.expected[2].batches[2].action.forward.directions[0][1] = "1";
      },
      /forward.directions/,
    ],
    [
      "truncation beyond phase",
      (draft) => {
        draft.expected[3].batches[2].action.recovery.elapsed = "1527";
      },
      /recovery.elapsed/,
    ],
    [
      "suppress pre-reservation",
      (draft) => {
        const boundary = draft.expected[2].batches[2];
        boundary.action.memory = boundary.action.memory.map(
          ([rank, available, before, after, planned]) =>
            [rank, available, before, after, planned, before] as const,
        );
      },
      /memory reservations or peak/,
    ],
    [
      "invent smaller planned peak",
      (draft) => {
        const boundary = draft.expected[2].batches[2];
        boundary.action.memory = boundary.action.memory.map(
          ([rank, available, before, after, _planned, actual]) =>
            [rank, available, before, after, before, actual] as const,
        );
      },
      /memory reservations or peak/,
    ],
    [
      "publish failed transition",
      (draft) => {
        draft.expected[3].batches[2].effective = 4;
      },
      /effective batch/,
    ],
    [
      "continue failed column",
      (draft) => {
        draft.expected[3].batches.push(draft.expected[2].batches[3]);
      },
      /service after failed recovery/,
    ],
    [
      "rank failed column",
      (draft) => {
        draft.expected[3].summary.versusStatic = "-1";
      },
      /summary.versusStatic/,
    ],
    [
      "leading zero in clock",
      (draft) => {
        draft.expected[3].batches[2].end = "03069";
      },
      /batch clock/,
    ],
    [
      "number instead of exact decimal",
      (draft) => {
        Object.assign(draft.expected[3].summary, { downtime: 765 });
      },
      /summary.downtime/,
    ],
    [
      "unknown nested field",
      (draft) => {
        Object.assign(draft.expected[3].batches[2].action.recovery, { padding: null });
      },
      /invalid fields/,
    ],
  ];
  const validFile = JSON.parse(projectText(record));
  for (const [description, alter, error] of edit) {
    const draft = structuredClone(record);
    alter(draft);
    assert.throws(() => readMigrationRecord(draft, false), error, description);
    validFile.migration.records = [draft];
    const text = JSON.stringify(validFile);
    assert.throws(() => decodeExperiment(text), error, description);
    assert.throws(() => validateExperiment(text), error, description);
  }
});

test("prefix, invalid selected packet and missing columns cannot be archived", async () => {
  const { source } = migrationExample("WM01");
  const prefixes: NonNullable<Awaited<ReturnType<typeof compareMigrationAsync>>>[] = [];
  const complete = await compareMigrationAsync(
    source,
    () => false,
    (value) => {
      if (!prefixes.length) prefixes.push(value);
    },
  );
  const [prefix] = prefixes;
  assert.ok(prefix && complete);
  assert.throws(
    () => createMigrationRecord("prefix", "prefix", "A", prefix),
    /incomplete comparison prefix/,
  );
  assert.throws(
    () =>
      createMigrationRecord("missing", "missing", "A", {
        ...complete,
        runs: complete.runs.slice(0, 3),
      }),
    /migration columns/,
  );
  for (const packet of ["0", "01", " 1", "+1", "-0", "1e0", "192"]) {
    assert.throws(
      () =>
        createMigrationRecord("point", "point", "A", complete, {
          column: "build-first",
          batch: 3,
          phase: "forward",
          transfer: 1,
          packet,
        }),
      /selected packet/,
    );
  }
});

test("archive preserves a timestamp and signed saving beyond the safe integer range", () => {
  const { source } = migrationExample("WM01");
  const { model, nodes, settings } = source.flow.base.source;
  assert.ok(model.definition.moe);
  model.definition.id = "migration-wide";
  settings.modelId = model.definition.id;
  model.definition.parameters = 2_000_000_000_000_000;
  model.definition.moe.parametersPerExpert = 7_000_000_000_000;
  source.flow.base.source.model = modelFacts(model.definition);
  source.flow.base.heat.model = structuredClone(source.flow.base.source.model);
  for (const node of nodes)
    for (const pool of node.pools) if (pool.kind === "gpu") pool.capacity = 8_000_000_000_000_000;
  for (const link of settings.links) {
    link.bandwidth = 1;
    link.latency = 64;
  }
  source.packet = 1;
  const record = createMigrationRecord("long", "long", "A", compareMigration(source), {
    column: "build-first",
    batch: 3,
    phase: "forward",
    transfer: 2,
    packet: "448000000000000",
  });
  const text = projectText(record);
  validateExperiment(text);
  const saved = decodeExperiment(text).migration?.records[0];
  assert.ok(saved);
  assert.deepEqual(saved, record);
  const { summary, keys } = saved.expected[2];
  assert.equal(summary.packets, "896000000000000");
  assert.equal(summary.total, "58240000007368458");
  assert.equal(summary.versusStatic, "-58239999996853130");
  assert.equal(keys.selected?.end, "58240000004208704");
  assert.equal(verifyMigrationRecord(saved).status, "consistent");
});
