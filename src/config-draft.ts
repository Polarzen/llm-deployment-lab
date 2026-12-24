import { assertSettings, type DeploymentSettings, simulateDeployment } from "./deployment.ts";
import { isKvLayout, type KvLayout } from "./kv-layout.ts";
import { isArchitectureModelId } from "./model-registry.ts";
import { phase3ResourceRules } from "./resource-evidence.ts";
import { readResourceProfile } from "./resource-profile.ts";
import type { WorkspaceSnapshot } from "./workspace.ts";
import { virtualPath, virtualRead } from "./workspace-files.ts";

export const configRule = "offline-config/1";

import {
  framework,
  isFrameworkId,
  isNewEngine,
  isSimulationEngine,
  simulationEngineVersions,
} from "./inference-frameworks.ts";

export type ConfigField =
  | "engine"
  | "model"
  | "context"
  | "parallel"
  | "gpuLayers"
  | "precision"
  | "sharedPrefixTokens";
export const configFields: readonly ConfigField[] = [
  "engine",
  "model",
  "context",
  "parallel",
  "gpuLayers",
  "precision",
];
type Field = ConfigField;
const fields: readonly ConfigField[] = [...configFields, "sharedPrefixTokens"];
type Category =
  | "INVALID"
  | "UNKNOWN_ARGUMENT"
  | "UNMODELED_ARGUMENT"
  | "UNSUPPORTED_VERSION"
  | "CONFLICT";
export class ConfigError extends Error {
  readonly code: Category;
  readonly at: string;
  constructor(code: Category, at: string, message: string) {
    super(message);
    this.code = code;
    this.at = at;
  }
}
function reject(code: Category, at: string, message: string): never {
  throw new ConfigError(code, at, message);
}

