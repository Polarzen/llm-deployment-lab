import {
  ADAPTER_ASSUMPTIONS,
  ADAPTER_MEMORY_RULE,
  ADAPTER_QUANTIZATION_RULE,
  compareAdapterMemory,
  DEFAULT_ADAPTER_BUDGET,
  defaultAdapterPlan,
  estimateAdapterMemory,
  findMaxMicroBatch,
} from "../src/adapter-memory.ts";

const layoutId = "wide-gqa-v1";
const budget = DEFAULT_ADAPTER_BUDGET;
const lora = defaultAdapterPlan(layoutId, "lora");
const qlora = defaultAdapterPlan(layoutId, "qlora");
const left = estimateAdapterMemory(layoutId, lora, budget);
const right = estimateAdapterMemory(layoutId, qlora, budget);
const run = { ...qlora, sequenceLength: 4096, microBatch: 4 };
let invalidInput: string | null = null;
try {
  estimateAdapterMemory(layoutId, { ...qlora, rank: 0 }, budget);
} catch (error) {
  if (!(error instanceof Error)) throw error;
  invalidInput = error.message;
}
console.log(
  JSON.stringify(
    {
      layoutId,
      rules: [ADAPTER_MEMORY_RULE, ADAPTER_QUANTIZATION_RULE],
      unit: "bytes",
      assumptions: ADAPTER_ASSUMPTIONS,
      left,
      right,
      differences: compareAdapterMemory(left, right),
      layerwise: findMaxMicroBatch(layoutId, run, budget),
      segment4: findMaxMicroBatch(layoutId, { ...run, activation: "segment4" }, budget),
      unknownWorkspace: estimateAdapterMemory(
        layoutId,
        { ...qlora, forwardWorkspaceMiB: null },
        budget,
      ),
      invalidInput,
    },
    null,
    2,
  ),
);
