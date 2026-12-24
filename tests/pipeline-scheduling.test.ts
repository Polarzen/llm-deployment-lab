import assert from "node:assert/strict";
import { test } from "node:test";
import { standardClusterNode } from "../src/cluster-examples.ts";
import { pipelineExample } from "../src/pipeline-examples.ts";
import { comparePipeline } from "../src/pipeline-scheduling.ts";
import {
  capturePipeline,
  derivePipeline,
  globalLayerCost,
  readPipelineSource,
} from "../src/pipeline-source.ts";

const run = (id: Parameters<typeof pipelineExample>[0]) =>
  comparePipeline(pipelineExample(id).source);
test("PP01: complete split weights, KV, activation and exact intervals", () => {
  const a = run("PP01");
  assert.equal(a.status, "complete");
  assert.equal(a.group.weights, 8000000000);
  assert.equal(a.group.perSlot, 36864);
  assert.deepEqual(
    a.group.cards.map((c) => [c.weight, c.perSlot, c.buffer]),
    [
      [4000000000, 18432, 8192],
      [4000000000, 18432, 8192],
    ],
  );
  for (const r of a.runs) {
    assert.equal(r.end, 34);
    assert.equal(r.totals.sent, 8196);
    assert.deepEqual(
      r.cards.map((c) => c.peak),
      [4000081920, 4000081920],
    );
    assert.deepEqual(
      r.stages.map((s) => s.intervals.map((i) => [i.start, i.end])),
      [[[0, 16]], [[17, 33]]],
    );
    assert.deepEqual(
      r.directions.map((s) => s.intervals.map((i) => [i.start, i.end, i.bytes])),
      [[[16, 17, 8192]], [[33, 34, 4]]],
    );
  }
});
test("PP02 two requests overlap; exact bubbles", () => {
  const a = run("PP02");
  assert.deepEqual(
    a.runs.map((r) => r.end),
    [68, 50],
  );
  assert.deepEqual(
    a.runs.map((r) => r.E),
    [66, 49],
  );
  assert.deepEqual(a.runs[1].totals.bubble, { numerator: 34, denominator: 98 });
  assert.deepEqual(
    a.runs[1].stages.map((s) => s.intervals.map((i) => [i.request, i.start, i.end])),
    [
      [
        ["A", 0, 16],
        ["B", 16, 32],
      ],
      [
        ["A", 17, 33],
        ["B", 33, 49],
      ],
    ],
  );
  assert.equal(a.speed?.value, 1.36);
  assert.deepEqual(
    a.runs[1].cards.map((c) => c.peak),
    [4000163840, 4000163840],
  );
});
test("PP03 feedback dependencies and no single request speedup", () => {
  const a = run("PP03");
  assert.deepEqual(
    a.runs.map((r) => r.end),
    [136, 84],
  );
  const s = pipelineExample("PP03").source;
  s.requests = s.requests.slice(0, 1);
  s.window = 8;
  const b = comparePipeline(s);
  assert.deepEqual(
    b.runs.map((r) => r.end),
    [68, 68],
  );
  assert.equal(b.runs[1].cards[0].peak, 4000100352);
  assert.equal(b.runs[1].stages[0].intervals[1].start, 34);
});
test("PP04 stage queue and PP05 link queue differ", () => {
  const a = run("PP04"),
    b = run("PP05");
  assert.deepEqual(
    a.runs.map((r) => r.end),
    [68, 58],
  );
  assert.equal(a.runs[1].requests[1].wait.stage, 24);
  assert.deepEqual(
    b.runs.map((r) => r.end),
    [130, 97],
  );
  assert.equal(b.runs[1].requests[1].wait.direction, 16);
  assert.equal(b.runs[1].directions[0].intervals[1].start, 48);
  const s = pipelineExample("PP02").source;
  s.stages[1].stepsPerLayer = 2;
  assert.deepEqual(
    comparePipeline(s).runs[1].requests.map((r) => r.terminal),
    [50, 82],
  );
});
test("PP06 exact 1 B and atomic admission; aligned vLLM", () => {
  const s = pipelineExample("PP06").source;
  s.stages[1].pools.find((p) => p.kind === "gpu")!.reserved = 10240;
  const a = comparePipeline(s);
  assert.equal(a.runs[1].cards[1].peak, 4294957056);
  s.stages[1].pools.find((p) => p.kind === "gpu")!.reserved++;
  const b = comparePipeline(s);
  assert.equal(b.runs[1].totals.rejected, 1);
  assert.equal(b.runs[1].totals.sent, 0);
  assert.equal(b.runs[1].cards[0].peak, 4000000000);
  s.stages[1].pools.find((p) => p.kind === "gpu")!.reserved = 0;
  s.engine = "vllm";
  assert.equal(comparePipeline(s).runs[1].totals.rejected, 1);
  s.engine = "sglang";
  s.requests.push({ ...s.requests[0], id: "B" });
  const c = comparePipeline(s);
  assert.deepEqual(
    c.runs[1].requests.map((x) => [x.admitted, x.terminal]),
    [
      [0, 34],
      [33, 67],
    ],
  );
});
test("PP07 global cumulative rounding and 3 hosts", () => {
  const a = run("PP07");
  assert.deepEqual(
    a.group.cards.map((c) => [c.start, c.end, c.weight, c.perSlot, c.buffer]),
    [
      [0, 8, 2000000000, 9216, 8192],
      [8, 13, 1250000000, 5760, 8192],
      [13, 24, 2750000000, 12672, 0],
      [24, 32, 2000000000, 9216, 8192],
    ],
  );
  assert.deepEqual(
    a.runs.map((r) => r.end),
    [82, 82],
  );
  assert.equal(a.runs[1].totals.sent, 32776);
  assert.deepEqual(
    [0, 1, 3, 5].map((s, i) => globalLayerCost(10, s, [1, 3, 5, 6][i], 6)),
    [1, 4, 3, 2],
  );
});
test("PP08 simultaneous failure, final handoff, truncated activation, feedback", () => {
  const a = run("PP08");
  assert.equal(a.runs[1].totals.discardedCompute, 23);
  assert.equal(a.runs[1].totals.failed, 2);
  assert.equal(a.runs[1].totals.rejected, 1);
  assert.equal(a.runs[1].requests[2].wait.entry, 20);
  assert.equal(a.speed, null);
  const s = pipelineExample("PP05").source;
  s.requests = s.requests.slice(0, 1);
  s.offline = [{ node: "H2", step: 20 }];
  assert.equal(comparePipeline(s).runs[1].directions[0].sent, 1024);
  const p = pipelineExample("PP01").source;
  p.offline = [{ node: "H2", step: 33 }];
  assert.equal(comparePipeline(p).runs[1].totals.delivered, 1);
  p.requests[0].outputTokens = 2;
  assert.equal(comparePipeline(p).runs[1].totals.discardedCompute, 32);
  p.offline[0].step = 34;
  assert.equal(comparePipeline(p).runs[1].totals.discardedTokens, 1);
});
test("PP10 event clock and 16 card/32 request limits", () => {
  const a = run("PP10");
  assert.deepEqual(
    a.runs.map((r) => r.end),
    [8560640, 8560640],
  );
  assert.equal(a.runs[1].totals.sent, 8392704);
  const b = run("MAX");
  assert.equal(b.group.cards.length, 16);
  assert.equal(
    b.runs[1].stages.reduce((a, s) => a + s.intervals.length, 0),
    4096,
  );
  assert.equal(
    b.runs[1].directions.reduce((a, s) => a + s.intervals.length, 0),
    4096,
  );
});
test("strict inputs: coverage, duplicate stage, direction, excess request/context/clock", () => {
  const s = pipelineExample("PP01").source;
  const bad = (f: (r: typeof s) => void) => {
    const r = structuredClone(s);
    f(r);
    assert.throws(() => readPipelineSource(r));
  };
  bad((r) => r.stages[0].shards[0].layers--);
  bad((r) => {
    r.stages[1].node = r.stages[0].node;
  });
  bad((r) => r.links.pop());
  bad((r) => {
    r.links[0].bandwidth = 0;
  });
  bad((r) => {
    r.requests[0].arrivalStep = 1.5;
  });
  bad((r) => r.offline.push({ node: "H2", step: 99 }));
  const b = structuredClone(s);
  b.stages[1].pools.find((p) => p.kind === "gpu")!.reserved = 400000000;
  assert.equal(derivePipeline(b).ok, false);
});

