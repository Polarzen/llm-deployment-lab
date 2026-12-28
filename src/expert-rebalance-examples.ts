import type { EditableNode } from "./cluster-setup.ts";
import {
  type BalanceExample,
  balanceExample,
  setBalanceAvailable,
} from "./expert-balance-examples.ts";
import { initialRebalance, readRebalanceSource } from "./expert-rebalance-source.ts";
import type { BatchTemplate, RebalanceSource } from "./expert-rebalance-types.ts";
import { captureExpert } from "./expert-source.ts";
import type { ExpertRequest } from "./expert-types.ts";

export const rebalanceExamples = [
  "RB01",
  "RB02",
  "RB03",
  "RB04",
  "RB05",
  "RB06",
  "RB07",
  "RB08",
  "RB09",
  "RB10",
  "RB11",
  "RB12",
  "RB02-short",
  "RB02-override",
  "RB02-tie",
  "RB05-edge",
  "RB06-fast",
  "RB06-zero",
  "RB07-plus",
  "RB07-resident",
  "RB08-at13",
  "RB08-at14",
  "RB08-at1535",
  "RB08-at1536",
  "RB08-holes",
  "RB08-partial",
  "RB09-above",
  "RB09-lb",
  "RB09-table",
  "RB10-tail",
  "RB10-link",
  "RB11-slow",
  "RB12-fast",
  "RB12-primary",
  "RB12-grid",
  "RB12-rows",
  "RB12-candidates",
] as const;
export type RebalanceExample = (typeof rebalanceExamples)[number];

function hotTemplate(
  id: string,
  requests: ExpertRequest[],
  first: number,
  home?: ExpertRequest["home"],
): BatchTemplate {
  return {
    id,
    requests: requests.map((row) => ({
      ...row,
      home: { ...(home ?? row.home) },
      choices: [
        { expert: first, weight: 6000 },
        { expert: first + 1, weight: 4000 },
      ],
    })),
    overrides: [],
    offline: [],
  };
}

function gridTemplates(rows: ExpertRequest[]): BatchTemplate[] {
  return Array.from({ length: 8 }, (_, group) => {
    const choices = (rank: number, experts: number) =>
      [1, 2, 3, 4].map((offset) => ({
        expert: ((rank + offset) % 8) + 8 * experts,
        weight: 2500,
      }));
    return {
      id: `G${group}`,
      requests: rows.slice(0, 8).map((row, rank) => ({
        ...row,
        home: { ...row.home },
        outputTokens: 1,
        choices: choices(rank, group),
      })),
      overrides: rows.slice(0, 8).flatMap((row, rank) =>
        [1, 2, 3, 4].map((layer) => ({
          request: row.id,
          token: 1,
          layer,
          choices: choices(rank, (group + 1) % 8),
        })),
      ),
      offline: [],
    };
  });
}

const seeds: Partial<Record<RebalanceExample, BalanceExample>> = {
  "RB09-lb": "LB09",
  "RB09-table": "LB09-table",
  RB12: "LB12",
  "RB12-fast": "LB12-fast",
  "RB12-primary": "LB12",
  "RB12-grid": "LB12-grid",
  "RB12-rows": "LB12-grid",
  "RB12-candidates": "LB12-candidates",
};

const rankZeroAvailable: Partial<Record<RebalanceExample, number>> = {
  RB07: 6_400_614_399,
  "RB07-plus": 6_400_614_400,
  "RB07-resident": 6_400_065_535,
};

const faultSteps: Partial<Record<RebalanceExample, number>> = {
  RB08: 16,
  "RB08-at13": 13,
  "RB08-at14": 14,
  "RB08-at1535": 1535,
  "RB08-at1536": 1536,
  "RB08-holes": 16,
  "RB08-partial": 896,
};

