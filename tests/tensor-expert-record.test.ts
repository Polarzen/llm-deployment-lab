import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { validateExperiment } from "../desktop/experiment-validation.ts";
import { decodeExperiment, encodeExperiment } from "../src/experiment.ts";
import { type TEExample, tensorExpertExample } from "../src/tensor-expert-examples.ts";
import {
  createTensorExpertRecord,
  readTensorExpertArchive,
  type TensorExpertRecord,
  verifyTensorExpertRecordAsync,
} from "../src/tensor-expert-record.ts";
import { compareTensorExpert } from "../src/tensor-expert-scheduling.ts";

const base = decodeExperiment(
  readFileSync(new URL("../examples/phase2-migration/single-v2.llmlab", import.meta.url), "utf8"),
);
const archive = (record: TensorExpertRecord) => ({
  version: 1 as const,
  setups: [],
  records: [record],
});
const recordOf = (id: TEExample) =>
  createTensorExpertRecord(id, id, "A", compareTensorExpert(tensorExpertExample(id)));

function invalid(record: TensorExpertRecord, error: RegExp) {
  assert.throws(() => readTensorExpertArchive(archive(record), false), error);
  const project = { ...base, tensorExpert: archive(record) };
  assert.throws(() => encodeExperiment(project, false), error);
  const raw = JSON.parse(encodeExperiment(base, false));
  const text = JSON.stringify({
    ...raw,
    schemaVersion: 19,
    preTensorExpertSchemaVersion: raw.schemaVersion,
    tensorExpert: archive(record),
  });
  assert.throws(() => decodeExperiment(text), error);
  assert.throws(() => validateExperiment(text), error);
}

test("legal tied skew witness opens unchanged and independent verification reports the saved round first", async () => {
  const source = tensorExpertExample("TE01");
  source.expert.settings.requests[0].outputTokens = 2;
  const record = createTensorExpertRecord("tie", "分片实验", "A", compareTensorExpert(source));
  const two = record.expected[1];
  assert.deepEqual(two.rows[0].outputs, ["31", "62"]);
  assert.deepEqual(two.worst, { round: 1, layer: 1, max: 1, total: 2 });
  assert(two.worst);
  two.worst.round = 2;
  const text = encodeExperiment({ ...base, tensorExpert: archive(record) }, false);
  validateExperiment(text);
  const reopened = decodeExperiment(text);
  assert.deepEqual(reopened.tensorExpert?.records, [record]);
  const stored = reopened.tensorExpert?.records[0];
  assert(stored);
  const verified = await verifyTensorExpertRecordAsync(stored);
  assert.deepEqual(verified.difference, {
    path: "tie.expected[1].worst.round",
    expected: 2,
    actual: 1,
  });
  assert.deepEqual(verified.comparison.runs[1].rows[0].outputs, [31, 62]);
  assert.equal(encodeExperiment(reopened, false), text);
  assert.equal(stored.expected[1].worst?.round, 2);
});