// Independent per-step reference: a deliberately small no-fault/no-resource-pressure
// simulator. It does not import any scheduling or resource arithmetic from the implementation.
function reference(
  c: number[],
  d: number[],
  rows: { arrivalStep: number; outputTokens: number }[],
  window: number,
) {
  const n = c.length,
    states = rows.map((r, index) => ({
      index,
      arrival: r.arrivalStep,
      O: r.outputTokens,
      returned: 0,
      phase: "pending",
      ready: 0,
      stage: 0,
      remaining: 0,
      terminal: -1,
      feedback: false,
    }));
  let occupied = 0;
  for (let t = 0; t < 3000; t++) {
    for (const r of states
      .filter((r) => r.phase === "transfer" && r.remaining === 0)
      .sort((a, b) => Number(b.stage === n - 1) - Number(a.stage === n - 1))) {
      if (r.stage === n - 1) {
        r.returned++;
        if (r.returned === r.O) {
          r.phase = "done";
          r.terminal = t;
          occupied--;
        } else {
          r.phase = "stageQueue";
          r.stage = 0;
          r.ready = t;
          r.feedback = true;
        }
      } else {
        r.phase = "stageQueue";
        r.stage++;
        r.ready = t;
        r.feedback = false;
      }
    }
    for (const r of states.filter((r) => r.phase === "compute" && r.remaining === 0)) {
      r.phase = "linkQueue";
      r.ready = t;
      r.feedback = false;
    }
    for (const r of states) if (r.phase === "pending" && r.arrival === t) r.phase = "waiting";
    for (const r of states
      .filter((r) => r.phase === "waiting")
      .sort((a, b) => a.arrival - b.arrival || a.index - b.index)) {
      if (occupied === window) break;
      r.phase = "stageQueue";
      r.ready = t;
      r.stage = 0;
      occupied++;
    }
    for (let i = 0; i < n; i++) {
      if (!states.some((r) => r.phase === "transfer" && r.stage === i)) {
        const q = states
          .filter((r) => r.phase === "linkQueue" && r.stage === i)
          .sort((a, b) => a.ready - b.ready || a.index - b.index)[0];
        if (q) {
          q.phase = "transfer";
          q.remaining = d[i];
        }
      }
    }
    for (let i = 0; i < n; i++) {
      if (!states.some((r) => r.phase === "compute" && r.stage === i)) {
        const q = states
          .filter((r) => r.phase === "stageQueue" && r.stage === i)
          .sort(
            (a, b) =>
              a.ready - b.ready ||
              (i === 0 ? Number(b.feedback) - Number(a.feedback) : 0) ||
              a.index - b.index,
          )[0];
        if (q) {
          q.phase = "compute";
          q.remaining = c[i];
        }
      }
    }
    if (states.every((r) => r.terminal >= 0)) return states.map((r) => r.terminal);
    for (const r of states) if (r.phase === "compute" || r.phase === "transfer") r.remaining--;
  }
  throw Error("reference did not terminate");
}
test("independent bounded step-by-step scheduling oracle; no overlap and no future token", () => {
  for (const fixture of ["PP02", "PP07"] as const)
    for (const P of [1, 2, 3])
      for (const speed of [1, 2])
        for (const bandwidth of [2048, 8192])
          for (const arrival of [0, 3, 39]) {
            const s = pipelineExample(fixture).source;
            s.window = P;
            s.stages[0].stepsPerLayer = speed;
            s.links[0].bandwidth = bandwidth;
            s.requests = [
              { id: "A", arrivalStep: 0, inputTokens: 1, outputTokens: 2 },
              { id: "B", arrivalStep: arrival, inputTokens: 2, outputTokens: 2 },
              { id: "C", arrivalStep: 1, inputTokens: 1, outputTokens: 1 },
            ];
            const c = s.stages.map(
              (x) => x.shards.reduce((a, b) => a + b.layers, 0) * x.stepsPerLayer,
            );
            const d = s.stages.map((x, i) => {
              const l = s.links.find(
                (l) => l.from === x.node && l.to === s.stages[(i + 1) % s.stages.length].node,
              );
              assert(l);
              return l.latency + Math.ceil((i === s.stages.length - 1 ? 4 : 8192) / l.bandwidth);
            });
            const r = comparePipeline(s).runs[1];
            assert.deepEqual(
              r.requests.map((q) => q.terminal),
              reference(c, d, s.requests, P),
            );
            for (const l of [...r.stages, ...r.directions])
              for (let i = 1; i < l.intervals.length; i++)
                assert.ok(l.intervals[i].start >= l.intervals[i - 1].end);
            for (const q of r.requests)
              for (let token = 2; token <= q.outputTokens; token++) {
                const past = r.directions
                    .at(-1)
                    ?.intervals.find((x) => x.request === q.id && x.token === token - 1),
                  next = r.stages[0].intervals.find((x) => x.request === q.id && x.token === token);
                assert(past && next);
                assert.ok(next.start >= past.end);
              }
          }
});
test("fault in waiting direction or stage releases all; same-step multi-fault is deterministic", () => {
  const s = pipelineExample("PP05").source;
  s.offline = [
    { node: "H2", step: 40 },
    { node: "H1", step: 40 },
  ];
  const a = comparePipeline(s);
  assert.equal(a.runs[1].totals.failed, 2);
  assert.equal(a.runs[1].directions[0].queueWait, 8);
  assert.equal(a.runs[1].directions[0].longestWait, 8);
  assert.equal(a.runs[1].directions[0].sent, 6144);
  s.offline.reverse();
  assert.deepEqual(comparePipeline(s).runs, a.runs);
});

