import assert from "node:assert/strict";
import test from "node:test";
import { compareRouting, type RoutingInput, type RoutingRequest } from "../src/instance-routing.ts";
import {
  modelFacts,
  type RoutingFacts,
  type RoutingInstance,
  type RoutingPool,
  routingRule,
} from "../src/instance-routing-source.ts";
import { workspaceModels } from "../src/model-registry.ts";

const M = "lab:moe-mla-4b",
  N = "lab:moe-gqa-4b",
  GiB = 1024 ** 3;
const instance = (id: string, deviceId: string, model = M): RoutingInstance => ({
  engineDeviceId: id,
  modelDeviceId: model === M ? "model-M" : "model-N",
  model,
  engine: "sglang",
  context: 16384,
  parallel: 2,
  precision: "fp16",
  sharedPrefixTokens: 0,
  shards: [{ deviceId, layers: 32 }],
});
const pool = (id: string, kind: RoutingPool["kind"] = "gpu", capacity = 8 * GiB): RoutingPool => ({
  id,
  kind,
  capacity,
  reserved: 0,
  owners: [],
});
function facts(): RoutingFacts {
  return {
    rule: routingRule,
    models: workspaceModels.filter((m) => [M, N].includes(m.id)).map(modelFacts),
    instances: [instance("X", "G0"), instance("Y", "G1")],
    pools: [pool("G0"), pool("G1"), pool("ram", "ram", 64 * GiB)],
    faults: [],
  };
}
const r = (
  id: string,
  arrivalStep: number,
  inputTokens: number,
  outputTokens: number,
  model = M,
): RoutingRequest => ({ id, arrivalStep, inputTokens, outputTokens, model });
const input = (requests: RoutingRequest[], offline: RoutingInput["offline"] = []) => ({
  requests,
  offline,
});
function complete(f: RoutingFacts, i: RoutingInput) {
  const result = compareRouting(f, i);
  assert.equal(result.status, "complete");
  for (const s of result.results) {
    assert.equal(s.totals.complete + s.totals.rejected + s.totals.failed, i.requests.length);
    assert.equal(s.events.at(-1)?.kind, "teardown");
    assert.ok(s.cards.every((c) => c.used === 0 && c.peak <= c.available));
    assert.ok(s.result.every((r) => r.attempts.length <= 2));
  }
  return result.results;
}
const route = (x: ReturnType<typeof complete>[number]) =>
  x.result.map((r) => r.attempts.map((a) => a.instance).join("/"));
