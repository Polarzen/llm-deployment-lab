import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodeExperiment, type Experiment, encodeExperiment } from "../src/experiment.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import { type TripleExample, tripleExample, tripleExamples } from "../src/triple-examples.ts";
import { createTripleRecord, verifyTripleRecord } from "../src/triple-record.ts";
import { compareTriple } from "../src/triple-scheduling.ts";
import { type TripleComparison, tripleColumns } from "../src/triple-types.ts";

const referenceDirectory = "examples/phase40-reference";
const legacyPath = "examples/phase39-reference/TE11.llmlab";
const digest = (file: Buffer) => createHash("sha256").update(file).digest("hex");

// An ordinary layer takes 31 steps. Handoffs take 6 steps on one host
// direction or 3 on two distinct local card directions.
const expectedEnds: Record<TripleExample, (number | null)[]> = {
  TR01: [2 * 68, 68 + 31, 65 + 3 + 31],
  TR02: [68, 68, 65],
  TR03: [2 * 68, 68 + 31, 65 + 31],
  TR04: [2 * (4 * 31 + 6), 31 + 6 + 2 * 93, 31 + 3 + 3 + 2 * 93],
  TR05: [null, null, null],
  "TR05-fit": [136, 99, 99],
  TR06: [2 * 68, 2 * 68, 2 * 65],
  TR07: [33, 33, 33],
  "TR07-at37": [37, 37, 37],
  "TR07-at68": [68, 68, 68],
  TR08: [2 * (62 + 34), 31 + 2 * 34 + 31, 2 * 31 + 17 + 31],
  TR09: [null, null, null],
  TR10: [136 + 68, 99 + 68, 99 + 65],
  TR11: [2 * (31 + 6 + 53), 31 + 6 + 2 * 53, 31 + 3 + 2 * 53],
  TR12: [64 * (16 * 31 + 6), 8 * (9 * 8 * 31 + 6), 8 * (9 * 8 * 31 + 3)],
};

function checkExpected(id: TripleExample, { source, runs }: TripleComparison) {
  assert.deepEqual(
    runs.map(({ column }) => column),
    [...tripleColumns],
    id,
  );
  assert.deepEqual(
    runs.map(({ end }) => end),
    expectedEnds[id],
    id,
  );

  for (const run of runs) {
    const label = `${id} ${run.column}`;
    if (id === "TR05" || id === "TR09") {
      assert.equal(run.status, "blocked", label);
      assert.deepEqual(run.blockers, [id === "TR05" ? "R1 +1 B" : "Missing handoff"], label);
      assert.deepEqual([run.tpBytes, run.epBytes, run.ppBytes], [0, 0, 0], label);
      assert.equal(run.events.length + run.packets.length + run.deliveries.length, 0, label);
      assert(
        run.cards.every(({ peak, released }) => peak === 0 && released === 0),
        label,
      );
      continue;
    }

    assert.deepEqual(run.blockers, [], label);
    if (source.fault !== null) {
      assert.equal(run.status, "interrupted", label);
      const fault = source.fault;
      assert(
        run.events.every(({ start }) => start < fault),
        label,
      );
      if (id === "TR07") {
        // From step 31 to 33, each transmitting direction has one data step after latency.
        assert.equal(run.ppBytes, run.column === "shared" ? 16 : 8, label);
        assert.equal(run.events.find(({ phase }) => phase === "handoff")?.committed, false, label);
        assert(
          run.events.every(({ stage }) => stage === 0),
          label,
        );
      }
      if (id === "TR07-at37") {
        assert.equal(run.ppBytes, 32, label);
        assert.equal(run.events.find(({ phase }) => phase === "handoff")?.committed, true, label);
      }
      assert.deepEqual(
        run.deliveries,
        id === "TR07-at68" ? [{ row: "A", token: 1, step: 68 }] : [],
        label,
      );
      continue;
    }

    const positions = source.rows.reduce((total, { output }) => total + output, 0);
    assert.equal(run.status, "completed", label);
    assert.equal(run.deliveries.length, id === "TR12" ? 64 : positions, label);
    assert.deepEqual(
      [run.tpBytes, run.epBytes, run.ppBytes],
      [96 * source.layers * positions, 64 * source.layers * positions, 32 * positions],
      label,
    );
    if (id === "TR05-fit") {
      assert.equal(run.cards[1].available, 976, label);
      assert.equal(run.cards[1].peak, 816 + 2 * 80, label);
    }
    if (id === "TR06") assert.equal(run.cards[0].peak, 816 + 80, label);
    if (id === "TR08") assert.equal(source.ppBandwidth, 1, label);
    if (id === "TR10") {
      assert.deepEqual(run.deliveries.at(-1), { row: "A", token: 2, step: run.end }, label);
    }
    if (id === "TR11") {
      assert.deepEqual(run.busy, [2 * 31, 2 * 53], label);
    }
    if (id === "TR12") {
      assert.equal(run.events.filter(({ phase }) => phase === "merge").length, 64 * 16, label);
      const last = run.events.at(-1);
      assert(last, label);
      assert.deepEqual([last.row, last.token, last.layer, last.end], ["H", 8, 16, run.end], label);
    }
  }

  if (id === "TR01") {
    const [, pipeline, shared] = runs;
    const firstHandoff = pipeline.events.find(({ phase }) => phase === "handoff");
    assert(firstHandoff);
    assert.deepEqual([firstHandoff.start, firstHandoff.end], [31, 37]);
    const upstream = shared.events.find(
      ({ stage, row, phase }) => stage === 0 && row === "B" && phase === "dispatch",
    );
    const downstream = shared.events.find(
      ({ stage, row, phase }) => stage === 1 && row === "A" && phase === "dispatch",
    );
    assert(upstream && downstream);
    const packet = shared.packets[downstream.packets[0]];
    assert.equal(packet.previous, upstream.packets.at(-1));
    assert.deepEqual([packet.ready, packet.start], [42, 45]);
  }
}

