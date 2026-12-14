import {
  allocate,
  type Config,
  defaultConfig,
  kvBytes,
  type ModelProfile,
  models,
  validate,
  weightBytes,
} from "./domain.ts";
import type { ByteEvidence } from "./resource-evidence.ts";
import { VirtualFileSystem } from "./vfs.ts";

function invariant(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

type ResourceBytes = { gpu: number; ram: number };
type PoolCheck = { requiredBytes: number; availableBytes: number; fits: boolean };
type CapacityCheck = { gpu: PoolCheck; ram: PoolCheck; storage?: PoolCheck };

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
  | "STORAGE_CAPACITY_EXCEEDED";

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
  target: "virtual-deployment";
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

function checkPool(requiredBytes: number, availableBytes: number): PoolCheck {
  return { requiredBytes, availableBytes, fits: requiredBytes <= availableBytes };
}

function validatedSnapshot(config: Config, catalog: readonly ModelProfile[]): Config {
  const snapshot = structuredClone(config);
  validate(snapshot, catalog);
  return snapshot;
}

export class Lab {
  readonly files = new VirtualFileSystem();
  readonly #initialConfig: Config;
  readonly #catalog: readonly ModelProfile[];
  readonly #storageEvidence: ByteEvidence | undefined;
  #config: Config;
  #state = initialState();
  #queue: Stage[] = [];
  #events: SimulationEvent[] = [];
  #running = false;

  constructor(
    config: Config = defaultConfig,
    catalog: readonly ModelProfile[] = models,
    storageEvidence?: ByteEvidence,
  ) {
    this.#storageEvidence = storageEvidence ? structuredClone(storageEvidence) : undefined;
    this.#catalog = structuredClone(catalog);
    this.#initialConfig = validatedSnapshot(config, this.#catalog);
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
    this.#config = validatedSnapshot(snapshot, this.#catalog);
    this.restart();
  }

  restart(): void {
    this.pause();
    this.#state = initialState();
    this.#events = [];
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
    const stage = this.#queue.shift();
    if (!stage) return undefined;

    const before = this.#state;
    const diagnostic = this.#transition(stage);

    const sequence = this.#events.length + 1;
    const event: SimulationEvent = {
      mode: "Simulation",
      id: sequence,
      timestamp: sequence,
      source: "simulation-engine",
      target: "virtual-deployment",
      type: stage,
      before,
      after: this.#state,
      diagnostic,
    };
    this.#events.push(event);
    return structuredClone(event);
  }

  #transition(stage: Stage): Diagnostic {
    const config = this.#config;
    const state = this.#state;
    switch (stage) {
      case "CONFIG_VALIDATED":
        validate(config, this.#catalog);
        this.#state = { ...state, status: "deploying" };
        return {
          category: "Exact Metadata",
          rule: "Validate the configuration against the model limits.",
          inputs: config,
        };

      case "MODEL_METADATA_RESOLVED": {
        const model = this.#catalog.find((candidate) => candidate.id === config.model);
        invariant(model, "Simulation model is missing");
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
        this.#state = { ...state, weightBytes: weightBytes(config, model) };
        return {
          category: "Analytical Estimate",
          rule: "Weight bytes = parameters × bytes per parameter.",
          inputs: { parameters: model.parameters, precision: config.precision },
          assumptions: [
            "Uniform weights use 2 bytes for FP16 or 1 byte for INT8, excluding padding and quantization metadata.",
          ],
        };
      }

      case "KV_CACHE_ESTIMATED": {
        const { model } = state;
        invariant(model, "Simulation model is missing");
        const { layers, kvHeads, headDim } = model;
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
        const demand = allocate(config, model, weightBytes, kvBytes);
        const storageFileBytes = this.#storageEvidence?.bytes ?? null;
        const capacity: CapacityCheck = {
          gpu: checkPool(demand.gpu, config.hardware.vram),
          ram: checkPool(demand.ram, config.hardware.ram),
          ...(config.hardware.storage === null || storageFileBytes === null
            ? {}
            : { storage: checkPool(storageFileBytes, config.hardware.storage) }),
        };
        this.#state = { ...state, capacity };
        if (!capacity.gpu.fits) this.#queue.push("GPU_MEMORY_EXCEEDED");
        if (!capacity.ram.fits) this.#queue.push("SYSTEM_MEMORY_EXCEEDED");
        if (capacity.storage?.fits === false) this.#queue.push("STORAGE_CAPACITY_EXCEEDED");
        if (capacity.gpu.fits && capacity.ram.fits && capacity.storage?.fits !== false)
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
          inputs: { gpu, ram },
        };
      }

      case "GPU_MEMORY_EXCEEDED":
      case "SYSTEM_MEMORY_EXCEEDED":
      case "STORAGE_CAPACITY_EXCEEDED":
        invariant(state.capacity, "Capacity check is missing");
        this.#state = { ...state, status: "failed" };
        return {
          category: "Analytical Estimate",
          rule: "Leave both pools unallocated when any pool exceeds capacity.",
          inputs: state.capacity,
        };
    }
  }
}
