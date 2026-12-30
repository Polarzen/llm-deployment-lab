import { clusterArray, clusterFields } from "./cluster-source.ts";
import { GiB } from "./domain.ts";
import { routingInteger } from "./instance-routing-source.ts";
import { tensorExpertExample } from "./tensor-expert-examples.ts";
import { compareTensorExpert, observeTensorExpert } from "./tensor-expert-scheduling.ts";
import type { TELayer } from "./tensor-expert-types.ts";
import type { TripleRow, TripleSource } from "./triple-types.ts";

function tripleFields(value: unknown, fields: string[], path: string) {
  const record = clusterFields(value, fields, path);
  const prototype = Object.getPrototypeOf(record);
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    Reflect.ownKeys(record).length !== fields.length ||
    fields.some((field) => {
      const property = Object.getOwnPropertyDescriptor(record, field);
      return !property?.enumerable || !Object.hasOwn(property, "value");
    })
  )
    throw Error(`${path}: invalid fields`);
  return record;
}

function tripleArray<T>(
  value: unknown,
  min: number,
  max: number,
  path: string,
  read: (entry: unknown, path: string) => T,
): T[] {
  const array = clusterArray(value, min, max, path);
  if (Reflect.ownKeys(array).length !== array.length + 1)
    throw Error(`${path}: expected a dense array`);
  return Array.from({ length: array.length }, (_, index) => {
    const field = `${path}[${index}]`;
    const property = Object.getOwnPropertyDescriptor(array, index);
    if (!property || !Object.hasOwn(property, "value")) throw Error(`${field}: expected own entry`);
    return read(property.value, field);
  });
}

export function readTripleSource(value: unknown): TripleSource {
  const input = tripleFields(
    value,
    [
      "rule",
      "layers",
      "cut",
      "window",
      "bandwidth",
      "latency",
      "ppBandwidth",
      "ppLatency",
      "handoff",
      "capacities",
      "multipliers",
      "rows",
      "fault",
    ],
    "triple",
  );
  if (input.rule !== "triple-v1") throw Error("triple.rule: unsupported rule");
  if (typeof input.handoff !== "boolean") throw Error("triple.handoff: expected boolean");
  const layers = routingInteger(input.layers, 2, 16, "triple.layers");
  const ids = new Set<string>();
  return {
    rule: input.rule,
    layers,
    cut: routingInteger(input.cut, 1, layers - 1, "triple.cut"),
    window: routingInteger(input.window, 1, 8, "triple.window"),
    bandwidth: routingInteger(input.bandwidth, 1, 65536, "triple.bandwidth"),
    latency: routingInteger(input.latency, 0, 64, "triple.latency"),
    ppBandwidth: routingInteger(input.ppBandwidth, 1, 65536, "triple.ppBandwidth"),
    ppLatency: routingInteger(input.ppLatency, 0, 64, "triple.ppLatency"),
    handoff: input.handoff,
    capacities: tripleArray(input.capacities, 8, 8, "triple.capacities", (entry, path) =>
      routingInteger(entry, 0, 8 * GiB, path),
    ),
    multipliers: tripleArray(input.multipliers, 8, 8, "triple.multipliers", (entry, path) =>
      routingInteger(entry, 1, 8, path),
    ),
    rows: tripleArray(input.rows, 1, 8, "triple.rows", (entry, path) => {
      const row = tripleFields(
        entry,
        ["id", "home", "input", "output", "first", "second", "weight"],
        path,
      );
      const { id } = row;
      if (typeof id !== "string" || !/^[A-Z][A-Z0-9]{0,7}$/.test(id))
        throw Error(`${path}.id: invalid ID`);
      if (ids.has(id)) throw Error(`${path}.id: duplicate ID`);
      ids.add(id);
      const first = routingInteger(row.first, 0, 3, `${path}.first`);
      const second = routingInteger(row.second, 0, 3, `${path}.second`);
      if (first === second) throw Error(`${path}.second: must differ from first`);
      return {
        id,
        home: routingInteger(row.home, 0, 1, `${path}.home`),
        input: routingInteger(row.input, 1, 120, `${path}.input`),
        output: routingInteger(row.output, 1, 8, `${path}.output`),
        first,
        second,
        weight: routingInteger(row.weight, 1, 9999, `${path}.weight`),
      };
    }),
    fault: input.fault === null ? null : routingInteger(input.fault, 0, 1e12, "triple.fault"),
  };
}

export function tripleLayer(source: TripleSource, row: TripleRow, stage: number): TELayer {
  const firstRank = 4 * routingInteger(stage, 0, 1, "triple.stage");
  const fixture = tensorExpertExample("TE01");
  const { settings } = fixture.expert;
  const { node, gpu } = settings.members[2 * row.home];
  settings.requests = [
    {
      id: row.id,
      home: { node, gpu },
      arrivalStep: 0,
      inputTokens: row.input,
      outputTokens: 1,
      choices: [
        { expert: row.first, weight: row.weight },
        { expert: row.second, weight: 10000 - row.weight },
      ],
    },
  ];
  for (const link of settings.links) {
    link.bandwidth = source.bandwidth;
    link.latency = source.latency;
  }
  for (const [rank, member] of settings.members.entries()) {
    member.multiplier = source.multipliers[firstRank + rank];
  }

  const compared = compareTensorExpert(fixture);
  return observeTensorExpert(compared.source, compared.runs[1], 1, 1);
}
