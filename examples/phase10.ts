import { defaultAdapterSequence } from "../src/adapter-sequence.ts";
import { estimateAdapterTransition } from "../src/adapter-transition.ts";

const { source, nodes } = defaultAdapterSequence();
const pair = nodes.slice(4, 6);
const budgetSource = {
  ...source,
  budget: { capacityBytes: 7_755_800_575, reservedBytes: 0, otherBytes: 0 },
};
const cases = [
  ["main: 5 → 6", estimateAdapterTransition(source, pair, 320)],
  ["reverse: 6 → 5", estimateAdapterTransition(source, [...pair].reverse(), 320)],
  ["scratch unknown", estimateAdapterTransition(source, pair, null)],
  ["lower bound proves over", estimateAdapterTransition(budgetSource, pair, null)],
  ["full seven-node path", estimateAdapterTransition(source, nodes, 320)],
] as const;
for (const [label, out] of cases) {
  console.log(
    JSON.stringify({
      label,
      rule: out.ruleId,
      budgetBytes: out.budgetBytes,
      scratchMiB: out.scratchMiB,
      boundaries: out.boundaries.map(({ fromIndex, toIndex, range, orders }) => ({
        fromIndex,
        toIndex,
        range,
        release: {
          bytes: orders["release-first"].peakBytes,
          lower: orders["release-first"].lowerBoundBytes,
          status: orders["release-first"].status,
        },
        acquire: {
          bytes: orders["allocate-first"].peakBytes,
          lower: orders["allocate-first"].lowerBoundBytes,
          status: orders["allocate-first"].status,
        },
      })),
      paths: Object.fromEntries(
        Object.entries(out.paths).map(([order, path]) => [
          order,
          { first: path.first, maximum: path.maximum },
        ]),
      ),
    }),
  );
}
