import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compareBalance,
  compareBalanceAsync,
  compareBalanceTiming,
  locateBalance,
  observeBalance,
} from "../src/expert-balance.ts";
import { balanceExample } from "../src/expert-balance-examples.ts";
import { expertExample } from "../src/expert-examples.ts";
import { weightedExpertMerge } from "../src/expert-exchange.ts";
import {
  balancePlans,
  explainReplication,
  initialBalance,
  plannedHeat,
  planReplication,
  readBalanceSource,
} from "../src/expert-replication.ts";
import { compareExpert } from "../src/expert-scheduling.ts";
import { expertOwners } from "../src/expert-source.ts";

test("LB01 exact resident weights and KV, zero budget preserves old EP", () => {
  const { source } = balanceExample("LB01");
  const { plans } = balancePlans(source);
  assert.deepEqual(
    plans.map(({ plan }) => plan.cards.map((c) => c.weight)),
    [
      [4800000000, 4800000000],
      [4800000000, 6400000000],
      [4800000000, 6400000000],
      [4800000000, 6400000000],
    ],
  );
  assert.deepEqual(
    plans[1].plan.cards.map((c) => c.buffer),
    [65536, 65536],
  );
  assert.deepEqual(
    plans[1].plan.requests.map((r) => r.bytes),
    Array(4).fill(548864),
  );
  const result = compareBalance(source);
  assert.equal(result.runs[1].result.ranks[1].peak, 6401163264);
  source.budget = 0;
  source.copies = [];
  const old = compareExpert(source.source).runs[3];
  for (const { result: actual } of compareBalance(source).runs) assert.deepEqual(actual, old);
});

test("LB02 exact clock, matrices, prefix picks and conservation", () => {
  const result = compareBalance(balanceExample("LB02").source);
  assert.deepEqual(
    result.runs.map((r) => r.result.end),
    [1536, 576, 896, 896],
  );
  assert.deepEqual(
    result.runs.map((r) => r.result.remote),
    [2097152, 0, 2097152, 2097152],
  );
  assert.deepEqual(
    result.runs.map((r) => r.result.messages),
    [64, 0, 128, 128],
  );
  const obs = observeBalance(result, "manual-balanced", 4);
  assert.deepEqual(
    obs.tickets.map((t) => t.owner),
    [0, 1, 0, 1, 1, 0, 1, 0],
  );
  assert.deepEqual(obs.matrix, [
    [2, 2],
    [2, 2],
  ]);
  assert.deepEqual(
    obs.decisions[1].candidates.map((c) => c.projected),
    [6, 3],
  );
  assert.deepEqual(obs.decisions[5].ticket, {
    request: "C",
    token: 1,
    layer: 1,
    choice: 2,
    expert: 1,
    weight: 4000,
    home: 1,
    owner: 0,
  });
  for (const run of result.runs)
    assert.deepEqual(
      run.shares.map((s) => s.delivered),
      run.shares.map((s) => s.assigned),
    );
  const at = locateBalance(result, "manual-local", "C", 1, 1, "compute");
  assert.equal(at, 4);
  assert.equal(observeBalance(result, "manual-local", 4).tickets[5].owner, 1);
  const one = balanceExample("LB02").source;
  one.budget = 1;
  one.copies = one.copies.slice(0, 1);
  assert.deepEqual(
    compareBalance(one).runs.map((r) => r.result.end),
    [1536, 1088, 992, 992],
  );
});

test("LB03 lower skew can increase elapsed time; fast direction and slow card variants", () => {
  const { source } = balanceExample("LB03");
  assert.deepEqual(
    compareBalance(source).runs.map((r) => r.result.end),
    [1152, 1152, 1344, 1344],
  );
  for (const link of source.source.settings.links) link.bandwidth = 32768;
  assert.deepEqual(
    compareBalance(source).runs.map((r) => r.result.end),
    [1152, 1152, 896, 896],
  );
  for (const link of source.source.settings.links) link.bandwidth = 4096;
  source.source.settings.members[1].multiplier = 2;
  assert.deepEqual(
    compareBalance(source).runs.map((r) => r.result.end),
    [1152, 1152, 1280, 1280],
  );
});

