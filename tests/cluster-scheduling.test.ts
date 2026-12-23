import assert from "node:assert/strict";
import test from "node:test";
import { routingFixture } from "../examples/phase30.ts";
import { compareCluster, compareClusterAsync } from "../src/cluster-scheduling.ts";
import {
  type ClusterFacts,
  type ClusterLink,
  type ClusterNode,
  type ClusterRequest,
  captureClusterFacts,
  clusterRule,
  directLinkRule,
  readClusterFacts,
  transferDuration,
  transferredBytes,
} from "../src/cluster-source.ts";
import { modelFacts, type RoutingInstance, routingRule } from "../src/instance-routing-source.ts";
import { workspaceModels } from "../src/model-registry.ts";

const M = "lab:moe-mla-4b",
  N = "lab:moe-gqa-4b",
  GiB = 1024 ** 3;
const models = workspaceModels.filter((m) => [M, N].includes(m.id)).map(modelFacts);
function instance(id: string, model = M, parallel = 1): RoutingInstance {
  return {
    engineDeviceId: id,
    modelDeviceId: model === M ? "model" : "other-model",
    model,
    engine: "sglang",
    context: model === M ? 16384 : 8192,
    parallel,
    precision: "fp16",
    sharedPrefixTokens: 0,
    shards: [{ deviceId: "gpu", layers: 32 }],
  };
}
function node(id: string, rows: RoutingInstance[], capacity = 8 * GiB): ClusterNode {
  return {
    id,
    name: id,
    facts: {
      rule: routingRule,
      models: structuredClone(models),
      instances: rows,
      pools: [
        { id: "gpu", kind: "gpu", capacity, reserved: 0, owners: [] },
        { id: "ram", kind: "ram", capacity: 64 * GiB, reserved: 0, owners: [] },
      ],
      faults: [],
    },
  };
}
function pair(a: string, b: string, bandwidth = 8, latency = 1): ClusterLink[] {
  return [
    { from: a, to: b, enabled: true, bandwidth, latency },
    { from: b, to: a, enabled: true, bandwidth, latency },
  ];
}
const req = (
  id: string,
  entry: string,
  model: string,
  arrivalStep: number,
  inputTokens: number,
  outputTokens: number,
): ClusterRequest => ({ id, entry, model, arrivalStep, inputTokens, outputTokens });
const facts = (
  nodes: ClusterNode[],
  requests: ClusterRequest[],
  links = pair("H1", "H2"),
  offline: ClusterFacts["offline"] = [],
): ClusterFacts => ({
  rule: clusterRule,
  linkRule: directLinkRule,
  nodes,
  links,
  requests,
  offline,
});
function complete(f: ClusterFacts) {
  const before = structuredClone(f),
    result = compareCluster(f);
  assert.equal(result.status, "complete");
  assert.deepEqual(f, before);
  for (const r of result.results) {
    assert.equal(r.totals.delivered + r.totals.failed + r.totals.rejected, f.requests.length);
    assert.equal(r.totals.work, r.totals.output + r.totals.discarded);
    for (const c of r.cards) {
      assert.equal(c.used, 0);
      assert.ok(c.peak <= c.available);
    }
    for (const l of r.links) {
      assert.equal(l.sent, l.completeInput + l.deliveredOutput + l.interruptedInput);
      assert.ok(l.intervals.every((v, i) => i === 0 || v.start >= l.intervals[i - 1].end));
    }
  }
  return result.results;
}
const terminals = (x: ReturnType<typeof complete>[number]) => x.result.map((r) => r.terminal);
test("C01 local plus remote: independent compute and delivery boundaries", () => {
  const f = facts(
    [node("H1", [instance("X")]), node("H2", [instance("X")])],
    [req("A", "H1", M, 0, 3, 2), req("B", "H1", M, 0, 5, 3)],
  );
  for (const r of complete(f)) {
    assert.deepEqual(terminals(r), [2, 10]);
    assert.equal(r.totals.sent, 32);
    const a = r.result[1].attempts[0];
    assert.equal(a.node, "H2");
    assert.deepEqual(a.input, { start: 0, end: 4 });
    assert.deepEqual(a.compute, { start: 4, end: 7 });
    assert.deepEqual(a.output, { start: 7, end: 10 });
    assert.equal(a.release, 7);
    assert.equal(r.cards.find((c) => c.node === "H2")?.peak, 8000294912);
    assert.equal(r.totals.wait, 0);
    assert.equal(r.totals.output, 5);
  }
});
test("C02 exact resource fraction versus both direction network cost", () => {
  const f = facts(
    [node("H1", [instance("X")]), node("H2", [instance("Y")], 16 * GiB)],
    [req("A", "H1", M, 0, 3, 2)],
  );
  assert.deepEqual(
    complete(f).map((r) => r.end),
    [2, 2, 7, 2],
  );
  f.links[0].bandwidth = 4;
  assert.deepEqual(
    complete(f).map((r) => r.end),
    [2, 2, 8, 2],
  );
  f.nodes[0] = node("H1", [instance("X", N)]);
  f.nodes.push(node("H3", [instance("Z")], 16 * GiB));
  f.links = [...pair("H1", "H2"), ...pair("H1", "H3", 16)];
  assert.equal(complete(f)[3].result[0].attempts[0].node, "H3");
  assert.equal(complete(f)[3].end, 6);
  f.links[3].bandwidth = 2;
  assert.equal(complete(f)[3].result[0].attempts[0].node, "H2");
});
test("C03 serial input, output queue has no active GPU", () => {
  const f = facts(
    [node("H1", [instance("X", N)]), node("H2", [instance("Y", M, 2)])],
    [req("A", "H1", M, 0, 4, 2), req("B", "H1", M, 0, 2, 1)],
  );
  for (const r of complete(f)) {
    assert.deepEqual(terminals(r), [7, 9]);
    assert.equal(r.totals.wait, 3);
    assert.equal(r.totals.returnWait, 1);
    assert.deepEqual(
      r.links.map((l) => l.sent),
      [24, 12],
    );
    const e = r.events.filter((e) => e.step === 6).at(-1);
    assert.equal(e?.cards.find((c) => c.node === "H2")?.used, 8000000000);
    assert.deepEqual(
      e?.requests.map((q) => q.status),
      ["returning", "return-queue"],
    );
  }
});
test("C04 return priority, full duplex and missing reverse", () => {
  const f = facts(
    [node("H1", [instance("X", N)]), node("H2", [instance("Y")])],
    [req("A", "H1", M, 0, 2, 1), req("B", "H2", N, 3, 2, 1), req("C", "H1", M, 3, 2, 1)],
  );
  for (const r of complete(f)) {
    // B occupies H2 -> H1 [5,7), so C cannot return until 7. GOAL C04 has an overlapping hand calculation.
    assert.deepEqual(terminals(r), [5, 10, 9]);
    assert.equal(r.totals.wait, 2);
    assert.equal(r.totals.returnWait, 1);
  }
  f.links[1].enabled = false;
  f.requests.push(req("D", "H1", N, 3, 1, 1));
  for (const r of complete(f)) {
    assert.equal(r.totals.rejected, 3);
    assert.equal(r.totals.sent, 0);
    assert.equal(r.result[3].terminal, 4);
  }
});
test("C05 one byte shared GPU; separate identical local IDs", () => {
  const h1 = node("H1", [instance("X1"), instance("X2")], 16 * GiB),
    h2 = node("H2", [instance("X1")]);
  const f = facts(
    [h1, h2],
    [req("A", "H1", M, 0, 16001, 2), req("B", "H1", M, 0, 16001, 2)],
    pair("H1", "H2", 65536, 0),
  );
  let r = complete(f)[0];
  assert.deepEqual(terminals(r), [2, 2]);
  assert.equal(r.cards[0].peak, 17179869184);
  h1.facts.pools[0].owners.push({ id: "old", ownerId: "other", bytes: 1 });
  r = complete(f)[0];
  assert.equal(r.totals.sent, 64012);
  assert.deepEqual(terminals(r), [2, 4]);
  assert.equal(r.cards[0].peak, 16589934592);
  assert.equal(r.cards[1].peak, 8589934592);
  h2.facts.pools[0].owners.push({ id: "old", ownerId: "other", bytes: 1 });
  r = complete(f)[0];
  assert.equal(r.totals.sent, 0);
  assert.equal(r.totals.wait, 2);
  assert.deepEqual(terminals(r), [2, 4]);
});
test("C06 global nominal capacity cannot satisfy local resident", () => {
  const f = facts(
    [node("H1", [instance("X")], 4 * GiB), node("H2", [instance("Y")], 4 * GiB)],
    [req("A", "H1", M, 0, 1, 1)],
  );
  const r = compareCluster(f);
  assert.equal(r.status, "blocked");
  assert.deepEqual(r.results, []);
  assert.deepEqual(
    r.group.nodes.map((n) => n.group.bills.find((b) => b.kind === "gpu")?.shortage),
    [3705032704, 3705032704],
  );
  f.nodes[0].facts.instances[0].shards = [
    { deviceId: "gpu", layers: 16 },
    { deviceId: "foreign", layers: 16 },
  ];
  assert.throws(() => compareCluster(f), /H1.*unknown shard/);
});
function three() {
  return facts(
    [node("H1", [instance("X", N)]), node("H2", [instance("Y")]), node("H3", [instance("Z")])],
    [req("A", "H1", M, 0, 5, 3)],
    [...pair("H1", "H2"), ...pair("H1", "H3")],
    [{ node: "H2", instance: null, step: 2 }],
  );
}
test("C07 interrupted input exact actual sent bytes, original entry retry", () => {
  const f = three();
  let r = complete(f)[0];
  assert.equal(r.end, 12);
  assert.equal(r.totals.sent, 40);
  assert.equal(r.links[0].interruptedInput, 8);
  assert.equal(r.result[0].attempts[0].computed, 0);
  assert.deepEqual(
    r.result[0].attempts.map((a) => a.node),
    ["H2", "H3"],
  );
  f.offline[0].step = 1;
  r = complete(f)[0];
  assert.equal(r.links[0].interruptedInput, 0);
  f.offline[0].step = 4;
  r = complete(f)[0];
  assert.equal(r.links[0].completeInput, 20);
  assert.equal(r.links[0].interruptedInput, 0);
  assert.equal(r.totals.sent, 52);
});
test("C08 compute discard, two retries limit, completed result survives fault", () => {
  const f = three();
  f.offline[0].step = 5;
  let r = complete(f)[0];
  assert.equal(r.end, 15);
  assert.equal(r.totals.discarded, 1);
  assert.equal(r.totals.work, 4);
  assert.equal(r.totals.sent, 52);
  f.offline.push({ node: "H3", instance: null, step: 10 });
  r = complete(f)[0];
  assert.equal(r.totals.failed, 1);
  assert.equal(r.totals.discarded, 2);
  assert.equal(r.totals.sent, 40);
  assert.equal(r.totals.attempts, 2);
  f.offline = [{ node: "H2", instance: null, step: 7 }];
  r = complete(f)[0];
  assert.equal(r.end, 10);
  assert.equal(r.totals.attempts, 1);
  assert.equal(r.totals.discarded, 0);
  assert.equal(r.totals.sent, 32);
  f.offline = [
    { node: "H2", instance: null, step: 5 },
    { node: "H2", instance: "Y", step: 5 },
  ];
  const a = complete(f);
  f.offline.reverse();
  assert.deepEqual(complete(f), a);
  f.offline = [{ node: "H1", instance: null, step: 0 }];
  assert.equal(complete(f)[0].end, 10);
});
test("C10 long time uses events, integer and direction limits, no third-node forwarding", () => {
  const h2 = node("H2", [instance("Y")], 16 * GiB);
  h2.facts.instances[0].context = 32768;
  const f = facts(
    [node("H1", [instance("X", N)]), h2],
    [req("A", "H1", M, 4096, 32256, 512)],
    pair("H1", "H2", 1, 64),
  );
  for (const r of complete(f)) {
    assert.equal(r.end, 135808);
    assert.ok(r.events.length < 30);
    assert.equal(r.totals.sent, 131072);
  }
  f.links.push({ ...f.links[0] });
  assert.throws(() => readClusterFacts(f), /duplicate direction/);
  f.links.pop();
  f.requests[0].arrivalStep = 1.5;
  assert.throws(() => readClusterFacts(f), /integer/);
  f.requests[0].arrivalStep = 4096;
  const alt = three();
  alt.links = [...pair("H1", "H2"), ...pair("H2", "H3")];
  alt.offline[0].step = 0;
  assert.equal(complete(alt)[0].result[0].reason, "unreachable");
  const l = pair("H1", "H2", 8, 1)[0];
  assert.equal(transferDuration(9, l), 3);
  assert.equal(transferredBytes(9, 2, l), 8);
  assert.equal(transferredBytes(9, 3, l), 9);
});
test("live workspace capture: same local IDs, source mutation isolated, cancel no results", async () => {
  const a = routingFixture("dual"),
    b = routingFixture("dual");
  b.send({ type: "UPDATE_DEVICE", target: "gpu", patch: { capacityBytes: 16 * GiB } });
  const snap = a.project.a.workspace.snapshot,
    other = b.project.a.workspace.snapshot;
  const one = captureClusterFacts(
    [
      { id: "H1", name: "H1", snapshot: snap, instances: [a.rows[0]] },
      { id: "H2", name: "H2", snapshot: other, instances: [b.rows[0]] },
    ],
    pair("H1", "H2"),
    [req("A", "H1", M, 0, 3, 2)],
    [],
  );
  assert.equal(complete(one)[2].result[0].attempts[0].node, "H2");
  assert.equal(snap.devices.find((d) => d.id === "gpu")?.capacityBytes, 8 * GiB);
  let checkpoints = 0;
  assert.equal(
    await compareClusterAsync(one, {
      current: () => checkpoints < 1,
      yieldPoint: async () => {
        checkpoints++;
      },
    }),
    null,
  );
});

