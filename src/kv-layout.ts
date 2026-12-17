import type { LatentAttention } from "./domain.ts";
import { phase3ResourceRules, tensorPayload } from "./resource-evidence.ts";

export const kvLayouts = ["f16-f16", "q8_0-f16", "q8_0-q8_0"] as const;
export type KvLayout = (typeof kvLayouts)[number];
export type KvEvidenceBasis = "synthetic-equal-width-full-window" | "unverified";

export function isKvLayout(value: unknown): value is KvLayout {
  return typeof value === "string" && kvLayouts.some((layout) => layout === value);
}

export interface KvEstimateInput {
  layers: number;
  kvHeads: number;
  headDim: number;
  context: number;
  parallel: number;
  layout: KvLayout;
  basis: KvEvidenceBasis;
}

function positive(value: number, name: string): bigint {
  if (!Number.isSafeInteger(value) || value < 1)
    throw new RangeError(name + " must be a positive safe integer");
  return BigInt(value);
}

function safeBytes(value: bigint, name: string): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError(name + " exceeds safe integer");
  return Number(value);
}

export const mlaCacheRule = "mla-latent-rope-fp16-v1" as const;
export function estimateLatentCache(model: LatentAttention & { layers: number }, slots: number) {
  const layers = positive(model.layers, "Layers");
  const slotCount = positive(slots, "Reserved slots");
  const latentPerSlot = layers * positive(model.kvLatentDim, "Latent KV width") * 2n;
  const ropePerSlot = layers * positive(model.ropeKeyDim, "RoPE key width") * 2n;
  return {
    cacheRule: mlaCacheRule,
    layout: "f16-f16" as const,
    latentBytesPerSlot: safeBytes(latentPerSlot, "Latent KV bytes per slot"),
    ropeKeyBytesPerSlot: safeBytes(ropePerSlot, "RoPE Key bytes per slot"),
    latentBytes: safeBytes(latentPerSlot * slotCount, "Latent KV payload"),
    ropeKeyBytes: safeBytes(ropePerSlot * slotCount, "RoPE Key payload"),
    kvBytes: safeBytes((latentPerSlot + ropePerSlot) * slotCount, "MLA payload"),
    bytesPerTokenPerSequence: safeBytes(latentPerSlot + ropePerSlot, "MLA bytes per slot"),
    backend: "Unknown" as const,
  };
}

/** Fixed-width full-window teaching formula; never infers a runtime layout. */
export function estimateKv(input: KvEstimateInput) {
  if (!isKvLayout(input.layout)) throw new RangeError("Unknown K/V layout");
  if (input.layout !== "f16-f16" && input.basis !== "synthetic-equal-width-full-window")
    throw new RangeError(
      "Quantized K/V requires proven synthetic equal-width full-window geometry",
    );
  const rowWidth = safeBytes(
    positive(input.kvHeads, "KV heads") * positive(input.headDim, "Head width"),
    "K/V row width",
  );
  const layers = positive(input.layers, "Layers");
  const rows =
    layers * positive(input.context, "Context") * positive(input.parallel, "Parallel sequences");
  const kEncoding = input.layout === "f16-f16" ? "FP16" : "Q8_0";
  const vEncoding = input.layout === "q8_0-q8_0" ? "Q8_0" : "FP16";
  const kRow = tensorPayload({ shape: [rowWidth], encoding: kEncoding }, phase3ResourceRules).bytes;
  const vRow = tensorPayload({ shape: [rowWidth], encoding: vEncoding }, phase3ResourceRules).bytes;
  if (kRow === null || vRow === null) throw new RangeError("K/V row encoding is not modeled");
  const kBytes = rows * BigInt(kRow);
  const vBytes = rows * BigInt(vRow);
  return {
    rule: phase3ResourceRules,
    layout: input.layout,
    rowWidth,
    kEncoding,
    vEncoding,
    kRowBytes: kRow,
    vRowBytes: vRow,
    kBytes: safeBytes(kBytes, "K payload"),
    vBytes: safeBytes(vBytes, "V payload"),
    kvBytes: safeBytes(kBytes + vBytes, "K/V payload"),
    bytesPerTokenPerSequence: safeBytes(
      layers * (BigInt(kRow) + BigInt(vRow)),
      "K/V bytes per token",
    ),
    backend: "Unknown" as const,
  };
}
