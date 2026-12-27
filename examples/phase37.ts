import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodeExperiment, type Experiment, encodeExperiment } from "../src/experiment.ts";
import { verifyBalanceRecord } from "../src/expert-balance-record.ts";
import { compareRebalance, observeRebalance } from "../src/expert-rebalance.ts";
import {
  type RebalanceExample,
  rebalanceExample,
  rebalanceExamples,
} from "../src/expert-rebalance-examples.ts";
import {
  captureRebalanceSetup,
  createRebalanceRecord,
  verifyRebalanceRecord,
} from "../src/expert-rebalance-record.ts";
import { loadRebalanceFlow } from "../src/expert-rebalance-source.ts";
import type { RebalanceBatch, RebalanceComparison } from "../src/expert-rebalance-types.ts";
import { verifyExpertRecord } from "../src/expert-record.ts";
import { routingFixture } from "./phase30.ts";

const referenceDirectory = "examples/phase37-reference";
const originalPaths = [
  "examples/phase36-reference/LB11.llmlab",
  "examples/phase35-reference/EP11.llmlab",
];
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const digest = (file: Buffer) => createHash("sha256").update(file).digest("hex");
const totals = (comparison: RebalanceComparison) => comparison.runs.map((run) => run.total);

// Independent expectations from the hand calculations in PHASE_37_GOAL §7.
const expectedTotals: Partial<Record<RebalanceExample, (number | null)[]>> = {
  RB01: [7936, 6656, 6016, 6656],
  RB02: [7936, 6656, 6656, 6656],
  RB03: [15, 4, 3, 6].map((misses) => 20 * 896 + misses * 640),
  RB04: [9728, 9728, 11648, 9728],
  RB05: [6656, 7936, 6656, 8576],
  RB06: [4608, 4992, 5184, 4608],
  "RB06-fast": [4608, 4096, 3840, 4096],
  "RB06-zero": [4608, 4608, 4608, 4608],
  RB07: [4608, 4608, 4608, 4608],
  "RB07-plus": [4608, 4256, 3904, 4256],
  RB08: [null, null, null, null],
  RB09: [2560, 2560, 2560, 2560],
  "RB09-above": [2560, 2560, 2560, 2560],
  "RB09-lb": [1152, 1152, 1152, 1152],
  "RB09-table": [1152, 1152, 1152, 1152],
  RB10: [6656, 7936, 6656, 7936],
  RB11: [7936, 6656, 6016, 6656],
  "RB11-slow": [10496, 8704, 7808, 8704],
  RB12: [51541458944, 51541458944, 51541458944, 51541458944],
  "RB12-fast": [14434304, 14434304, 14434304, 14434304],
  "RB12-primary": [68721524736, 68721524736, 68721524736, 68721524736],
};
const expectedApprovals: Partial<Record<RebalanceExample, number[][]>> = {
  RB01: [[], [4], [3], [4]],
  RB02: [[], [4], [4], [4]],
  RB03: [[], [6, 12, 16], [6, 11, 16], [7, 12, 17]],
  RB04: [[], [2], [2, 3, 4, 5, 6, 7], []],
  RB06: [[], [2], [1], []],
  RB07: [[], [], [], []],
  "RB07-plus": [[], [2], [1], [2]],
};

function shares(batch: RebalanceBatch) {
  return {
    assigned: sum(batch.run.shares.map((part) => part.assigned)),
    computed: sum(batch.run.shares.map((part) => part.computed)),
    delivered: sum(batch.run.shares.map((part) => part.delivered)),
  };
}

