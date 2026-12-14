export const resourceRules = "phase2-resource-v1";
export const phase3ResourceRules = "phase3-resource-v1";
export type ResourceRule = typeof resourceRules | typeof phase3ResourceRules;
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
export type TensorEncoding = "FP32" | "FP16" | "INT8_IDEAL" | "Q4_0" | "Q4_1" | "Q5_0" | "Q8_0";
export interface TensorInput {
  shape: readonly number[];
  encoding: string;
}
export interface TensorManifest {
  complete: boolean;
  tensors: readonly TensorInput[];
  synthetic?: { headerBytes: number; alignment: number };
}
const layouts = {
  FP32: { blockElements: 1, quantBytes: 4, fieldBytes: 0 },
  FP16: { blockElements: 1, quantBytes: 2, fieldBytes: 0 },
  INT8_IDEAL: { blockElements: 1, quantBytes: 1, fieldBytes: 0 },
  Q4_0: { blockElements: 32, quantBytes: 16, fieldBytes: 2 },
  Q4_1: { blockElements: 32, quantBytes: 16, fieldBytes: 4 },
  Q5_0: { blockElements: 32, quantBytes: 20, fieldBytes: 2 },
  Q8_0: { blockElements: 32, quantBytes: 32, fieldBytes: 2 },
} satisfies Record<
  TensorEncoding,
  { blockElements: number; quantBytes: number; fieldBytes: number }
>;
export const phase3TensorEncodings = Object.freeze(Object.keys(layouts) as TensorEncoding[]);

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
function known(
  bytes: bigint,
  source: string,
  assumptions: string[],
  rule: ResourceRule = resourceRules,
): ByteEvidence {
  return {
    confidence: "Analytical Estimate",
    bytes: safeNumber(bytes),
    rule,
    source,
    assumptions,
  };
}
function unknown(
  missing: string,
  source: string,
  rule: ResourceRule = resourceRules,
): ByteEvidence {
  return { confidence: "Unknown", bytes: null, rule, source, missing };
}

type TensorDetails = {
  payload: ByteEvidence;
  layout: {
    blockElements: number;
    blockBytes: number;
    blockCount: number;
    quantBytes: number;
    fieldBytes: number;
  } | null;
};
function describeTensor(tensor: TensorInput, rule: ResourceRule): TensorDetails {
  if (!Array.isArray(tensor.shape) || tensor.shape.length === 0 || tensor.shape.length > 4)
    throw new RangeError("Expected one to four tensor dimensions");
  const dims = Array.from(tensor.shape, (dim) => safeInteger(dim, 1, "Tensor dimension"));
  if (
    !Object.hasOwn(layouts, tensor.encoding) ||
    (rule === resourceRules && (tensor.encoding === "Q4_1" || tensor.encoding === "Q5_0"))
  )
    return {
      payload: unknown(
        "Unsupported tensor encoding: " + tensor.encoding,
        rule === resourceRules
          ? "Encoding not in the Phase 2 rule table"
          : "Encoding not in the Phase 3 rule table",
        rule,
      ),
      layout: null,
    };
  const { blockElements, quantBytes, fieldBytes } = layouts[tensor.encoding as TensorEncoding];
  const row = dims[0];
  if (row % BigInt(blockElements) !== 0n)
    throw new RangeError(
      "Contiguous tensor row is not divisible by the block size; no padding is inferred",
    );
  const batches = dims.slice(1).reduce((product, dimension) => product * dimension, 1n);
  const blocks = (row / BigInt(blockElements)) * batches;
  const blockBytes = quantBytes + fieldBytes;
  const source =
    blockElements > 1 ? sourceRoot + "/ggml-common.h and ggml.c" : "Explicit uniform scalar width";
  const payload = known(
    blocks * BigInt(blockBytes),
    source,
    [
      "Shape axis 0 is the contiguous row.",
      "Tensor payload excludes file metadata, container padding and runtime copies.",
    ],
    rule,
  );
  return {
    payload,
    layout: {
      blockElements,
      blockBytes,
      blockCount: safeNumber(blocks),
      quantBytes: safeNumber(blocks * BigInt(quantBytes)),
      fieldBytes: safeNumber(blocks * BigInt(fieldBytes)),
    },
  };
}
export function tensorPayload(
  tensor: TensorInput,
  rule: ResourceRule = resourceRules,
): ByteEvidence {
  return describeTensor(tensor, rule).payload;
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

/** Teaching-only tensor and file evidence. No deployment is involved. */
export function describePhase3Manifest(manifest: TensorManifest) {
  const rule = phase3ResourceRules;
  if (!Array.isArray(manifest.tensors) || manifest.tensors.length > 4096)
    throw new RangeError("Manifest tensor limit exceeded");
  if (typeof manifest.complete !== "boolean")
    throw new RangeError("Manifest completeness is required");
  const header = manifest.synthetic
    ? safeInteger(manifest.synthetic.headerBytes, 0, "Synthetic header bytes")
    : null;
  const align = manifest.synthetic
    ? safeInteger(manifest.synthetic.alignment, 1, "Synthetic alignment")
    : null;
  if (align !== null && (align > 4096n || (align & (align - 1n)) !== 0n))
    throw new RangeError("Synthetic alignment must be a power of two no greater than 4096");
  const rows = Array.from(manifest.tensors, (input) => {
    const data = describeTensor(input, rule);
    const bytes = data.payload.bytes;
    return {
      ...data,
      paddedBytes: bytes === null || align === null ? null : safeNumber(pad(BigInt(bytes), align)),
    };
  });
  const headerPadded = header === null || align === null ? null : safeNumber(pad(header, align));
  let payload: bigint | null = manifest.complete && rows.length > 0 ? 0n : null;
  let dataPadded: bigint | null = headerPadded === null ? null : 0n;
  for (const row of rows) {
    if (payload !== null)
      payload = row.payload.bytes === null ? null : payload + BigInt(row.payload.bytes);
    if (dataPadded !== null)
      dataPadded = row.paddedBytes === null ? null : dataPadded + BigInt(row.paddedBytes);
  }
  const container =
    payload !== null && dataPadded !== null && headerPadded !== null
      ? dataPadded + BigInt(headerPadded)
      : null;
  return {
    rows,
    headerPadded,
    paddingBytes:
      container === null || payload === null || header === null
        ? null
        : safeNumber(container - payload - header),
    encodedTensors:
      payload === null
        ? unknown(
            !manifest.complete || rows.length === 0
              ? "A complete nonempty tensor manifest is required"
              : "At least one tensor encoding is unverified",
            "Manifest",
            rule,
          )
        : known(
            payload,
            "Complete tensor manifest",
            ["Mixed tensor payloads are counted separately."],
            rule,
          ),
    containerFile:
      container === null
        ? unknown(
            payload === null
              ? "A complete verified tensor manifest is required"
              : "Header bytes, metadata and container alignment are unverified",
            "Container",
            rule,
          )
        : known(
            container,
            sourceRoot + "/gguf.cpp",
            [
              "Synthetic: explicit header bytes and per-tensor alignment.",
              "Not a real checkpoint size or a resident-memory estimate.",
            ],
            rule,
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
