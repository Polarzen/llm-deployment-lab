import {
  analyzeAdapterScratchSensitivity,
  previewAdapterScratchSensitivity,
} from "../src/adapter-scratch-sensitivity.ts";
import { defaultAdapterSequence } from "../src/adapter-sequence.ts";
import { TRANSITION_ORDERS } from "../src/adapter-transition.ts";

const { source, nodes } = defaultAdapterSequence();
const full = { kind: "full" } as const;
const adjacent = { kind: "adjacent", toIndex: 6 } as const;
const atBudget = (capacityBytes: number) => ({
  ...source,
  budget: { capacityBytes, reservedBytes: 0, otherBytes: 0 },
});

type DemoCase = {
  label: string;
  input: typeof source;
  rows: typeof nodes;
  scope: typeof full | typeof adjacent;
  points: number[];
};

const cases: DemoCase[] = [
  { label: "full seven-node path", input: source, rows: nodes, scope: full, points: [0, 320] },
  {
    label: "adjacent original rows 5 → 6",
    input: source,
    rows: nodes,
    scope: adjacent,
    points: [0, 213, 214, 215, 283, 284, 320, 341, 342, 343, 411, 412],
  },
  {
    label: "exact capacity",
    input: atBudget(8_052_547_584),
    rows: nodes,
    scope: adjacent,
    points: [283, 411],
  },
  {
    label: "one byte over",
    input: atBudget(8_053_596_159),
    rows: nodes,
    scope: adjacent,
    points: [284, 412],
  },
  {
    label: "unknown extra forward/backward workspace",
    input: { ...source, plan: { ...source.plan, forwardWorkspaceMiB: null } },
    rows: nodes,
    scope: adjacent,
    points: [283, 284, 411, 412],
  },
  {
    label: "single node, no transition",
    input: source,
    rows: [nodes[5]],
    scope: full,
    points: [0, 16_384],
  },
  {
    label: "32 GiB effective budget, domain capped",
    input: atBudget(32 * 2 ** 30),
    rows: nodes,
    scope: adjacent,
    points: [16_384],
  },
];

for (const { label, input, rows, scope, points } of cases) {
  const analysis = analyzeAdapterScratchSensitivity(input, rows, scope);
  const previews = points.map((scratchMiB) => {
    const result = previewAdapterScratchSensitivity(input, rows, scope, scratchMiB);
    return {
      scratchMiB,
      orders: Object.fromEntries(
        TRANSITION_ORDERS.map((order) => {
          const { maximum, first } = result.paths[order];
          return [order, { maximum, first }];
        }),
      ),
    };
  });
  console.log(JSON.stringify({ label, ...analysis, previews }));
}