function checkManual(kind: RebalanceExample, comparison: RebalanceComparison) {
  const ends = expectedTotals[kind];
  if (ends) assert.deepEqual(totals(comparison), ends, kind);
  const approvals = expectedApprovals[kind];
  if (approvals)
    assert.deepEqual(
      comparison.runs.map((run) =>
        run.batches.flatMap((batch, i) => (batch.reason === "approved" ? [i + 1] : [])),
      ),
      approvals,
      kind,
    );
  const [fixed, periodic, threshold, guarded] = comparison.runs.map((run) => run.batches);
  switch (kind) {
    case "RB01": {
      assert.deepEqual(
        threshold.map((batch) => batch.run.result.end),
        [896, 896, 1536, 896, 896, 896],
      );
      assert.equal(threshold[2].trial?.result.end, 896);
      assert.equal(sum(threshold.map((batch) => batch.realized ?? 0)), 640);
      break;
    }
    case "RB02":
      assert.deepEqual(
        fixed.map((batch) => batch.counts.slice(0, 4)),
        [
          [128, 128, 0, 0],
          [256, 256, 0, 0],
          [256, 256, 128, 128],
          [128, 128, 256, 256],
          [0, 0, 384, 384],
          [0, 0, 384, 384],
        ],
      );
      assert.equal(threshold[2].reason, "same");
      break;
    case "RB02-short":
    case "RB02-override":
      assert.deepEqual(
        fixed[1].counts.slice(0, 4),
        kind === "RB02-short" ? [32, 32, 128, 128] : [33, 32, 127, 128],
      );
      break;
    case "RB02-tie":
      assert.deepEqual(periodic[1].counts.slice(0, 4), [128, 128, 128, 128]);
      assert.equal(periodic[1].reason, "same");
      break;
    case "RB03":
      for (const run of comparison.runs.slice(1)) {
        assert.equal(run.addedBytes, "4800000000");
        assert.equal(run.removedBytes, "4800000000");
      }
      break;
    case "RB04":
      for (const batch of threshold.filter((entry) => entry.reason === "approved")) {
        assert.equal(batch.saving, 640);
        assert.equal(threshold[batch.index].realized, -640);
      }
      break;
    case "RB05":
      assert.deepEqual(
        guarded.map((batch) => batch.run.result.end),
        [1536, 1536, 1536, 1536, 1536, 896],
      );
      assert.deepEqual(
        guarded.slice(2, 5).map((batch) => batch.remaining),
        [2, 1, 0],
      );
      assert.deepEqual(
        guarded.slice(2, 4).map((batch) => batch.reason),
        ["streak", "cooldown"],
      );
      break;
    case "RB05-edge":
      assert.equal(guarded[0].reason, "approved");
      assert.equal(guarded[0].saving, 640);
      break;
    case "RB06":
      assert.equal(guarded[1].saving, -192);
      assert.equal(guarded[1].reason, "gain");
      break;
    case "RB06-zero":
      assert.equal(guarded[1].saving, 0);
      assert.equal(guarded[1].reason, "gain");
      break;
    case "RB07":
      assert.equal(threshold[0].reason, "incomplete");
      assert.equal(
        threshold[0].trial?.result.rows.filter((row) => row.status === "rejected").length,
        2,
      );
      break;
    case "RB07-plus":
      assert.equal(threshold[0].trial?.result.end, 1184);
      break;
    case "RB07-resident":
      assert.equal(threshold[0].candidate?.copies.length, 1);
      break;
    case "RB08":
      assert.deepEqual(shares(fixed[1]), { assigned: 8, computed: 1, delivered: 0 });
      assert.equal(fixed[1].run.result.sent, 32768);
      assert.deepEqual(fixed[1].counts.slice(0, 4), [128, 128, 0, 0]);
      assert.deepEqual(fixed[2].counts.slice(0, 4), [0, 0, 128, 128]);
      assert.deepEqual(
        fixed.map((batch) => batch.validSamples),
        [1, 1, 1, 2],
      );
      break;
    case "RB08-at13":
    case "RB08-at14":
      assert.equal(shares(fixed[1]).computed, 0);
      assert.equal(fixed[1].valid, false);
      break;
    case "RB08-at1535":
      assert.equal(shares(fixed[1]).computed, 256);
      assert.equal(shares(fixed[1]).delivered, 0);
      break;
    case "RB08-at1536":
      assert.equal(shares(fixed[1]).delivered, 256);
      assert.equal(fixed[1].valid, true);
      break;
    case "RB08-holes":
      assert.equal(fixed[2].validSamples, 0);
      assert.equal(sum(fixed[2].counts), 0);
      break;
    case "RB09":
    case "RB09-above":
      assert.deepEqual(fixed[0].work, [18 * 32, 12 * 32]);
      assert.equal(threshold[0].reason, kind === "RB09" ? "same" : "low");
      break;
    case "RB10-link":
      assert.equal(threshold[0].reason, "approved");
      assert.equal(threshold[0].saving, 0);
      assert.equal(threshold[1].valid, false);
      assert.equal(fixed[1].valid, true);
      break;
    case "RB12":
    case "RB12-fast":
      for (const run of comparison.runs) {
        assert.deepEqual(
          run.batches.map((batch) => sum(batch.counts)),
          [65536, 131072, 196608, 262144],
        );
        assert.deepEqual(run.batches[3].counts.slice(0, 4), [65536, 65536, 65536, 65536]);
        for (const batch of run.batches) {
          assert.equal(batch.run.result.messages, 4096);
          assert.equal(batch.run.result.sent, 12884901888);
        }
      }
      break;
    case "RB12-grid":
      for (const run of comparison.runs) {
        assert.equal(sum(run.batches.map((batch) => shares(batch).delivered)), 262144);
        for (const batch of run.batches.slice(7))
          assert.deepEqual(batch.counts, Array<number>(64).fill(1024));
      }
      break;
  }
  for (const run of comparison.runs) {
    const last = run.batches.at(-1);
    assert(last);
    assert.equal(last.candidate, null, kind);
    assert.equal(last.trial, null, kind);
    assert.equal(last.reason, "end", kind);
  }
}

