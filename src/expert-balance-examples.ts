import type { EditableNode } from "./cluster-setup.ts";
import { GiB } from "./domain.ts";
import { type ExpertExample, expertExample } from "./expert-examples.ts";
import {
  type BalanceSource,
  initialBalance,
  plannedHeat,
  readBalanceSource,
} from "./expert-replication.ts";
import { captureExpert, expertOwners } from "./expert-source.ts";
import type { TensorMember } from "./tensor-types.ts";

export const balanceExamples = [
  "LB01",
  "LB02",
  "LB03",
  "LB04",
  "LB05",
  "LB06",
  "LB07",
  "LB08",
  "LB09",
  "LB10",
  "LB11",
  "LB12",
  "LB12-fast",
  "LB12-grid",
  "LB12-candidates",
  "LB09-table",
  "LB10-table",
] as const;
export type BalanceExample = (typeof balanceExamples)[number];

export function balanceExample(kind: BalanceExample) {
  const seed: ExpertExample =
    kind === "LB04" || kind.startsWith("LB09") || kind.startsWith("LB10")
      ? "EP06"
      : kind === "LB08"
        ? "EP08"
        : kind === "LB12"
          ? "EP12"
          : kind === "LB12-fast"
            ? "EP12-fast"
            : kind === "LB12-grid" || kind === "LB12-candidates"
              ? "EP12-grid"
              : "EP03";
  const { nodes, source: ep } = expertExample(seed);
  const settings = ep.settings;
  const count = ep.model.definition.moe?.routedExperts;
  if (!count) throw Error("missing MoE");
  const group = settings.members.length;
  settings.manual = expertOwners(
    kind === "LB12-grid" || kind === "LB12-candidates" ? "round-robin" : "linear",
    count,
    group,
    [],
  );
  const home = (rank: number) => ({
    node: settings.members[rank].node,
    gpu: settings.members[rank].gpu,
  });
  if (kind === "LB03") for (const request of settings.requests) request.home = home(0);
  if (kind === "LB04") {
    for (const [i, request] of settings.requests.entries()) {
      request.home = home(i < 2 ? 0 : 2);
      request.choices = [
        { expert: 0, weight: 6000 },
        { expert: 1, weight: 4000 },
      ];
    }
  }
  if (kind === "LB05") {
    // Reference captured before switching current logical experts.
    for (const request of settings.requests)
      request.choices = [
        { expert: 0, weight: 6000 },
        { expert: 1, weight: 4000 },
      ];
  }
  if (kind === "LB07") {
    settings.requests = settings.requests.filter((request) => request.id === "C");
    for (const link of settings.links)
      if (link.from === "N0" && link.to === "N1") link.enabled = false;
  }
  if (kind.startsWith("LB10")) settings.offline = [{ node: "N1", gpu: null, step: 7 }];
  if (kind.endsWith("-table"))
    for (const link of settings.links) {
      if (
        link.from === "N0" &&
        link.to === "N0" &&
        link.fromGpu === "gpu-1" &&
        link.toGpu === "gpu-0"
      )
        link.enabled = false;
    }
  if (kind === "LB06") setBalanceAvailable(nodes, settings.members[1], 6_401_163_263);
  if (kind === "LB12-candidates") {
    settings.requests = settings.requests.slice(0, 1);
    settings.requests[0].outputTokens = 1;
    settings.requests[0].choices = [0, 1, 2, 3].map((expert) => ({ expert, weight: 2500 }));
    settings.overrides = [];
  }
  const source = captureExpert(nodes, settings);
  const input: BalanceSource = initialBalance(source);
  input.budget = 2;
  input.copies = [
    { expert: 0, rank: 1 },
    { expert: 1, rank: 1 },
  ];
  input.heat = plannedHeat(source);
  if (kind === "LB04") {
    input.budget = 4;
    input.copies = [];
    input.heat = { ...input.heat, kind: "manual", counts: [96, 48, 64, 32, 16, 0, 0, 0] };
  }
  if (kind === "LB05") {
    for (const request of input.source.settings.requests)
      request.choices = [
        { expert: 2, weight: 6000 },
        { expert: 3, weight: 4000 },
      ];
  }
  if (kind === "LB08") {
    input.budget = 1;
    input.copies = [{ expert: 2, rank: 0 }];
    input.heat = { ...input.heat, kind: "manual", counts: [0, 0, 1, 0, 0] };
  }
  if (kind.startsWith("LB09") || kind.startsWith("LB10")) {
    input.budget = 1;
    input.copies = [{ expert: 4, rank: 0 }];
    input.heat = { ...input.heat, kind: "manual", counts: [0, 0, 0, 0, 1, 0, 0, 0] };
  }
  if (kind === "LB12" || kind === "LB12-fast") {
    input.budget = 1;
    input.copies = [{ expert: 0, rank: 1 }];
    input.heat = { ...input.heat, kind: "manual", counts: [1, 0, 0, 0, 0, 0, 0, 0] };
  }
  if (kind === "LB12-grid") {
    input.budget = 64;
    input.copies = Array.from({ length: 64 }, (_, expert) => ({ expert, rank: (expert + 1) % 8 }));
    input.heat = { ...input.heat, kind: "manual", counts: Array<number>(64).fill(1) };
  }
  if (kind === "LB12-candidates") {
    input.budget = 7;
    input.copies = Array.from({ length: 7 }, (_, i) => ({ expert: 0, rank: i + 1 }));
    input.heat = {
      ...input.heat,
      kind: "manual",
      counts: Array.from({ length: 64 }, (_, i) => (i === 0 ? 1 : 0)),
    };
  }
  return { nodes, source: readBalanceSource(input) };
}

export function setBalanceAvailable(
  nodes: readonly EditableNode[],
  member: TensorMember,
  available: number,
) {
  const node = nodes.find((n) => n.id === member.node);
  if (!node) throw Error("missing balance fixture node");
  const result = node.workspace.dispatch({
    id: "balance-pressure",
    source: "INTERNAL",
    type: "PUT_FAULT",
    fault: {
      id: `balance-pressure-${member.gpu}`,
      kind: "vram-pressure",
      target: member.gpu,
      enabled: true,
      duration: "run",
      bytes: 8 * GiB - available,
    },
  });
  if (!result.ok) throw Error(result.message);
}
