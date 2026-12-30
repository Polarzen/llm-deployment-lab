import assert from "node:assert/strict";
import test from "node:test";
import { tripleExample } from "../src/triple-examples.ts";
import { compareTriple } from "../src/triple-scheduling.ts";
import type { TripleEvent, TripleRun } from "../src/triple-types.ts";

const traffic = ({ tpBytes, epBytes, ppBytes }: TripleRun) => [tpBytes, epBytes, ppBytes];
const packetsFor = (run: TripleRun, event: TripleEvent) =>
  event.packets.map((index) => run.packets[index]);

test("TR01 uses the TE01 layer, overlaps the stages, and preserves all three traffic totals", () => {
  const { runs } = compareTriple(tripleExample("TR01"));
  assert.deepEqual(
    runs.map(({ column, status, end, deliveries, busy }) => [
      column,
      status,
      end,
      deliveries.map(({ row, token, step }) => [row, token, step]),
      busy,
    ]),
    [
      [
        "serial",
        "completed",
        136,
        [
          ["A", 1, 68],
          ["B", 1, 136],
        ],
        [62, 62],
      ],
      [
        "pipeline",
        "completed",
        99,
        [
          ["A", 1, 68],
          ["B", 1, 99],
        ],
        [62, 62],
      ],
      [
        "shared",
        "completed",
        99,
        [
          ["A", 1, 68],
          ["B", 1, 99],
        ],
        [62, 65],
      ],
    ],
  );
  const [serial, pipeline, shared] = runs;
  assert.deepEqual(
    serial.events.slice(0, 9).map(({ phase, start, end }) => [phase, start, end]),
    [
      ["common", 0, 4],
      ["shared-ring", 4, 6],
      ["shared-ring", 6, 8],
      ["dispatch", 8, 14],
      ["compute", 14, 20],
      ["expert-ring", 20, 22],
      ["expert-ring", 22, 24],
      ["combine", 24, 30],
      ["merge", 30, 31],
    ],
  );
  assert.deepEqual(
    serial.packets
      .slice(0, 6)
      .map(({ from, to, block, sources, tickets }) => [from, to, block, sources, tickets]),
    [
      [0, 1, 1, [0], []],
      [1, 0, 0, [1], []],
      [0, 1, 0, [0, 1], []],
      [1, 0, 1, [0, 1], []],
      [0, 2, null, [], [1]],
      [1, 3, null, [], [1]],
    ],
  );
  for (const run of runs) {
    assert.deepEqual(traffic(run), [384, 256, 64]);
    assert.equal(run.queued, 30);
    assert.deepEqual(
      run.cards.map(({ resident, peak, released }) => [resident, peak, released]),
      [
        [816, 976, 976],
        [816, 976, 976],
        [816, 816, 816],
        [816, 816, 816],
        [816, 976, 976],
        [816, 976, 976],
        [816, 816, 816],
        [816, 816, 816],
      ],
    );
    assert(run.events.every(({ committed }) => committed));
  }
  assert.deepEqual(pipeline.cards, serial.cards);
  assert.deepEqual(
    pipeline.cards.map(({ rank, stage, group, lane, node, gpu }) => [
      rank,
      stage,
      group,
      lane,
      node,
      gpu,
    ]),
    [
      [0, 0, 0, 0, "N0", "gpu-0"],
      [1, 0, 0, 1, "N0", "gpu-1"],
      [2, 0, 1, 0, "N1", "gpu-0"],
      [3, 0, 1, 1, "N1", "gpu-1"],
      [4, 1, 0, 0, "N2", "gpu-0"],
      [5, 1, 0, 1, "N2", "gpu-1"],
      [6, 1, 1, 0, "N3", "gpu-0"],
      [7, 1, 1, 1, "N3", "gpu-1"],
    ],
  );
  assert.deepEqual(
    shared.cards.map(({ node, gpu }) => [node, gpu]),
    [
      ["N0", "gpu-0"],
      ["N0", "gpu-1"],
      ["N1", "gpu-0"],
      ["N1", "gpu-1"],
      ["N0", "gpu-2"],
      ["N0", "gpu-3"],
      ["N1", "gpu-2"],
      ["N1", "gpu-3"],
    ],
  );
  for (const [run, expected] of [
    [
      pipeline,
      [
        [0, 4, 31, 34],
        [1, 5, 34, 37],
      ],
    ],
    [
      shared,
      [
        [0, 4, 31, 34],
        [1, 5, 31, 34],
      ],
    ],
  ] as const) {
    const pp = run.events.find(({ phase }) => phase === "handoff");
    assert(pp);
    assert.deepEqual(
      packetsFor(run, pp).map(({ from, to, start, end }) => [from, to, start, end]),
      expected,
    );
  }
});