function generate(reference: boolean) {
  const directory = reference ? referenceDirectory : "dist/phase40";
  const legacyFile = readFileSync(legacyPath);
  const legacy = decodeExperiment(legacyFile.toString("utf8"));
  assert.equal(legacy.fileSchema, 19);
  const workspace = createReferenceWorkspace();
  mkdirSync(directory, { recursive: true });

  const summary = tripleExamples.map((id) => {
    const source = tripleExample(id);
    const comparison = compareTriple(source);
    checkExpected(id, comparison);

    const title = `TP+PP+EP ${id}`;
    const fromLegacy = id === "TR11";
    const base: Experiment = fromLegacy
      ? legacy
      : {
          projectId: `phase40-${id.toLowerCase()}`,
          name: title,
          createdAt: "2026-12-30T00:00:00.000Z",
          active: "A",
          a: { workspace, positions: new Map() },
        };
    const records = [createTripleRecord(id, title, "A", comparison)];
    if (fromLegacy) {
      records.unshift(
        createTripleRecord("TR01", "TP+PP+EP TR01", "A", compareTriple(tripleExample("TR01"))),
      );
    }
    const project: Experiment = {
      ...base,
      triple: {
        version: 1,
        setups: [{ scene: "A", source }],
        records,
      },
    };

    const file = Buffer.from(encodeExperiment(project, false));
    const name = `${id}.llmlab`;
    if (!reference) assert.deepEqual(file, readFileSync(join(referenceDirectory, name)), name);
    const path = join(directory, name);
    writeFileSync(path, file);
    const reopened = decodeExperiment(readFileSync(path, "utf8"));
    assert.equal(reopened.fileSchema, 20, id);
    assert.deepEqual(reopened.triple, project.triple, id);
    assert.equal(reopened.triple?.records.length, fromLegacy ? 2 : 1, id);
    for (const saved of reopened.triple?.records ?? []) {
      assert.equal(
        verifyTripleRecord(saved).difference,
        null,
        `${id} frozen comparison ${saved.id}`,
      );
    }
    assert.deepEqual(Buffer.from(encodeExperiment(reopened, false)), file, id);
    if (fromLegacy) {
      const withoutTriple = encodeExperiment({ ...reopened, triple: undefined }, false);
      assert.deepEqual(Buffer.from(withoutTriple), legacyFile, id);
    }

    console.log(
      id,
      comparison.runs.map(({ end }) => end),
      `${file.length} B`,
    );
    return {
      id,
      name,
      bytes: file.length,
      sha256: digest(file),
      columns: comparison.runs.map(
        ({ column, status, end, deliveries, tpBytes, epBytes, ppBytes, blockers }) => ({
          column,
          status,
          end,
          lastDelivery: deliveries.at(-1)?.step ?? null,
          deliveries: deliveries.length,
          tpBytes,
          epBytes,
          ppBytes,
          ...(blockers.length ? { blockers: blockers.join("\n") } : {}),
        }),
      ),
    };
  });
  const manifest = JSON.stringify({ legacySha256: digest(legacyFile), summary }, null, 2).concat(
    "\n",
  );
  if (!reference)
    assert.equal(manifest, readFileSync(join(referenceDirectory, "summary.json"), "utf8"));
  writeFileSync(join(directory, "summary.json"), manifest);
}

generate(process.argv.includes("--reference"));