test("LB04 exact planner uses rational ties independent of input order", () => {
  const { source } = balanceExample("LB04");
  const auto = planReplication(source);
  assert.deepEqual(
    auto.decisions.map(({ expert, rank, numerator, denominator }) => [
      expert,
      rank,
      numerator,
      denominator,
    ]),
    [
      [0, 1, 96, 2],
      [2, 0, 64, 2],
      [1, 2, 48, 2],
      [0, 3, 96, 6],
    ],
  );
  source.copies = auto.copies;
  const runs = compareBalance(source).runs;
  assert.deepEqual(runs[2].result, runs[3].result);
  assert.deepEqual(runs[2].shares, runs[3].shares);
  source.heat.counts.fill(0);
  assert.deepEqual(planReplication(source).copies, []);
  assert.equal(planReplication(source).unused, 4);
});

test("LB05 frozen counts differ from current planned heat", () => {
  const { source } = balanceExample("LB05");
  assert.deepEqual(source.heat.counts, [128, 128, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(plannedHeat(source.source).counts, [0, 0, 128, 128, 0, 0, 0, 0]);
  const old = compareBalance(source);
  assert.deepEqual(
    old.runs.map((r) => r.result.end),
    [1536, 1536, 1536, 1536],
  );
  assert.equal(old.runs[3].unusedExtraBytes, "1600000000");
  source.heat = plannedHeat(source.source);
  assert.deepEqual(
    compareBalance(source).runs.map((r) => r.result.end),
    [1536, 1536, 1536, 896],
  );
});

test("LB07 missing return route is column-specific, LB08 per-layer reset and override", () => {
  const { source } = balanceExample("LB07");
  assert.deepEqual(
    compareBalance(source).runs.map((r) => r.result.end),
    [null, 288, 288, 288],
  );
  source.copies.pop();
  assert.deepEqual(
    compareBalance(source).runs.map((r) => r.result.end),
    [null, null, null, 288],
  );
  const sparse = balanceExample("LB08").source;
  assert.deepEqual(
    compareBalance(sparse).runs.map((r) => r.result.end),
    [22, 20, 22, 22],
  );
  sparse.source.settings.overrides = [
    {
      request: "A",
      token: 1,
      layer: 3,
      choices: [
        { expert: 0, weight: 6000 },
        { expert: 1, weight: 4000 },
      ],
    },
  ];
  assert.deepEqual(
    compareBalance(sparse).runs.map((r) => r.result.end),
    [21, 20, 21, 21],
  );
  assert.deepEqual(plannedHeat(sparse.source).counts, [1, 2, 1, 0, 0]);
});

test("LB09 direction contention and LB10 exact truncation", () => {
  const { source } = balanceExample("LB09");
  const result = compareBalance(source);
  assert.deepEqual(
    result.runs.slice(0, 2).map((r) => [r.result.end, r.result.messages, r.result.sent]),
    [
      [1056, 512, 4194304],
      [1248, 448, 3670016],
    ],
  );
  // The GOAL's stated local rule also selects the same-host replica for B.
  // Disable that direction to independently reproduce its 1152-step hand table.
  const sameHost = source.source.settings.links.find(
    (link) =>
      link.from === "N0" && link.to === "N0" && link.fromGpu === "gpu-1" && link.toGpu === "gpu-0",
  );
  assert(sameHost);
  sameHost.enabled = false;
  const table = compareBalance(source);
  assert.equal(table.runs[1].result.end, 1152);
  assert.equal(table.runs[1].result.sent, 3670016);
  for (const [step, bytes] of [
    [2, 0],
    [7, 24576],
    [14, 57344],
    [25, 65536],
    [35, 114688],
  ]) {
    source.source.settings.offline = [{ node: "N1", gpu: null, step }];
    const run = compareBalance(source).runs[1];
    assert.equal(run.result.sent, bytes);
    assert.equal(
      run.shares.reduce((s, row) => s + row.delivered, 0),
      0,
    );
  }
});

test("LB12 clock uses safe integers and last exact byte", () => {
  const result = compareBalance(balanceExample("LB12").source);
  assert.deepEqual(
    result.runs.map((r) => r.result.end),
    [17180381184, 12885364736, 12885364736, 12885364736],
  );
  assert.equal(observeBalance(result, "primary", 4177).messages[0].sent, 1);
  assert.equal(observeBalance(result, "primary", 2 ** 32).step, 2 ** 32);
});

test("strict placement, heat validation and cancellation", async () => {
  const { source } = balanceExample("LB02");
  assert.throws(() => readBalanceSource({ ...source, budget: "2" }));
  assert.throws(() => readBalanceSource({ ...source, copies: [{ expert: 0, rank: 0 }] }));
  assert.throws(() =>
    readBalanceSource({ ...source, copies: [source.copies[0], source.copies[0]] }),
  );
  assert.throws(() =>
    readBalanceSource({ ...source, heat: { ...source.heat, counts: Array(8).fill(65536) } }),
  );
  assert.equal(await compareBalanceAsync(source, () => true), null);
});

test("LB01 all extra shares and the MLA/vLLM reservations are exact", () => {
  const { source } = balanceExample("LB01");
  source.budget = 8;
  source.copies = Array.from({ length: 8 }, (_, expert) => ({ expert, rank: expert < 4 ? 1 : 0 }));
  const plans = balancePlans(source).plans;
  assert.deepEqual(
    plans[1].plan.cards.map((c) => c.weight),
    [8000000000, 8000000000],
  );
  assert.equal(compareBalance(source).runs[1].result.end, 576);
  for (const [kind, kv, bytes] of [
    ["EP05-mla", 36864, 172032],
    ["EP05-vllm", 131072, 2121728],
  ] as const) {
    const original = expertExample(kind).source;
    const sample = initialBalance(original, expertOwners("linear", 8, 2, []));
    sample.budget = 1;
    sample.copies = [{ expert: 0, rank: 1 }];
    const plan = balancePlans(sample).plans[1].plan;
    assert.equal(plan.cards[0].kvPerSlot, kv);
    assert.equal(plan.requests[0].bytes, bytes);
  }
});

test("LB04 explanation reproduces fourth-step integer tie and destination capacities", () => {
  const { source } = balanceExample("LB04");
  const detail = explainReplication(source, 3);
  const chosen = detail.find((x) => x.chosen);
  assert(chosen);
  assert.deepEqual(
    [chosen.expert, chosen.numerator, chosen.denominator, chosen.candidateRank],
    [0, 96, 6, 3],
  );
  assert(detail[3].tied);
  assert.deepEqual(
    detail[3].destinations.map((x) => x.held),
    [3, 3, 3, 2],
  );
});

test("LB07 same-host fallback, and max eight holders", () => {
  const { source } = balanceExample("LB04");
  const settings = source.source.settings;
  settings.requests = settings.requests.slice(0, 1);
  settings.requests[0].choices = [
    { expert: 4, weight: 6000 },
    { expert: 6, weight: 4000 },
  ];
  source.budget = 2;
  source.copies = [
    { expert: 4, rank: 1 },
    { expert: 6, rank: 0 },
  ];
  const local = compareBalance(source).runs[1];
  assert.deepEqual([local.result.end, local.result.remote, local.result.sent], [256, 0, 524288]);
  const grid = balanceExample("LB12-grid").source;
  grid.source.settings.requests = grid.source.settings.requests.slice(0, 1);
  grid.source.settings.requests[0].outputTokens = 1;
  grid.source.settings.requests[0].choices = [0, 1, 2, 3].map((expert) => ({
    expert,
    weight: 2500,
  }));
  grid.source.settings.overrides = [];
  grid.budget = 7;
  grid.copies = Array.from({ length: 7 }, (_, i) => ({ expert: 0, rank: i + 1 }));
  grid.heat = { ...grid.heat, counts: Array.from({ length: 64 }, (_, i) => (i === 0 ? 1 : 0)) };
  const comparison = compareBalance(grid);
  const point = comparison.runs[2].firstMultiple;
  assert(point);
  const state = observeBalance(comparison, "manual-balanced", point.step);
  assert.equal(state.decisions[0].candidates.length, 8);
  assert.equal(state.decisions[0].ticket.owner, 0);
});

test("LB10 final fault/commit ordering and simultaneous fault, long last-byte boundary", () => {
  const { source } = balanceExample("LB09-table");
  for (const step of [1151, 1152]) {
    source.source.settings.offline = [{ node: "N1", gpu: null, step }];
    const run = compareBalance(source).runs[1];
    assert.equal(
      run.result.rows.filter((r) => r.status === "delivered").length,
      step === 1152 ? 4 : 0,
    );
  }
  source.source.settings.offline = [
    { node: "N1", gpu: null, step: 7 },
    { node: "N1", gpu: "gpu-0", step: 7 },
  ];
  const interrupted = compareBalance(source).runs[1];
  assert.equal(interrupted.result.sent, 24576);
  const long = compareBalance(balanceExample("LB12").source);
  for (const c of ["primary", "manual-local"] as const) {
    const end = long.runs.find((r) => r.column === c)?.result.end;
    assert(end);
    const last = observeBalance(long, c, end - 9);
    const packet = last.messages.find((m) => m.phase === "combine");
    assert(packet);
    assert.equal(packet.bytes - packet.sent, 1);
    assert.equal(
      observeBalance(long, c, end).terminals.filter((r) => r.status === "delivered").length,
      8,
    );
  }
});

test("LB02 first shared choice and first differing common coordinate are auditable", () => {
  const comparison = compareBalance(balanceExample("LB02").source);
  assert.deepEqual(comparison.runs[1].firstMultiple, {
    request: "A",
    token: 1,
    layer: 1,
    choice: 1,
    step: 4,
    owner: 0,
  });
  assert.deepEqual(comparison.firstDifference, {
    local: { request: "A", token: 1, layer: 1, choice: 2, step: 4, owner: 0 },
    balanced: { request: "A", token: 1, layer: 1, choice: 2, step: 4, owner: 1 },
  });
  const delta = compareBalanceTiming(comparison.runs[0], comparison.runs[2]);
  assert.equal(delta.comparable, true);
  assert.equal(delta.elapsed, -640);
  assert.equal(delta.deltas.compute, -384);
  assert.equal(delta.deltas.dispatch + delta.deltas.combine, -256);
});

test("Independent small enumeration proves the one-copy greedy policy is not globally optimal", () => {
  let minimum = Infinity;
  for (let mask = 0; mask < 16; mask++) {
    const matrix = [
      [0, 0],
      [0, 0],
    ];
    for (let i = 0; i < 4; i++) {
      const home = i < 2 ? 0 : 1;
      const owner = (mask >> i) & 1;
      matrix[home][owner]++;
      matrix[home][0]++;
    }
    const loads = [matrix[0][0] + matrix[1][0], matrix[0][1] + matrix[1][1]];
    const duration = (entries: number) =>
      entries === 0 ? 0 : 1 + Math.ceil((entries * 8192) / 4096);
    const transfer = Math.max(duration(matrix[0][1]), duration(matrix[1][0]));
    minimum = Math.min(minimum, 32 * (4 + transfer + 3 * Math.max(...loads) + transfer + 2));
  }
  assert.equal(minimum, 896);
  const { source } = balanceExample("LB02");
  source.budget = 1;
  source.copies = source.copies.slice(0, 1);
  assert.equal(compareBalance(source).runs[2].result.end, 992);
  const plans = balancePlans(source).plans;
  assert.equal(
    plans[1].plan.cards.reduce((n, c) => n + c.weight, 0),
    10400000000,
  );
});

test("Layer row order ignores arrival order, and weights never change heat", () => {
  const { source } = balanceExample("LB02");
  const req = source.source.settings.requests;
  req[0].outputTokens = 2;
  req[3].arrivalStep = 1;
  req[1].arrivalStep = 2;
  req[2].arrivalStep = 2;
  const original = plannedHeat(source.source).counts;
  for (const row of req)
    row.choices = [
      { expert: 0, weight: 1000 },
      { expert: 1, weight: 9000 },
    ];
  assert.deepEqual(plannedHeat(source.source).counts, original);
  const c = compareBalance(source);
  const at = locateBalance(c, "manual-balanced", "A", 2, 1, "compute");
  assert(at !== null);
  const obs = observeBalance(c, "manual-balanced", at);
  assert.deepEqual(
    obs.tickets.map((t) => t.request + "/" + t.token + "/" + t.choice),
    ["A/2/1", "A/2/2", "B/1/1", "B/1/2", "C/1/1", "C/1/2", "D/1/1", "D/1/2"],
  );
});

test("Logical weighted merge rejects a returning result from a different valid replica", () => {
  const comparison = compareBalance(balanceExample("LB08").source);
  const at = locateBalance(comparison, "manual-local", "A", 1, 1, "compute");
  assert(at !== null);
  const tickets = observeBalance(comparison, "manual-local", at).tickets;
  const values = tickets.map((ticket) => ({ ticket, value: 10 * (ticket.expert + 1) })).reverse();
  assert.equal(weightedExpertMerge(tickets, values), 24);
  const bad = values.map((v) =>
    v.ticket.expert === 2 ? { ...v, ticket: { ...v.ticket, owner: 1 } } : v,
  );
  assert.throws(() => weightedExpertMerge(tickets, bad));
  const equal = tickets.map((ticket) => ({ ...ticket, weight: 5000 }));
  assert.equal(
    weightedExpertMerge(
      equal,
      equal.map((ticket) => ({ ticket, value: 10 * (ticket.expert + 1) })),
    ),
    25,
  );
});

test("frozen sampled heat must describe complete logical positions", () => {
  const { source } = balanceExample("LB02");
  source.heat.counts[0]--;
  assert.throws(() => readBalanceSource(source), /complete logical position/);
  source.heat.kind = "manual";
  assert.doesNotThrow(() => readBalanceSource(source));
});