function batchEvidence(batch: RebalanceBatch) {
  const result = batch.run.result;
  return {
    index: batch.index,
    template: batch.template,
    copies: batch.run.layout.copies,
    end: result.end,
    valid: batch.valid,
    work: batch.work,
    shares: batch.run.shares,
    counts: shares(batch),
    heat: batch.heat,
    window: batch.counts,
    validSamples: batch.validSamples,
    rows: result.rows,
    ranks: result.ranks,
    directions: result.directions,
    landmarks: result.landmarks,
    times: result.times,
    messages: result.messages,
    sent: result.sent,
    streak: batch.streak,
    remaining: batch.remaining,
    high: batch.high,
    reason: batch.reason,
    candidate: batch.candidate,
    trial: batch.trial ? { end: batch.trial.result.end, rows: batch.trial.result.rows } : null,
    saving: batch.saving,
    added: batch.added,
    removed: batch.removed,
    retainedEnd: batch.retained?.result.end ?? null,
    realized: batch.realized,
    difference: batch.difference,
  };
}

function checkReplays(project: Experiment) {
  const start = performance.now();
  const records = project.rebalance?.records;
  assert(records?.length);
  for (const record of records) {
    const verified = verifyRebalanceRecord(record);
    assert.equal(verified.status, "consistent", JSON.stringify({ id: record.id, verified }));
  }
  return performance.now() - start;
}

function verifyRB11(path: string) {
  const reopened = decodeExperiment(readFileSync(path, "utf8"));
  assert.equal(reopened.fileSchema, 17);
  assert.equal(reopened.preRebalanceSchemaVersion, 16);
  assert.equal(reopened.preBalanceSchemaVersion, 15);
  assert.equal(reopened.rebalance?.records.length, 2);
  const replayMs = checkReplays(reopened);
  assert(reopened.balance?.records.length);
  assert(reopened.expert?.records.length);
  const lb = reopened.balance.records[0];
  const ep = reopened.expert.records[0];
  assert.equal(verifyBalanceRecord(lb).status, "consistent", lb.id);
  assert.equal(verifyExpertRecord(ep).status, "consistent", ep.id);

  const independent = reopened.rebalance;
  assert(independent);
  const withoutSetup = decodeExperiment(
    encodeExperiment(
      {
        ...reopened,
        rebalance: { ...independent, setups: [] },
      },
      false,
    ),
  );
  checkReplays(withoutSetup);

  const downgraded = decodeExperiment(
    encodeExperiment({ ...reopened, rebalance: undefined }, false),
  );
  assert.equal(downgraded.fileSchema, 16);
  assert.equal(downgraded.preBalanceSchemaVersion, 15);
  assert.deepEqual(downgraded.balance, reopened.balance);
  assert.deepEqual(downgraded.expert, reopened.expert);
  assert.equal(verifyBalanceRecord(downgraded.balance?.records[0] ?? lb).status, "consistent");
  return { replayMs, oldBalance: lb.id, oldExpert: ep.id, downgraded: downgraded.fileSchema };
}

