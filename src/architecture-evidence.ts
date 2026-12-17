import { hasExpandedArchitecture, type ModelProfile, moeResidencyRule } from "./domain.ts";
import { mlaCacheRule } from "./kv-layout.ts";
import { isArchitectureModelId } from "./model-registry.ts";

export const architectureRules = Object.freeze({ weights: moeResidencyRule, cache: mlaCacheRule });
export function isLatentFault(input: unknown) {
  const f = input as { kind?: unknown; field?: unknown } | null | undefined;
  return f?.kind === "metadata-missing" && (f.field === "kvLatentDim" || f.field === "ropeKeyDim");
}
export function architectureSchemaNeeded(
  input: {
    deployment?: { model: string } | null;
    customModels: readonly ModelProfile[];
    faults?: readonly unknown[];
  },
  commandModels: readonly string[] = [],
) {
  return (
    isArchitectureModelId(input.deployment?.model) ||
    commandModels.some(isArchitectureModelId) ||
    input.customModels.some(hasExpandedArchitecture) ||
    (input.faults?.some(isLatentFault) ?? false)
  );
}
