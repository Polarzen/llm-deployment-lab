import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeExperiment, encodeExperiment } from "../src/experiment.ts";
import { expertExample } from "../src/expert-examples.ts";
import {
  captureExpertSetup,
  createExpertRecord,
  type ExpertArchive,
  type ExpertRecord,
  openExpertSetup,
  previewExpertRecord,
  readExpertArchive,
  readExpertRecord,
  verifyExpertRecord,
  verifyExpertRecordAsync,
} from "../src/expert-record.ts";
import { compareExpert } from "../src/expert-scheduling.ts";
import { projectLimit } from "../src/project-file.ts";

function ep11() {
  const first = expertExample("EP03");
  const second = expertExample("EP04");
  const a = createExpertRecord("EP03", "  Equal bytes  ", "A", compareExpert(first.source), {
    column: "round-robin",
    step: 6,
  });
  const b = createExpertRecord("EP04", "EP04", "A", compareExpert(second.source), null, {
    session: 1,
    sourceRevision: 2,
    draftRevision: 3,
  });
  const archive: ExpertArchive = {
    version: 1,
    setups: [captureExpertSetup("A", second.nodes, second.source)],
    records: [a, b],
  };
  return { first, second, archive, a, b };
}

test("EP11 reopens the independent configuration and both frozen comparisons", async () => {
  const { archive, second } = ep11();
  const opened = readExpertArchive(JSON.parse(JSON.stringify(archive)), false);
  assert.deepEqual(opened, archive);
  assert.deepEqual(openExpertSetup(opened.setups[0]).source, second.source);
  assert.equal(opened.records[0].name, "Equal bytes");
  assert.deepEqual(opened.records[1].origin, { session: 1, sourceRevision: 2, draftRevision: 3 });
  assert.deepEqual(
    opened.records.map((record) => verifyExpertRecord(record).status),
    ["consistent", "consistent"],
  );
  assert.equal(
    (await verifyExpertRecordAsync(opened.records[0], () => false)).status,
    "consistent",
  );
  assert.throws(
    () => readExpertArchive({ ...opened, records: [...opened.records, opened.records[0]] }, false),
    /records/,
  );
  assert.throws(
    () => readExpertArchive({ ...opened, records: [opened.records[0], opened.records[0]] }, false),
    /duplicate/,
  );
  assert.throws(() => readExpertArchive({ ...opened, version: 2 }, false), /version/);
});

test("EP11 preview replaces scripts and reruns against current bandwidth", () => {
  const { second, a } = ep11();
  const draft = structuredClone(second.source.settings);
  for (const link of draft.links) link.bandwidth = 2048;
  draft.overrides = [{ request: "stale", token: 64, layer: 30, choices: [] }];
  draft.offline = [{ node: "removed", gpu: null, step: 100 }];
  const originalDraft = structuredClone(draft);
  const frozenRecord = structuredClone(a);
  const preview = previewExpertRecord(second.nodes, draft, a);
  assert.deepEqual(draft, originalDraft);
  assert.deepEqual(a, frozenRecord);
  assert.deepEqual(preview.settings, {
    ...draft,
    requests: a.source.settings.requests,
    overrides: a.source.settings.overrides,
    offline: a.source.settings.offline,
  });
  assert.ok(preview.differences.some(({ path }) => path.endsWith(".bandwidth")));
  assert.ok(preview.differences.some(({ path }) => path.includes("settings.requests[C]")));
  assert.ok(preview.differences.some(({ path }) => path.includes("settings.overrides[stale]")));
  assert.ok(preview.differences.some(({ path }) => path.includes("settings.offline[")));
  const rerun = compareExpert(preview.source).runs[2];
  assert.equal(rerun.end, 1152);
  assert.equal(a.expected[2].end, 896);
  assert.equal(rerun.sent, a.expected[2].sent);
  assert.equal(verifyExpertRecord(a).status, "consistent");
  const { nodes, source } = expertExample("EP02-local");
  assert.throws(() => previewExpertRecord(nodes, source.settings, a), /home/);
});

test("EP11 refuses bad coordinates, packets, clocks and unknown frozen rules before replay", () => {
  const { a } = ep11();
  const fail = (edit: (record: ExpertRecord) => void, pattern: RegExp) => {
    const record = structuredClone(a);
    edit(record);
    assert.throws(() => readExpertRecord(record, false), pattern);
  };
  const point = (record: ExpertRecord) => {
    const observation = record.expected[2].observations.selected;
    assert.ok(observation);
    return observation;
  };
  fail((record) => {
    Object.assign(record.source, { rule: "expert-decode-v2" });
  }, /rule/i);
  fail((record) => {
    point(record).tickets[0].layer = 257;
  }, /ticket layer/);
  fail((record) => {
    point(record).tickets[0].owner = 8;
  }, /observation Rank/);
  fail((record) => {
    point(record).tickets[0].token = 65;
  }, /observation position/);
  fail((record) => {
    point(record).messages[0].bytes = 4_194_305;
  }, /packet payload/);
  fail((record) => {
    point(record).messages[0].start = 0;
  }, /packet start step/);
  fail((record) => {
    point(record).messages[0].tickets = [];
  }, /ticket coordinates or return placement/);
  fail((record) => {
    point(record).messages[0].previous = 0;
  }, /packet predecessor/);
  fail((record) => {
    point(record).execution = [[0], []];
  }, /execution lists/);
  fail((record) => {
    point(record).messages = [];
  }, /observation packets/);
  fail((record) => {
    Object.assign(point(record), { extra: 1 });
  }, /invalid fields/);
  fail((record) => {
    record.scene = "B";
  }, /invalid expert scene/);
});