test("physical source validation and isolated PP split from complete replica failure", () => {
  const x = pipelineExample("PP01"),
    before = JSON.stringify(x.nodes.map((n) => n.workspace.snapshot));
  const a = comparePipeline(x.source);
  assert.equal(a.status, "complete");
  assert.equal(JSON.stringify(x.nodes.map((n) => n.workspace.snapshot)), before);
  const n = x.nodes[1],
    state = n.workspace;
  const saved = state.snapshot;
  const action = state.dispatch({
    type: "UNINSTALL_VIRTUAL_SOFTWARE",
    target: "os",
    software: "sglang",
    source: "GUI",
    id: "test",
  });
  assert(action.ok);
  assert.throws(
    () =>
      capturePipeline(
        x.nodes,
        x.selections,
        x.source.model.definition.id,
        "sglang",
        x.source.context,
        2,
        x.links,
        x.requests,
        x.offline,
      ),
    /H2/,
  );
  assert.notDeepEqual(state.snapshot, saved);
});

test("node-bound storage RAM and external pressure are independent; unavailable remains blocked", () => {
  const s = pipelineExample("PP01").source;
  const a = derivePipeline(s);
  assert(a.stages.every((x) => x.bills.find((b) => b.kind === "ram")?.required === 0));
  assert(a.stages.every((x) => x.bills.find((b) => b.kind === "storage")?.unknown === true));
  const gpu = s.stages[1].pools.find((p) => p.kind === "gpu");
  assert(gpu);
  gpu.owners = [{ id: "other", ownerId: "other-job", bytes: 100 }];
  s.stages[1].faults.push({
    id: "pressure",
    target: gpu.id,
    kind: "vram-pressure",
    bytes: 200,
    enabled: true,
    duration: "run",
  });
  const b = derivePipeline(s);
  assert.equal(b.cards[0].available, 4294967296);
  assert.equal(b.cards[1].available, 4294966996);
  assert.equal(b.cards[1].other, 100);
  assert.equal(b.cards[1].pressure, 200);
  s.stages[1].faults.push({
    id: "unavailable",
    target: gpu.id,
    kind: "gpu-unavailable",
    enabled: true,
    duration: "run",
  });
  assert.equal(derivePipeline(s).ok, false);
  assert.equal(derivePipeline(s).cards[1].available, null);
});
test("rejected alignment identifies exact per-card shortage without partial KV", () => {
  const s = pipelineExample("PP06").source;
  s.engine = "vllm";
  const a = comparePipeline(s).runs[1],
    e = a.events.find((x) => x.kind === "reject-trial");
  assert(e);
  const cards = e.details as { shortage: string; kv: string; buffer: number }[];
  assert.deepEqual(
    cards.map((x) => x.shortage),
    ["247808", "247808"],
  );
  assert.equal(a.E, 0);
  assert.equal(a.totals.sent, 0);
  assert.equal(a.totals.bubble, null);
  assert(a.cards.every((c) => c.peak === c.weight));
  assert.equal(a.highestWindow, 0);
});
test("historical structural source rejects duplicate local card, wrong model and overlarge limits", () => {
  const s = pipelineExample("PP01").source;
  for (const f of [
    (x: typeof s) => {
      x.stages[0].shards.push({ ...x.stages[0].shards[0] });
    },
    (x: typeof s) => {
      x.stages[1].model.definition.hidden++;
    },
    (x: typeof s) => {
      x.stages[1].shards[0].deviceId = "remote";
    },
    (x: typeof s) => {
      x.links[0].enabled = false;
    },
    (x: typeof s) => {
      x.links.push({ ...x.links[0] });
    },
    (x: typeof s) => {
      x.requests = Array.from({ length: 33 }, (_, i) => ({ ...x.requests[0], id: "R" + i }));
    },
    (x: typeof s) => {
      x.requests = Array.from({ length: 3 }, (_, i) => ({
        ...x.requests[0],
        id: "R" + i,
        outputTokens: i < 2 ? 512 : 1,
      }));
    },
  ]) {
    const x = structuredClone(s);
    f(x);
    assert.throws(() => readPipelineSource(x));
  }
});
test("non-terminal late fault never extends makespan; feedback in latency is interrupted accurately", () => {
  const s = pipelineExample("PP01").source;
  s.requests.push({ ...s.requests[0], id: "B", arrivalStep: 100 });
  s.offline = [{ node: "H2", step: 40 }];
  const a = comparePipeline(s).runs[1];
  assert.deepEqual(
    a.requests.map((r) => r.terminal),
    [34, 100],
  );
  assert.deepEqual(
    a.requests.map((r) => r.status),
    ["delivered", "rejected"],
  );
  const x = pipelineExample("PP03").source;
  x.requests = x.requests.slice(0, 1);
  x.links[1].latency = 5;
  x.links[1].bandwidth = 1;
  x.offline = [{ node: "H2", step: 36 }];
  const b = comparePipeline(x).runs[1];
  assert.equal(b.directions[1].sent, 0);
  assert.equal(b.totals.discardedCompute, 32);
  assert.equal(b.totals.failed, 1);
  x.offline[0].step = 40;
  const c = comparePipeline(x).runs[1];
  assert.equal(c.directions[1].sent, 2);
  assert.equal(c.totals.discardedTokens, 0);
});

test("known virtual file is a full independent file at each host; no CPU offload", () => {
  const x = pipelineExample("PP01"),
    s = x.source;
  const nodes = s.stages.map((stage) =>
    standardClusterNode(stage.node, stage.node, ["dense"], 16 * 1024 ** 3, 1, 1, 16384),
  );
  const source = capturePipeline(
    nodes,
    x.selections,
    "dense",
    "sglang",
    16384,
    2,
    s.links,
    s.requests,
    s.offline,
  );
  const a = derivePipeline(source);
  assert.equal(a.ok, true);
  assert.deepEqual(
    a.stages.map((s) => s.bills.find((b) => b.kind === "storage")?.required),
    [8000000064, 8000000064],
  );
  assert.deepEqual(
    a.stages.map((s) => s.bills.find((b) => b.kind === "ram")?.required),
    [0, 0],
  );
  const disk = source.stages[1].pools.find((p) => p.kind === "storage");
  assert(disk);
  disk.capacity = 8000000063;
  const b = derivePipeline(source);
  assert.equal(b.ok, false);
  assert.ok(b.issues.some((x) => x.includes("H2/disk") && x.includes("1 B")));
});
