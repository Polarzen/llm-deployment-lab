import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { validateExperiment } from "../desktop/experiment-validation.ts";
import { decodeExperiment, encodeExperiment, experimentEnvelope } from "../src/experiment.ts";
import { verifyBalanceRecord } from "../src/expert-balance-record.ts";
import { compareMigration } from "../src/expert-migration.ts";
import { migrationExample } from "../src/expert-migration-examples.ts";
import {
  captureMigrationSetup,
  createMigrationRecord,
  type MigrationArchive,
  openMigrationSetup,
  previewMigrationRecord,
  verifyMigrationRecord,
} from "../src/expert-migration-record.ts";
import { verifyRebalanceRecord } from "../src/expert-rebalance-record.ts";
import { verifyExpertRecord } from "../src/expert-record.ts";
import { projectLimit } from "../src/project-file.ts";

const load = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const single = "examples/phase2-migration/single-v2.llmlab";
const ab = "examples/phase2-migration/frozen-ab-v2.llmlab";
const rb11 = "examples/phase37-reference/RB11.llmlab";

test("v18 wraps the previous writer version and unwraps byte for byte across old project types", () => {
  const { nodes, source } = migrationExample("WM01");
  const setups = [captureMigrationSetup("A", nodes, source)];
  const migration: MigrationArchive = { version: 1, setups, records: [] };
  for (const path of [
    "examples/phase1-reference-v1.llmlab",
    single,
    "docs/evidence/phase28/19dd42f/samples/fifo.llmlab",
    "examples/phase31-reference/C10.llmlab",
    "examples/phase35-reference/EP11.llmlab",
    rb11,
  ]) {
    const old = decodeExperiment(load(path));
    const base = encodeExperiment(old, false);
    assert.equal(
      encodeExperiment({ ...old, migration: { ...migration, setups: [] } }, false),
      base,
    );
    const upgraded = encodeExperiment({ ...old, migration }, false);
    validateExperiment(upgraded);
    const decoded = decodeExperiment(upgraded);
    assert.equal(experimentEnvelope(decoded, false), 18, path);
    assert.equal(decoded.preMigrationSchemaVersion, JSON.parse(base).schemaVersion, path);
    assert.equal(decoded.preRebalanceSchemaVersion, old.preRebalanceSchemaVersion, path);
    assert.deepEqual(decoded.migration, migration);
    assert.equal(encodeExperiment({ ...decoded, migration: undefined }, false), base);
  }
});

test("WM11 preserves mixed RB, LB and EP histories alongside two independent migration records", () => {
  const bytes = load(rb11);
  const original = decodeExperiment(bytes);
  const wm01 = migrationExample("WM01");
  const wm07 = migrationExample("WM07");
  const setup = captureMigrationSetup("A", wm01.nodes, wm01.source);
  const records = [
    createMigrationRecord("WM01", "一次专家权重迁移", "A", compareMigration(wm01.source)),
    createMigrationRecord("WM07", "阈值追逐热点", "A", compareMigration(wm07.source)),
  ];
  const migration: MigrationArchive = { version: 1, setups: [setup], records };
  const text = encodeExperiment({ ...original, migration }, false);
  const open = decodeExperiment(text);
  assert.equal(open.fileSchema, 18);
  assert.equal(open.preMigrationSchemaVersion, 17);
  assert.deepEqual(open.rebalance, original.rebalance);
  assert.deepEqual(open.balance, original.balance);
  assert.deepEqual(open.expert, original.expert);
  assert.deepEqual(open.migration, migration);
  assert.equal(encodeExperiment({ ...open, migration: undefined }, false), bytes);
  assert.equal(load(rb11), bytes);

  const historyOnly = decodeExperiment(
    encodeExperiment({ ...open, migration: { ...migration, setups: [] } }, false),
  );
  assert.deepEqual(historyOnly.migration?.records, records);
  assert.deepEqual(
    historyOnly.migration?.records.map((record) => verifyMigrationRecord(record).status),
    ["consistent", "consistent"],
  );
  const previous = [
    historyOnly.rebalance?.records[0],
    historyOnly.balance?.records[0],
    historyOnly.expert?.records[0],
  ] as const;
  assert.ok(previous[0] && previous[1] && previous[2]);
  assert.equal(verifyRebalanceRecord(previous[0]).status, "consistent");
  assert.equal(verifyBalanceRecord(previous[1]).status, "consistent");
  assert.equal(verifyExpertRecord(previous[2]).status, "consistent");
  assert.throws(
    () =>
      encodeExperiment(
        {
          ...open,
          migration: { ...migration, records: [...records, { ...records[0], id: "WM-THIRD" }] },
        },
        false,
      ),
    /migration records: expected 0–2 entries/,
  );
  assert.deepEqual(open.migration?.records, records);
});

