import {
  analyzeAdapterCapacity,
  inspectAdapterCapacityLowerBound,
  verifyAdapterCapacity,
} from "../src/adapter-capacity.ts";
import { defaultAdapterSequence } from "../src/adapter-sequence.ts";
import { TRANSITION_ORDERS } from "../src/adapter-transition.ts";

const { source, nodes } = defaultAdapterSequence();
const full = { kind: "full" } as const,
  adjacent = { kind: "adjacent", toIndex: 6 } as const;
for (const [scope, scratchMiB] of [
  [full, 320],
  [adjacent, 320],
  [adjacent, null],
] as const) {
  const result = analyzeAdapterCapacity(source, nodes, scratchMiB, scope);
  console.log(
    JSON.stringify(
      {
        simulation: result.ruleId,
        scope,
        scratchMiB,
        budget: result.budget,
        orders: result.orders,
      },
      null,
      2,
    ),
  );
}
for (const order of TRANSITION_ORDERS) {
  console.log(
    JSON.stringify(
      {
        order,
        lowerBoundEvidence: inspectAdapterCapacityLowerBound(source, nodes, null, adjacent, order),
      },
      null,
      2,
    ),
  );
  const results = verifyAdapterCapacity(source, nodes, 320, adjacent, order);
  console.log(JSON.stringify({ order, replay: results }, null, 2));
}
const atUpper = {
  ...source,
  budget: { capacityBytes: 137_438_953_472, reservedBytes: 129_458_757_632, otherBytes: 0 },
};
const above = {
  ...atUpper,
  budget: { ...atUpper.budget, reservedBytes: atUpper.budget.reservedBytes + 1 },
};
for (const value of [atUpper, above]) {
  console.log(
    JSON.stringify(
      {
        domain: analyzeAdapterCapacity(value, [nodes[5]], null).orders["release-first"],
        unknown: analyzeAdapterCapacity(value, nodes, null, adjacent).orders["release-first"],
      },
      null,
      2,
    ),
  );
}
