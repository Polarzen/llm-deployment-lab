export const resourceRules = "phase2-resource-v1";
export const llamaCppRevision = "1579b02545274244eb159d204218d8dfab37baf0";
const sourceRoot = `https://github.com/ggml-org/llama.cpp/blob/${llamaCppRevision}/ggml/src`;

export type Confidence =
  | "Exact Metadata"
  | "Analytical Estimate"
  | "Calibrated Estimate"
  | "Unknown";
export type ByteEvidence =
  | {
      confidence: Exclude<Confidence, "Unknown">;
      bytes: number;
      rule: string;
      source: string;
      assumptions: string[];
    }
  | { confidence: "Unknown"; bytes: null; rule: string; source: string; missing: string };
export type TensorEncoding = "FP32" | "FP16" | "INT8_IDEAL" | "Q4_0" | "Q8_0";
export interface TensorInput {
  shape: readonly number[];
  encoding: string;
}
export interface TensorManifest {
  complete: boolean;
  tensors: readonly TensorInput[];
  synthetic?: { headerBytes: number; alignment: number };
}
const layouts: Record<TensorEncoding, { blockElements: number; blockBytes: number }> = {
  FP32: { blockElements: 1, blockBytes: 4 },
  FP16: { blockElements: 1, blockBytes: 2 },
  INT8_IDEAL: { blockElements: 1, blockBytes: 1 },
  Q4_0: { blockElements: 32, blockBytes: 18 },
  Q8_0: { blockElements: 32, blockBytes: 34 },
};

function safeInteger(value: number, min: number, subject: string): bigint {
  if (!Number.isSafeInteger(value) || value < min)
    throw new RangeError(`${subject} must be a safe integer ≥ ${min}`);
  return BigInt(value);
}
function safeNumber(value: bigint): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER))
    throw new RangeError("Byte estimate exceeds the safe integer range");
  return Number(value);
}
function known(bytes: bigint, source: string, assumptions: string[]): ByteEvidence {
  return {
    confidence: "Analytical Estimate",
    bytes: safeNumber(bytes),
    rule: resourceRules,
    source,
    assumptions,
  };
}
function unknown(missing: string, source: string): ByteEvidence {
  return { confidence: "Unknown", bytes: null, rule: resourceRules, source, missing };
}

export function tensorPayload(tensor: TensorInput): ByteEvidence {
  if (!Array.isArray(tensor.shape) || tensor.shape.length === 0 || tensor.shape.length > 4)
    throw new RangeError("Expected one to four tensor dimensions");
  const dims = tensor.shape.map((dim) => safeInteger(dim, 1, "Tensor dimension"));
  if (!Object.hasOwn(layouts, tensor.encoding))
    return unknown(
      `Unsupported tensor encoding: ${tensor.encoding}`,
      "Encoding not in the Phase 2 rule table",
    );
  const { blockElements, blockBytes } = layouts[tensor.encoding as TensorEncoding];
  const row = dims[0];
  if (row % BigInt(blockElements) !== 0n)
    throw new RangeError(
      "Contiguous tensor row is not divisible by the block size; no padding is inferred",
    );
  const batches = dims.slice(1).reduce((product, dimension) => product * dimension, 1n);
  const source =
    blockElements > 1 ? `${sourceRoot}/ggml-common.h and ggml.c` : "Explicit uniform scalar width";
  return known((row / BigInt(blockElements)) * BigInt(blockBytes) * batches, source, [
    "Shape axis 0 is the contiguous row.",
    "Tensor payload excludes file metadata, container padding and runtime copies.",
  ]);
}

function pad(value: bigint, align: bigint): bigint {
  return ((value + align - 1n) / align) * align;
}

