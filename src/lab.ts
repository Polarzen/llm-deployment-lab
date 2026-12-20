import {
  type Config,
  defaultConfig,
  expertParameters,
  kvBytes,
  type ModelProfile,
  models,
  parseModel,
  validate,
  weightBytes,
} from "./domain.ts";
import {
  type Fault,
  type FaultRun,
  faultRule,
  faultStage,
  targetFaults,
  withoutFields,
} from "./faults.ts";
import type { ShardingInput } from "./gpu-sharding.ts";
import { framework, frameworkKv, type NewEngine, tokenBudget } from "./inference-frameworks.ts";
import { estimateKv, type KvEvidenceBasis, type KvLayout } from "./kv-layout.ts";
import { type CapacityCheck, checkResources } from "./resource-check.ts";
import type { ByteEvidence } from "./resource-evidence.ts";
import { VirtualFileSystem } from "./vfs.ts";

function invariant(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

type ResourceBytes = { gpu: number; ram: number };
export type Phase3KvProfile = { layout: KvLayout; basis: KvEvidenceBasis };

export interface SimulationState {
  status: "idle" | "deploying" | "ready" | "failed";
  model: ModelProfile | null;
  weightBytes: number | null;
  kvBytes: number | null;
  capacity: CapacityCheck | null;
  allocatedBytes: ResourceBytes;
}

type Stage =
  | "CONFIG_VALIDATED"
  | "MODEL_METADATA_RESOLVED"
  | "WEIGHTS_MEMORY_ESTIMATED"
  | "KV_CACHE_ESTIMATED"
  | "RESOURCE_CHECK_COMPLETED"
  | "SIMULATED_SERVICE_READY"
  | "GPU_MEMORY_EXCEEDED"
  | "SYSTEM_MEMORY_EXCEEDED"
  | "STORAGE_CAPACITY_EXCEEDED"
  | "FAULT_APPLIED"
  | "GPU_DEVICE_UNAVAILABLE"
  | "MODEL_METADATA_MISSING"
  | "ENGINE_PROFILE_CONFLICT";

type Diagnostic = {
  category: "Exact Metadata" | "Analytical Estimate";
  rule: string;
  inputs: object;
  assumptions?: string[];
  unknowns?: string[];
};

export interface SimulationEvent {
  mode: "Simulation";
  id: number;
  timestamp: number;
  source: "simulation-engine";
  target: string;
  type: Stage;
  before: SimulationState;
  after: SimulationState;
  diagnostic: Diagnostic;
}

function initialState(): SimulationState {
  return {
    status: "idle",
    model: null,
    weightBytes: null,
    kvBytes: null,
    capacity: null,
    allocatedBytes: { gpu: 0, ram: 0 },
  };
}

function validatedSnapshot(
  config: Config,
  catalog: readonly ModelProfile[],
  engine: NewEngine | undefined,
): Config {
  const snapshot = structuredClone(config);
  validate(snapshot, catalog);
  invariant(
    !snapshot.sharedPrefixTokens || engine === "sglang" || engine === "vllm",
    "Nonzero sharedPrefixTokens requires vLLM or SGLang",
  );
  return snapshot;
}

export class Lab {
  readonly files = new VirtualFileSystem();
  readonly #initialConfig: Config;
  readonly #catalog: readonly ModelProfile[];
  readonly #storageEvidence: ByteEvidence | undefined;
  readonly #faults: Fault[];
  readonly #faultRun: FaultRun | undefined;
  readonly #kvProfile: Phase3KvProfile | undefined;
  readonly #frameworkEngine: NewEngine | undefined;
  readonly #sharding: ShardingInput | undefined;
  #applied = new Set<string>();
  #config: Config;
  #state = initialState();
  #queue: Stage[] = [];
  #events: SimulationEvent[] = [];
  #running = false;

  constructor(
    config: Config = defaultConfig,
    catalog: readonly ModelProfile[] = models,
    storageEvidence?: ByteEvidence,
    faultRun?: FaultRun,
    kvProfile?: Phase3KvProfile,
    frameworkEngine?: NewEngine,
    sharding?: ShardingInput,
  ) {
    this.#frameworkEngine = frameworkEngine;
    this.#sharding = sharding && structuredClone(sharding);
    this.#kvProfile = kvProfile ? structuredClone(kvProfile) : undefined;
    this.#storageEvidence = storageEvidence ? structuredClone(storageEvidence) : undefined;
    this.#catalog = structuredClone(catalog);
    const copy = faultRun ? structuredClone(faultRun) : undefined;
    this.#faults = copy ? targetFaults(copy) : [];
    this.#faultRun = this.#faults.length ? copy : undefined;
    this.#initialConfig = validatedSnapshot(config, this.#catalog, this.#frameworkEngine);
    this.#config = this.#initialConfig;
    this.restart();
  }

  get config(): Config {
    return structuredClone(this.#config);
  }

  get state(): SimulationState {
    return structuredClone(this.#state);
  }

  get hasPendingEvents(): boolean {
    return this.#queue.length > 0;
  }

  get events(): SimulationEvent[] {
    return structuredClone(this.#events);
  }

  update(patch: Partial<Config>): void {
    this.reset({ ...this.#config, ...patch });
  }

  reset(snapshot: Config = this.#initialConfig): void {
    this.#config = validatedSnapshot(snapshot, this.#catalog, this.#frameworkEngine);
    this.restart();
  }

  restart(): void {
    this.pause();
    this.#state = initialState();
    this.#events = [];
    this.#applied.clear();
    this.#queue = [
      "CONFIG_VALIDATED",
      "MODEL_METADATA_RESOLVED",
      "WEIGHTS_MEMORY_ESTIMATED",
      "KV_CACHE_ESTIMATED",
      "RESOURCE_CHECK_COMPLETED",
    ];
  }

  pause(): void {
    this.#running = false;
  }

  run(afterStep?: (event: SimulationEvent) => void): SimulationEvent[] {
    if (this.#running) return this.events;
    this.#running = true;
    try {
      while (this.#running) {
        const event = this.step();
        if (!event) break;
        afterStep?.(event);
      }
    } finally {
      this.pause();
    }
    return this.events;
  }

  step(): SimulationEvent | undefined {
    const next = this.#queue[0];
    if (!next) return undefined;
    const fault = this.#faults.find(
      (item) =>
        faultStage(item) === next &&
        !this.#applied.has(item.id) &&
        (item.kind !== "metadata-missing" ||
          Object.hasOwn(
            this.#catalog.find((model) => model.id === this.#config.model) ?? {},
            item.field,
          )),
    );
    let stage: Stage = next;
    let target = "virtual-deployment";
    let diagnostic: Diagnostic;
    const before = this.#state;
    if (fault) {
      this.#applied.add(fault.id);
      stage = "FAULT_APPLIED";
      target = fault.target;
      diagnostic = {
        category: "Exact Metadata",
        rule: faultRule,
        inputs: {
          source: "virtual fault plan",
          fault,
          stage: next,
          clearCondition: "Disable or remove the fault, then rerun",
        },
      };
    } else {
      this.#queue.shift();
      const result = this.#transition(next);
      diagnostic = result;
      if ("failure" in result) {
        stage = result.failure;
        target = result.target;
      }
    }

    const sequence = this.#events.length + 1;
    const event: SimulationEvent = {
      mode: "Simulation",
      id: sequence,
      timestamp: sequence,
      source: "simulation-engine",
      target,
      type: stage,
      before,
      after: this.#state,
      diagnostic,
    };
    this.#events.push(event);
    return structuredClone(event);
  }

  #transition(stage: Stage):
    | Diagnostic
    | (Diagnostic & {
        failure:
          | "ENGINE_PROFILE_CONFLICT"
          | "MODEL_METADATA_MISSING"
          | "GPU_DEVICE_UNAVAILABLE"
          | "GPU_MEMORY_EXCEEDED";
        target: string;
      }) {
    const config = this.#config;
    const state = this.#state;
    switch (stage) {
      case "CONFIG_VALIDATED": {
        validatedSnapshot(config, this.#catalog, this.#frameworkEngine);
        const conflicts = this.#faults.flatMap((fault) =>
          fault.kind === "engine-conflict" &&
          this.#applied.has(fault.id) &&
          fault.version !== this.#faultRun?.engineVersion
            ? [fault.version]
            : [],
        );
        if (conflicts.length) {
          this.#queue = [];
          this.#state = { ...state, status: "failed" };
          return {
            failure: "ENGINE_PROFILE_CONFLICT",
            target: this.#faultRun?.targets.engine ?? "virtual-deployment",
            category: "Exact Metadata",
            rule: faultRule,
            inputs: {
              stage,
              source: "virtual fault plan",
              conflictingVersions: conflicts,
              supportedVersion: this.#faultRun?.engineVersion,
              repair: "Disable the conflicting version override and rerun",
            },
          };
        }
        this.#state = { ...state, status: "deploying" };
        return {
          category: "Exact Metadata",
          rule: "Validate the configuration against the model limits.",
          inputs: config,
        };
      }

      case "MODEL_METADATA_RESOLVED": {
        const model = this.#catalog.find((candidate) => candidate.id === config.model);
        invariant(model, "Simulation model is missing");
        const masked = this.#faults.flatMap((fault) =>
          fault.kind === "metadata-missing" && this.#applied.has(fault.id) ? [fault.field] : [],
        );
        if (masked.length) {
          try {
            parseModel(withoutFields(model, masked));
          } catch (error) {
            if (
              !(error instanceof Error) ||
              !("code" in error) ||
              error.code !== "MODEL_METADATA_MISSING"
            )
              throw error;
            this.#queue = [];
            this.#state = { ...state, status: "failed" };
            return {
              failure: "MODEL_METADATA_MISSING",
              target: this.#faultRun?.targets.model ?? "virtual-deployment",
              category: "Exact Metadata",
              rule: faultRule,
              inputs: {
                stage,
                source: "virtual fault plan",
                model: model.id,
                missingFields: [...new Set(masked)],
                repair: "Disable metadata masking and rerun; the catalog was not modified",
              },
            };
          }
        }
        this.#state = { ...state, model };
        return {
          category: "Exact Metadata",
          rule: "Look up the model in the synthetic catalog.",
          inputs: model,
        };
      }

      case "WEIGHTS_MEMORY_ESTIMATED": {
        const { model } = state;
        invariant(model, "Simulation model is missing");
        const bytes = weightBytes(config, model);
        const experts = expertParameters(model);
        this.#state = { ...state, weightBytes: bytes };
        return {
          category: "Analytical Estimate",
          rule: "Weight bytes = parameters × bytes per parameter.",
          inputs: {
            parameters: model.parameters,
            precision: config.precision,
            ...(experts ? { experts, weightBytes: bytes } : {}),
          },
          assumptions: [
            "Uniform weights use 2 bytes for FP16 or 1 byte for INT8, excluding padding and quantization metadata.",
          ],
        };
      }

      case "KV_CACHE_ESTIMATED": {
        const { model } = state;
        invariant(model, "Simulation model is missing");
        if (this.#frameworkEngine) {
          const result = frameworkKv(this.#frameworkEngine, config, model);
          this.#state = { ...state, kvBytes: result.kvBytes };
          return {
            category: "Analytical Estimate",
            rule: result.rule,
            inputs: {
              context: config.context,
              parallel: config.parallel,
              ...result,
              engineVersion: framework(this.#frameworkEngine).version,
            },
            assumptions: [
              this.#frameworkEngine === "vllm"
                ? "Lab reserves independent 16-token blocks per sequence."
                : "Lab reserves one slot per logical token.",
              result.prefix
                ? "One declared full-granule prefix in a stable batch; no cross-run reuse or runtime claim."
                : "Full GPU / FP16. No sharing, runtime overhead, or real hardware claims.",
            ],
            unknowns: ["Runtime, backend, hardware compatibility and over-allocation"],
          };
        }
        invariant(model.architecture !== "mla", "MLA requires its own framework cache rule");
        const { layers, kvHeads, headDim } = model;
        if (this.#kvProfile) {
          const result = estimateKv({
            layers,
            kvHeads,
            headDim,
            context: config.context,
            parallel: config.parallel,
            ...this.#kvProfile,
          });
          this.#state = { ...state, kvBytes: result.kvBytes };
          return {
            category: "Analytical Estimate",
            rule: result.rule,
            inputs: {
              layers,
              kvHeads,
              headDim,
              context: config.context,
              parallel: config.parallel,
              ...result,
            },
            assumptions: [
              "Full-window, independently encoded rows per token, layer and sequence.",
              "No prefix sharing, padding slots or runtime buffers modeled.",
            ],
            unknowns: ["Real runtime and backend support"],
          };
        }
        this.#state = { ...state, kvBytes: kvBytes(config, model) };
        return {
          category: "Analytical Estimate",
          rule: "KV bytes = 2 × layers × KV heads × head dimension × bytes per element × context × parallel.",
          inputs: {
            layers,
            kvHeads,
            headDim,
            context: config.context,
            parallel: config.parallel,
            bytesPerElement: 2,
          },
          assumptions: [
            "Each parallel request reserves its full context with FP16 keys and values.",
          ],
        };
      }

      case "RESOURCE_CHECK_COMPLETED": {
        const { model, weightBytes, kvBytes } = state;
        invariant(
          model && weightBytes !== null && kvBytes !== null,
          "Resource estimates are missing",
        );
        const storageFileBytes = this.#storageEvidence?.bytes ?? null;
        const active = this.#faults.filter((fault) => this.#applied.has(fault.id));
        const { capacity, gpuUnavailable: unavailable } = checkResources(
          config,
          model,
          weightBytes,
          kvBytes,
          storageFileBytes,
          active,
          this.#sharding,
          this.#frameworkEngine,
          this.#kvProfile,
        );
        this.#state = { ...state, capacity };
        if (unavailable) this.#queue.push("GPU_DEVICE_UNAVAILABLE");
        if (
          capacity.gpuShards
            ? capacity.gpuShards.some((row) => !row.unavailable && !row.fits)
            : !unavailable && !capacity.gpu.fits
        )
          this.#queue.push("GPU_MEMORY_EXCEEDED");
        if (!capacity.ram.fits) this.#queue.push("SYSTEM_MEMORY_EXCEEDED");
        if (capacity.storage?.fits === false) this.#queue.push("STORAGE_CAPACITY_EXCEEDED");
        if (
          !unavailable &&
          capacity.gpu.fits &&
          capacity.ram.fits &&
          capacity.storage?.fits !== false
        )
          this.#queue.push("SIMULATED_SERVICE_READY");
        return {
          category: "Analytical Estimate",
          rule: "Compare each pool's required bytes with its available bytes.",
          inputs: {
            weightBytes,
            kvBytes,
            gpuLayers: config.gpuLayers,
            layers: model.layers,
            ...capacity,
            ...(this.#frameworkEngine
              ? {
                  framework: this.#frameworkEngine,
                  engineVersion: framework(this.#frameworkEngine).version,
                  inferenceRule: framework(this.#frameworkEngine).rule,
                  ...(this.#frameworkEngine === "sglang" && (this.#sharding?.pools.length ?? 0) <= 1
                    ? {
                        tokenBudget: tokenBudget(
                          unavailable ? null : capacity.gpu.availableBytes,
                          weightBytes,
                          frameworkKv(this.#frameworkEngine, config, model)
                            .bytesPerTokenPerSequence,
                        ),
                      }
                    : {}),
                }
              : {}),
            ...(active.length
              ? {
                  activeFaults: active.map((fault) => fault.id),
                  gpuAvailableBeforeFaults: config.hardware.vram,
                  ramAvailableBeforeFaults: config.hardware.ram,
                  gpuUnavailable: unavailable,
                }
              : {}),
            ...(this.#storageEvidence
              ? {
                  fileEvidence: this.#storageEvidence,
                  storageVerified: capacity.storage !== undefined,
                }
              : {}),
          },
          assumptions: [
            "Split weights and KV cache uniformly by layer. Round each GPU share down to whole bytes and place the remainder in RAM.",
          ],
          unknowns: [
            "Activation memory",
            "Runtime overhead",
            ...(capacity.storage === undefined
              ? ["Storage not verified: modeled memory checks only"]
              : []),
            "Tokens/s",
            "TTFT",
            "TPOT",
          ],
        };
      }

      case "SIMULATED_SERVICE_READY": {
        invariant(state.capacity?.gpu.fits && state.capacity.ram.fits, "Both pools must pass");
        const { gpu, ram } = state.capacity;
        this.#state = {
          ...state,
          status: "ready",
          allocatedBytes: { gpu: gpu.requiredBytes, ram: ram.requiredBytes },
        };
        return {
          category: "Analytical Estimate",
          rule: "Reserve resources after both pool checks pass.",
          inputs: {
            gpu,
            ram,
            ...(state.capacity.gpuShards ? { gpuShards: state.capacity.gpuShards } : {}),
          },
        };
      }

      case "GPU_DEVICE_UNAVAILABLE": {
        const pool = state.capacity?.gpu;
        const unavailableShards = state.capacity?.gpuShards?.filter((row) => row.unavailable);
        invariant(pool, "Capacity check is missing");
        this.#state = { ...state, status: "failed" };
        return {
          failure: "GPU_DEVICE_UNAVAILABLE",
          target:
            unavailableShards?.[0]?.deviceId ?? this.#faultRun?.targets.gpu ?? "virtual-deployment",
          category: "Exact Metadata",
          rule: faultRule,
          inputs: {
            source: "virtual fault plan",
            stage: "RESOURCE_CHECK_COMPLETED",
            ...pool,
            ...(unavailableShards
              ? { gpuShards: unavailableShards }
              : { shortageBytes: pool.requiredBytes }),
            repair: "Disable GPU unavailability and rerun",
          },
        };
      }
      case "FAULT_APPLIED":
      case "MODEL_METADATA_MISSING":
      case "ENGINE_PROFILE_CONFLICT":
        throw new Error("Unexpected diagnostic stage in the simulation queue");

      case "GPU_MEMORY_EXCEEDED":
      case "SYSTEM_MEMORY_EXCEEDED":
      case "STORAGE_CAPACITY_EXCEEDED":
        invariant(state.capacity, "Capacity check is missing");
        this.#state = { ...state, status: "failed" };
        return {
          category: "Analytical Estimate",
          rule: "Leave both pools unallocated when any pool exceeds capacity.",
          ...(stage === "GPU_MEMORY_EXCEEDED" && state.capacity.gpuShards
            ? {
                failure: "GPU_MEMORY_EXCEEDED" as const,
                target:
                  state.capacity.gpuShards.find((row) => !row.unavailable && !row.fits)?.deviceId ??
                  "virtual-deployment",
              }
            : {}),
          inputs: this.#faultRun
            ? {
                ...state.capacity,
                stage: "RESOURCE_CHECK_COMPLETED",
                source: "virtual workspace pools; see preceding fault events",
                poolTarget:
                  stage === "GPU_MEMORY_EXCEEDED"
                    ? (state.capacity.gpuShards?.find((row) => !row.unavailable && !row.fits)
                        ?.deviceId ?? this.#faultRun.targets.gpu)
                    : stage === "SYSTEM_MEMORY_EXCEEDED"
                      ? this.#faultRun.targets.ram
                      : this.#faultRun.targets.storage,
                shortages: Object.fromEntries(
                  (["gpu", "ram", "storage"] as const).flatMap((key) => {
                    const pool = state.capacity?.[key];
                    return pool
                      ? [[key, Math.max(0, pool.requiredBytes - pool.availableBytes)]]
                      : [];
                  }),
                ),
                repair:
                  "Review the preceding check; clear pressure or adjust the corresponding virtual pool before rerunning",
              }
            : state.capacity,
        };
    }
  }
}
