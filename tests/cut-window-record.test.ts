import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { validateExperiment } from "../desktop/experiment-validation.ts";
import { architectureRules } from "../src/architecture-evidence.ts";
import { type CutWindowPreference, decideCutWindow, searchCutWindows } from "../src/cut-window.ts";
import { cutWindowExample } from "../src/cut-window-examples.ts";
import {
  type CutWindowRecord,
  createCutWindowRecord,
  readCutWindowArchive,
  verifyCutWindowRecord,
  verifyCutWindowRecordAsync,
} from "../src/cut-window-record.ts";
import { GiB } from "../src/domain.ts";
import {
  decodeExperiment,
  type Experiment,
  encodeExperiment,
  experimentEnvelope,
} from "../src/experiment.ts";
import { bindMultiGpuSweep } from "../src/multi-gpu-sweep-run.ts";
import { projectLimit } from "../src/project-file.ts";
import { sharedPrefixRule } from "../src/shared-prefix.ts";
import { planRules } from "../src/sweep-plan.ts";
import { bindSweep } from "../src/sweep-run.ts";

const load = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const single = load("examples/phase2-migration/single-v2.llmlab");
const cs01 = load("examples/phase41-reference/CS01.llmlab");
const tr11 = load("examples/phase40-reference/TR11.llmlab");
const te11 = load("examples/phase39-reference/TE11.llmlab");
const preference: CutWindowPreference = {
  column: "pipeline",
  strategy: "fastest",
  peakLimit: 1744,
};

function archive(...records: CutWindowRecord[]) {
  return { version: 1 as const, records };
}

function recordFor(id: Parameters<typeof cutWindowExample>[0]) {
  return createCutWindowRecord(id, id, "A", searchCutWindows(cutWindowExample(id)), preference);
}

function projectText(record: CutWindowRecord) {
  return encodeExperiment({ ...decodeExperiment(single), cutWindow: archive(record) }, false);
}

function reopen(text: string) {
  validateExperiment(text);
  return decodeExperiment(text);
}

function invalid(text: string, error: RegExp) {
  assert.throws(() => decodeExperiment(text), error);
  assert.throws(() => validateExperiment(text), error);
}

function multiGpuPlan(project: Experiment) {
  const snapshot = project.a.workspace.snapshot;
  const settings = snapshot.deployment;
  const placement = settings?.gpuPlacement;
  assert(settings && placement);
  return JSON.stringify({
    kind: "llmlab-sweep",
    version: 5,
    projectSchema: 8,
    scene: "A",
    ...planRules(snapshot),
    architectureRules,
    sharedPrefixRule,
    sharedPrefixTokens: settings.sharedPrefixTokens ?? 0,
    placementRule: placement.rule,
    deviceIds: placement.shards.map(({ deviceId }) => deviceId),
    gpuLayers: settings.gpuLayers,
    grid: {
      contexts: [settings.context],
      parallels: [settings.parallel],
      layerSplits: [placement.shards.map(({ layers }) => layers)],
    },
    workload: null,
    budget: { maxPoints: 1 },
  });
}

