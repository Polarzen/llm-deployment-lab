import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodeExperiment, type Experiment, encodeExperiment } from "../src/experiment.ts";
import { verifyBalanceRecord } from "../src/expert-balance-record.ts";
import { compareMigration } from "../src/expert-migration.ts";
import {
  type MigrationExample,
  migrationExample,
  migrationExamples,
} from "../src/expert-migration-examples.ts";
import {
  captureMigrationSetup,
  createMigrationRecord,
  previewMigrationRecord,
  verifyMigrationRecord,
} from "../src/expert-migration-record.ts";
import type { MigrationComparison, MigrationPoint } from "../src/expert-migration-types.ts";
import { verifyRebalanceRecord } from "../src/expert-rebalance-record.ts";
import { verifyExpertRecord } from "../src/expert-record.ts";
import { routingFixture } from "./phase30.ts";

const referenceDirectory = "examples/phase38-reference";
const oldDirectory = "examples/phase37-reference";
const oldProjectPath = join(oldDirectory, "RB11.llmlab");

const handTotals: Partial<Record<MigrationExample, readonly string[]>> = {
  WM01: ["5376", "4224", "5760", "5760"],
  WM02: ["7936", "6016", "397034", "397034"],
  "WM02-exact": ["7936", "6016", "397226", "397226"],
  WM03: ["5376", "4224", "5760", "5760"],
  "WM03-minus": ["5376", "4224", "5376", "5760"],
  WM04: ["1472", "1152", "2688", "2688"],
  "WM04-reverse": ["1216", "1120", "1893", "1893"],
  WM05: ["1344", "1088", "1861", "2624"],
  WM06: ["18560", "13952", "18560", "18560"],
  "WM06-commit9": ["18560", "13952", "18557", "18557"],
  "WM06-commit11": ["18560", "13952", "18563", "18563"],
  WM07: ["6656", "7808", "17024", "17024"],
  "WM07-periodic": ["6656", "6656", "8192", "8192"],
  "WM07-guarded": ["6656", "6656", "6656", "6656"],
  WM08: ["5376", "4224", "6912", "8438"],
  WM09: ["5376", "4224", "6912", "3069"],
  WM11: ["5376", "4224", "5760", "5760"],
  "WM11-slow": ["5376", "4224", "7286", "7286"],
  WM12: ["12621824", "15768704", "624015768764", "624015768764"],
  "WM12-service": Array<string>(4).fill("51541458944"),
  "WM12-service-fast": Array<string>(4).fill("14434304"),
};

const selected: Partial<Record<MigrationExample, MigrationPoint>> = {
  WM01: { column: "build-first", batch: 3, phase: "forward", transfer: 1, packet: "191" },
  WM02: { column: "build-first", batch: 3, phase: "forward", transfer: 1, packet: "191" },
  WM09: { column: "drop-first", batch: 3, phase: "recovery", transfer: 1, packet: "1" },
  WM11: { column: "build-first", batch: 3, phase: "forward", transfer: 1, packet: "191" },
  WM12: { column: "build-first", batch: 7, phase: "forward", transfer: 2, packet: "800000000" },
};

const digest = (file: Buffer) => createHash("sha256").update(file).digest("hex");
const totals = (comparison: MigrationComparison) =>
  comparison.runs.map(({ total }) => String(total));

function checkReplay(project: Experiment) {
  const atlas = project.migration;
  assert(atlas?.records.length);
  for (const record of atlas.records) {
    const result = verifyMigrationRecord(record);
    assert.equal(result.status, "consistent", record.id);
  }
}

