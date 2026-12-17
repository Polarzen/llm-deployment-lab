import { architectureRules } from "./architecture-evidence.ts";
import { readStrictJson } from "./config-draft.ts";
import { type Experiment, projectWriteSchema, type ScenarioId } from "./experiment.ts";
import { sharedPrefixRule } from "./shared-prefix.ts";

export { projectWriteSchema } from "./experiment.ts";

import { inferenceRules, isNewEngine } from "./inference-frameworks.ts";
import { isKvLayout, type KvLayout } from "./kv-layout.ts";
import { phase3ResourceRules, resourceRules } from "./resource-evidence.ts";
import type { WorkspaceSnapshot } from "./workspace.ts";

export const planLimit = 16 * 1024;
export const pointLimit = 64;
export const axes = ["context", "parallel", "gpuLayers"] as const;
export type SweepAxis = (typeof axes)[number];
export type SweepPlan = {
  kind: "llmlab-sweep";
  version: 1 | 2 | 3 | 4;
  projectSchema: 1 | 2 | 3 | 4 | 5 | 6;
  sharedPrefixRule?: typeof sharedPrefixRule;
  sharedPrefixTokens?: number;
  architectureRules?: typeof architectureRules;
  scene: ScenarioId;
  resourceRule:
    | typeof resourceRules
    | typeof phase3ResourceRules
    | (typeof inferenceRules)[keyof typeof inferenceRules];
  kvLayout: KvLayout;
  axis: SweepAxis;
  values: number[];
  budget: { maxPoints: number };
};