test("P42-25 two 120-coordinate records over CS01 and both byte-exact version chains", () => {
  const initial = reopen(cs01);
  const maximum = searchCutWindows(cutWindowExample("JW12"));
  const first = createCutWindowRecord("one", " 最大搜索 ", "A", maximum, {
    ...preference,
    peakLimit: null,
  });
  const second = createCutWindowRecord("two", "最低峰值", "A", maximum, {
    column: "shared",
    strategy: "min-peak",
    peakLimit: 8 * GiB,
  });
  const legacyPlan = load("examples/phase4-b-context.llmplan");
  const plan = multiGpuPlan(initial);
  const expectedPlan = bindMultiGpuSweep(initial, plan, 0).plan;
  const assertEligibility = (project: Experiment) => {
    assert.deepEqual(bindMultiGpuSweep(project, plan, 0).plan, expectedPlan);
    assert.throws(() => bindSweep(project, legacyPlan, 0), /批量实验不适用/);
  };

  assert.equal(first.name, "最大搜索");
  assert.equal(experimentEnvelope(initial, false), 21);
  assert.equal(encodeExperiment(initial, false), cs01);
  assert.equal(encodeExperiment({ ...initial, cutWindow: archive() }, false), cs01);

  const text = encodeExperiment({ ...initial, cutWindow: archive(first, second) }, false);
  assert(Buffer.byteLength(text) < projectLimit);
  const full = reopen(text);
  assert.equal(full.fileSchema, 22);
  assert.equal(full.preCutWindowSchemaVersion, 21);
  assert.deepEqual(full.cutSearch, initial.cutSearch);
  assert.deepEqual(full.cutWindow, archive(first, second));
  assert.equal(encodeExperiment(full, false), text);
  assertEligibility(full);
  const records = full.cutWindow?.records ?? [];
  for (const record of records) {
    assert.equal(record.expected.length, 120);
    const replay = verifyCutWindowRecord(record);
    assert.equal(replay.difference, null);
    assert.deepEqual(
      decideCutWindow(replay.result, record.preference),
      decideCutWindow(maximum, record.preference),
    );
  }
  assert.throws(
    () =>
      encodeExperiment(
        { ...full, cutWindow: archive(first, second, { ...first, id: "three" }) },
        false,
      ),
    /cutWindow.records: expected 1–2 entries/,
  );
  assert.equal(encodeExperiment(full, false), text);

  const one = reopen(encodeExperiment({ ...full, cutWindow: archive(second) }, false));
  assert.equal(one.fileSchema, 22);
  assert.deepEqual(one.cutWindow?.records, [second]);
  assertEligibility(one);
  assert.equal(encodeExperiment({ ...one, cutWindow: undefined }, false), cs01);
  assert.equal(encodeExperiment({ ...initial, cutSearch: undefined }, false), tr11);
  const triple = reopen(tr11);
  assert.equal(encodeExperiment({ ...triple, triple: undefined }, false), te11);
  assertEligibility(initial);
  assertEligibility(triple);
  assertEligibility(reopen(te11));

  const noCutText = encodeExperiment({ ...one, cutSearch: undefined }, false);
  const noCut = reopen(noCutText);
  assert.deepEqual([noCut.fileSchema, noCut.preCutWindowSchemaVersion], [22, 20]);
  assert.equal("cutSearch" in JSON.parse(noCutText), false);
  assert.equal("preCutSearchSchemaVersion" in JSON.parse(noCutText), false);
  assertEligibility(noCut);
  const noTripleText = encodeExperiment({ ...noCut, triple: undefined }, false);
  const noTriple = reopen(noTripleText);
  assert.deepEqual([noTriple.fileSchema, noTriple.preCutWindowSchemaVersion], [22, 19]);
  assert.equal("triple" in JSON.parse(noTripleText), false);
  assert.equal("preTripleSchemaVersion" in JSON.parse(noTripleText), false);
  assertEligibility(noTriple);
  const retained = noTriple.cutWindow?.records[0];
  assert(retained);
  assert.deepEqual(retained, second);
  assert.equal(verifyCutWindowRecord(retained).difference, null);
  assert.equal(encodeExperiment({ ...noTriple, cutWindow: undefined }, false), te11);
});

