import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { routingFixture } from "../examples/phase30.ts";
import { clusterExample } from "../src/cluster-examples.ts";
import { createClusterRecord, verifyClusterRecord } from "../src/cluster-record.ts";
import { compareCluster } from "../src/cluster-scheduling.ts";
import {
  captureSetup,
  copyClusterNode,
  freezeClusterSetup,
  openClusterSetup,
  previewClusterNodeRemoval,
} from "../src/cluster-setup.ts";
import { decodeExperiment, encodeExperiment, experimentEnvelope } from "../src/experiment.ts";

const make = (kind: string) => {
  const x = clusterExample(kind);
  return captureSetup("A", x.nodes, x.links, x.requests, x.offline);
};
test("editable cluster copy preserves source and same local IDs", () => {
  const data = clusterExample("C01"),
    before = data.nodes[0].workspace.snapshot;
  const copy = copyClusterNode(data.nodes[0], "H3", "copy");
  const result = copy.workspace.dispatch({
    type: "UPDATE_DEVICE",
    target: "gpu-0",
    patch: { capacityBytes: 16 * 1024 ** 3 },
    id: "edit",
    source: "GUI",
  });
  assert(result.ok);
  assert.deepEqual(data.nodes[0].workspace.snapshot, before);
  assert.equal(
    copy.workspace.snapshot.devices.find((d) => d.id === "gpu-0")?.capacityBytes,
    16 * 1024 ** 3,
  );
  const removed = previewClusterNodeRemoval("H1", data.links, data.requests, data.offline);
  assert.equal(removed.links.length, 2);
  assert.equal(removed.requests.length, 2);
});
test("C09 v11 retains configuration and old v10 records, recomputes saved facts", () => {
  const old = decodeExperiment(
      readFileSync("examples/phase30-reference/history-v10.llmlab", "utf8"),
    ),
    s = make("C07"),
    c = compareCluster(freezeClusterSetup(s)),
    r = createClusterRecord("C07", "历史", "A", c);
  const first = make("C03");
  const r1 = createClusterRecord("C03", "传入串行", "A", compareCluster(freezeClusterSetup(first)));
  const edited = structuredClone(s);
  const changed = edited.links.find((l) => l.from === "H1" && l.to === "H3");
  assert(changed);
  changed.bandwidth = 4;
  const next = { ...old, cluster: { version: 1 as const, setups: [edited], records: [r1, r] } };
  assert.equal(experimentEnvelope(next), 11);
  const text = encodeExperiment(next, false),
    raw = JSON.parse(text);
  assert.equal(raw.schemaVersion, 11);
  assert.equal(raw.preClusterSchemaVersion, 10);
  assert.equal(raw.priorSchemaVersion, 9);
  assert.equal(raw.baseSchemaVersion, 8);
  const loaded = decodeExperiment(text);
  assert.equal(loaded.routingRecords?.length, 2);
  assert.equal(loaded.schedulingRecords?.length, 1);
  assert.equal(loaded.cluster?.setups[0].links[2].bandwidth, 4);
  const ar = loaded.cluster?.records[1];
  assert(ar);
  assert.equal(verifyClusterRecord(ar).status, "consistent");
  assert.equal(verifyClusterRecord(ar).computed.results[0].totals.sent, 40);
  const fake = structuredClone(raw);
  fake.cluster.records[1].expected[0].links[0].sent++;
  fake.cluster.records[1].expected[0].links[1].sent--;
  // A nonnegative opposing deviation is structurally legitimate and must be detected by independent recompute.
  const tampered = decodeExperiment(JSON.stringify(fake));
  const tr = tampered.cluster?.records[1];
  assert(tr);
  const review = verifyClusterRecord(tr);
  assert.equal(review.status, "different");
  assert.ok(review.differences.some((d) => d.path.includes("links")));
  fake.cluster.records[1].source.linkRule = "unknown";
  assert.throws(() => decodeExperiment(JSON.stringify(fake)), /unsupported cluster rule/);
  assert.equal(
    JSON.parse(encodeExperiment({ ...loaded, cluster: undefined }, false)).schemaVersion,
    10,
  );
});
test("C10 full-scale 4 hosts, 16 cards, 8 instances, 32 rows; compact v11 max archive", () => {
  const setup = make("MAX"),
    result = compareCluster(freezeClusterSetup(setup));
  assert.equal(result.status, "complete");
  assert.equal(setup.nodes.length, 4);
  assert.equal(result.results[0].cards.length, 16);
  assert.equal(setup.requests.length, 32);
  assert.equal(setup.links.length, 12);
  const record = createClusterRecord("MAX", "满规模", "A", result);
  const project = {
    ...routingFixture("dual").project,
    cluster: { version: 1 as const, setups: [setup], records: [record] },
  };
  const text = encodeExperiment(project, false);
  assert.ok(new TextEncoder().encode(text).length <= 1048576);
  const restored = decodeExperiment(text);
  const rr = restored.cluster?.records[0];
  assert(rr);
  assert.equal(verifyClusterRecord(rr).status, "consistent");
  const stored = restored.cluster?.setups[0];
  assert(stored);
  const opened = openClusterSetup(stored);
  assert.equal(opened.nodes[0].workspace.snapshot.allocations.length, 0);
});

