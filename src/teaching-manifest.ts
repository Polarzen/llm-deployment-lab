import { readStrictJson } from "./config-draft.ts";
import { describePhase3Manifest, type TensorManifest } from "./resource-evidence.ts";

function object(
  value: unknown,
  required: string[],
  optional: string[] = [],
): Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !required.every((key) => Object.hasOwn(value, key)) ||
    !Object.keys(value).every((key) => required.includes(key) || optional.includes(key))
  )
    throw new Error("Invalid teaching manifest fields");
  return value as Record<string, unknown>;
}
function integer(value: unknown, min: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min)
    throw new RangeError("Invalid teaching manifest integer");
  return value;
}
export const teachingTensorLimit = 64;
export function readTeachingManifest(input: unknown): TensorManifest {
  const { complete, tensors, synthetic } = object(input, ["complete", "tensors"], ["synthetic"]);
  if (
    typeof complete !== "boolean" ||
    !Array.isArray(tensors) ||
    tensors.length > teachingTensorLimit
  )
    throw new Error("Invalid teaching manifest completeness or tensor count");
  const manifest: TensorManifest = {
    complete,
    tensors: tensors.map((value) => {
      const { shape, encoding } = object(value, ["shape", "encoding"]);
      if (
        !Array.isArray(shape) ||
        shape.length < 1 ||
        shape.length > 4 ||
        typeof encoding !== "string" ||
        !/^[A-Z][A-Z0-9_]{0,23}$/.test(encoding)
      )
        throw new Error("Invalid teaching tensor shape or encoding");
      return { shape: shape.map((value) => integer(value, 1)), encoding };
    }),
  };
  if (synthetic !== undefined) {
    const file = object(synthetic, ["headerBytes", "alignment"]);
    manifest.synthetic = {
      headerBytes: integer(file.headerBytes, 0),
      alignment: integer(file.alignment, 1),
    };
  }
  describePhase3Manifest(manifest);
  return manifest;
}
export function parseTeachingManifest(text: string) {
  return readTeachingManifest(readStrictJson(text, 8192, 8));
}
export function teachingPreset(kind: "single" | "mixed"): TensorManifest {
  return {
    complete: true,
    tensors:
      kind === "single"
        ? [{ shape: [64, 3], encoding: "Q4_1" }]
        : [
            { shape: [64, 3], encoding: "Q4_1" },
            { shape: [64, 3], encoding: "Q5_0" },
            { shape: [3, 2], encoding: "FP16" },
          ],
    synthetic: { headerBytes: 77, alignment: 32 },
  };
}