test("WM11 previews historical traffic while preserving current links and migration cost parameters", () => {
  const wm01 = migrationExample("WM01");
  const record = createMigrationRecord("wm01", "fast links", "A", compareMigration(wm01.source));
  const saved = structuredClone(record);
  const slow = migrationExample("WM11-slow");
  const flow = slow.source.flow;
  const draft = openMigrationSetup(
    captureMigrationSetup("A", slow.nodes, {
      ...slow.source,
      flow: { ...flow, sequence: flow.sequence.slice(0, 2) },
    }),
  );
  const prior = structuredClone(draft.source);

  const loaded = previewMigrationRecord(draft.nodes, draft.source, record);
  assert.deepEqual(draft.source, prior);
  assert.deepEqual(loaded.flow.sequence, record.source.flow.sequence);
  assert.deepEqual(loaded.flow.base, prior.flow.base);
  assert.deepEqual(loaded.flow.policy, prior.flow.policy);
  assert.deepEqual(loaded.faults, prior.faults);
  assert.equal(loaded.packet, prior.packet);
  assert.equal(loaded.commit, prior.commit);
  assert.equal(loaded.rollback, prior.rollback);
  assert.equal(loaded.horizon, prior.horizon);
  assert.deepEqual(
    compareMigration(loaded).runs.map(({ total }) => total),
    [5376n, 4224n, 7286n, 7286n],
  );
  assert.deepEqual(record, saved);
  assert.deepEqual(
    record.expected.map(({ summary }) => summary.total),
    ["5376", "4224", "5760", "5760"],
  );

  // A shorter historical sequence can make the current interruption boundary invalid.
  const short = createMigrationRecord("short", "two batches", "A", compareMigration(draft.source));
  const withFault = { ...loaded, faults: [{ boundary: 4, forward: "1" }] };
  assert.throws(
    () => previewMigrationRecord(draft.nodes, withFault, short),
    /faults\[0\].*boundary/,
  );
  assert.deepEqual(withFault.faults, [{ boundary: 4, forward: "1" }]);
  assert.equal(withFault.flow.sequence.length, 6);
});

test("both project entry points enforce v18 layering, scenario limits, strict JSON and 1 MiB", () => {
  const old = decodeExperiment(load(ab));
  const { source, nodes } = migrationExample("WM01");
  const a = captureMigrationSetup("A", nodes, source);
  const b = captureMigrationSetup("B", nodes, source);
  const record = createMigrationRecord("wm01", "迁移实验", "B", compareMigration(source));
  const migration: MigrationArchive = { version: 1, setups: [a, b], records: [record] };
  const text = encodeExperiment({ ...old, migration }, false);
  const invalid = (text: string, match: RegExp) => {
    assert.throws(() => decodeExperiment(text), match);
    assert.throws(() => validateExperiment(text), match);
  };
  assert.deepEqual(decodeExperiment(text).migration, migration);
  const raw = JSON.parse(text);
  for (const v of [1, 18, 2.5, null, "2", undefined])
    invalid(JSON.stringify({ ...raw, preMigrationSchemaVersion: v }), /preMigrationSchemaVersion/);
  invalid(JSON.stringify({ ...raw, preMigrationSchemaVersion: 17 }), /preRebalanceSchemaVersion/);
  invalid(
    JSON.stringify({ ...raw, schemaVersion: raw.preMigrationSchemaVersion }),
    /Invalid experiment fields/,
  );
  invalid(JSON.stringify({ ...raw, migration: { ...migration, version: 2 } }), /archive version/);
  invalid(
    JSON.stringify({ ...raw, migration: { version: 1, setups: [], records: [] } }),
    /empty or duplicate/,
  );
  invalid(
    JSON.stringify({ ...raw, migration: { ...migration, setups: [a, a] } }),
    /empty or duplicate/,
  );
  invalid(
    JSON.stringify({ ...raw, migration: { ...migration, records: [record, record] } }),
    /empty or duplicate/,
  );
  invalid(JSON.stringify({ ...raw, migration: { ...migration, context: null } }), /invalid fields/);
  const { b: _scene, ...onlyA } = raw;
  invalid(JSON.stringify({ ...onlyA, active: "A" }), /invalid scene/);
  invalid(
    JSON.stringify({ ...onlyA, active: "A", migration: { ...migration, setups: [] } }),
    /invalid scene/,
  );
  invalid(text.replace('"schemaVersion":18', '"schemaVersion":18,"schemaVersion":18'), /Duplicate/);
  invalid(text.replace('"migration":{', '"migration":{"__proto__":{},'), /key/i);
  invalid(
    text.replace('"version":1', `"deep":${"[".repeat(20)}0${"]".repeat(20)},"version":1`),
    /nesting/,
  );
  invalid(text.replace("迁移实验", "\uD800"), /UTF-8/);
  invalid(text.replace("迁移实验", "\\ud800"), /record name|UTF-8/);

  const bounded = text + " ".repeat(projectLimit - Buffer.byteLength(text));
  validateExperiment(bounded);
  assert.equal(decodeExperiment(bounded).fileSchema, 18);
  invalid(`${bounded} `, /UTF-8/);
  assert.throws(
    () =>
      encodeExperiment(
        {
          ...old,
          migration: {
            ...migration,
            records: [{ ...record, name: "权".repeat(Math.ceil(projectLimit / 3)) }],
          },
        },
        false,
      ),
    /[0-9]+ \/ 1048576 UTF-8 B \([0-9]+ B over\).*2 migration setups and 1 migration records/,
  );
});

test("32 batch, 8 template grid with setup and record stays below the project limit", () => {
  const { nodes, source } = migrationExample("WM12-grid");
  const setup = captureMigrationSetup("A", nodes, source);
  const record = createMigrationRecord("grid", "grid", "A", compareMigration(source));
  const migration: MigrationArchive = { version: 1, setups: [setup], records: [record] };
  assert.equal(source.flow.sequence.length, 32);
  assert.equal(source.flow.templates.length, 8);
  assert.equal(record.expected[0].batches.at(-1)?.window[3], 65536);
  const text = encodeExperiment({ ...decodeExperiment(load(single)), migration }, false);
  assert.ok(Buffer.byteLength(text) < projectLimit);
  validateExperiment(text);
  const reopened = decodeExperiment(text).migration;
  assert.deepEqual(reopened, migration);
  assert.equal(verifyMigrationRecord(record).status, "consistent");
});