test("P42-26 both readers validate v22 fields, order and actual-window capacity", () => {
  const record = recordFor("JW04");
  const text = projectText(record);
  const raw = JSON.parse(text);
  const { expected } = record;
  assert.equal(expected[4].runs[1].status, "blocked");
  assert.equal(expected[7].runs[1].status, "completed");
  assert.equal(reopen(text).cutWindow?.records[0].expected[7].runs[1].end, 384);

  for (const prior of [1, 22, 20.5, null, "21", undefined])
    invalid(
      JSON.stringify({ ...raw, preCutWindowSchemaVersion: prior }),
      /preCutWindowSchemaVersion/,
    );
  invalid(
    JSON.stringify({ ...raw, schemaVersion: raw.preCutWindowSchemaVersion }),
    /Invalid experiment fields/,
  );
  invalid(JSON.stringify({ ...raw, extra: true }), /Invalid experiment fields/);
  invalid(JSON.stringify({ ...raw, cutWindow: archive() }), /cutWindow.records/);
  invalid(JSON.stringify({ ...raw, cutWindow: archive(record, record) }), /duplicate record ID/);
  invalid(
    JSON.stringify({ ...raw, cutWindow: { version: 2, records: [record] } }),
    /archive.version/,
  );
  const onlyA = { ...raw, b: undefined };
  invalid(
    JSON.stringify({
      ...onlyA,
      active: "A",
      cutWindow: archive({ ...record, scene: "B" }),
    }),
    /record.scene/,
  );

  function invalidRecord(fields: Record<string, unknown>, error: RegExp) {
    invalid(
      JSON.stringify({ ...raw, cutWindow: { version: 1, records: [{ ...record, ...fields }] } }),
      error,
    );
  }
  invalidRecord({ rule: "cut-search-v1" }, /record.rule/);
  invalidRecord({ id: "" }, /record.id/);
  invalidRecord({ name: "联\t合" }, /record.name/);
  invalidRecord({ source: { ...record.source, window: 9 } }, /triple.window/);
  invalidRecord({ expected: expected.slice(1) }, /record.expected/);
  invalidRecord(
    { expected: [expected[0], expected[0], ...expected.slice(2)] },
    /expected\[1\].cut/,
  );
  invalidRecord(
    { expected: [...expected.slice(3, 6), ...expected.slice(0, 3), ...expected.slice(6)] },
    /expected\[0\].window/,
  );
  invalidRecord(
    { expected: [{ ...expected[0], window: 5 }, ...expected.slice(1)] },
    /expected\[0\].window/,
  );
  invalidRecord({ preference: { ...preference, column: "unknown" } }, /preference.column/);
  invalidRecord({ preference: { ...preference, strategy: "unknown" } }, /preference.strategy/);
  for (const peakLimit of [-1, 0.5, 8 * GiB + 1, "0"])
    invalidRecord({ preference: { ...preference, peakLimit } }, /preference.peakLimit/);
  invalidRecord({ preference: { ...preference, extra: null } }, /preference: invalid fields/);

  function invalidRuns(index: number, runs: unknown[], error: RegExp) {
    const altered = [...expected];
    invalidRecord(
      { expected: altered.map((entry, i) => (i === index ? { ...entry, runs } : entry)) },
      error,
    );
  }
  const blocked = expected[4].runs;
  const completed = expected[7].runs;
  invalidRuns(4, completed, /preflight blockers require blocked status/);
  invalidRuns(4, [blocked[0], { ...blocked[1], ppBytes: 1 }, blocked[2]], /zero deliveries.*bytes/);
  invalidRuns(7, [...completed].reverse(), /column/);
  invalidRuns(7, [...completed, completed[0]], /expected 3–3 entries/);
  invalidRuns(
    7,
    [{ ...completed[0], busy: [completed[0].end, 1] }, ...completed.slice(1)],
    /serial stages cannot overlap/,
  );
  for (const [field, value] of [
    ["delivered", 3],
    ["peak", 1631],
    ["tpBytes", 0],
    ["epBytes", 0],
    ["ppBytes", 0],
  ] as const) {
    invalidRuns(
      7,
      [completed[0], { ...completed[1], [field]: value }, completed[2]],
      new RegExp(field),
    );
  }

  const allBlocked = recordFor("JW08-off");
  const noCompletion = reopen(
    projectText({ ...allBlocked, preference: { ...allBlocked.preference, peakLimit: 0 } }),
  ).cutWindow?.records[0];
  assert(noCompletion);
  assert.equal(noCompletion.preference.peakLimit, 0);
  const replay = verifyCutWindowRecord(noCompletion);
  assert.equal(replay.difference, null);
  assert.equal(decideCutWindow(replay.result, noCompletion.preference).recommended, null);

  const zero = recordFor("JW09-zero");
  const zeroText = projectText(zero);
  const zeroRaw = JSON.parse(zeroText);
  for (const [changes, error] of [
    [{ end: 1 }, /interrupted clock must equal the fault step/],
    [{ peak: 1 }, /step-0 interruption/],
    [{ tpBytes: 1 }, /step-0 interruption/],
  ] as const) {
    const corrupted = structuredClone(zero);
    Object.assign(corrupted.expected[0].runs[0], changes);
    invalid(JSON.stringify({ ...zeroRaw, cutWindow: archive(corrupted) }), error);
  }
});

test("P42-26 both readers reject overflowing numbers in retained predecessor data", () => {
  const text = encodeExperiment({ ...reopen(tr11), cutWindow: archive(recordFor("JW01")) }, false);
  const raw = JSON.parse(text);
  assert.equal(raw.preCutWindowSchemaVersion, 20);
  assert.equal(reopen(text).triple?.setups[0].source.fault, null);
  raw.triple.setups[0].source.fault = "overflow";
  const overflow = JSON.stringify(raw).replace('"fault":"overflow"', '"fault":1e400');
  assert.equal(JSON.parse(overflow).triple.setups[0].source.fault, Infinity);
  invalid(overflow, /Non-finite JSON number/);
});

test("P42-26 both readers require delivered-token work on each stage", () => {
  for (const [id, index, status] of [
    ["JW04", 6, "completed"],
    ["JW09", 0, "interrupted"],
  ] as const) {
    const text = projectText(recordFor(id));
    const record = reopen(text).cutWindow?.records[0];
    assert(record);
    const entry = record.expected[index];
    const run = entry.runs[1];
    assert.equal(run.status, status);
    assert(run.delivered > 0);
    for (const stage of [0, 1] as const) {
      const layers = stage === 0 ? entry.cut : record.source.layers - entry.cut;
      const corrupted = structuredClone(record);
      corrupted.expected[index].runs[1].busy[stage] = run.delivered * layers - 1;
      invalid(
        JSON.stringify({ ...JSON.parse(text), cutWindow: archive(corrupted) }),
        new RegExp(`busy\\[${stage}\\].*delivered`),
      );
    }
  }
});

