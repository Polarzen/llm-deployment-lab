import type { Config, ModelProfile } from "./domain.ts";
import { estimateKv, isKvLayout, type KvLayout } from "./kv-layout.ts";
import type { Phase3KvProfile } from "./lab.ts";
import { phase3ResourceRules } from "./resource-evidence.ts";
import { virtualPath } from "./workspace-files.ts";

export type ResourceProfile = {
  rule: typeof phase3ResourceRules;
  kvLayout: KvLayout;
  source: "GUI" | "Shell" | "JSON" | "Reference";
  location: string;
};

export function readResourceProfile(input: unknown): ResourceProfile {
  if (input === null || typeof input !== "object" || Array.isArray(input))
    throw new Error("Invalid resource profile");
  const value = input as Record<string, unknown>;
  if (
    Object.keys(value).length !== 4 ||
    value.rule !== phase3ResourceRules ||
    !isKvLayout(value.kvLayout)
  )
    throw new Error("Unsupported resource rule, layout, or profile fields");
  const source = value.source;
  const location = value.location;
  if (source === "JSON") {
    const virtual =
      typeof location === "string" && location.endsWith(":kvLayout") ? location.slice(0, -9) : "";
    if (!virtual.startsWith("/") || !virtual.endsWith(".json") || virtualPath(virtual) !== virtual)
      throw new Error("Invalid virtual K/V source");
  } else if (
    (source !== "GUI" && source !== "Shell" && source !== "Reference") ||
    location !== "kvLayout"
  )
    throw new Error("Invalid direct K/V source");
  if (typeof location !== "string" || location.length > 192)
    throw new Error("Invalid K/V source location");
  return { rule: phase3ResourceRules, kvLayout: value.kvLayout, source, location };
}

export function toKvProfile(
  profile: ResourceProfile | undefined,
  config: Pick<Config, "context" | "parallel">,
  model: ModelProfile,
): Phase3KvProfile | undefined {
  if (!profile) return;
  if (model.architecture === "mla") throw new RangeError("MLA requires its own compression rule");
  const basis =
    model.id === "dense" || model.id === "gqa" || model.id === "synthetic-mqa"
      ? ("synthetic-equal-width-full-window" as const)
      : ("unverified" as const);
  const layout = profile.kvLayout;
  estimateKv({
    layers: model.layers,
    kvHeads: model.kvHeads,
    headDim: model.headDim,
    context: config.context,
    parallel: config.parallel,
    layout,
    basis,
  });
  return { layout, basis };
}
