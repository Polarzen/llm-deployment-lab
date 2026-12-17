import { type ModelProfile, models, parseModel, type TraditionalModel } from "./domain.ts";

type CatalogEntry = TraditionalModel & {
  source: string;
  revision: string;
  parameterBasis: string;
  sourceDtype: string;
  headDimensionBasis: "explicit" | "derived";
};

/** Metadata only. No runtime model-hub access or weight downloads. */
export const referenceModels: readonly CatalogEntry[] = Object.freeze(
  [
    {
      id: "qwen3-0.6b",
      architecture: "gqa",
      parameters: 751632384,
      layers: 28,
      hidden: 1024,
      heads: 16,
      kvHeads: 8,
      headDim: 128,
      maxContext: 40960,
      source:
        "https://huggingface.co/Qwen/Qwen3-0.6B/raw/c1899de289a04d12100db370d81485cdf75e47ca/config.json",
      revision: "c1899de289a04d12100db370d81485cdf75e47ca",
      parameterBasis:
        "Reported Safetensors tensor element count; used as a uniform precision estimate",
      sourceDtype: "bfloat16",
      headDimensionBasis: "explicit",
    },
    {
      id: "qwen3-4b",
      architecture: "gqa",
      parameters: 4022468096,
      layers: 36,
      hidden: 2560,
      heads: 32,
      kvHeads: 8,
      headDim: 128,
      maxContext: 40960,
      source:
        "https://huggingface.co/Qwen/Qwen3-4B/raw/1cfa9a7208912126459214e8b04321603b3df60c/config.json",
      revision: "1cfa9a7208912126459214e8b04321603b3df60c",
      parameterBasis:
        "Reported Safetensors tensor element count; used as a uniform precision estimate",
      sourceDtype: "bfloat16",
      headDimensionBasis: "explicit",
    },
    {
      id: "qwen3-8b",
      architecture: "gqa",
      parameters: 8190735360,
      layers: 36,
      hidden: 4096,
      heads: 32,
      kvHeads: 8,
      headDim: 128,
      maxContext: 40960,
      source:
        "https://huggingface.co/Qwen/Qwen3-8B/raw/b968826d9c46dd6066d109eabc6255188de91218/config.json",
      revision: "b968826d9c46dd6066d109eabc6255188de91218",
      parameterBasis:
        "Reported Safetensors tensor element count; used as a uniform precision estimate",
      sourceDtype: "bfloat16",
      headDimensionBasis: "explicit",
    },
    {
      id: "qwen3-14b",
      architecture: "gqa",
      parameters: 14768307200,
      layers: 40,
      hidden: 5120,
      heads: 40,
      kvHeads: 8,
      headDim: 128,
      maxContext: 40960,
      source:
        "https://huggingface.co/Qwen/Qwen3-14B/raw/40c069824f4251a91eefaf281ebe4c544efd3e18/config.json",
      revision: "40c069824f4251a91eefaf281ebe4c544efd3e18",
      parameterBasis:
        "Reported Safetensors tensor element count; used as a uniform precision estimate",
      sourceDtype: "bfloat16",
      headDimensionBasis: "explicit",
    },
    {
      id: "qwen3-32b",
      architecture: "gqa",
      parameters: 32762123264,
      layers: 64,
      hidden: 5120,
      heads: 64,
      kvHeads: 8,
      headDim: 128,
      maxContext: 40960,
      source:
        "https://huggingface.co/Qwen/Qwen3-32B/raw/9216db5781bf21249d130ec9da846c4624c16137/config.json",
      revision: "9216db5781bf21249d130ec9da846c4624c16137",
      parameterBasis:
        "Reported Safetensors tensor element count; used as a uniform precision estimate",
      sourceDtype: "bfloat16",
      headDimensionBasis: "explicit",
    },
    {
      id: "qwen2.5-72b",
      architecture: "gqa",
      parameters: 72706203648,
      layers: 80,
      hidden: 8192,
      heads: 64,
      kvHeads: 8,
      headDim: 128,
      maxContext: 131072,
      source:
        "https://huggingface.co/Qwen/Qwen2.5-72B/raw/efba10c8e54e91e0d9570ab5f7b51a958474d4cb/config.json",
      revision: "efba10c8e54e91e0d9570ab5f7b51a958474d4cb",
      parameterBasis:
        "Reported Safetensors tensor element count; used as a uniform precision estimate",
      sourceDtype: "bfloat16",
      headDimensionBasis: "derived",
    },
  ].map((entry) =>
    Object.freeze({
      ...entry,
      architecture: "gqa" as const,
      headDimensionBasis:
        entry.headDimensionBasis === "explicit" ? ("explicit" as const) : ("derived" as const),
    }),
  ),
);

export const architectureModelIds = ["lab:moe-gqa-4b", "lab:moe-mla-4b"] as const;
export function isArchitectureModelId(
  value: unknown,
): value is (typeof architectureModelIds)[number] {
  return architectureModelIds.some((id) => id === value);
}
const shared = {
  parameters: 4_000_000_000,
  layers: 32,
  hidden: 4096,
  heads: 32,
  maxContext: 32768,
  moe: Object.freeze({
    expertLayers: 32,
    routedExperts: 8,
    activeExperts: 2,
    parametersPerExpert: 12_500_000,
  }),
};
const architectureModels = [
  { ...shared, id: architectureModelIds[0], architecture: "gqa", kvHeads: 8, headDim: 128 },
  { ...shared, id: architectureModelIds[1], architecture: "mla", kvLatentDim: 512, ropeKeyDim: 64 },
].map((raw) => {
  const model = parseModel(raw);
  if (model.moe) Object.freeze(model.moe);
  return Object.freeze(model);
});

export const workspaceModels: readonly ModelProfile[] = Object.freeze([
  ...models,
  ...referenceModels,
  Object.freeze(parseModel({ ...models[1], id: "synthetic-mqa", architecture: "mqa", kvHeads: 1 })),
  ...architectureModels,
]);