export function readStrictJson(
  source: string,
  byteLimit = 8192,
  depthLimit = 12,
  plainTopLevel?: ConfigField,
): unknown {
  if (new TextEncoder().encode(source).length > byteLimit)
    reject("INVALID", "document", `JSON exceeds ${byteLimit} UTF-8 bytes`);
  let i = 0;
  const space = () => {
    while (i < source.length && /[ \t\n\r]/.test(source[i])) i++;
  };
  const error = () =>
    reject("INVALID", `line ${source.slice(0, i).split("\n").length}`, "Invalid JSON");
  // biome-ignore lint/suspicious/noControlCharactersInRegex: JSON string grammar excludes literal C0 controls.
  const token = /"(?:[^"\\\u0000-\u001F]|\\(?:["\\/bfnrt]|u[0-9A-Fa-f]{4}))*"/y;
  const scalar = /(?:null|true|false|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/y;
  function stringToken(): string {
    token.lastIndex = i;
    const match = token.exec(source);
    if (!match) return error();
    i = token.lastIndex;
    return JSON.parse(match[0]);
  }
  function value(depth: number): void {
    if (depth > depthLimit) reject("INVALID", "document", "JSON nesting limit exceeded");
    space();
    const start = source[i];
    if (start === "{" || start === "[") {
      const end = start === "{" ? "}" : "]";
      const seen = new Set<string>();
      i++;
      space();
      if (source[i] === end) {
        i++;
        return;
      }
      while (i < source.length) {
        space();
        let plain = false;
        if (start === "{") {
          const key = stringToken();
          if (seen.has(key))
            reject(
              "CONFLICT",
              `line ${source.slice(0, i).split("\n").length}`,
              `Duplicate JSON member: ${JSON.stringify(key)}`,
            );
          seen.add(key);
          space();
          if (source[i++] !== ":") error();
          plain = depth === 0 && key === plainTopLevel;
        }
        space();
        const valueStart = i;
        value(depth + 1);
        if (plain && !/^\d+$/.test(source.slice(valueStart, i)))
          reject("INVALID", plainTopLevel!, "Expected a non-negative decimal integer");
        space();
        if (source[i] === end) {
          i++;
          return;
        }
        if (source[i++] !== ",") error();
      }
      error();
    } else if (start === '"') {
      stringToken();
    } else {
      scalar.lastIndex = i;
      if (!scalar.exec(source)) error();
      i = scalar.lastIndex;
    }
  }
  value(0);
  space();
  if (i !== source.length) error();
  return JSON.parse(source);
}

function virtualModel(input: string, format: "alias" | "gguf"): string {
  const matcher =
    format === "gguf"
      ? /^\/models\/([a-z0-9][a-z0-9.-]{0,79})\.gguf$/
      : /^(?:\/models\/)?([a-z0-9][a-z0-9.-]{0,79})$/;
  const id = matcher.exec(input)?.[1];
  if (!id || id.includes(".."))
    reject("INVALID", "model", "Expected a registered virtual model reference");
  return id;
}

function whole(raw: string, field: string, min: number): number {
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < min)
    reject("INVALID", field, `Expected a safe integer of at least ${min}`);
  return n;
}

const llamaFlags = new Map<string, "model" | "context" | "gpuLayers">([
  ["-m", "model"],
  ["--model", "model"],
  ["-c", "context"],
  ["--ctx-size", "context"],
  ["-ngl", "gpuLayers"],
  ["--gpu-layers", "gpuLayers"],
  ["--n-gpu-layers", "gpuLayers"],
]);
const ollamaModeled = new Set(["list", "show", "run", "ps", "stop"]);
const ollamaUnmodeled = new Set([
  "serve",
  "pull",
  "push",
  "create",
  "cp",
  "rm",
  "signin",
  "signout",
]);
const ollamaRunFlags = new Set([
  "--keepalive",
  "--format",
  "--think",
  "--hidethinking",
  "--nowordwrap",
  "--insecure",
]);
export function parseOllamaCommand(tokens: string[]) {
  const [action, model, ...extra] = tokens;
  if (!action) reject("INVALID", "ollama", "A virtual command is required");
  if (ollamaUnmodeled.has(action))
    reject(
      "UNMODELED_ARGUMENT",
      action,
      action === "pull"
        ? "Model downloads are disabled in Simulation"
        : "Outside the offline virtual service profile",
    );
  if (!ollamaModeled.has(action))
    reject("UNKNOWN_ARGUMENT", action, "Unknown virtual Ollama command");
  const flags = tokens.slice(1).filter((token) => token.startsWith("-"));
  const unique = new Set<string>();
  for (const flag of flags) {
    if (unique.has(flag)) reject("CONFLICT", flag, "Repeat options are not accepted");
    unique.add(flag);
  }
  if (flags.length) {
    if (action === "run" && ollamaRunFlags.has(flags[0]))
      reject(
        "UNMODELED_ARGUMENT",
        flags[0],
        "This upstream option is outside the deployment simulation",
      );
    reject("UNKNOWN_ARGUMENT", flags[0], "Unknown option for this virtual command");
  }
  if (action === "list" || action === "ps") {
    if (model !== undefined) reject("INVALID", action, "Expected no arguments");
    return { action, model: undefined, rawModel: undefined };
  }
  if (!model) reject("INVALID", action, "A registered virtual model alias is required");
  if (extra.length)
    reject(
      action === "run" ? "UNMODELED_ARGUMENT" : "INVALID",
      action,
      action === "run" ? "Inference prompts are not modeled" : "Expected exactly one model alias",
    );
  if (!/^[a-z0-9][a-z0-9.-]{0,79}(?::latest)?$/.test(model))
    reject("INVALID", action, "Use a local virtual alias, optionally with :latest");
  return { action, model: model.replace(/:latest$/, ""), rawModel: model };
}

export function parseLlamaCommand(args: string[]) {
  const seen = new Set<Field>();
  let model: string | undefined;
  let context: number | undefined;
  let gpuLayers: number | undefined;
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    const field = llamaFlags.get(flag);
    if (!field) {
      if (["--parallel", "-np", "--batch-size", "-b", "--host", "--port"].includes(flag))
        reject("UNMODELED_ARGUMENT", flag, "Outside the offline simulation command profile");
      reject("UNKNOWN_ARGUMENT", flag, "Unknown llama-server flag");
    }
    if (seen.has(field)) reject("CONFLICT", flag, `Duplicate llama-server field: ${field}`);
    seen.add(field);
    const raw = args[i + 1];
    if (raw === undefined) reject("INVALID", flag, "Missing flag value");
    if (field === "model") model = virtualModel(raw, "gguf");
    if (field === "context") {
      if (raw === "0") reject("UNMODELED_ARGUMENT", flag, "Model-derived context is not modeled");
      context = whole(raw, flag, 1);
    }
    if (field === "gpuLayers") {
      if (["auto", "all"].includes(raw))
        reject("UNMODELED_ARGUMENT", flag, "Use an explicit layer count");
      gpuLayers = whole(raw, flag, 0);
    }
  }
  if (model === undefined || context === undefined || gpuLayers === undefined)
    reject("INVALID", "llama-server", "Explicit model, context, and GPU layer flags are required");
  return { engine: "llama.cpp" as const, model, context, gpuLayers, parallel: 1 };
}

