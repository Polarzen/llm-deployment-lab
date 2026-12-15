import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  bindClassroom,
  classroomEvidence,
  classroomEvidenceText,
  manifestFingerprint,
  prepareClassroom,
  readClassroomManifest,
  reportSnapshot,
} from "../src/classroom.ts";
import { assessLesson } from "../src/classroom-lessons.ts";

const man = (n: string) => readFileSync(`examples/classroom/${n}.json`, "utf8");
const file = (n: string) => readFileSync(`examples/report-review/${n}.json`);
const read = (n: string) => reportSnapshot(file(n));
const text = man("a-gpu-margin");
const m = readClassroomManifest(text);
const a = { left: read("pressure-left"), right: read("pressure-right") };
const correct = {
  selection: { side: "both", value: 8472 },
  answer: { delta: "-1", budgetDelta: "-1", demandDelta: "0" },
};

test("P6-03/06: four exact manifests, independent SHA vector, sorting, changed focus and requirements", () => {
  const hand =
    '{"kind":"llmlab-classroom-manifest","version":1,"mode":"Simulation","lesson":"gpu-margin","lessonVersion":1,"axis":"context","focus":8472,"direction":"right-minus-left","left":{"bytes":16050,"sha256":"7f5e7a97f5fa87cd17d3c60d281712a28e558992ba96afd3deb78f72a3581826","reportVersion":1,"resourceRule":"phase3-resource-v1","kvLayout":"q8_0-q8_0","status":"complete"},"right":{"bytes":16041,"sha256":"67f23ab45f859b4118b81868784e680bb8c40ce0305db43681739b220c74878c","reportVersion":1,"resourceRule":"phase3-resource-v1","kvLayout":"q8_0-q8_0","status":"complete"},"requires":["common-executed","gpu-budget","gpu-demand","gpu-margin"]}';
  const vector = "a3feffb4868707622e7cc6b164b414b2877a06ed4afba5828b65b547a93c049c";
  assert.equal(createHash("sha256").update(hand).digest("hex"), vector);
  assert.equal(manifestFingerprint(m), vector);
  const shuffled = Object.fromEntries(Object.entries(m).reverse());
  assert.equal(
    manifestFingerprint(readClassroomManifest(JSON.stringify(shuffled, null, 4))),
    vector,
  );
  assert.notEqual(manifestFingerprint(readClassroomManifest(text.replace("8472", "8471"))), vector);
  assert.throws(
    () => readClassroomManifest(JSON.stringify({ ...m, requires: m.requires.slice(1) })),
    /证据/,
  );
  for (const [name, l, r] of [
    ["a-gpu-margin", "pressure-left", "pressure-right"],
    ["b-sparse-proof", "sparse-left", "phase4-b-context"],
    ["c-bound-kind", "model-limit", "phase4-b-context"],
    ["d-partial-coverage", "partial", "pressure-left"],
  ]) {
    const manifest = readClassroomManifest(man(name));
    const inputs = { left: read(l), right: read(r) };
    assert.equal(bindClassroom(manifest, inputs).state, "ready");
    const x = prepareClassroom({ lesson: manifest.lesson, focus: manifest.focus }, inputs);
    assert.ok(x.ok);
    assert.deepEqual(x.manifest, manifest);
    assert.doesNotMatch(JSON.stringify(x.manifest), /answer|path|reference|expected/);
  }
});
test("P6-05/07: raw bytes, BOM, changed sets, wrong roles and matching hashes do not bypass semantic verification", () => {
  const crlf = reportSnapshot(
    Buffer.from(file("pressure-left").toString("utf8").replaceAll("\n", "\r\n")),
  );
  const bom = reportSnapshot(Buffer.concat([Buffer.from([239, 187, 191]), file("pressure-left")]));
  for (const left of [crlf, bom, a.right]) {
    const outcome = bindClassroom(m, { left, right: a.right });
    assert.equal(outcome.state, "mismatch");
    assert.ok(outcome.failures.left?.includes("sha256"));
  }
  const swapped = bindClassroom(m, { left: a.right, right: a.left });
  assert.equal(swapped.state, "mismatch");
  assert.ok("swapped" in swapped && swapped.swapped);
  assert.equal(bindClassroom(m, { right: a.right }).state, "awaiting");
  const attack = JSON.parse(file("pressure-right").toString("utf8"));
  attack.points.find((p: { value: number }) => p.value === 8473).conclusion = "device-unavailable";
  const raw = Buffer.from(JSON.stringify(attack));
  const next = readClassroomManifest(
    JSON.stringify({
      ...m,
      right: {
        ...m.right,
        bytes: raw.length,
        sha256: createHash("sha256").update(raw).digest("hex"),
      },
    }),
  );
  assert.equal(next.right.bytes, raw.length);
  assert.throws(() => reportSnapshot(raw), /failure evidence/);
  const valid = prepareClassroom({ lesson: "gpu-margin", focus: 8471 }, a);
  assert.ok(valid.ok);
  assert.notEqual(valid.fingerprint, manifestFingerprint(m));
});
test("P6-08/16/17: checked answers, wrong rows, exact input and deterministic evidence", () => {
  const e = classroomEvidence(m, a, correct, false);
  assert.equal(e.outcome, "correct");
  assert.equal(
    classroomEvidence(m, a, { ...correct, selection: { side: "both", value: 8471 } }, false)
      .outcome,
    "retry",
  );
  assert.equal(classroomEvidence(m, a, correct, true).outcome, "correct-after-reference");
  assert.equal(
    classroomEvidence(m, a, { ...correct, answer: { ...correct.answer, delta: "0" } }, false)
      .outcome,
    "retry",
  );
  assert.throws(
    () => classroomEvidence(m, a, { ...correct, selection: { side: "both", value: 10 } }, false),
    /选择/,
  );
  for (const v of ["-1e0", "-1.0", "9007199254740992", ""]) {
    assert.throws(
      () => classroomEvidence(m, a, { ...correct, answer: { ...correct.answer, delta: v } }, false),
      /整数/,
    );
  }
  assert.throws(() => classroomEvidence(m, a, { ...correct, correct: true }, false));
  const json = classroomEvidenceText(e, "json"),
    md = classroomEvidenceText(e, "md");
  assert.deepEqual(
    JSON.parse(json),
    JSON.parse(md.split("\x60\x60\x60text\n")[1].split("\x60\x60\x60")[0]),
  );
  assert.equal(classroomEvidenceText(classroomEvidence(m, a, correct, false), "json"), json);
  assert.equal(e.facts[0].left.differenceBytes, 0);
  assert.equal(e.facts[0].right.differenceBytes, -1);
  assert.doesNotMatch(json, /\.json|\\\\|https?:|school|temperature/i);
});
test("P6-12/13: historical cross-rule, no-common focus, and Unknown are kept separate", () => {
  const across = assessLesson(
    "gpu-margin",
    8192,
    read("phase4-a-context").report,
    read("phase4-b-context").report,
  );
  assert.ok(across.ok);
  assert.deepEqual(across.expected, { delta: 503316480, budgetDelta: 0, demandDelta: -503316480 });
  assert.equal(
    assessLesson(
      "gpu-margin",
      4500,
      read("phase4-a-context").report,
      read("phase4-b-context").report,
    ).ok,
    false,
  );
});
test("P6-14/15: detect foreign kinds, unsafe numeric grammar, hostile shape, depth and size", () => {
  for (const kind of [
    "llmlab-classroom-evidence",
    "llmlab-report-comparison",
    "llmlab-sweep",
    "llmlab-sweep-report",
    "llmlab-project",
    "offline-trace",
  ]) {
    assert.throws(() => readClassroomManifest(JSON.stringify({ ...m, kind })));
  }
  for (const bad of [
    text.replace('"version": 1', '"version": 2'),
    text.replace("8472", "8.472e3"),
    text.replace("8472", "8472.0"),
    text.replace("8472", "-0"),
    text.replace("8472", "9007199254740992"),
    text.replace('"version": 1', '"version": 1, "version": 1'),
    JSON.stringify({ ...m, extra: "file:///C:/PRIVATE" }),
    "[".repeat(10) + "]".repeat(10),
    " ".repeat(16384) + text,
  ])
    assert.throws(() => readClassroomManifest(bad));
  assert.throws(() => reportSnapshot(Buffer.from([0xff, 0xff])), /UTF-8/);
  assert.throws(() => reportSnapshot(Buffer.alloc(1048577)), /限制/);
  assert.throws(() => reportSnapshot(Buffer.from(text)));
});
test("P6-17: privacy markers in valid report claims never reappear in public evidence", () => {
  const v = JSON.parse(file("pressure-left").toString("utf8"));
  const p = v.points.find((row: { value: number }) => row.value === 8472);
  p.resources.storage.unknown = "FREE-TEXT C:/PERSONAL/NAME.txt https://example.invalid";
  p.events[0].basis = "PRIVATE-SCHOOL-MARK";
  const left = reportSnapshot(Buffer.from(JSON.stringify(v)));
  const inputs = { left, right: a.right };
  const x = prepareClassroom({ lesson: "gpu-margin", focus: 8472 }, inputs);
  assert.ok(x.ok);
  for (const format of ["json", "md"] as const) {
    const output = classroomEvidenceText(
      classroomEvidence(x.manifest, inputs, correct, false),
      format,
    );
    assert.doesNotMatch(output, /FREE-TEXT|PERSONAL|example.invalid|PRIVATE-SCHOOL-MARK/);
  }
});
