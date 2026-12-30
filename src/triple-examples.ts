import { GiB } from "./domain.ts";
import type { TripleRow, TripleSource } from "./triple-types.ts";

export const tripleExamples = [
  "TR01",
  "TR02",
  "TR03",
  "TR04",
  "TR05",
  "TR05-fit",
  "TR06",
  "TR07",
  "TR07-at37",
  "TR07-at68",
  "TR08",
  "TR09",
  "TR10",
  "TR11",
  "TR12",
] as const;

export type TripleExample = (typeof tripleExamples)[number];

export function tripleExample(id: TripleExample): TripleSource {
  const a: TripleRow = { id: "A", home: 0, input: 3, output: 1, first: 0, second: 2, weight: 6000 };
  const source: TripleSource = {
    rule: "triple-v1",
    layers: 2,
    cut: 1,
    window: 2,
    bandwidth: 8,
    latency: 1,
    ppBandwidth: 8,
    ppLatency: 1,
    handoff: true,
    capacities: Array<number>(8).fill(8 * GiB),
    multipliers: Array<number>(8).fill(1),
    rows: [a, { ...a, id: "B" }],
    fault: null,
  };

  switch (id) {
    case "TR01":
      break;
    case "TR02":
      source.rows.pop();
      break;
    case "TR03":
      source.rows[1].home = 1;
      break;
    case "TR04":
      source.layers = 4;
      break;
    case "TR05":
      source.capacities[1] = 975;
      break;
    case "TR05-fit":
      source.capacities[1] = 976;
      break;
    case "TR06":
      source.window = 1;
      break;
    case "TR07":
      source.fault = 33;
      break;
    case "TR07-at37":
      source.fault = 37;
      break;
    case "TR07-at68":
      source.fault = 68;
      break;
    case "TR08":
      source.ppBandwidth = 1;
      break;
    case "TR09":
      source.handoff = false;
      break;
    case "TR10":
      a.output = 2;
      break;
    case "TR11":
      source.multipliers[4] = 3;
      break;
    case "TR12":
      source.layers = 16;
      source.cut = 8;
      source.window = 8;
      source.rows = Array.from("ABCDEFGH", (id, index) => ({
        ...a,
        id,
        home: index % 2,
        input: 120,
        output: 8,
      }));
      break;
  }
  return source;
}