type Edit = {
  field: Field;
  input: unknown;
  normalized: DeploymentSettings[Field];
  location: string;
};
function parseDraft(
  source: string,
  path: string,
  base: DeploymentSettings,
): { edits: Edit[]; kvLayout?: KvLayout } {
  if (path.endsWith(".json")) {
    const raw = readStrictJson(source, 8192, 12, "sharedPrefixTokens");
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      reject("INVALID", path, "Expected a JSON object");
    const obj = raw as Record<string, unknown>;
    for (const field of Object.keys(obj))
      if (field !== "engineVersion" && field !== "kvLayout" && !fields.includes(field as Field))
        reject("UNKNOWN_ARGUMENT", field, "Unknown simulation config field");
    const engine = Object.hasOwn(obj, "engine") ? obj.engine : base.engine;
    if (!isSimulationEngine(engine))
      reject(
        "INVALID",
        "engine",
        isFrameworkId(engine)
          ? `${framework(engine).label} is reference-only`
          : "Unsupported simulated framework",
      );
    if (
      Object.hasOwn(obj, "engineVersion") &&
      obj.engineVersion !== simulationEngineVersions[engine]
    )
      reject(
        "UNSUPPORTED_VERSION",
        "engineVersion",
        `Supported reference: ${simulationEngineVersions[engine]}`,
      );
    const edits: Edit[] = [];
    for (const field of fields) {
      if (!Object.hasOwn(obj, field)) continue;
      const input = obj[field];
      let normalized: Exclude<DeploymentSettings[Field], undefined>;
      if (field === "model") {
        if (typeof input !== "string")
          reject("INVALID", field, "Expected a virtual model reference");
        normalized = isArchitectureModelId(input) ? input : virtualModel(input, "alias");
      } else if (field === "engine") normalized = engine;
      else if (field === "precision") {
        if (input !== "fp16" && input !== "int8") reject("INVALID", field, "Expected fp16 or int8");
        normalized = input;
      } else {
        if (typeof input !== "number" || !Number.isSafeInteger(input))
          reject("INVALID", field, "Expected a JSON safe integer");
        normalized = input;
      }
      edits.push({ field, input, normalized, location: field });
    }
    let kvLayout: KvLayout | undefined;
    if (Object.hasOwn(obj, "kvLayout")) {
      if (!isKvLayout(obj.kvLayout))
        reject("INVALID", "kvLayout", "Unsupported simulated K/V layout");
      kvLayout = obj.kvLayout;
    }
    if (!edits.length && !kvLayout)
      reject("INVALID", path, "Specify at least one configuration field");
    return { edits, kvLayout };
  }
  if (path.split("/").at(-1) !== "Modelfile" && !path.endsWith(".modelfile"))
    reject("INVALID", path, "Expected a .json, Modelfile, or .modelfile virtual file");
  if (base.engine !== "ollama")
    reject("CONFLICT", path, "Select the Ollama simulation profile first");
  const edits: Edit[] = [];
  const seen = new Set<Field>();
  for (const [index, raw] of source.split("\n").entries()) {
    if (!raw.trim() || raw.trimStart().startsWith("#")) continue;
    const at = `line ${index + 1}`;
    const words = raw.trim().split(/[ \t]+/);
    const [directive, key, rawValue] = words;
    const field =
      directive === "FROM"
        ? "model"
        : directive === "PARAMETER" && key === "num_ctx"
          ? "context"
          : undefined;
    if (!field) {
      if (
        ["PARAMETER", "TEMPLATE", "SYSTEM", "ADAPTER", "LICENSE", "MESSAGE", "REQUIRES"].includes(
          directive,
        )
      )
        reject(
          "UNMODELED_ARGUMENT",
          at,
          "Instruction is outside the supported virtual FROM/num_ctx subset",
        );
      reject("UNKNOWN_ARGUMENT", at, "Unknown virtual Modelfile instruction");
    }
    if (seen.has(field)) reject("CONFLICT", at, `Duplicate Modelfile field: ${field}`);
    seen.add(field);
    if (words.length !== (field === "model" ? 2 : 3))
      reject("INVALID", at, "Invalid Modelfile argument count");
    const input = field === "model" ? key : rawValue;
    edits.push({
      field,
      input,
      normalized:
        field === "model"
          ? virtualModel(input.replace(/:latest$/, ""), "alias")
          : whole(input, at, 1),
      location: at,
    });
  }
  if (!seen.has("model")) reject("INVALID", path, "An explicit virtual FROM is required");
  return { edits };
}

