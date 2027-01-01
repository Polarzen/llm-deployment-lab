import { cutSearchExample } from "./cut-search-examples.ts";
import type { TripleSource } from "./triple-types.ts";

export const cutWindowExamples = [
  "JW01",
  "JW02",
  "JW03",
  "JW04",
  "JW05",
  "JW06",
  "JW07",
  "JW08",
  "JW09",
  "JW10",
  "JW11",
  "JW12",
  "JW01-single",
  "JW01-wide",
  "JW03-fit",
  "JW04-minus",
  "JW08-off",
  "JW09-zero",
  "JW10-half",
  "JW10-mixed",
] as const;

export type CutWindowExample = (typeof cutWindowExamples)[number];

/** The twenty independent sources specified in the Phase 42 GOAL, §7. */
export function cutWindowExample(id: CutWindowExample): TripleSource {
  switch (id) {
    case "JW02":
      return cutSearchExample("CS02");
    case "JW05":
      return cutSearchExample("CS11-tail");
    case "JW12":
      return cutSearchExample("CS12");
  }

  const source = cutSearchExample("CS01");
  source.rows.push({ ...source.rows[0], id: "C" }, { ...source.rows[0], id: "D" });
  switch (id) {
    case "JW01":
      break;
    case "JW01-single":
      source.layers = 2;
      source.rows.length = 1;
      break;
    case "JW01-wide":
      source.window = 8;
      break;
    case "JW03":
    case "JW03-fit":
      source.cut = 2;
      source.window = 4;
      source.capacities[1] = id === "JW03-fit" ? 1968 : 1967;
      break;
    case "JW04":
    case "JW04-minus":
      source.cut = 2;
      source.rows[0].home = 1;
      source.rows[1].home = 1;
      source.capacities[1] = id === "JW04-minus" ? 1631 : 1632;
      break;
    case "JW06":
      source.multipliers[4] = 3;
      break;
    case "JW07":
      source.ppBandwidth = 1;
      source.ppLatency = 31;
      break;
    case "JW08":
    case "JW08-off":
      source.capacities[1] = 1631;
      source.capacities[5] = 1631;
      source.handoff = id === "JW08";
      break;
    case "JW09":
      source.fault = 316;
      break;
    case "JW09-zero":
      source.fault = 0;
      break;
    case "JW10":
      source.fault = 315;
      break;
    case "JW10-half":
      source.fault = 33;
      break;
    case "JW10-mixed":
      source.fault = 384;
      source.capacities[1] = 1967;
      break;
    case "JW11":
      source.rows[1].home = 1;
      source.rows[3].home = 1;
      break;
  }
  return source;
}
