import { tripleExample } from "./triple-examples.ts";
import type { TripleSource } from "./triple-types.ts";

export const cutSearchExamples = [
  "CS01",
  "CS02",
  "CS03",
  "CS04",
  "CS05",
  "CS06",
  "CS07",
  "CS08",
  "CS09",
  "CS10",
  "CS11",
  "CS12",
  "CS01-only",
  "CS02-current",
  "CS04-fit",
  "CS05-off",
  "CS09-zero",
  "CS09-mixed",
  "CS10-half",
  "CS11-tail",
] as const;

export type CutSearchExample = (typeof cutSearchExamples)[number];

/**
 * The twenty Phase 41 sources from GOAL §7. CS01 copies TR04 (L=4, b=1,
 * W=2, A/B input 3 output 1 in G0, E0/E2 6000/4000, 8 GiB and multiplier 1
 * on every card, 8 B/step and 1 step latency on both link kinds, handoff on,
 * no fault); every other case changes only what the GOAL table states.
 */
export function cutSearchExample(id: CutSearchExample): TripleSource {
  const base = id === "CS01-only" ? tripleExample("TR01") : tripleExample("TR04");
  const source: TripleSource = {
    ...base,
    capacities: [...base.capacities],
    multipliers: [...base.multipliers],
    rows: base.rows.map((row) => ({ ...row })),
  };
  switch (id) {
    case "CS01":
    case "CS01-only":
      break;
    case "CS02":
      source.layers = 5;
      break;
    case "CS02-current":
      source.layers = 5;
      source.cut = 3;
      break;
    case "CS03":
      source.window = 1;
      break;
    case "CS04":
      source.cut = 2;
      source.capacities[1] = 1743;
      break;
    case "CS04-fit":
      source.cut = 2;
      source.capacities[1] = 1744;
      break;
    case "CS05":
      source.capacities[1] = 1743;
      source.capacities[5] = 1743;
      break;
    case "CS05-off":
      source.capacities[1] = 1743;
      source.capacities[5] = 1743;
      source.handoff = false;
      break;
    case "CS06":
      source.multipliers[4] = 3;
      break;
    case "CS07":
      source.rows[1].home = 1;
      break;
    case "CS08":
      source.ppBandwidth = 1;
      source.ppLatency = 31;
      break;
    case "CS09":
      source.fault = 192;
      break;
    case "CS09-zero":
      source.fault = 0;
      break;
    case "CS09-mixed":
      source.fault = 192;
      source.capacities[1] = 1743;
      break;
    case "CS10":
      source.fault = 191;
      break;
    case "CS10-half":
      source.fault = 33;
      break;
    case "CS11":
      source.rows[0].output = 2;
      break;
    case "CS11-tail":
      source.rows[0].output = 2;
      source.rows.push({ ...source.rows[1], id: "C", input: 120 });
      break;
    case "CS12":
      return tripleExample("TR12");
  }
  return source;
}