function measure(state: WorkspaceSnapshot, settings: DeploymentSettings): object {
  try {
    const run = simulateDeployment(state, settings);
    return {
      status: run.status,
      ...(isNewEngine(settings.engine)
        ? {
            engine: settings.engine,
            rule: framework(settings.engine).rule,
            engineVersion: framework(settings.engine).version,
            kv: run.events.find((e) => e.type === "KV_CACHE_ESTIMATED")?.diagnostic.inputs ?? null,
          }
        : {}),
      resourceCheck:
        run.events.find((event) => event.type === "RESOURCE_CHECK_COMPLETED")?.diagnostic?.inputs ??
        null,
    };
  } catch (cause) {
    return {
      status: "Unknown",
      reason: cause instanceof Error ? cause.message : "Unable to calculate",
    };
  }
}

export function previewConfig(state: WorkspaceSnapshot, rawPath: string) {
  const path = virtualPath(rawPath);
  const plan = state.deployment;
  if (!plan) reject("INVALID", path, "Configure a virtual deployment first");
  const before: DeploymentSettings = {
    engineDeviceId: plan.engineDeviceId,
    modelDeviceId: plan.modelDeviceId,
    engine: plan.engine,
    model: plan.model,
    context: plan.context,
    parallel: plan.parallel,
    ...(plan.sharedPrefixTokens ? { sharedPrefixTokens: plan.sharedPrefixTokens } : {}),
    ...(plan.gpuPlacement ? { gpuPlacement: plan.gpuPlacement } : {}),
    gpuLayers: plan.gpuLayers,
    precision: plan.precision,
  };
  const { edits, kvLayout } = parseDraft(virtualRead(state.files, path), path, before);
  const resourceProfile = kvLayout
    ? readResourceProfile({
        rule: phase3ResourceRules,
        kvLayout,
        source: "JSON",
        location: `${path}:kvLayout`,
      })
    : state.resourceProfile;
  const settings: DeploymentSettings = {
    ...before,
    ...Object.fromEntries(edits.map(({ field, normalized }) => [field, normalized])),
  };
  try {
    assertSettings(settings, state.customModels, resourceProfile);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "Invalid configuration";
    const field = [...fields, "kvLayout"].find(
      (key) => message.startsWith(key + ":") || message.startsWith(key + " "),
    );
    reject("INVALID", field ?? path, message);
  }
  const mayApply = plan.status === "idle" || plan.status === "failed";
  return {
    path,
    revision: state.revision,
    mayApply,
    rule: configRule,
    engineVersion: simulationEngineVersions[settings.engine],
    affectedService: { id: plan.engineDeviceId, status: plan.status },
    settings,
    ...(resourceProfile ? { resourceProfile } : {}),
    ...(kvLayout
      ? {
          resourceDiff: {
            before: state.resourceProfile?.kvLayout ?? "f16-f16",
            normalized: kvLayout,
            source: resourceProfile?.location,
            rule: phase3ResourceRules,
          },
        }
      : {}),
    fields: fields
      .filter(
        (field) =>
          field !== "sharedPrefixTokens" ||
          before.sharedPrefixTokens ||
          settings.sharedPrefixTokens ||
          edits.some((edit) => edit.field === field),
      )
      .map((field) => {
        const edit = edits.find((entry) => entry.field === field);
        return {
          field,
          before: before[field] ?? 0,
          normalized: settings[field] ?? 0,
          input: edit?.input ?? before[field] ?? 0,
          source: edit ? `${path}:${edit.location}` : "current deployment",
          reason: edit ? "Explicit virtual draft value" : "Unspecified; keep current value",
        };
      }),
    resources: mayApply
      ? { before: measure(state, before), after: measure({ ...state, resourceProfile }, settings) }
      : { status: "Unknown", reason: "Stop the active simulation before estimating a fresh run" },
  };
}
