import type { ModelProfile } from "./domain.ts";
import type { Device } from "./workspace.ts";

export type FaultStage =
  | "CONFIG_VALIDATED"
  | "MODEL_METADATA_RESOLVED"
  | "RESOURCE_CHECK_COMPLETED";
type Base = { id: string; target: string; enabled: boolean; duration: "run" };
export type Fault = Base &
  (
    | { kind: "vram-pressure" | "ram-pressure"; bytes: number }
    | { kind: "gpu-unavailable" }
    | {
        kind: "metadata-missing";
        field: "layers" | "kvHeads" | "headDim" | "kvLatentDim" | "ropeKeyDim";
      }
    | { kind: "engine-conflict"; version: string }
  );

export const faultKinds = [
  "vram-pressure",
  "ram-pressure",
  "gpu-unavailable",
  "metadata-missing",
  "engine-conflict",
] as const;
export const faultRule = "offline-faults/1";
export const faultLimit = 8;

export function faultStage(fault: Fault): FaultStage {
  if (fault.kind === "engine-conflict") return "CONFIG_VALIDATED";
  if (fault.kind === "metadata-missing") return "MODEL_METADATA_RESOLVED";
  return "RESOURCE_CHECK_COMPLETED";
}

export function checkFault(fault: Fault, devices: readonly Device[]): void {
  const ident = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
  if (
    !fault ||
    typeof fault !== "object" ||
    !faultKinds.includes(fault.kind) ||
    typeof fault.id !== "string" ||
    !ident.test(fault.id) ||
    typeof fault.target !== "string" ||
    !ident.test(fault.target) ||
    typeof fault.enabled !== "boolean" ||
    fault.duration !== "run"
  )
    throw new Error("Invalid virtual fault");
  const target = devices.find((device) => device.id === fault.target);
  const base = ["id", "target", "enabled", "duration", "kind"];
  let param: string | undefined;
  switch (fault.kind) {
    case "vram-pressure":
    case "ram-pressure":
      param = "bytes";
      if (
        target?.kind !== (fault.kind === "vram-pressure" ? "gpu" : "ram") ||
        !Number.isSafeInteger(fault.bytes) ||
        fault.bytes <= 0
      )
        throw new Error("Pressure requires its matching pool and a positive safe byte count");
      break;
    case "gpu-unavailable":
      if (target?.kind !== "gpu") throw new Error("GPU unavailability requires a GPU target");
      break;
    case "metadata-missing":
      param = "field";
      if (
        target?.kind !== "model" ||
        !["layers", "kvHeads", "headDim", "kvLatentDim", "ropeKeyDim"].includes(fault.field)
      )
        throw new Error("Metadata fault requires a model and a supported field");
      break;
    case "engine-conflict":
      param = "version";
      if (
        target?.kind !== "engine" ||
        typeof fault.version !== "string" ||
        !/^v[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$/.test(fault.version)
      )
        throw new Error("Engine conflict requires an engine and an explicit version");
      break;
  }
  if (Object.keys(fault).some((key) => !base.includes(key) && key !== param))
    throw new Error("Unknown virtual fault field");
}

export type FaultRun = {
  plan: Fault[];
  engineVersion: string;
  targets: {
    engine: string;
    model: string;
    gpu?: string;
    gpuIds?: string[];
    ram: string;
    storage?: string;
  };
};

export function targetFaults(run: FaultRun): Fault[] {
  return run.plan
    .filter(
      (fault) =>
        fault.enabled &&
        ((fault.kind === "vram-pressure" || fault.kind === "gpu-unavailable") && run.targets.gpuIds
          ? run.targets.gpuIds.includes(fault.target)
          : fault.target ===
            (fault.kind === "engine-conflict"
              ? run.targets.engine
              : fault.kind === "metadata-missing"
                ? run.targets.model
                : fault.kind === "ram-pressure"
                  ? run.targets.ram
                  : run.targets.gpu)),
    )
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function withoutFields(
  model: ModelProfile,
  fields: readonly (keyof ModelProfile)[],
): unknown {
  return Object.fromEntries(
    Object.entries(model).filter(([field]) => !fields.includes(field as keyof ModelProfile)),
  );
}

export function makeFault(kind: string, id: string, target: string, parameter?: string): Fault {
  const base = { id, target, duration: "run" as const, enabled: true };
  if (kind === "vram-pressure" || kind === "ram-pressure") {
    if (!parameter || !/^[0-9]+$/.test(parameter))
      throw new Error("Use a positive integer byte count");
    return { ...base, kind, bytes: Number(parameter) };
  }
  if (kind === "metadata-missing") {
    if (
      parameter !== "layers" &&
      parameter !== "kvHeads" &&
      parameter !== "headDim" &&
      parameter !== "kvLatentDim" &&
      parameter !== "ropeKeyDim"
    )
      throw new Error("Expected layers, kvHeads, headDim, kvLatentDim, or ropeKeyDim");
    return { ...base, kind, field: parameter };
  }
  if (kind === "engine-conflict" && parameter !== undefined)
    return { ...base, kind, version: parameter };
  if (kind === "gpu-unavailable" && parameter === undefined) return { ...base, kind };
  throw new Error("Unsupported fault kind or parameter");
}