test("shared directions preserve FIFO, including cross-stage ties and reverse-direction overlap", () => {
  const source = tripleExample("TR01");
  source.ppBandwidth = 4;
  source.ppLatency = 0;
  source.multipliers[0] = 2;
  const [, , run] = compareTriple(source).runs;
  const tied = run.events.filter(({ start, phase }) => start === 54 && phase === "dispatch");
  const [upstream, downstream] = tied;
  assert.deepEqual(
    tied.map(({ stage, row, end }) => [stage, row, end]),
    [
      [0, "B", 60],
      [1, "A", 66],
    ],
  );
  const otherDirection = packetsFor(run, downstream)[0].direction;
  assert.equal(otherDirection, '["N0",null,"N1",null]');
  assert.equal(packetsFor(run, downstream)[0].previous, upstream.packets[1]);
  assert.deepEqual(
    packetsFor(run, downstream).map(({ start, end }) => [start, end]),
    [
      [60, 63],
      [63, 66],
    ],
  );

  const reverse = compareTriple(tripleExample("TR03")).runs[2];
  const [sameTimeA, sameTimeB] = reverse.events.filter(
    ({ phase, start }) => phase === "dispatch" && (start === 39 || start === 42),
  );
  const a = packetsFor(reverse, sameTimeA)[1];
  const b = packetsFor(reverse, sameTimeB)[0];
  assert.equal(a.start, b.start);
  assert.equal(a.end, b.end);
  assert.equal(a.direction, '["N1",null,"N0",null]');
  assert.equal(b.direction, '["N0",null,"N1",null]');
  assert.equal(reverse.end, 96);
});

test("stage 1 keeps input order when a later handoff finishes before the FIFO head", () => {
  const source = tripleExample("TR03");
  source.rows[1].home = 0;
  source.rows.push({ ...source.rows[0], id: "C", home: 1 });
  source.window = 3;
  source.ppBandwidth = 1;
  source.ppLatency = 64;
  const [, run] = compareTriple(source).runs;
  assert.deepEqual(
    run.events
      .filter(({ phase }) => phase === "handoff")
      .map(({ row, start, end }) => [row, start, end]),
    [
      ["A", 31, 191],
      ["B", 62, 351],
      ["C", 93, 253],
    ],
  );
  assert.deepEqual(
    run.events
      .filter(({ phase, stage }) => phase === "common" && stage === 1)
      .map(({ row, start }) => [row, start]),
    [
      ["A", 191],
      ["B", 351],
      ["C", 382],
    ],
  );
  assert.deepEqual(
    run.deliveries.map(({ step }) => step),
    [222, 382, 413],
  );
});

test("capacity preflight is atomic through the last cohort and reports every shortage", () => {
  const fit = compareTriple(tripleExample("TR05-fit")).runs;
  assert(fit.every(({ status, cards }) => status === "completed" && cards[1].peak === 976));

  const source = tripleExample("TR06");
  source.rows[1].input = 4;
  source.capacities[1] = 903;
  source.capacities[5] = 900;
  const assertBlocked = (run: TripleRun, blockers: string[]) => {
    assert.deepEqual([run.status, run.end, run.blockers], ["blocked", null, blockers]);
    assert.deepEqual([run.events, run.packets, run.deliveries], [[], [], []]);
    assert.deepEqual(traffic(run), [0, 0, 0]);
    assert(run.cards.every(({ peak, released }) => peak === 0 && released === 0));
  };
  for (const run of compareTriple(source).runs) assertBlocked(run, ["R1 +1 B", "R5 +4 B"]);
  source.handoff = false;
  for (const run of compareTriple(source).runs) {
    assertBlocked(run, ["Missing handoff", "R1 +1 B", "R5 +4 B"]);
  }

  source.handoff = true;
  source.capacities[1] = source.capacities[5] = 904;
  source.fault = 64;
  for (const run of compareTriple(source).runs) {
    assert.equal(run.status, "interrupted");
    assert(
      run.cards
        .filter(({ group }) => group === 0)
        .every(({ peak, released }) => peak === 896 && released === 896),
    );
  }
});

