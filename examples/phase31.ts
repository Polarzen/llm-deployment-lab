import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { clusterExample } from "../src/cluster-examples.ts";
import { createClusterRecord, verifyClusterRecord } from "../src/cluster-record.ts";
import { compareCluster } from "../src/cluster-scheduling.ts";
import { captureSetup, freezeClusterSetup } from "../src/cluster-setup.ts";
import { decodeExperiment, encodeExperiment } from "../src/experiment.ts";
import { routingFixture } from "./phase30.ts";

const kinds = [
  "C01",
  "C02",
  "C03",
  "C04",
  "C05",
  "C06",
  "C07",
  "C08",
  "C09",
  "C10",
  "MAX",
] as const;
const dir = process.argv.includes("--reference") ? "examples/phase31-reference" : "dist/phase31";
mkdirSync(dir, { recursive: true });
for (const kind of kinds) {
  const data = clusterExample(kind),
    setup = captureSetup("A", data.nodes, data.links, data.requests, data.offline),
    result = compareCluster(freezeClusterSetup(setup));
  const base =
    kind === "C09"
      ? decodeExperiment(readFileSync("examples/phase30-reference/history-v10.llmlab", "utf8"))
      : routingFixture("dual").project;
  const records =
    result.status === "complete"
      ? [createClusterRecord(kind, `${kind} 集群实验`, "A", result)]
      : [];
  if (kind === "C09") {
    const other = clusterExample("C03"),
      s = captureSetup("A", other.nodes, other.links, other.requests, other.offline);
    records.unshift(
      createClusterRecord("C03", "C03 旧集群实验", "A", compareCluster(freezeClusterSetup(s))),
    );
    const changed = setup.links.find((l) => l.from === "H1" && l.to === "H3");
    assert(changed);
    changed.bandwidth = 4;
  }
  const text = encodeExperiment(
    { ...base, cluster: { version: 1, setups: [setup], records } },
    false,
  );
  const restored = decodeExperiment(text);
  assert(restored.cluster);
  for (const r of restored.cluster.records)
    assert.equal(verifyClusterRecord(r).status, "consistent");
  assert.equal(result.status, kind === "C06" ? "blocked" : "complete");
  writeFileSync(`${dir}/${kind}.llmlab`, `${text}\n`);
  console.log(
    JSON.stringify({
      kind,
      status: result.status,
      bytes: new TextEncoder().encode(text).length,
      results: result.results.map((r) => ({
        strategy: r.strategy,
        end: r.end,
        events: r.events.length,
        totals: r.totals,
      })),
    }),
  );
}