test("v11 byte limit and malformed envelopes reject; precise card and delivery differences", () => {
  const setup = make("C01"),
    record = createClusterRecord("C01", "比较", "A", compareCluster(freezeClusterSetup(setup)));
  const p = {
    ...routingFixture("dual").project,
    cluster: { version: 1 as const, setups: [setup], records: [record] },
  };
  const text = encodeExperiment(p, false),
    size = new TextEncoder().encode(text).length;
  assert.equal(decodeExperiment(text + " ".repeat(1048576 - size)).fileSchema, 11);
  assert.throws(
    () => decodeExperiment(text + " ".repeat(1048577 - size)),
    /1 MiB|limit|size|exceeds/i,
  );
  const raw = JSON.parse(text),
    bad = structuredClone(raw);
  bad.cluster.records[0].expected[0].cards[0].peak++;
  bad.cluster.records[0].expected[0].requests[0].terminal++;
  const stored = decodeExperiment(JSON.stringify(bad)).cluster?.records[0];
  assert(stored);
  const v = verifyClusterRecord(stored);
  assert.equal(v.status, "different");
  assert(
    v.differences.some(
      (d) => d.path.includes("cards") && d.path.includes("H1/gpu-0") && d.path.endsWith("peak"),
    ),
  );
  assert(
    v.differences.some(
      (d) => d.path.includes("requests") && d.path.includes("[A]") && d.path.endsWith("terminal"),
    ),
  );
  const variants = [
    { ...raw, preClusterSchemaVersion: 11 },
    { ...raw, cluster: { version: 1, setups: [], records: [] } },
    { ...raw, cluster: { ...raw.cluster, version: 2 } },
  ];
  for (const x of variants) assert.throws(() => decodeExperiment(JSON.stringify(x)));
  const wrong = structuredClone(raw);
  wrong.cluster.records[0].source.links.push(wrong.cluster.records[0].source.links[0]);
  assert.throws(() => decodeExperiment(JSON.stringify(wrong)), /duplicate direction/);
  assert.throws(
    () =>
      decodeExperiment(text.replace('"schemaVersion":11', '"schemaVersion":11,"schemaVersion":11')),
    /duplicate/i,
  );
  assert.equal(
    JSON.parse(
      encodeExperiment({ ...p, cluster: { version: 1, setups: [setup], records: [] } }, false),
    ).schemaVersion,
    11,
  );
  assert.equal(
    JSON.parse(
      encodeExperiment({ ...p, cluster: { version: 1, setups: [], records: [record] } }, false),
    ).schemaVersion,
    11,
  );
  assert.notEqual(
    JSON.parse(encodeExperiment({ ...p, cluster: { version: 1, setups: [], records: [] } }, false))
      .schemaVersion,
    11,
  );
});