const keys = [
  "kind",
  "version",
  "projectSchema",
  "scene",
  "resourceRule",
  "kvLayout",
  "axis",
  "values",
  "budget",
];
function exact(raw: unknown, expected: string[], at: string): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error(`${at}: expected an object`);
  if (
    Object.keys(raw).length !== expected.length ||
    expected.some((key) => !Object.hasOwn(raw, key))
  )
    throw new Error(`${at}: expected exactly ${expected.join(", ")}`);
  return raw as Record<string, unknown>;
}
function whole(raw: unknown, min: number, max: number, at: string): number {
  if (
    typeof raw !== "number" ||
    !Number.isSafeInteger(raw) ||
    Object.is(raw, -0) ||
    raw < min ||
    raw > max
  )
    throw new Error(`${at}: expected a safe integer in ${min}–${max}`);
  return raw;
}
export function readSweepPlan(text: string): SweepPlan {
  const input = readStrictJson(text, planLimit, 8) as { version?: unknown } | null;
  const row = exact(
    input,
    input?.version === 4
      ? [...keys, "architectureRules", "sharedPrefixRule", "sharedPrefixTokens"]
      : input?.version === 3
        ? [...keys, "architectureRules"]
        : keys,
    "plan",
  );
  // readStrictJson establishes valid JSON first. Skip complete string tokens
  // while checking the grammar of numeric literals (no rounding or exponents).
  const tokens = /"(?:\\[\s\S]|[^"\\])*"|-?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?/g;
  for (const [token] of text.matchAll(tokens)) {
    if (token[0] !== '"' && /[.Ee]/.test(token))
      throw new Error("plan: decimal and exponent numeric literals are not allowed");
  }
  const { kind, version, projectSchema, scene, resourceRule, kvLayout, axis } = row;
  if (kind !== "llmlab-sweep") throw new Error("kind: expected llmlab-sweep");
  if (version !== 1 && version !== 2 && version !== 3 && version !== 4)
    throw new Error("version: expected 1, 2 or 3");
  if (
    projectSchema !== 1 &&
    projectSchema !== 2 &&
    projectSchema !== 3 &&
    projectSchema !== 4 &&
    projectSchema !== 5 &&
    projectSchema !== 6
  )
    throw new Error("projectSchema: expected 1, 2, 3, 4 or 5");
  if (version !== (projectSchema === 6 ? 4 : projectSchema === 5 ? 3 : projectSchema === 4 ? 2 : 1))
    throw new Error(
      "version: Phase 16 plans require projectSchema 4; Phase 17 plans require projectSchema 5",
    );
  if (version >= 3) {
    const rules = exact(row.architectureRules, Object.keys(architectureRules), "architectureRules");
    if (rules.weights !== architectureRules.weights || rules.cache !== architectureRules.cache)
      throw new Error("architectureRules: unsupported rule reference");
  }
  if (scene !== "A" && scene !== "B") throw new Error("scene: expected A or B");
  const modernRule = resourceRule === inferenceRules.vllm || resourceRule === inferenceRules.sglang;
  const prefix =
    version === 4
      ? whole(row.sharedPrefixTokens, 0, Number.MAX_SAFE_INTEGER, "sharedPrefixTokens")
      : 0;
  if (version === 4 && (row.sharedPrefixRule !== sharedPrefixRule || (prefix > 0 && !modernRule)))
    throw new Error("sharedPrefixRule: unsupported rule or framework");
  if (
    resourceRule !== resourceRules &&
    resourceRule !== phase3ResourceRules &&
    !(version >= 2 && modernRule)
  )
    throw new Error("resourceRule: unsupported rule");
  if (
    !isKvLayout(kvLayout) ||
    ((resourceRule === resourceRules || modernRule) && kvLayout !== "f16-f16")
  )
    throw new Error("kvLayout: unsupported layout for resourceRule");
  if (axis !== "context" && axis !== "parallel" && axis !== "gpuLayers")
    throw new Error("axis: expected context, parallel or gpuLayers");
  const maxPoints = whole(
    exact(row.budget, ["maxPoints"], "budget").maxPoints,
    1,
    pointLimit,
    "budget.maxPoints",
  );
  if (!Array.isArray(row.values) || row.values.length < 1 || row.values.length > pointLimit)
    throw new Error("values: expected 1–64 explicit points");
  if (row.values.length > maxPoints)
    throw new Error("values: number of points exceeds budget.maxPoints");
  const seen = new Set<number>();
  const values = row.values.map((raw, index) => {
    const at = `values[${index}]`;
    const value = whole(raw, axis === "gpuLayers" ? 0 : 1, Number.MAX_SAFE_INTEGER, at);
    if (seen.has(value)) throw new Error(`${at}: duplicate value`);
    seen.add(value);
    return value;
  });
  return {
    kind,
    version,
    projectSchema,
    ...(version >= 3 ? { architectureRules } : {}),
    ...(version === 4 ? { sharedPrefixRule, sharedPrefixTokens: prefix } : {}),
    scene,
    resourceRule,
    kvLayout,
    axis,
    values,
    budget: { maxPoints },
  };
}

export function sweepPlanText(plan: SweepPlan) {
  return `${JSON.stringify(plan, null, 2)}\n`;
}

export function planRules(state: WorkspaceSnapshot): Pick<SweepPlan, "resourceRule" | "kvLayout"> {
  return {
    resourceRule: isNewEngine(state.deployment?.engine)
      ? inferenceRules[state.deployment.engine]
      : (state.resourceProfile?.rule ?? resourceRules),
    kvLayout: state.resourceProfile?.kvLayout ?? ("f16-f16" as const),
  };
}

export function sourceProjectSchema(project: Experiment): SweepPlan["projectSchema"] {
  return project.sourceSchema ?? projectWriteSchema(project);
}

export function parseSweepValues(raw: string): number[] {
  if (new TextEncoder().encode(raw).length > planLimit)
    throw new Error("values: input exceeds plan limit");
  return raw
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((item, index) => {
      if (!/^\d+$/.test(item)) throw new Error(`values[${index}]: expected digits`);
      return whole(Number(item), 0, Number.MAX_SAFE_INTEGER, `values[${index}]`);
    });
}