test("R01 distinct tie decisions and identical completion", () => {
  const rows = input([
    r("A", 0, 1, 1),
    r("B", 0, 1, 3),
    r("C", 1, 1, 1),
    r("D", 2, 1, 4),
    r("E", 2, 1, 1),
  ]);
  const [rr, least, resource] = complete(facts(), rows);
  assert.deepEqual(route(rr), ["X", "Y", "X", "Y", "X"]);
  assert.deepEqual(route(least), ["X", "Y", "X", "X", "X"]);
  assert.deepEqual(route(resource), ["X", "Y", "X", "X", "Y"]);
  for (const v of [rr, least, resource]) {
    assert.equal(v.totals.wait, 0);
    assert.equal(v.totals.delivered, 10);
    assert.equal(v.end, 6);
  }
});
test("R02 resource-aware increases waiting", () => {
  const results = complete(
    facts(),
    input([r("A", 0, 11996, 4), r("B", 0, 2996, 4), r("C", 0, 2998, 2), r("D", 0, 11999, 1)]),
  );
  assert.deepEqual(
    results.map((t) => t.totals.wait),
    [0, 0, 2],
  );
  assert.deepEqual(
    results.map((t) => t.end),
    [4, 4, 4],
  );
  assert.deepEqual(results.map(route), [
    ["X", "Y", "X", "Y"],
    ["X", "Y", "X", "Y"],
    ["X", "Y", "Y", "Y"],
  ]);
});
test("R03 models isolate queues and exact 4500/4501 boundary", () => {
  const f = facts();
  for (const i of f.instances) i.parallel = 1;
  f.instances.push({ ...instance("Z", "G2", N), context: 8192, parallel: 1 });
  f.pools.push(pool("G2"));
  const [rr] = complete(
    f,
    input([r("A", 0, 1, 4), r("B", 0, 1, 2), r("C", 0, 1, 1), r("D", 0, 4095, 1, N)]),
  );
  assert.deepEqual(route(rr), ["X", "Y", "Y", "Z"]);
  assert.equal(rr.result[2].attempts[0].start, 2);
  assert.equal(rr.result[3].attempts[0].start, 0);
  assert.equal(rr.cards.find((c) => c.deviceId === "G2")?.peak, 8536870912);
  const [boundary] = complete(f, input([r("N1", 0, 4499, 1, N), r("N2", 0, 4500, 1, N)]));
  assert.equal(boundary.totals.complete, 1);
  assert.equal(boundary.result[1].status, "rejected");
  assert.equal(
    boundary.events
      .find((e) => e.request === "N2" && e.kind === "reject")
      ?.candidates?.find((c) => c.instance === "Z")?.cards[0].shortage,
    20480,
  );
  f.instances = f.instances.slice(0, 2);
  f.pools = f.pools.filter((p) => p.id !== "G2");
  assert.equal(complete(f, input([r("A", 0, 1, 1, N)]))[0].result[0].reason, "no-instance");
  assert.throws(() => compareRouting(f, input([r("A", 0, 1, 1, "missing")])), /unknown model/);
  f.instances = [{ ...f.instances[0], parallel: 2 }];
  f.pools = f.pools.filter((p) => p.id !== "G1");
  const fifo = complete(f, input([r("A", 0, 11996, 4), r("B", 0, 4999, 1), r("C", 0, 1, 1)]))[0];
  assert.equal(fifo.totals.wait, 8);
  assert.equal(fifo.result[2].waits[0].blocker, "B");
});
test("R04 shared card one byte and blocked preflight", () => {
  const f = facts();
  f.instances.forEach((i) => {
    i.parallel = 1;
    i.shards = [{ deviceId: "G0", layers: 32 }];
  });
  f.pools = [pool("G0", "gpu", 16 * GiB), pool("ram", "ram", 64 * GiB)];
  const rows = input([r("A", 0, 16001, 2), r("B", 0, 16001, 2)]);
  for (const t of complete(f, rows)) {
    assert.equal(t.cards[0].peak, 17179869184);
    assert.equal(t.end, 2);
  }
  f.pools[0].owners.push({ id: "original", ownerId: "unrelated", bytes: 1 });
  for (const t of complete(f, rows)) {
    assert.equal(t.cards[0].peak, 16589934592);
    assert.equal(t.end, 4);
    assert.equal(t.result[1].waits[0].candidates[1].cards[0].shortage, 1);
  }
  f.pools[0].capacity = 8 * GiB;
  f.pools[0].owners = [];
  const fail = compareRouting(f, rows);
  assert.equal(fail.status, "blocked");
  assert.equal(fail.group.bills[0].shortage, 7410065408);
  assert.deepEqual(fail.results, []);
});
test("R05 overlapping layers and no partial charge", () => {
  const f = facts();
  f.instances[0].parallel = f.instances[1].parallel = 1;
  f.instances[0].shards = [
    { deviceId: "G0", layers: 16 },
    { deviceId: "G1", layers: 16 },
  ];
  f.instances[1].shards = [
    { deviceId: "G1", layers: 16 },
    { deviceId: "G2", layers: 16 },
  ];
  f.pools.push(pool("G2"));
  const rows = input([r("A", 0, 16001, 2), r("B", 0, 16001, 2)]);
  assert.deepEqual(
    complete(f, rows)[0].cards.map((c) => c.peak),
    [4294967296, 8589934592, 4294967296],
  );
  f.faults = [
    {
      id: "pressure",
      kind: "vram-pressure",
      target: "G1",
      enabled: true,
      duration: "run",
      bytes: 1,
    },
  ];
  const [rr] = complete(f, rows);
  assert.equal(rr.end, 4);
  assert.equal(rr.cards.find((c) => c.deviceId === "G2")?.peakStep, 2);
  const proof = rr.result[1].waits[0].candidates[1].cards;
  assert.deepEqual(
    proof.map((c) => [c.deviceId, c.before, c.shortage]),
    [
      ["G1", 8294967296, 1],
      ["G2", 4000000000, 0],
    ],
  );
  f.faults[0].target = "G0";
  assert.equal(complete(f, rows)[0].end, 2);
});
test("R06 framework alignment and refusal leaves cursor intact", () => {
  const f = facts();
  f.instances[0].engine = "vllm";
  const rows = input([r("A", 0, 16002, 1)]);
  for (const t of complete(f, rows)) {
    assert.deepEqual(route(t), ["Y"]);
    const trial = t.events.find((e) => e.kind === "dispatch")?.candidates?.[0];
    assert.equal(trial?.slots, 16016);
    assert.equal(trial?.cards[0].shortage, 479232);
  }
  f.instances[1].context = 8192;
  rows.requests.push(r("B", 0, 1, 1));
  assert.deepEqual(route(complete(f, rows)[0]), ["", "X"]);
});
test("R07 completion before offline and restart full output", () => {
  const f = facts();
  f.instances.forEach((i) => {
    i.parallel = 1;
  });
  const rows = [r("A", 0, 1, 4), r("B", 0, 1, 2), r("C", 1, 1, 1)];
  const [rr] = complete(f, input(rows, [{ instance: "X", step: 2 }]));
  assert.deepEqual(route(rr), ["X/Y", "Y", "Y"]);
  assert.deepEqual(
    [rr.totals.attempts, rr.totals.wait, rr.totals.delivered, rr.totals.discarded, rr.end],
    [4, 5, 7, 2, 7],
  );
  assert.deepEqual(
    rr.events
      .filter((e) => e.step === 2)
      .slice(0, 4)
      .map((e) => e.kind),
    ["complete", "offline", "interrupt", "dispatch"],
  );
  assert.equal(complete(f, input(rows, [{ instance: "X", step: 4 }]))[0].totals.interrupted, 0);
});
test("R08 second interruption has no third retry; simultaneous offline atomic", () => {
  const f = facts();
  f.instances.forEach((i) => {
    i.parallel = 1;
  });
  const rows = [r("A", 0, 1, 4), r("B", 0, 1, 2), r("C", 1, 1, 1)];
  const [rr] = complete(
    f,
    input(rows, [
      { instance: "X", step: 2 },
      { instance: "Y", step: 3 },
    ]),
  );
  assert.deepEqual(
    [
      rr.totals.complete,
      rr.totals.failed,
      rr.totals.rejected,
      rr.totals.attempts,
      rr.totals.delivered,
      rr.totals.discarded,
      rr.result[2].wait,
    ],
    [1, 1, 1, 3, 2, 3, 2],
  );
  const batch = [
    { instance: "X", step: 2 },
    { instance: "Y", step: 2 },
  ];
  const q = [...rows, r("D", 2, 1, 1)];
  assert.deepEqual(complete(f, input(q, batch)), complete(f, input(q, [...batch].reverse())));
  assert.equal(complete(f, input(q, batch))[0].totals.retried, 0);
  f.instances.push({ ...instance("Z", "G2"), parallel: 1 });
  f.pools.push(pool("G2"));
  const [last] = complete(
    f,
    input(
      [rows[0]],
      [
        { instance: "X", step: 1 },
        { instance: "Y", step: 2 },
      ],
    ),
  );
  assert.equal(last.result[0].status, "failed");
  assert.deepEqual(route(last), ["X/Y"]);
});