export function describeManifest(manifest: TensorManifest): {
  encodedTensors: ByteEvidence;
  containerFile: ByteEvidence;
} {
  if (!Array.isArray(manifest.tensors) || manifest.tensors.length > 4096)
    throw new RangeError("Manifest tensor limit exceeded");
  if (!manifest.complete || manifest.tensors.length === 0)
    return {
      encodedTensors: unknown("A complete nonempty tensor manifest is required", "Manifest"),
      containerFile: unknown(
        "A complete manifest and explicit file-layout evidence are required",
        "Container",
      ),
    };
  const payloads: bigint[] = [];
  for (const tensor of manifest.tensors) {
    const evidence = tensorPayload(tensor);
    if (evidence.confidence === "Unknown")
      return {
        encodedTensors: evidence,
        containerFile: unknown("At least one tensor encoding is unverified", "Container"),
      };
    payloads.push(BigInt(evidence.bytes));
  }
  const encodedTensors = known(
    payloads.reduce((sum, n) => sum + n, 0n),
    "Complete tensor manifest",
    [
      "Mixed layouts are accounted for individually.",
      "No headers or alignment are included in payload total.",
    ],
  );
  if (!manifest.synthetic)
    return {
      encodedTensors,
      containerFile: unknown(
        "Header bytes, metadata and container alignment are unverified",
        "Container",
      ),
    };
  const header = safeInteger(manifest.synthetic.headerBytes, 0, "Synthetic header bytes");
  const align = safeInteger(manifest.synthetic.alignment, 1, "Synthetic alignment");
  if (align > 4096n || (align & (align - 1n)) !== 0n)
    throw new RangeError("Synthetic alignment must be a power of two no greater than 4096");
  return {
    encodedTensors,
    containerFile: known(
      pad(header, align) + payloads.reduce((sum, n) => sum + pad(n, align), 0n),
      `${sourceRoot}/gguf.cpp`,
      [
        "Synthetic container: the caller explicitly supplies all header and metadata bytes.",
        "The header and each tensor are padded separately. This is not a measurement of a checkpoint or resident memory.",
      ],
    ),
  };
}

export function availableBytes(capacity: number, reserved: number, otherUsed: number): number {
  return safeNumber(
    safeInteger(capacity, 0, "Capacity") -
      safeInteger(reserved, 0, "Reserved bytes") -
      safeInteger(otherUsed, 0, "Other allocations"),
  );
}

/** Explicit synthetic fixture values only; never infer an actual file from resident weights. */
export function virtualModelFileEvidence(
  modelId: string,
  parameters: number,
  precision: "fp16" | "int8",
): ReturnType<typeof describeManifest> {
  if (!["dense", "gqa", "synthetic-mqa"].includes(modelId)) {
    return {
      encodedTensors: unknown("No complete encoded tensor manifest", "Catalog metadata only"),
      containerFile: unknown(
        "No checkpoint file size, complete encoding manifest, or container metadata",
        "Catalog metadata only",
      ),
    };
  }
  return describeManifest({
    complete: true,
    tensors: [{ shape: [parameters], encoding: precision === "fp16" ? "FP16" : "INT8_IDEAL" }],
    synthetic: { headerBytes: 64, alignment: 32 },
  });
}

export function virtualStorageEvidence(
  modelId: string,
  parameters: number,
  precision: "fp16" | "int8",
): ByteEvidence {
  return virtualModelFileEvidence(modelId, parameters, precision).containerFile;
}

export const manifestExerciseOptions = ["Q4_0", "Q8_0", "incomplete", "unsupported"] as const;
export type ManifestExercise = (typeof manifestExerciseOptions)[number];
export function manifestExercise(selection: ManifestExercise) {
  // Same 64 by 3 matrix and 3 by 2 FP16 vector in all versions of this exercise.
  const manifest: TensorManifest = {
    complete: selection !== "incomplete",
    tensors: [
      {
        shape: [64, 3],
        encoding:
          selection === "unsupported" ? "Q5_K" : selection === "incomplete" ? "Q4_0" : selection,
      },
      { shape: [3, 2], encoding: "FP16" },
    ],
    synthetic: { headerBytes: 77, alignment: 32 },
  };
  return { manifest, evidence: describeManifest(manifest) };
}