import { compareRouting } from "../src/instance-routing.ts";
import { captureRoutingFacts } from "../src/instance-routing-source.ts";
import { virtualStorageEvidence } from "../src/resource-evidence.ts";

test("single-node R01/R04/R05/R07 identical three strategies and original peaks", () => {
  for (const kind of ["dual", "shared", "overlap", "fault"] as const) {
    const f = routingFixture(kind, kind === "overlap" ? 1 : 0);
    const rf = captureRoutingFacts(f.project.a.workspace.snapshot, f.rows);
    const c = facts(
      [{ id: "H1", name: "H1", facts: rf }],
      f.input.requests.map((r) => ({ ...r, entry: "H1" })),
      [],
      f.input.offline.map((f) => ({ node: "H1", instance: f.instance, step: f.step })),
    );
    const old = compareRouting(rf, f.input);
    const newer = complete(c).slice(0, 3);
    assert.equal(old.status, "complete");
    for (const [i, r] of newer.entries()) {
      const o: (typeof old.results)[number] = old.results[i];
      assert.equal(r.end, o.end);
      assert.equal(r.totals.wait, o.totals.wait);
      assert.equal(r.totals.output, o.totals.delivered);
      assert.equal(r.totals.discarded, o.totals.discarded);
      assert.deepEqual(
        r.result.map((x) => x.attempts.map((a) => [a.instance, a.admitted])),
        o.result.map((x) => x.attempts.map((a) => [a.instance, a.start])),
      );
      assert.deepEqual(
        r.cards.map((c) => c.peak),
        o.cards.map((c) => c.peak),
      );
      assert.equal(r.totals.sent, 0);
    }
  }
});
test("same node deduplicates known files; cross-node pool independent; unknown separately", () => {
  const m = workspaceModels.find((x) => x.id === "dense");
  assert(m);
  const row = (id: string): RoutingInstance => ({
    ...instance(id, m.id),
    modelDeviceId: "dense-model",
    context: 2048,
    shards: [{ deviceId: "gpu", layers: m.layers }],
  });
  const a = node("H1", [row("X"), row("Y")], 128 * GiB),
    b = node("H2", [row("X")], 128 * GiB);
  for (const n of [a, b]) {
    n.facts.models = [modelFacts(m)];
    n.facts.pools.push({
      id: "disk",
      kind: "storage",
      capacity: 128 * GiB,
      reserved: 0,
      owners: [],
    });
  }
  const original = virtualStorageEvidence(m.id, m.parameters, "fp16").bytes;
  assert(original !== null);
  const r = complete(facts([a, b], [req("A", "H1", m.id, 0, 1, 1)]))[0];
  assert.deepEqual(
    r.pools.filter((x) => x.kind === "storage").map((x) => x.resident),
    [original, original],
  );
  assert.deepEqual(
    r.pools.filter((x) => x.kind === "storage").map((x) => x.final),
    [0, 0],
  );
  const f = three();
  f.nodes[0].facts.pools.push({
    id: "disk",
    kind: "storage",
    capacity: 128 * GiB,
    reserved: 0,
    owners: [],
  });
  assert(complete(f)[0].pools.some((p) => p.kind === "storage" && p.unknown));
});
test("event dispatch atomically owns same-direction input; selected card exact peak", () => {
  const r = complete(three())[0];
  for (const e of r.events.filter((x) => x.kind === "dispatch")) {
    assert(e.direction);
    const link = e.links.find((l) => l.from === e.direction?.[0] && l.to === e.direction?.[1]);
    assert.equal(link?.active?.request, e.request);
    assert.equal(link?.active?.kind, "input");
    assert(
      e.running.some(
        (i) => i.node === e.node && i.instance === e.instance && i.active.includes(e.request ?? ""),
      ),
    );
  }
});
test("exhaust small networks/fault steps, deterministic conservation and no overlap", () => {
  for (const b of [1, 3, 8])
    for (const latency of [0, 1])
      for (const step of [0, 1, 2, 4, 6])
        for (const input of [1, 3]) {
          const f = facts(
            [
              node("H1", [instance("X", N), instance("Y", M)], 16 * GiB),
              node("H2", [instance("X", M)]),
            ],
            [req("A", "H1", M, 0, input, 2), req("B", "H2", N, 1, 1, 1)],
            pair("H1", "H2", b, latency),
            [{ node: "H1", instance: "Y", step }],
          );
          const first = complete(f);
          assert.deepEqual(complete(f), first);
          for (const r of first) {
            assert(r.events.every((e, i) => i === 0 || e.step >= r.events[i - 1].step));
            assert(r.result.every((q) => q.attempts.length <= 2));
          }
        }
});
test("offline wait can fail while waiting; C08 simultaneous healthy-model service", () => {
  const f = three();
  f.offline = [
    { node: "H2", instance: null, step: 5 },
    { node: "H3", instance: null, step: 5 },
  ];
  f.requests.push(req("B", "H1", M, 5, 2, 1), req("C", "H1", N, 5, 2, 1));
  const r = complete(f)[0];
  assert.deepEqual(
    r.result.map((x) => x.status),
    ["failed", "rejected", "delivered"],
  );
  assert.equal(r.result[2].terminal, 6);
  const w = three();
  w.nodes[1].facts.instances[0].parallel = 1;
  w.nodes[2].facts.instances[0].parallel = 1;
  w.requests.unshift(req("B", "H3", M, 0, 1, 20));
  w.offline = [
    { node: "H2", instance: null, step: 2 },
    { node: "H3", instance: null, step: 3 },
  ];
  const v = complete(w)[3];
  assert(v.result.every((x) => x.status === "failed" || x.status === "rejected"));
});
test("invalid size/reference boundaries without mutation", () => {
  const f = three();
  f.nodes.push(node("H4", [instance("X")]), node("H5", [instance("X")]));
  assert.throws(() => readClusterFacts(f), /1–4/);
  f.nodes.pop();
  f.requests = Array.from({ length: 33 }, (_, i) => req(`R${i}`, "H1", M, 0, 1, 1));
  assert.throws(() => readClusterFacts(f), /1–32/);
  f.requests = [req("R", "H9", M, 0, 1, 1)];
  assert.throws(() => readClusterFacts(f), /unknown entry/);
  f.requests = [req("R", "H1", "missing", 0, 1, 1)];
  assert.throws(() => readClusterFacts(f), /unknown model/);
});

