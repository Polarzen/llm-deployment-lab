import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Coordinate,
  type CutWindowPreference,
  decideCutWindow,
  searchCutWindows,
} from "../src/cut-window.ts";
import { cutWindowExample, cutWindowExamples } from "../src/cut-window-examples.ts";
import { createCutWindowRecord, verifyCutWindowRecord } from "../src/cut-window-record.ts";
import { decodeExperiment, type Experiment, encodeExperiment } from "../src/experiment.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { tripleColumns } from "../src/triple-types.ts";

const referenceDirectory = "examples/phase42-reference";
const legacyPath = "examples/phase41-reference/CS01.llmlab";
const digest = (file: Buffer) => createHash("sha256").update(file).digest("hex");
const formatCoordinate = ({ cut, window }: Coordinate) => `(${cut},${window})`;
const formatSet = (coordinates: Coordinate[]) => coordinates.map(formatCoordinate).join(" ") || "-";
const preference: CutWindowPreference = {
  column: "pipeline",
  strategy: "fastest",
  peakLimit: null,
};

function generate(reference: boolean) {
  const directory = reference ? referenceDirectory : "dist/phase42";
  const legacyFile = readFileSync(legacyPath);
  const legacy = decodeExperiment(legacyFile.toString("utf8"));
  assert.equal(legacy.fileSchema, 21);
  const workspace = createReferenceWorkspace();
  mkdirSync(directory, { recursive: true });
  const totals = { candidates: 0, completed: 0, blocked: 0, interrupted: 0 };

  const summary = cutWindowExamples.map((id) => {
    const source = cutWindowExample(id);
    const result = searchCutWindows(source);
    const counts = { completed: 0, blocked: 0, interrupted: 0 };
    for (const candidate of result.candidates) {
      for (const run of candidate.runs) counts[run.status]++;
    }
    totals.candidates += result.candidates.length;
    for (const status of ["completed", "blocked", "interrupted"] as const) {
      totals[status] += counts[status];
    }

    const title = `联合搜索 ${id}`;
    const fromLegacy = id === "JW01";
    const base: Experiment = fromLegacy
      ? legacy
      : {
          projectId: `phase42-${id.toLowerCase()}`,
          name: title,
          createdAt: "2026-12-31T00:00:00.000Z",
          active: "A",
          a: { workspace, positions: new Map() },
        };
    const record = createCutWindowRecord(id, title, "A", result, preference);
    const project: Experiment = { ...base, cutWindow: { version: 1, records: [record] } };
    const file = Buffer.from(encodeExperiment(project, false));
    const name = `${id}.llmlab`;
    if (!reference) assert.deepEqual(file, readFileSync(join(referenceDirectory, name)), name);
    const path = join(directory, name);
    writeFileSync(path, file);

    const reopened = decodeExperiment(readFileSync(path, "utf8"));
    assert.equal(reopened.fileSchema, 22, id);
    assert.deepEqual(reopened.cutWindow, project.cutWindow, id);
    const reopenedRecord = reopened.cutWindow?.records[0];
    assert.ok(reopenedRecord, id);
    assert.equal(verifyCutWindowRecord(reopenedRecord).difference, null, `${id} frozen search`);
    assert.deepEqual(Buffer.from(encodeExperiment(reopened, false)), file, id);
    if (fromLegacy) {
      const withoutSearch = encodeExperiment({ ...reopened, cutWindow: undefined }, false);
      assert.deepEqual(Buffer.from(withoutSearch), legacyFile, id);
    }

    console.log(
      id,
      `candidates=${result.candidates.length}`,
      `completed=${counts.completed} blocked=${counts.blocked} interrupted=${counts.interrupted}`,
      `${file.length} B`,
    );
    return {
      id,
      name,
      bytes: file.length,
      sha256: digest(file),
      originalBaseline: { cut: source.cut, window: source.window },
      effectiveBaseline: result.baseline,
      candidates: result.candidates.length,
      counts,
      capacities: result.capacities.map(({ lo, hi }, index) => ({ window: index + 1, lo, hi })),
      columns: tripleColumns.map((column) => {
        const { optimal, frontier, recommended, completed, blocked, interrupted } = decideCutWindow(
          result,
          { ...preference, column },
        );
        return {
          column,
          completed,
          blocked,
          interrupted,
          optimal: formatSet(optimal),
          frontier: formatSet(frontier),
          recommended: recommended ? formatCoordinate(recommended) : "-",
        };
      }),
    };
  });
  assert.deepEqual(totals, { candidates: 330, completed: 675, blocked: 156, interrupted: 159 });
  const manifest = JSON.stringify(
    { legacySha256: digest(legacyFile), totals, summary },
    null,
    2,
  ).concat("\n");
  if (!reference)
    assert.equal(manifest, readFileSync(join(referenceDirectory, "summary.json"), "utf8"));
  writeFileSync(join(directory, "summary.json"), manifest);
}

generate(process.argv.includes("--reference"));