import { routingFixture } from "../examples/phase30.ts";
import { compareRoutingAsync } from "../src/instance-routing.ts";
import { captureRoutingFacts } from "../src/instance-routing-source.ts";
import { compareScheduling, schedulingSource } from "../src/request-scheduling.ts";

test("single instance agrees with legacy continuous queue including byte peak", () => {
  const f = routingFixture("dual"),
    snap = f.project.a.workspace.snapshot,
    source = captureRoutingFacts(snap, [f.rows[0]]);
  const rows = [r("A", 0, 11996, 4), r("B", 0, 4999, 1), r("C", 0, 1, 1), r("D", 5, 1, 2)];
  const old = compareScheduling(schedulingSource(snap), rows).continuous;
  for (const t of complete(source, input(rows))) {
    assert.equal(t.totals.wait, old.summary.totalWait);
    assert.equal(t.end, old.end);
    assert.equal(t.cards[0].peak, old.summary.peak?.bill.required);
    assert.deepEqual(
      t.result.map((x) => x.attempts[0].start),
      old.requests.map((x) => (x.kind === "completed" ? x.start : null)),
    );
  }
});
test("resource aware compares exact denominators and does not use rounded percentages", () => {
  const f = facts();
  f.pools[1].capacity += 1;
  const results = complete(f, input([r("A", 0, 1, 1)]));
  assert.deepEqual(results.map(route), [["X"], ["X"], ["Y"]]);
  const decision = results[2].events.find((e) => e.kind === "dispatch");
  assert.equal(
    decision?.candidates?.[0].score?.numerator,
    decision?.candidates?.[1].score?.numerator,
  );
  assert.equal(
    (decision?.candidates?.[1].score?.denominator ?? 0) -
      (decision?.candidates?.[0].score?.denominator ?? 0),
    1,
  );
});
test("async cancellation and new source never expose a partial ranking", async () => {
  const f = facts(),
    rows = input([r("A", 0, 1, 1)]),
    before = structuredClone(f);
  let yields = 0;
  const result = await compareRoutingAsync(f, rows, {
    current: () => yields < 2,
    yieldPoint: async () => {
      yields++;
    },
  });
  assert.equal(result, null);
  assert.equal(yields, 2);
  assert.deepEqual(f, before);
  const completeResult = await compareRoutingAsync(f, rows, {
    current: () => true,
    yieldPoint: async () => {},
  });
  assert.deepEqual(completeResult, compareRouting(f, rows));
});
test("offline boundary at zero and after final state, no third retry", () => {
  const f = facts(),
    rows = input(
      [r("A", 0, 1, 1)],
      [
        { instance: "X", step: 0 },
        { instance: "Y", step: 0 },
      ],
    );
  for (const t of complete(f, rows)) {
    assert.equal(t.totals.rejected, 1);
    assert.equal(t.totals.attempts, 0);
    assert.equal(t.end, 0);
  }
  for (const t of complete(f, input([r("A", 0, 1, 1)], [{ instance: "X", step: 4096 }]))) {
    assert.equal(t.end, 1);
    assert.equal(t.totals.interrupted, 0);
  }
});