test("EP11 reports a physically plausible byte difference by column, step and direction", async () => {
  const { a } = ep11();
  const changed = structuredClone(a);
  const packet = changed.expected[2].observations.selected?.messages[0];
  assert.ok(packet && packet.sent > 0);
  const actual = packet.sent;
  packet.sent -= 1;
  const saved = readExpertRecord(changed, false);
  const verification = await verifyExpertRecordAsync(saved, () => false);
  assert.equal(verification.status, "different");
  assert.equal(verification.differences.length, 1);
  assert.deepEqual(verification.firstDifference, {
    path: `EP03.expected[round-robin].observations.selected[step 6].messages[${packet.phase} Rank ${packet.sender} → ${packet.receiver} ${packet.direction}].sent`,
    expected: actual - 1,
    actual,
  });
  let polls = 0;
  await assert.rejects(
    verifyExpertRecordAsync(saved, () => ++polls > 2),
    { name: "AbortError" },
  );
});

test("EP09 preserves direction contention and the fault's partial packet", () => {
  const { source } = expertExample("EP09");
  const record = createExpertRecord("fault", "Fault", "A", compareExpert(source));
  const { fault, contention } = record.expected[1].observations;
  assert.equal(fault?.step, 7);
  assert.ok(fault?.messages.some((message) => message.sent > 0 && !message.complete));
  assert.ok(contention?.messages.some((message) => message.previous !== null));
  assert.equal(verifyExpertRecord(record).status, "consistent");
});

test("EP12 clocks and maximum script grid fit an entire setup and four-column record", () => {
  const project = decodeExperiment(
    readFileSync("examples/phase2-migration/single-v2.llmlab", "utf8"),
  );
  for (const [kind, column, step, messages, sent] of [
    ["EP12", "linear", 2 ** 32, 4096, 17_179_869_184],
    ["EP12-fast", "linear", 4096, 4096, 17_179_869_184],
    ["EP12-grid", "round-robin", 0, 131072, 1_073_741_824],
  ] as const) {
    const { nodes, source } = expertExample(kind);
    const result = compareExpert(source);
    const record = createExpertRecord(kind, kind, "A", result, { column, step });
    const setup = captureExpertSetup("A", nodes, source);
    const file = encodeExperiment(
      { ...project, expert: { version: 1, setups: [setup], records: [record] } },
      false,
    );
    assert.ok(Buffer.byteLength(file) <= projectLimit, kind);
    const saved = decodeExperiment(file).expert?.records[0];
    assert.ok(saved);
    const run = saved.expected.find((run) => run.column === column);
    assert.ok(run);
    assert.equal(run.observations.selected?.step, step);
    assert.equal(run.messages, messages);
    assert.equal(run.sent, sent);
    if (kind === "EP12") {
      assert.equal(run.end, 17_180_381_184);
      assert.equal(run.observations.packet?.messages[0].bytes, 4_194_304);
    }
    if (kind === "EP12-grid") {
      assert.equal(saved.source.settings.overrides.length, 256);
      assert.equal(run.cards.length, 8);
      assert.equal(run.hits.length, 64);
      assert.equal(run.choices, 65536);
    }
    assert.equal(verifyExpertRecord(saved).status, "consistent", kind);
  }
});

test("EP06 rejects physically impossible aggregate per-packet direction rounding", () => {
  const { source } = expertExample("EP06");
  const modified = structuredClone(source);
  for (const link of modified.settings.links) link.bandwidth = 6000;
  const record = createExpertRecord("rounding", "Rounding", "A", compareExpert(modified));
  const direction = (candidate: ExpertRecord) => {
    const lane = candidate.expected[1].directions.find((item) => item.completed > 0);
    assert.ok(lane);
    return lane;
  };
  assert.equal(direction(record).messages, 128);
  assert.equal(direction(record).completed, 128);
  assert.equal(direction(record).sent, 1_048_576);
  assert.equal(direction(record).busy, 384); // 128 * (1 + ceil(8192 / 6000))
  assert.equal(verifyExpertRecord(readExpertRecord(record, false)).status, "consistent");
  const impossible = structuredClone(record);
  direction(impossible).busy -= 1;
  assert.throws(() => readExpertRecord(impossible, false), /direction.*(bandwidth|busy)/);
  const fragmented = structuredClone(record);
  direction(fragmented).sent += 1;
  assert.throws(() => readExpertRecord(fragmented, false), /completed expert direction payload/);
});
