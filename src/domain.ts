export const GiB = 2 ** 30;

/** Capacities are integer bytes. A null storage capacity means unknown. */
export interface HardwareProfile {
  cpu: string;
  gpu: string;
  vram: number;
  ram: number;
  storage: number | null;
  os: string;
}

export interface ModelProfile {
  id: string;
  architecture: "mha" | "gqa" | "mqa";
  parameters: number;
  layers: number;
  hidden: number;
  heads: number;
  kvHeads: number;
  headDim: number;
  maxContext: number;
}

export interface Config {
  hardware: HardwareProfile;
  model: string;
  context: number;
  parallel: number;
  gpuLayers: number;
  precision: "fp16" | "int8";
}

function fail(code: string, message: string): never {
  throw Object.assign(new Error(message), { code });
}

function fields(raw: unknown, keys: readonly string[], code: string): Record<string, unknown> {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    fail(code, "Expected an object.");
  }
  for (const key of Reflect.ownKeys(raw)) {
    if (typeof key !== "string" || !keys.includes(key)) {
      fail(code, `Unknown field: ${String(key)}.`);
    }
  }
  for (const key of keys) {
    if (!Object.hasOwn(raw, key)) {
      const missingCode = code === "INVALID_MODEL_METADATA" ? "MODEL_METADATA_MISSING" : code;
      fail(missingCode, `Missing field: ${key}.`);
    }
  }
  return raw as Record<string, unknown>;
}

function nonempty(value: unknown, field: string, code: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    fail(code, `${field} must be a nonempty string.`);
  }
  return value;
}

function integer(value: unknown, field: string, code: string, minimum = 1): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) {
    fail(code, `${field} must be a safe integer of at least ${minimum}.`);
  }
  return value;
}

export function parseModel(raw: unknown): ModelProfile {
  const code = "INVALID_MODEL_METADATA";
  const data = fields(
    raw,
    [
      "id",
      "architecture",
      "parameters",
      "layers",
      "hidden",
      "heads",
      "kvHeads",
      "headDim",
      "maxContext",
    ],
    code,
  );
  const id = nonempty(data.id, "id", code);
  const { architecture } = data;
  if (architecture !== "mha" && architecture !== "gqa" && architecture !== "mqa") {
    fail(
      "UNSUPPORTED_MODEL_ARCHITECTURE",
      "Supported attention architectures are mha, gqa, and mqa.",
    );
  }
  const parameters = integer(data.parameters, "parameters", code);
  const layers = integer(data.layers, "layers", code);
  const hidden = integer(data.hidden, "hidden", code);
  const heads = integer(data.heads, "heads", code);
  const kvHeads = integer(data.kvHeads, "kvHeads", code);
  const headDim = integer(data.headDim, "headDim", code);
  const maxContext = integer(data.maxContext, "maxContext", code);
  if (hidden !== heads * headDim) {
    fail(code, "hidden must equal heads × headDim.");
  }
  if (
    architecture === "mha"
      ? kvHeads !== heads
      : architecture === "mqa"
        ? kvHeads !== 1
        : kvHeads >= heads || heads % kvHeads !== 0
  ) {
    fail(
      code,
      "MHA requires one KV head per query head. GQA requires equal groups of query heads.",
    );
  }
  return { id, architecture, parameters, layers, hidden, heads, kvHeads, headDim, maxContext };
}

// Synthetic fixtures with equal parameter counts to isolate the effect of KV head count.
const synthetic = {
  parameters: 4_000_000_000,
  layers: 32,
  hidden: 4096,
  heads: 32,
  headDim: 128,
  maxContext: 32_768,
};

export const models: readonly ModelProfile[] = Object.freeze([
  Object.freeze(parseModel({ ...synthetic, id: "dense", architecture: "mha", kvHeads: 32 })),
  Object.freeze(parseModel({ ...synthetic, id: "gqa", architecture: "gqa", kvHeads: 8 })),
]);

export const defaultConfig: Config = {
  hardware: {
    cpu: "Virtual CPU (Simulation)",
    gpu: "Virtual GPU (Simulation)",
    vram: 12 * GiB,
    ram: 24 * GiB,
    storage: null,
    os: "Virtual OS (Simulation)",
  },
  model: "gqa",
  context: 4096,
  parallel: 1,
  gpuLayers: 32,
  precision: "fp16",
};

export function validate(c: Config, catalog: readonly ModelProfile[] = models): ModelProfile {
  const code = "INVALID_ENGINE_ARGUMENT";
  const config = fields(
    c,
    ["hardware", "model", "context", "parallel", "gpuLayers", "precision"],
    code,
  );
  const hardware = fields(config.hardware, ["cpu", "gpu", "vram", "ram", "storage", "os"], code);
  nonempty(hardware.cpu, "cpu", code);
  nonempty(hardware.gpu, "gpu", code);
  nonempty(hardware.os, "os", code);
  integer(hardware.vram, "vram", code, 0);
  integer(hardware.ram, "ram", code, 0);
  if (hardware.storage !== null) {
    integer(hardware.storage, "storage", code, 0);
  }
  const id = nonempty(config.model, "model", code);
  const model = catalog.find((candidate) => candidate.id === id);
  if (!model) {
    fail("MODEL_METADATA_MISSING", `Unknown model: ${id}.`);
  }
  const context = integer(config.context, "context", code);
  if (context > model.maxContext) {
    fail("CONTEXT_LIMIT_EXCEEDED", `context exceeds the model limit of ${model.maxContext}.`);
  }
  // The POC bound keeps the largest catalog model and context safely representable in bytes.
  const maxParallel = 65_536;
  if (integer(config.parallel, "parallel", code) > maxParallel) {
    fail(code, `parallel exceeds the simulation limit of ${maxParallel}.`);
  }
  if (integer(config.gpuLayers, "gpuLayers", code, 0) > model.layers) {
    fail(code, `gpuLayers exceeds the model layer count of ${model.layers}.`);
  }
  if (config.precision !== "fp16" && config.precision !== "int8") {
    fail("UNSUPPORTED_QUANTIZATION", "Supported weight precisions are fp16 and int8.");
  }
  return model;
}

function safeBytes(bytes: number | bigint): number {
  return integer(Number(bytes), "Memory estimate in bytes", "RESOURCE_ESTIMATE_OVERFLOW", 0);
}

// Calculations consume a validated config and its model profile.
// Weights use a uniform synthetic precision without quantization metadata or padding.
export function weightBytes(c: Config, m: ModelProfile): number {
  return safeBytes(m.parameters * (c.precision === "fp16" ? 2 : 1));
}

// Each request reserves its full context, with one FP16 key and value per KV head.
export function kvBytes(c: Config, m: ModelProfile): number {
  return safeBytes(2 * m.layers * m.kvHeads * m.headDim * 2 * c.context * c.parallel);
}

// Analytical layer split. The GPU receives whole bytes down to the proportional floor.
// RAM receives the remainder. Activation, runtime buffers, and storage demand are unknown.
export function allocate(
  c: Config,
  m: ModelProfile,
  weights: number,
  kv: number,
): {
  gpu: number;
  ram: number;
} {
  const gpuLayers = BigInt(c.gpuLayers);
  const layers = BigInt(m.layers);
  const weightTotal = BigInt(safeBytes(weights));
  const kvTotal = BigInt(safeBytes(kv));
  const gpu = (weightTotal * gpuLayers) / layers + (kvTotal * gpuLayers) / layers;
  return { gpu: safeBytes(gpu), ram: safeBytes(weightTotal + kvTotal - gpu) };
}