test("C06 repair remains within each host; explicit local 16/16 shards", () => {
  const f = facts(
    [node("H1", [instance("X")], 4 * GiB), node("H2", [instance("Y")], 4 * GiB)],
    [req("A", "H1", M, 0, 16001, 2)],
  );
  for (const n of f.nodes) {
    n.facts.pools.push({ id: "gpu-2", kind: "gpu", capacity: 4 * GiB, reserved: 0, owners: [] });
    n.facts.instances[0].shards = [
      { deviceId: "gpu", layers: 16 },
      { deviceId: "gpu-2", layers: 16 },
    ];
  }
  const r = complete(f)[0];
  assert.equal(r.end, 2);
  assert.deepEqual(
    r.cards.filter((c) => c.node === "H1").map((c) => [c.resident, c.peak]),
    [
      [4000000000, 4294967296],
      [4000000000, 4294967296],
    ],
  );
});
test("custom definition collision and known model without service are distinct", () => {
  const m = workspaceModels.find((x) => x.id === M);
  assert(m);
  const first = { ...m, id: "custom:cluster-model" },
    second = { ...first, parameters: first.parameters + 1 };
  const a = node("H1", [instance("X")]),
    b = node("H2", [instance("Y")]);
  a.facts.models.push(modelFacts(first));
  b.facts.models.push(modelFacts(second));
  const f = facts([a, b], [req("A", "H1", M, 0, 1, 1)]);
  assert.throws(() => readClusterFacts(f), /conflicting definition\/revision/);
  b.facts.models = b.facts.models.filter((x) => x.definition.id !== second.id);
  f.requests = [req("A", "H1", first.id, 0, 1, 1)];
  assert.equal(complete(f)[0].result[0].reason, "no-instance");
});

