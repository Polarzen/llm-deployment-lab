import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { decodeExperiment, encodeExperiment } from "../src/experiment.ts";
import { pipelineExample } from "../src/pipeline-examples.ts";
import {
  capturePipelineSetup,
  createPipelineRecord,
  verifyPipelineRecord,
} from "../src/pipeline-record.ts";
import { comparePipeline } from "../src/pipeline-scheduling.ts";
import { routingFixture } from "./phase30.ts";

const dir = process.argv.includes("--reference") ? "examples/phase32-reference" : "dist/phase32";
mkdirSync(dir, { recursive: true });
for (const kind of [
  "PP01",
  "PP02",
  "PP03",
  "PP04",
  "PP05",
  "PP06",
  "PP07",
  "PP08",
  "PP09",
  "PP10",
  "MAX",
] as const) {
  const a = pipelineExample(kind),
    setup = capturePipelineSetup("A", a.nodes, a.source),
    result = comparePipeline(a.source);
  assert.equal(result.status, "complete");
  const records = [createPipelineRecord(kind, kind + " 流水线实验", "A", a.source)];
  const base =
    kind === "PP09"
      ? decodeExperiment(readFileSync("examples/phase31-reference/C09.llmlab", "utf8"))
      : routingFixture("dual").project;
  if (kind === "PP09") {
    const slow = pipelineExample("PP05");
    records.push(createPipelineRecord("PP05", "PP05 慢链路", "A", slow.source));
    setup.source = slow.source;
    setup.nodes = capturePipelineSetup("A", slow.nodes, slow.source).nodes;
  }
  const text = encodeExperiment(
    { ...base, pipeline: { version: 1, setups: [setup], records } },
    false,
  );
  const loaded = decodeExperiment(text);
  assert(loaded.pipeline);
  for (const r of loaded.pipeline.records)
    assert.equal(verifyPipelineRecord(r).status, "consistent");
  writeFileSync(dir + "/" + kind + ".llmlab", text);
  console.log(
    JSON.stringify({
      kind,
      bytes: new TextEncoder().encode(text).length,
      results: result.runs.map((r) => ({
        mode: r.mode,
        end: r.end,
        E: r.E,
        events: r.events.length,
        totals: r.totals,
        peak: r.cards.map((c) => c.peak),
      })),
    }),
  );
}
