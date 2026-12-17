import { type ConfigField, configFields, configRule } from "./config-draft.ts";
import type { DeploymentSettings } from "./deployment.ts";
import { simulationEngineVersions } from "./inference-frameworks.ts";
import { virtualPath } from "./workspace-files.ts";

export type DirectInput = Partial<Record<ConfigField, string | number>>;
type OriginKind = "GUI" | "Shell" | "JSON" | "Modelfile" | "Reference" | "Project v1";
type Entry = {
  field: ConfigField;
  kind: OriginKind;
  location: string;
  input: string | number;
  normalized: string | number;
};
export type ConfigOrigin = { rule: typeof configRule; engineVersion: string; fields: Entry[] };
const explanations: Record<OriginKind, string> = {
  GUI: "Explicit form value",
  Shell: "Explicit simulated Shell input or its modeled default",
  JSON: "Explicit validated JSON member applied after preview",
  Modelfile: "Explicit supported Modelfile directive applied after preview",
  Reference: "Synthetic reference default",
  "Project v1": "Imported effective value; previous source unknown",
};
export function explainConfigOrigin(kind: OriginKind): string {
  return explanations[kind];
}
const kinds: OriginKind[] = ["GUI", "Shell", "JSON", "Modelfile", "Reference", "Project v1"];
type Dict = Record<string, unknown>;
function exact(value: unknown, keys: string[]): Dict {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(value, key))
  )
    throw new Error("Invalid configuration origin fields");
  return value as Dict;
}
function numberValue(value: unknown) {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === "string" && /^\d{1,24}$/.test(value) && Number.isSafeInteger(Number(value)))
    return Number(value);
  throw new Error("Invalid recorded configuration number");
}
function decodeInput(field: ConfigField, value: unknown, kind: OriginKind) {
  if (field === "context" || field === "parallel" || field === "gpuLayers")
    return numberValue(value);
  if (typeof value !== "string" || value.length > 96)
    throw new Error("Invalid recorded configuration input");
  if (field !== "model") return value;
  let id = value;
  if (kind === "JSON" || kind === "Modelfile" || kind === "Shell")
    id = id.replace(/^\/models\//, "");
  if (kind === "Shell" && value.startsWith("/models/")) id = id.replace(/\.gguf$/, "");
  if (kind === "Modelfile" || kind === "Shell") id = id.replace(/:latest$/, "");
  return id;
}
function checkLocation(kind: OriginKind, field: ConfigField, location: unknown): string {
  if (typeof location !== "string" || location.length > 192)
    throw new Error("Invalid configuration origin location");
  if (kind === "JSON" || kind === "Modelfile") {
    const separator = location.lastIndexOf(":");
    const file = location.slice(0, separator),
      member = location.slice(separator + 1);
    if (
      separator < 1 ||
      !file.startsWith("/") ||
      virtualPath(file) !== file ||
      (kind === "JSON"
        ? !file.endsWith(".json") || member !== field
        : !(file.endsWith("/Modelfile") || file.endsWith(".modelfile")) ||
          !/^line [1-9]\d{0,3}$/.test(member) ||
          !["context", "model"].includes(field))
    )
      throw new Error("Invalid virtual configuration origin location");
  } else if (location !== field) throw new Error("Invalid direct configuration origin location");
  return location;
}
export function checkConfigOrigin(value: unknown, settings: DeploymentSettings): ConfigOrigin {
  const root = exact(value, ["rule", "engineVersion", "fields"]);
  const engineVersion = simulationEngineVersions[settings.engine];
  if (
    root.rule !== configRule ||
    root.engineVersion !== engineVersion ||
    !Array.isArray(root.fields) ||
    root.fields.length !== configFields.length
  )
    throw new Error("Invalid configuration origin version or field count");
  const entries = root.fields.map((part, index): Entry => {
    const row = exact(part, ["field", "kind", "location", "input", "normalized"]);
    const field = configFields[index];
    const kind = kinds.find((item) => item === row.kind);
    if (
      row.field !== field ||
      !kind ||
      row.normalized !== settings[field] ||
      decodeInput(field, row.input, kind) !== settings[field]
    )
      throw new Error(`Configuration origin mismatch for ${field}`);
    return {
      field,
      kind,
      location: checkLocation(kind, field, row.location),
      input: row.input as string | number,
      normalized: settings[field],
    };
  });
  return { rule: configRule, engineVersion, fields: entries };
}
export function directConfigOrigin(
  settings: DeploymentSettings,
  kind: OriginKind,
  previous?: ConfigOrigin,
  raw?: DirectInput,
): ConfigOrigin {
  if (
    raw &&
    (typeof raw !== "object" ||
      Array.isArray(raw) ||
      Object.keys(raw).some((key) => !configFields.includes(key as ConfigField)))
  ) {
    throw new Error("Unrecognized configuration origin field");
  }
  return checkConfigOrigin(
    {
      rule: configRule,
      engineVersion: simulationEngineVersions[settings.engine],
      fields: configFields.map((field, index) => {
        const retained = previous?.fields[index];
        if (raw && !Object.hasOwn(raw, field) && retained?.normalized === settings[field])
          return retained;
        return {
          field,
          kind,
          location: field,
          input: raw?.[field] ?? settings[field],
          normalized: settings[field],
        };
      }),
    },
    settings,
  );
}
export function draftConfigOrigin(
  settings: DeploymentSettings,
  previous: ConfigOrigin | undefined,
  path: string,
  fields: readonly { field: ConfigField; input: unknown; source: string }[],
): ConfigOrigin {
  return checkConfigOrigin(
    {
      rule: configRule,
      engineVersion: simulationEngineVersions[settings.engine],
      fields: fields.map(({ field, input, source }, index) =>
        source === "current deployment"
          ? (previous?.fields[index] ?? {
              field,
              kind: "Reference",
              location: field,
              input: settings[field],
              normalized: settings[field],
            })
          : {
              field,
              kind: path.endsWith(".json") ? "JSON" : "Modelfile",
              location: source,
              input,
              normalized: settings[field],
            },
      ),
    },
    settings,
  );
}