test("all archive entry points reject impossible mappings, phases, work and delivery", () => {
  const original = recordOf("TE01");
  type Column = TensorExpertRecord["expected"][number];
  const mutations: [string, (column: Column) => void, RegExp][] = [
    [
      "missing shard",
      (column) => {
        column.plan.cards.pop();
      },
      /expected.plan/,
    ],
    [
      "unowned expert",
      (column) => {
        column.plan.owners[0] = 99;
      },
      /expected.plan/,
    ],
    [
      "capacity",
      (column) => {
        column.ranks[1].peak = "1073741825";
      },
      /peak allocation/,
    ],
    [
      "wrong peak order",
      (column) => {
        column.ranks[1].peakOrder = 1;
      },
      /peak allocation/,
    ],
    [
      "negative wait",
      (column) => {
        column.ranks[1].wait = "-1";
      },
      /ranks\[1\].wait/,
    ],
    [
      "start after end",
      (column) => {
        column.rows[0].start = "32";
      },
      /rows\[0\].start/,
    ],
    [
      "premature delivery",
      (column) => {
        column.rows[0].outputs = ["1"];
      },
      /delivered request/,
    ],
    [
      "inconsistent position phase",
      (column) => {
        column.times.compute = "2";
        column.times.common = "8";
      },
      /times.common/,
    ],
    [
      "invalid direction",
      (column) => {
        column.directions[0].direction = "unknown";
      },
      /unknown direction/,
    ],
    [
      "impossible packet count",
      (column) => {
        column.directions[0].messages = 5;
      },
      /messages/,
    ],
    [
      "impossible wire service time",
      (column) => {
        column.end = "32";
        column.rows[0].end = "32";
        column.rows[0].outputs = ["32"];
        column.firstToken = "32";
        column.lastDelivery = "32";
        column.releasedAt = "32";
        column.duration = "32";
        column.times["shared-ring"] = "5";
        column.directions[0].busy = "5";
      },
      /impossible direction accounting/,
    ],
    [
      "unbalanced byte counts",
      (column) => {
        column.sent = "161";
      },
      /wire byte totals/,
    ],
    [
      "wrong logical locality",
      (column) => {
        column.local = 2;
      },
      /logical routing totals/,
    ],
    [
      "wrong rank work",
      (column) => {
        column.ranks[0].choices = 2;
      },
      /executed work/,
    ],
    [
      "unreachable skew witness",
      (column) => {
        if (column.worst) column.worst.max = 2;
      },
      /skew witness/,
    ],
  ];
  for (const [name, mutate, error] of mutations) {
    const record = structuredClone(original);
    mutate(record.expected[1]);
    assert.notDeepEqual(record, original, name);
    invalid(record, error);
  }
  for (const end of ["31e0", "+31", " 31", "031", "-0", "9007199254740992"]) {
    const record = structuredClone(original);
    record.expected[1].end = end;
    invalid(record, /end/);
  }
  const blocked = recordOf("TE10");
  blocked.expected[1].duration = "31";
  invalid(blocked, /blocked column/);
  const interrupted = recordOf("TE09");
  interrupted.expected[1].rows[0].outputs = ["14"];
  invalid(interrupted, /rows\[0\].outputs/);
  assert.deepEqual(original.expected[1].rows[0].outputs, ["31"]);
});

test("missing columns, unfinished prefix, impossible queue and split round cannot be archived", () => {
  const original = compareTensorExpert(tensorExpertExample("TE01"));
  const comparison = structuredClone(original);
  comparison.runs.pop();
  assert.throws(() => createTensorExpertRecord("short", "short", "A", comparison), /expected 3–3/);
  const prefix = structuredClone(original);
  prefix.runs[1].rows[0].status = "failed";
  prefix.runs[1].rows[0].reason = "expert-offline";
  prefix.runs[1].rows[0].outputs = [];
  assert.throws(
    () => createTensorExpertRecord("prefix", "prefix", "A", prefix),
    /interrupted request/,
  );
  const queue = recordOf("TE06");
  queue.expected[1].rows[1].start = "30";
  invalid(queue, /FIFO admission/);
  const asynchronous = recordOf("TE06-wide");
  asynchronous.expected[1].rows[1].end = "55";
  asynchronous.expected[1].rows[1].outputs = ["55"];
  invalid(asynchronous, /deliver together/);
});

test("delayed arrivals and a cut queue on a shared link can be archived and verified", async () => {
  const delayed = tensorExpertExample("TE01");
  delayed.expert.settings.requests[0].arrivalStep = 5;
  const record = createTensorExpertRecord("delayed", "delayed", "A", compareTensorExpert(delayed));
  assert.deepEqual(
    record.expected.map(({ firstRound, duration }) => [firstRound, duration]),
    [
      ["5", "27"],
      ["5", "31"],
      ["5", "33"],
    ],
  );
  assert.equal((await verifyTensorExpertRecordAsync(record)).difference, null);

  const partial = tensorExpertExample("TE12");
  // TP4 dispatch starts after the 8-step common stage and six 262,208-step ring stages.
  partial.expert.settings.offline = [{ node: "N0", gpu: null, step: 1_573_257 }];
  const cut = createTensorExpertRecord("cut", "cut", "A", compareTensorExpert(partial));
  const dispatch = cut.expected[2].directions.find(({ phase }) => phase === "dispatch");
  assert.deepEqual(
    dispatch && [dispatch.messages, dispatch.completed, dispatch.queued, dispatch.sent],
    [4, 0, "3", "0"],
  );
  assert.equal((await verifyTensorExpertRecordAsync(cut)).difference, null);
});

test("verification cancellation leaves the frozen maximum comparison intact", async () => {
  const record = recordOf("TE12");
  const before = structuredClone(record);
  const abort = new AbortController();
  await assert.rejects(
    verifyTensorExpertRecordAsync(record, {
      signal: abort.signal,
      progress: () => abort.abort(new Error("cancelled")),
    }),
    /cancelled/,
  );
  assert.deepEqual(record, before);
});