test("P42-26 both readers retain UTF-8, size, depth and own-data restrictions", () => {
  const record = recordFor("JW01");
  const text = projectText(record);
  invalid(
    text.replace('"schemaVersion":22', '"schemaVersion":22,"schemaVersion":22'),
    /Duplicate JSON member/,
  );
  invalid(text.replace('"cutWindow":{', '"cutWindow":{"__proto__":{},'), /Dangerous JSON key/);
  invalid(text.replace('"name":"JW01"', '"name":"\\ud800"'), /UTF-8/);
  const bounded = text + " ".repeat(projectLimit - Buffer.byteLength(text));
  assert.equal(reopen(bounded).fileSchema, 22);
  invalid(`${bounded} `, /1048576 UTF-8 bytes/);
  const deep = `${"[".repeat(21)}0${"]".repeat(21)}`;
  invalid(text.replace('"cutWindow":{', `"cutWindow":{"deep":${deep},`), /nesting limit/);
  const base = reopen(single);
  assert.throws(
    () =>
      encodeExperiment(
        {
          ...base,
          cutWindow: archive({ ...record, name: "联".repeat(Math.ceil(projectLimit / 3)) }),
        },
        false,
      ),
    /Experiment exceeds 1 MiB.*1 cut window records/,
  );
  assert.equal(encodeExperiment(base, false), single);

  const withPrototype = structuredClone(record);
  Object.setPrototypeOf(withPrototype.expected[0], { inherited: true });
  assert.throws(
    () => readCutWindowArchive(archive(withPrototype), false),
    /expected\[0\]: invalid fields/,
  );
  const sourcePrototype = structuredClone(record);
  Object.setPrototypeOf(sourcePrototype.source.rows, Object.create(Array.prototype));
  assert.throws(
    () => readCutWindowArchive(archive(sourcePrototype), false),
    /triple.rows: invalid array prototype/,
  );
  const withAccessor = structuredClone(record);
  Object.defineProperty(withAccessor.expected, 0, {
    get() {
      throw new Error("getter executed");
    },
  });
  assert.throws(
    () => readCutWindowArchive(archive(withAccessor), false),
    /expected\[0\]: expected own entry/,
  );
});

test("P42-27 independent replay uses frozen source and reports the first legal mismatch", () => {
  const wide = cutWindowExample("JW01-wide");
  const selectedPreference = { ...preference };
  const result = searchCutWindows(wide);
  const record = createCutWindowRecord("wide", "窗口保留", "A", result, selectedPreference);
  wide.rows.reverse();
  selectedPreference.peakLimit = 0;
  const saved = reopen(projectText(record)).cutWindow?.records[0];
  assert(saved);
  assert.equal(saved.source.window, 8);
  assert.deepEqual(
    saved.source.rows.map((row) => row.id),
    ["A", "B", "C", "D"],
  );
  assert.equal(saved.preference.peakLimit, 1744);
  assert.equal(Object.hasOwn(saved.expected[4].runs[1], "firstDelivery"), false);
  const verified = verifyCutWindowRecord(saved);
  assert.equal(verified.difference, null);
  assert.deepEqual(verified.result.baseline, { cut: 1, window: 4 });
  assert.deepEqual(decideCutWindow(verified.result, saved.preference).recommended, {
    cut: 2,
    window: 2,
  });
  assert.equal(verified.result.candidates[4].runs[1].firstDelivery, 130);

  const jw01 = recordFor("JW01");
  assert.equal(jw01.expected[4].runs[1].queued, 108);
  jw01.expected[4].runs[1].queued = 109;
  jw01.expected[4].runs[2].queued++;
  jw01.expected[7].runs[0].queued++;
  const altered = projectText(jw01);
  const reopened = reopen(altered);
  const alteredRecord = reopened.cutWindow?.records[0];
  assert(alteredRecord);
  assert.deepEqual(verifyCutWindowRecord(alteredRecord).difference, {
    path: "expected[4].runs[1].queued",
    stored: 109,
    recomputed: 108,
    cut: 2,
    window: 2,
    column: "pipeline",
  });
  assert.equal(encodeExperiment(reopened, false), altered);
});

test("P42-27 async archive replay cancels before start, across windows and before commit", async () => {
  const record = recordFor("JW01");
  const saved = structuredClone(record);
  for (const stop of [0, 3, 12]) {
    const control = { cancelled: stop === 0 };
    let done = 0;
    const outcome = await verifyCutWindowRecordAsync(record, control, (progress) => {
      done = progress.done;
      if (done === stop) control.cancelled = true;
    });
    assert.deepEqual(outcome, { outcome: "cancelled" });
    assert.equal(done, stop);
  }
  assert.deepEqual(
    await verifyCutWindowRecordAsync(record, { cancelled: false }, () => {
      throw new Error("verification interrupted");
    }),
    { outcome: "failed", error: "verification interrupted" },
  );
  const result = await verifyCutWindowRecordAsync(record, { cancelled: false });
  assert.equal(result.outcome, "consistent");
  assert.deepEqual(record, saved);
});