test("faults retain planned packet boundaries and count only transferred bytes and observed waits", () => {
  const { runs } = compareTriple(tripleExample("TR07"));
  assert.deepEqual(
    runs.map((run) => [run.status, run.end, traffic(run), run.queued]),
    [
      ["interrupted", 33, [96, 64, 8], 8],
      ["interrupted", 33, [96, 64, 8], 8],
      ["interrupted", 33, [96, 64, 16], 6],
    ],
  );
  const [serial] = runs;
  const pp = serial.events.at(-1);
  assert(pp);
  assert.deepEqual([pp.phase, pp.start, pp.end, pp.committed], ["handoff", 31, 37, false]);
  assert.deepEqual(
    packetsFor(serial, pp).map(({ ready, start, end, sent }) => [ready, start, end, sent]),
    [
      [31, 31, 34, 8],
      [31, 34, 37, 0],
    ],
  );

  const exact = compareTriple(tripleExample("TR07-at37")).runs[1];
  assert.equal(exact.events.find(({ phase }) => phase === "handoff")?.committed, true);
  assert.equal(exact.ppBytes, 32);
  assert(exact.events.every(({ start }) => start < 37));
  assert(exact.packets.every(({ ready }) => ready < 37));
  assert(exact.events.every(({ stage }) => stage === 0));

  for (const run of compareTriple(tripleExample("TR07-at68")).runs) {
    assert.equal(run.status, "interrupted");
    assert.deepEqual(run.deliveries, [{ row: "A", token: 1, step: 68 }]);
    assert.equal(
      run.events.find(({ row, stage, phase }) => row === "A" && stage === 1 && phase === "merge")
        ?.committed,
      true,
    );
    assert(run.events.every(({ start }) => start < 68));
  }

  const oneRow = tripleExample("TR02");
  oneRow.fault = 68;
  const done = compareTriple(oneRow).runs;
  assert.deepEqual(
    done.map(({ status, end }) => [status, end]),
    [
      ["completed", 68],
      ["completed", 68],
      ["completed", 65],
    ],
  );
  oneRow.fault = 0;
  for (const run of compareTriple(oneRow).runs) {
    assert.deepEqual(
      [run.status, run.end, run.events, run.packets, run.deliveries],
      ["interrupted", 0, [], [], []],
    );
    assert(run.cards.every(({ peak, released }) => peak === 0 && released === 0));
  }
});

test("round and cohort barriers preserve layers, stage occupancy, and direction chains", () => {
  const source = tripleExample("TR10");
  source.layers = 4;
  const { runs } = compareTriple(source);
  for (const run of runs) {
    assert.deepEqual(
      run.deliveries.map(({ row, token }) => [row, token]),
      [
        ["A", 1],
        ["B", 1],
        ["A", 2],
      ],
    );
    assert.deepEqual(traffic(run), [1152, 768, 96]);
    assert.equal(run.events.find(({ token }) => token === 2)?.start, run.deliveries[1].step);
    assert.deepEqual(
      run.events
        .filter(({ row, token, phase }) => row === "A" && token === 2 && phase === "common")
        .map(({ layer, stage }) => [layer, stage]),
      [
        [1, 0],
        [2, 1],
        [3, 1],
        [4, 1],
      ],
    );
    assert.deepEqual(
      run.cards.map(({ resident }) => resident),
      [816, 816, 816, 816, 2224, 2224, 2224, 2224],
    );
    for (const stage of [0, 1]) {
      const own = run.events.filter((event) => event.stage === stage && event.phase !== "handoff");
      assert(own.every(({ start }, index) => index === 0 || own[index - 1].end <= start));
    }
    const directions = new Map<string, number>();
    for (const [index, packet] of run.packets.entries()) {
      const prior = directions.get(packet.direction);
      assert.equal(packet.previous, prior ?? null);
      assert.equal(packet.sent, packet.bytes);
      if (prior !== undefined) {
        assert(run.packets[prior].ready <= packet.ready);
        assert(run.packets[prior].end <= packet.start);
      }
      directions.set(packet.direction, index);
    }
  }

  const windowOne = compareTriple(tripleExample("TR06")).runs;
  assert.deepEqual(
    windowOne.map(({ end }) => end),
    [136, 136, 130],
  );
  for (const run of windowOne) {
    assert.equal(run.events.find(({ row }) => row === "B")?.start, run.deliveries[0].step);
  }
});

test("maximum case keeps separate token, layer, and lane evidence", () => {
  const { runs } = compareTriple(tripleExample("TR12"));
  assert.deepEqual(
    runs.map(({ end }) => end),
    [32128, 17904, 17880],
  );
  for (const run of runs) {
    assert.equal(run.deliveries.length, 64);
    assert.deepEqual(traffic(run), [98304, 65536, 2048]);
    assert(
      run.cards.every(
        ({ resident, peak, released }) => resident === 5744 && peak === 38704 && released === peak,
      ),
    );
    const finalLayer = run.events.filter(
      ({ row, token, layer }) => row === "H" && token === 8 && layer === 16,
    );
    assert.equal(finalLayer[0].stage, 1);
    assert.equal(finalLayer.at(-1)?.phase, "merge");
    assert.equal(finalLayer.at(-1)?.end, run.end);
  }
});
