import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { searchCuts } from "../src/cut-search.ts";
import {
  type CutSearchExample,
  cutSearchExample,
  cutSearchExamples,
} from "../src/cut-search-examples.ts";
import { createCutSearchRecord, verifyCutSearchRecord } from "../src/cut-search-record.ts";
import { decodeExperiment, type Experiment, encodeExperiment } from "../src/experiment.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";

const referenceDirectory = "examples/phase41-reference";
const legacyPath = "examples/phase40-reference/TR11.llmlab";
const digest = (file: Buffer) => createHash("sha256").update(file).digest("hex");

// Fixed anchors from GOAL §7 hand calculation: per example, the optimal cuts
// of serial / pipeline / shared and the [lo, hi] capacity interval.
const expectedOptimal: Record<CutSearchExample, number[][]> = {
  CS01: [[1, 2, 3], [2], [2]],
  CS02: [[1, 2, 3, 4], [2, 3], [3]],
  CS03: [
    [1, 2, 3],
    [1, 2, 3],
    [1, 2, 3],
  ],
  CS04: [[1], [1], [1]],
  CS05: [[], [], []],
  CS06: [[3], [3], [3]],
  CS07: [[1, 2, 3], [2], [2]],
  CS08: [[1, 2, 3], [1, 2, 3], [2]],
  CS09: [[], [2], [2]],
  CS10: [[], [], []],
  CS11: [[1, 2, 3], [2], [2]],
  CS12: [Array.from({ length: 15 }, (_, i) => i + 1), [8], [8]],
  "CS01-only": [[1], [1], [1]],
  "CS02-current": [[1, 2, 3, 4], [2, 3], [3]],
  "CS04-fit": [[1, 2], [2], [2]],
  "CS05-off": [[], [], []],
  "CS09-zero": [[], [], []],
  "CS09-mixed": [[], [], []],
  "CS10-half": [[], [], []],
  "CS11-tail": [[1, 2, 3], [2], [2]],
};
const expectedInterval: Partial<Record<CutSearchExample, [number, number]>> = {
  CS04: [1, 1],
  "CS04-fit": [1, 2],
  CS05: [3, 1],
  "CS05-off": [3, 1],
  "CS09-mixed": [1, 1],
};

function generate(reference: boolean) {
  const directory = reference ? referenceDirectory : "dist/phase41";
  const legacyFile = readFileSync(legacyPath);
  const legacy = decodeExperiment(legacyFile.toString("utf8"));
  assert.equal(legacy.fileSchema, 20);
  const workspace = createReferenceWorkspace();
  mkdirSync(directory, { recursive: true });
  const counts = { completed: 0, blocked: 0, interrupted: 0 };

  const summary = cutSearchExamples.map((id) => {
    const source = cutSearchExample(id);
    const result = searchCuts(source);
    assert.deepEqual(
      result.columns.map((column) => column.optimal),
      expectedOptimal[id],
      id,
    );
    const interval = expectedInterval[id];
    if (interval) assert.deepEqual([result.capacity.lo, result.capacity.hi], interval, id);
    for (const candidate of result.candidates)
      for (const run of candidate.runs) counts[run.status]++;

    const title = `切点搜索 ${id}`;
    // CS01 is built on the TR11 v20 original so deleting its search record
    // must restore those exact bytes; the rest use the reference workspace.
    const fromLegacy = id === "CS01";
    const base: Experiment = fromLegacy
      ? legacy
      : {
          projectId: `phase41-${id.toLowerCase()}`,
          name: title,
          createdAt: "2026-12-31T00:00:00.000Z",
          active: "A",
          a: { workspace, positions: new Map() },
        };
    const record = createCutSearchRecord(id, title, "A", result);
    const project: Experiment = { ...base, cutSearch: { version: 1, records: [record] } };
    const file = Buffer.from(encodeExperiment(project, false));
    const name = `${id}.llmlab`;
    if (!reference) assert.deepEqual(file, readFileSync(join(referenceDirectory, name)), name);
    const path = join(directory, name);
    writeFileSync(path, file);
    const reopened = decodeExperiment(readFileSync(path, "utf8"));
    assert.equal(reopened.fileSchema, 21, id);
    assert.deepEqual(reopened.cutSearch, project.cutSearch, id);
    assert.equal(
      verifyCutSearchRecord(reopened.cutSearch?.records[0] as never).difference,
      null,
      `${id} frozen search`,
    );
    assert.deepEqual(Buffer.from(encodeExperiment(reopened, false)), file, id);
    if (fromLegacy) {
      const withoutSearch = encodeExperiment({ ...reopened, cutSearch: undefined }, false);
      assert.deepEqual(Buffer.from(withoutSearch), legacyFile, id);
    }
    console.log(
      id,
      `cuts=${result.candidates.length}`,
      `optimal=${result.columns.map((c) => c.optimal.join(",") || "-").join("|")}`,
      `${file.length} B`,
    );
    return {
      id,
      name,
      bytes: file.length,
      sha256: digest(file),
      baseline: result.baseline,
      candidates: result.candidates.length,
      capacity: { lo: result.capacity.lo, hi: result.capacity.hi },
      // Compact strings keep the generated manifest byte-stable under the
      // repository formatter, which would otherwise collapse short arrays.
      columns: result.columns.map(
        ({ column, completed, blocked, interrupted, optimal }) =>
          `${column}: completed=${completed} blocked=${blocked} interrupted=${interrupted} optimal=${optimal.join(",") || "-"}`,
      ),
      runs: result.candidates
        .map(
          (candidate) =>
            `cut=${candidate.cut} ends=${candidate.runs.map((run) => run.end ?? "-").join("/")} statuses=${candidate.runs.map((run) => run.status).join("/")}`,
        )
        .join("; "),
    };
  });
  assert.deepEqual(counts, { completed: 146, blocked: 33, interrupted: 37 });
  const manifest = JSON.stringify(
    { legacySha256: digest(legacyFile), counts, summary },
    null,
    2,
  ).concat("\n");
  if (!reference)
    assert.equal(manifest, readFileSync(join(referenceDirectory, "summary.json"), "utf8"));
  writeFileSync(join(directory, "summary.json"), manifest);
}

generate(process.argv.includes("--reference"));