function generate(reference: boolean) {
  const directory = reference ? referenceDirectory : "dist/phase37";
  const originals = originalPaths.map((path) => {
    const file = readFileSync(path);
    return { path, bytes: file.length, sha256: digest(file) };
  });
  const old = decodeExperiment(readFileSync(originalPaths[0], "utf8"));
  const base = routingFixture().project;
  const summary = [];
  let sharedPrefix: unknown;
  mkdirSync(directory, { recursive: true });
  for (const kind of rebalanceExamples) {
    const sample = rebalanceExample(kind);
    const source =
      kind === "RB11-slow"
        ? loadRebalanceFlow(sample.source, rebalanceExample("RB01").source)
        : sample.source;
    const start = performance.now();
    const result = compareRebalance(source);
    const durationMs = performance.now() - start;
    checkManual(kind, result);
    if (kind === "RB10" || kind === "RB10-tail") {
      const prefix = result.runs.map((run) => run.batches.slice(0, 4).map(batchEvidence));
      if (kind === "RB10") sharedPrefix = prefix;
      else assert.deepEqual(prefix, sharedPrefix, "RB10 shared prefix");
    }

    const records = [
      createRebalanceRecord(kind === "RB11" ? "RB01" : kind, "动态重平衡 · " + kind, "A", result),
    ];
    if (kind === "RB11") {
      const second = compareRebalance(rebalanceExample("RB04").source);
      checkManual("RB04", second);
      records.push(createRebalanceRecord("RB04", "交替热点", "A", second));
    }

    const project = {
      ...(kind === "RB11" ? old : base),
      name: "动态重平衡 · " + kind,
      rebalance: {
        version: 1 as const,
        setups: [captureRebalanceSetup("A", sample.nodes, source)],
        records,
      },
    };
    const file = Buffer.from(encodeExperiment(project, false));
    const referencePath = join(referenceDirectory, kind + ".llmlab");
    if (!reference) assert.deepEqual(file, readFileSync(referencePath), referencePath);
    const path = join(directory, kind + ".llmlab");
    writeFileSync(path, file);

    const reopened = decodeExperiment(readFileSync(path, "utf8"));
    assert.equal(reopened.fileSchema, 17, kind);
    assert.deepEqual(reopened.rebalance, project.rebalance, kind);
    const independent =
      kind === "RB11"
        ? (JSON.parse(
            execFileSync(process.execPath, [process.argv[1], "--verify-rb11", path], {
              encoding: "utf8",
            }),
          ) as ReturnType<typeof verifyRB11>)
        : null;
    if (kind === "RB11") {
      assert.deepEqual(reopened.balance, old.balance);
      assert.deepEqual(reopened.expert, old.expert);
    }
    const replayMs = independent?.replayMs ?? checkReplays(reopened);
    const first = result.runs[0].batches[0];
    const last = result.runs[0].batches.at(-1);
    assert(last);
    const firstPointStart = performance.now();
    const firstPoint = observeRebalance(first, first.run.result.landmarks.layer ?? 0);
    const firstPointMs = performance.now() - firstPointStart;
    const lastPointStart = performance.now();
    const lastPoint = observeRebalance(last, last.run.result.end ?? 0);
    const lastPointMs = performance.now() - lastPointStart;
    const entry = {
      kind,
      bytes: file.length,
      sha256: digest(file),
      durationMs,
      replayMs,
      firstPointMs,
      lastPointMs,
      totals: totals(result),
      switches: result.runs.map((run) => run.switches),
      independent,
    };
    summary.push(entry);
    if (!reference) {
      const columns = result.runs.map((run) => ({
        column: run.column,
        total: run.total,
        switches: run.switches,
        addedBytes: run.addedBytes,
        removedBytes: run.removedBytes,
        batches: run.batches.map(batchEvidence),
      }));
      writeFileSync(
        join(directory, kind + ".json"),
        JSON.stringify(
          {
            ...entry,
            columns,
            firstPoint,
            lastPoint,
          },
          null,
          2,
        ),
      );
    }
    console.log(kind, entry.totals, entry.bytes + " B");
  }
  for (const original of originals)
    assert.equal(digest(readFileSync(original.path)), original.sha256);
  if (!reference)
    writeFileSync(
      join(directory, "summary.json"),
      JSON.stringify(
        {
          node: process.version,
          platform: process.platform,
          arch: process.arch,
          originals,
          summary,
        },
        null,
        2,
      ),
    );
}

if (process.argv[2] === "--verify-rb11") {
  console.log(JSON.stringify(verifyRB11(process.argv[3])));
} else {
  generate(process.argv.includes("--reference"));
}