function verifyWM11(path: string) {
  const project = decodeExperiment(readFileSync(path, "utf8"));
  assert.equal(project.fileSchema, 18);
  assert.equal(project.preMigrationSchemaVersion, 17);
  const atlas = project.migration;
  assert(atlas);
  assert.deepEqual(
    atlas.records.map(({ id }) => id),
    ["WM01", "WM07"],
  );
  const orphan = decodeExperiment(
    encodeExperiment({ ...project, migration: { ...atlas, setups: [] } }, false),
  );
  checkReplay(orphan);
  const rb = project.rebalance?.records[0];
  const lb = project.balance?.records[0];
  const ep = project.expert?.records[0];
  assert(rb && lb && ep);
  assert.equal(verifyRebalanceRecord(rb).status, "consistent", rb.id);
  assert.equal(verifyBalanceRecord(lb).status, "consistent", lb.id);
  assert.equal(verifyExpertRecord(ep).status, "consistent", ep.id);
  assert.deepEqual(
    Buffer.from(encodeExperiment({ ...project, migration: undefined }, false)),
    readFileSync(oldProjectPath),
  );
  assert.throws(
    () =>
      encodeExperiment(
        {
          ...project,
          migration: {
            ...atlas,
            records: [...atlas.records, { ...atlas.records[0], id: "WM03" }],
          },
        },
        false,
      ),
    /migration records/,
  );
  const slow = migrationExample("WM11-slow");
  const loaded = previewMigrationRecord(slow.nodes, slow.source, atlas.records[0]);
  assert.deepEqual(totals(compareMigration(loaded)), handTotals["WM11-slow"]);
  assert.deepEqual(
    project.migration?.records.map(({ id }) => id),
    ["WM01", "WM07"],
  );
  return { legacyRecords: [rb.id, lb.id, ep.id] };
}

function referenceSummaries() {
  return readdirSync(oldDirectory)
    .filter((path) => path.endsWith(".llmlab"))
    .sort()
    .map((name) => {
      const file = readFileSync(join(oldDirectory, name));
      return { name, bytes: file.length, sha256: digest(file) };
    });
}

function generate(reference: boolean) {
  const directory = reference ? referenceDirectory : "dist/phase38";
  const originals = referenceSummaries();
  assert.equal(originals.length, 37);
  const old = decodeExperiment(readFileSync(oldProjectPath, "utf8"));
  const base = routingFixture().project;
  const summary = [];
  mkdirSync(directory, { recursive: true });
  for (const kind of migrationExamples) {
    const { nodes, source } = migrationExample(kind);
    const start = performance.now();
    const comparison = compareMigration(source);
    const compareMs = performance.now() - start;
    if (handTotals[kind]) assert.deepEqual(totals(comparison), handTotals[kind], kind);

    const title = `专家权重迁移 · ${kind}`;
    const records = [
      createMigrationRecord(
        kind === "WM11" ? "WM01" : kind,
        title,
        "A",
        comparison,
        selected[kind] ?? null,
      ),
    ];
    if (kind === "WM11") {
      const second = compareMigration(migrationExample("WM07").source);
      records.push(createMigrationRecord("WM07", "交替热点", "A", second));
    }
    const project: Experiment = {
      ...(kind === "WM11" ? old : { ...base, name: title }),
      migration: {
        version: 1,
        setups: [captureMigrationSetup("A", nodes, source)],
        records,
      },
    };
    const file = Buffer.from(encodeExperiment(project, false));
    const name = `${kind}.llmlab`;
    if (!reference) assert.deepEqual(file, readFileSync(join(referenceDirectory, name)), name);
    const path = join(directory, name);
    writeFileSync(path, file);
    const reopen = decodeExperiment(readFileSync(path, "utf8"));
    assert.equal(reopen.fileSchema, 18, kind);
    assert.deepEqual(reopen.migration, project.migration, kind);

    const replayStart = performance.now();
    const independent =
      kind === "WM11"
        ? JSON.parse(
            execFileSync(process.execPath, [process.argv[1], "--verify-wm11", path], {
              encoding: "utf8",
            }),
          )
        : null;
    if (!independent) checkReplay(reopen);
    const replayMs = performance.now() - replayStart;

    const entry = {
      kind,
      bytes: file.length,
      sha256: digest(file),
      totals: totals(comparison),
      switches: comparison.runs.map(({ switches }) => switches),
      comparable: comparison.runs.map(({ comparable }) => comparable),
      compareMs,
      replayMs,
      independent,
    };
    summary.push(entry);
    if (!reference) {
      writeFileSync(
        join(directory, `${kind}.json`),
        JSON.stringify(reopen.migration?.records, null, 2),
      );
    }
    console.log(kind, entry.totals, `${file.length} B`);
  }
  assert.deepEqual(referenceSummaries(), originals);
  if (!reference) {
    writeFileSync(
      join(directory, "summary.json"),
      JSON.stringify(
        {
          node: process.version,
          platform: process.platform,
          arch: process.arch,
          maxRssKiB: process.resourceUsage().maxRSS,
          originals,
          summary,
        },
        null,
        2,
      ),
    );
  }
}

if (process.argv[2] === "--verify-wm11") console.log(JSON.stringify(verifyWM11(process.argv[3])));
else generate(process.argv.includes("--reference"));