import { virtualStorageEvidence } from "../src/resource-evidence.ts";

test("known storage identity is deduplicated only for same virtual file; independent pool releases", () => {
  const f = facts();
  const a = workspaceModels.find((m) => m.id === "dense"),
    b = workspaceModels.find((m) => m.id === "gqa");
  assert(a && b);
  f.models = [modelFacts(a), modelFacts(b)];
  f.instances = f.instances.map((i) => ({
    ...i,
    model: "dense",
    context: Math.min(a.maxContext, 2048),
    shards: [{ deviceId: i.shards[0].deviceId, layers: a.layers }],
  }));
  f.pools = f.pools.map((p) => ({ ...p, capacity: 128 * GiB }));
  f.pools.push(pool("storage", "storage", 128 * GiB));
  const same = compareRouting(f, input([r("A", 0, 1, 1, "dense")]));
  assert.equal(same.status, "complete");
  const aBytes = virtualStorageEvidence(a.id, a.parameters, "fp16").bytes,
    bBytes = virtualStorageEvidence(b.id, b.parameters, "fp16").bytes;
  assert(aBytes !== null && bBytes !== null);
  assert.equal(same.group.bills.find((p) => p.id === "storage")?.required, aBytes);
  for (const run of same.results)
    assert.deepEqual(
      run.pools.find((p) => p.deviceId === "storage"),
      { deviceId: "storage", initial: aBytes, final: 0, other: 0, unknown: false },
    );
  f.instances[1] = {
    ...f.instances[1],
    model: "gqa",
    modelDeviceId: "model-N",
    context: Math.min(b.maxContext, 2048),
    shards: [{ deviceId: "G1", layers: b.layers }],
  };
  const mixed = compareRouting(f, input([r("A", 0, 1, 1, "dense"), r("B", 0, 1, 1, "gqa")]));
  assert.equal(mixed.status, "complete");
  assert.equal(mixed.group.bills.find((p) => p.id === "storage")?.required, aBytes + bBytes);
  const original = facts();
  original.pools.push(pool("storage", "storage", 128 * GiB));
  assert.equal(
    compareRouting(original, input([r("A", 0, 1, 1)])).group.bills.find((p) => p.kind === "storage")
      ?.unknown,
    true,
  );
});
