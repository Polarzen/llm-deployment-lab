import { defaultAdapterPlan } from "../src/adapter-memory.ts";
import {
  adapterSequenceNodeFromPlan,
  createAdapterSequenceSource,
  defaultAdapterSequence,
  estimateAdapterSequence,
} from "../src/adapter-sequence.ts";

const { source, nodes } = defaultAdapterSequence();
const layoutId = source.layoutId;
const lora = defaultAdapterPlan(layoutId, "lora");
const largeUpdate = createAdapterSequenceSource(
  layoutId,
  { ...source.plan, updateWorkspaceMiB: 2048 },
  source.budget,
);
const reports = {
  unit: "bytes",
  default: estimateAdapterSequence(source, nodes),
  earlyUnknown: estimateAdapterSequence(
    source,
    nodes.map((node, i) => (i === 1 ? { ...node, activation: null } : node)),
  ),
  lowerBoundOver: estimateAdapterSequence(
    createAdapterSequenceSource(layoutId, lora, source.budget),
    [{ ...adapterSequenceNodeFromPlan(lora), activation: null }],
  ),
  stageSwitch: estimateAdapterSequence(largeUpdate, nodes.slice(2, 4)),
};
console.log(JSON.stringify(reports, null, 2));