export function rebalanceExample(kind: RebalanceExample): {
  nodes: EditableNode[];
  source: RebalanceSource;
} {
  const { nodes, source: base } = balanceExample(seeds[kind] ?? "LB02");
  const settings = base.source.settings;
  const first = settings.requests[0];
  const last = settings.requests[settings.requests.length - 1];
  const available = rankZeroAvailable[kind];
  if (available !== undefined) {
    setBalanceAvailable(nodes, settings.members[0], available);
    base.source = captureExpert(nodes, settings);
  }
  if (kind === "RB09" || kind === "RB09-above") {
    settings.members[1].multiplier = 2;
    base.copies = [
      { expert: 2, rank: 1 },
      { expert: 3, rank: 1 },
    ];
  }
  const bandwidth =
    kind === "RB06-fast" ? 32768 : kind === "RB06-zero" ? 6554 : kind === "RB11-slow" ? 2048 : null;
  if (bandwidth !== null) for (const link of settings.links) link.bandwidth = bandwidth;
  if (kind === "RB10-link") {
    for (const link of settings.links)
      if (link.from === "N1" && link.to === "N0") link.enabled = false;
  }
  if (kind === "RB12-primary") {
    base.budget = 0;
    base.copies = [];
  }
  const source = initialRebalance(base, kind === "RB12-primary" ? "primary" : "manual");
  const { policy } = source;
  if (seeds[kind] !== undefined) {
    if (kind === "RB12" || kind === "RB12-fast" || kind === "RB12-primary") {
      policy.window = 4;
      source.sequence = Array<string>(4).fill(source.templates[0].id);
    } else if (kind === "RB12-grid") {
      policy.window = 8;
      source.templates = gridTemplates(settings.requests);
      source.sequence = Array.from({ length: 32 }, (_, i) => `G${i % 8}`);
    }
    return { nodes, source: readRebalanceSource(source) };
  }

  const x = hotTemplate("X", settings.requests, 0);
  const y = hotTemplate("Y", settings.requests, 2);
  const z = hotTemplate("Z", settings.requests, 4);
  const u = hotTemplate("U", settings.requests, 6);
  source.templates = [x, y];
  source.sequence = ["X", "X", "Y", "Y", "Y", "Y"];
  switch (kind) {
    case "RB02":
      policy.window = 3;
      break;
    case "RB02-short":
    case "RB02-override":
    case "RB02-tie":
      policy.window = 2;
      x.requests = x.requests.slice(0, kind === "RB02-tie" ? 4 : 1);
      if (kind === "RB02-override")
        y.overrides = [
          {
            request: "A",
            token: 1,
            layer: 1,
            choices: [
              { expert: 0, weight: 6000 },
              { expert: 3, weight: 4000 },
            ],
          },
        ];
      source.sequence = kind === "RB02-tie" ? ["Y", "X", "Y", "Y"] : ["X", "Y", "Y"];
      break;
    case "RB03":
      source.templates.push(z, u);
      source.sequence = ["X", "Y", "Z", "U"].flatMap((id) => Array<string>(5).fill(id));
      break;
    case "RB04":
      source.sequence = ["X", "Y", "X", "Y", "X", "Y", "X", "Y"];
      break;
    case "RB05":
      source.sequence = ["Y", "Y", "X", "X", "X", "X"];
      break;
    case "RB05-edge":
      source.templates = [y];
      source.sequence = ["Y", "Y", "Y"];
      policy.consecutive = 1;
      policy.cooldown = 0;
      policy.threshold = 20000;
      policy.minGain = 4166;
      break;
    case "RB06":
    case "RB06-fast":
    case "RB06-zero":
    case "RB09":
    case "RB09-above":
      source.templates = [hotTemplate("Y", settings.requests, 2, first.home)];
      source.sequence = ["Y", "Y", "Y", "Y"];
      if (kind === "RB06-zero") policy.minGain = 0;
      if (kind === "RB09" || kind === "RB09-above") {
        policy.threshold = kind === "RB09" ? 12000 : 12001;
        source.sequence = ["Y", "Y"];
      }
      break;
    case "RB07":
    case "RB07-plus":
    case "RB07-resident":
      source.templates = [z];
      source.sequence = ["Z", "Z", "Z"];
      break;
    case "RB10":
      source.sequence = ["X", "X", "Y", "Y", "X", "X"];
      break;
    case "RB10-tail":
      source.templates.push(z, u);
      source.sequence = ["X", "X", "Y", "Y", "Z", "U"];
      break;
    case "RB10-link":
      source.templates = [
        hotTemplate("Y", settings.requests, 2, first.home),
        hotTemplate("X", settings.requests, 0, last.home),
      ];
      source.sequence = ["Y", "X"];
      break;
  }
  const fault = faultSteps[kind];
  if (fault !== undefined) {
    const template = hotTemplate("Y-fault", settings.requests, 2);
    const { node, gpu } = last.home;
    template.offline = [{ node, gpu: null, step: fault }];
    policy.window = 2;
    source.templates.push(template);
    source.sequence = ["X", "Y-fault", "Y", "Y"];
    if (kind === "RB08-holes") source.sequence = ["X", "Y-fault", "Y-fault", "Y"];
    if (kind === "RB08-partial") {
      template.id = "X-fault";
      for (const row of template.requests) row.choices = structuredClone(x.requests[0].choices);
      template.requests[0].outputTokens = 2;
      template.requests[1].outputTokens = 2;
      template.requests.push({ ...structuredClone(x.requests[0]), id: "E" });
      template.requests.push({ ...structuredClone(x.requests[0]), id: "F", arrivalStep: 1000 });
      template.offline.push({ node, gpu, step: fault });
      source.sequence = ["X", "X-fault", "X"];
    }
  }
  return { nodes, source: readRebalanceSource(source) };
}