import { clusterServicesAt } from "../src/cluster-scheduling.ts";

test("node calculation offline retains entry and cannot lend capacity; service states", () => {
  const f = three();
  f.offline = [{ node: "H1", instance: null, step: 0 }];
  const comparison = compareCluster(f),
    r = comparison.results[0];
  const event = r.events.filter((e) => e.step === 0).at(-1);
  assert(event);
  assert.equal(event.nodes.find((n) => n.node === "H1")?.online, false);
  const services = clusterServicesAt(comparison.group, event, f.requests[0]);
  const m = services.find((v) => v.entry === "H1" && v.model === M),
    n = services.find((v) => v.entry === "H1" && v.model === N);
  assert.equal(m?.deployed, 2);
  assert.equal(m?.online, 2);
  assert.equal(m?.reachable, 2);
  assert.equal(m?.ready, 1);
  assert.equal(n?.state, "全部离线");
  assert.equal(r.end, 10);
});
test("long delay changes times not number of event observations", () => {
  const f = facts(
    [node("H1", [instance("X", N)]), node("H2", [instance("Y")], 16 * GiB)],
    [req("A", "H1", M, 4096, 100, 20)],
    pair("H1", "H2", 1, 0),
  );
  const first = complete(f)[0];
  for (const l of f.links) l.latency = 64;
  const second = complete(f)[0];
  assert.equal(second.end - first.end, 128);
  assert.equal(second.events.length, first.events.length);
});

test("global eight-instance limit and strict direction/fault integers", () => {
  const ns = Array.from({ length: 3 }, (_, i) =>
    node(`H${i + 1}`, [instance("X"), instance("Y"), instance("Z")], 64 * GiB),
  );
  const tooMany = facts(ns, [req("A", "H1", M, 0, 1, 1)]);
  assert.throws(() => readClusterFacts(tooMany), /instance limit 8/);
  ns[2].facts.instances.pop();
  assert.equal(readClusterFacts(tooMany).nodes.length, 3);
  tooMany.links[0].bandwidth = 0;
  assert.throws(() => readClusterFacts(tooMany), /bandwidth/);
  tooMany.links[0].bandwidth = 8;
  tooMany.links[0].latency = 65;
  assert.throws(() => readClusterFacts(tooMany), /latency/);
  tooMany.links[0].latency = 1;
  tooMany.offline = [{ node: "H1", instance: "X", step: 4097 }];
  assert.throws(() => readClusterFacts(tooMany), /step/);
  tooMany.offline = [
    { node: "H1", instance: "X", step: 0 },
    { node: "H1", instance: "X", step: 1 },
  ];
  assert.throws(() => readClusterFacts(tooMany), /duplicate target/);
});
