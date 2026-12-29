import type { EditableNode } from "./cluster-setup.ts";
import { setBalanceAvailable } from "./expert-balance-examples.ts";
import { initialMigration, readMigrationSource } from "./expert-migration-source.ts";
import type { MigrationSource } from "./expert-migration-types.ts";
import { type RebalanceExample, rebalanceExample } from "./expert-rebalance-examples.ts";
import type { RebalanceSource } from "./expert-rebalance-types.ts";
import { captureExpert } from "./expert-source.ts";
import type { ExpertSettings } from "./expert-types.ts";

export const migrationExamples = [
  "WM01",
  "WM02",
  "WM03",
  "WM04",
  "WM05",
  "WM06",
  "WM07",
  "WM08",
  "WM09",
  "WM10",
  "WM11",
  "WM12",
  "WM01-h5",
  "WM02-exact",
  "WM03-minus",
  "WM04-reverse",
  "WM04-reverse-interrupt",
  "WM05-slow-local",
  "WM05-missing-forward",
  "WM05-missing-recovery",
  "WM05-zero-gain",
  "WM05-zero-gain-h1",
  "WM05-delete",
  "WM05-delete-zero",
  "WM06-commit9",
  "WM06-commit11",
  "WM06-h4",
  "WM06-h5",
  "WM07-periodic",
  "WM07-guarded",
  "WM07-retry",
  "WM09-at0",
  "WM09-at763",
  "WM09-at1525",
  "WM09-at1526",
  "WM09-recovery-end",
  "WM10-tail",
  "WM10-fault",
  "WM10-link",
  "WM10-link-h1",
  "WM10-single",
  "WM10-primary",
  "WM10-same",
  "WM11-slow",
  "WM12-service",
  "WM12-service-fast",
  "WM12-grid",
  "WM12-rows",
  "WM12-candidates",
] as const;
export type MigrationExample = (typeof migrationExamples)[number];

const seeds: Partial<Record<MigrationExample, RebalanceExample>> = {
  WM06: "RB03",
  "WM06-commit9": "RB03",
  "WM06-commit11": "RB03",
  "WM06-h4": "RB03",
  "WM06-h5": "RB03",
  WM07: "RB04",
  "WM07-periodic": "RB04",
  "WM07-guarded": "RB04",
  "WM07-retry": "RB03",
  WM10: "RB10",
  "WM10-tail": "RB10-tail",
  "WM10-fault": "RB08",
  "WM10-link": "RB10-link",
  "WM10-link-h1": "RB10-link",
  WM12: "RB04",
  "WM12-service": "RB12",
  "WM12-service-fast": "RB12-fast",
  "WM12-grid": "RB12-grid",
  "WM12-rows": "RB12-rows",
  "WM12-candidates": "RB12-candidates",
};

const retainedLinks = new Set<MigrationExample>([
  "WM02",
  "WM02-exact",
  "WM10-fault",
  "WM10-link",
  "WM10-link-h1",
  "WM12-service",
  "WM12-service-fast",
  "WM12-grid",
  "WM12-rows",
  "WM12-candidates",
]);

const interruptedAt: Partial<Record<MigrationExample, number>> = {
  WM08: 764,
  WM09: 764,
  "WM09-at0": 0,
  "WM09-at763": 763,
  "WM09-at1525": 1525,
  "WM09-at1526": 1526,
  "WM09-recovery-end": 764,
};

function setLinks(settings: ExpertSettings, bandwidth: number, latency: number) {
  for (const link of settings.links) {
    link.bandwidth = bandwidth;
    link.latency = latency;
  }
}

function fourCardFlow(kind: MigrationExample, flow: RebalanceSource) {
  const settings = flow.base.source.settings;
  const reverse = kind === "WM04-reverse" || kind === "WM04-reverse-interrupt";
  const localOnly =
    kind === "WM05-missing-forward" ||
    kind === "WM05-missing-recovery" ||
    kind === "WM05-zero-gain" ||
    kind === "WM05-zero-gain-h1";
  const experts = reverse ? [0, 4] : [4, 6];
  const template = flow.templates[0];
  template.requests = template.requests.map((row, rank) => {
    const { node, gpu } = settings.members[localOnly ? 2 : rank];
    return {
      ...row,
      home: { node, gpu },
      choices: [
        { expert: experts[0], weight: 6000 },
        { expert: experts[1], weight: 4000 },
      ],
    };
  });
  flow.sequence = [template.id, template.id];
  flow.policy.period = 1;
  flow.base.budget = 2;
  flow.base.copies = [];
  if (reverse) settings.manual = [0, 0, 0, 1, 2, 1, 3, 3];

  const direction = (from: string, to: string) => {
    const link = settings.links.find((row) => row.from === from && row.to === to);
    if (!link) throw Error(`missing fixture link ${from} to ${to}`);
    return link;
  };
  switch (kind) {
    case "WM05":
    case "WM05-slow-local":
      flow.base.copies = [{ expert: 6, rank: 0 }];
      if (kind === "WM05-slow-local") direction("N0", "N0").bandwidth = 262_144;
      break;
    case "WM05-missing-forward":
      flow.base.budget = 1;
      flow.base.copies = [{ expert: 4, rank: 1 }];
      direction("N1", "N0").enabled = false;
      break;
    case "WM05-missing-recovery":
      flow.base.budget = 1;
      flow.base.copies = [{ expert: 0, rank: 2 }];
      direction("N0", "N1").enabled = false;
      break;
    case "WM05-zero-gain":
    case "WM05-zero-gain-h1":
      direction("N0", "N1").enabled = false;
      break;
  }
}

export function migrationExample(kind: MigrationExample): {
  nodes: EditableNode[];
  source: MigrationSource;
} {
  const fourCards =
    kind.startsWith("WM04") || (kind.startsWith("WM05") && !kind.includes("delete"));
  const { nodes, source: flow } = rebalanceExample(fourCards ? "RB09-lb" : (seeds[kind] ?? "RB01"));
  const settings = flow.base.source.settings;
  if (!retainedLinks.has(kind)) {
    const bandwidth = kind === "WM12" ? 1 : kind === "WM11-slow" ? 524_288 : 1_048_576;
    setLinks(settings, bandwidth, kind === "WM12" ? 64 : 0);
  }
  if (fourCards) fourCardFlow(kind, flow);
  if (kind === "WM03" || kind === "WM03-minus")
    setBalanceAvailable(
      nodes,
      settings.members[1],
      kind === "WM03" ? 8_000_065_536 : 8_000_065_535,
    );
  flow.base.source = captureExpert(nodes, settings);

  switch (kind) {
    case "WM05-delete":
    case "WM05-delete-zero":
      flow.base.budget = 3;
      flow.base.copies.push({ expert: 2, rank: 1 });
      flow.policy.period = 1;
      flow.sequence = ["X", "X"];
      break;
    case "WM07-retry":
      flow.sequence = ["X", "X", "Y", "Y", "Y", "Z", "Z", "Z", "Z"];
      break;
    case "WM10-single":
      flow.sequence = ["X"];
      break;
    case "WM10-primary":
      flow.initial = "primary";
      flow.base.budget = 0;
      flow.base.copies = [];
      break;
    case "WM10-same":
      flow.sequence = ["X", "X"];
      break;
  }

  const source = initialMigration(flow);
  if (fourCards || kind.includes("delete") || kind === "WM07-periodic" || kind === "WM10-same")
    source.driver = "periodic";
  if (kind === "WM07-guarded" || kind === "WM07-retry") source.driver = "guarded";
  if (kind === "WM10" || kind === "WM10-tail") source.driver = "periodic";
  if (kind === "WM02-exact") source.packet = 4_000_000;
  if (kind === "WM12") source.packet = 1;
  if (kind === "WM05-delete-zero") source.commit = 0;
  if (kind === "WM06-commit9") source.commit = 9;
  if (kind === "WM06-commit11") source.commit = 11;
  if (kind === "WM06-h4") source.horizon = 4;
  if (kind === "WM01-h5" || kind === "WM06-h5") source.horizon = 5;
  if (kind === "WM05-zero-gain-h1" || kind === "WM10-link-h1") source.horizon = 1;
  if (kind === "WM04-reverse-interrupt") source.faults = [{ boundary: 1, forward: "1" }];
  if (kind === "WM07-retry") source.faults = [{ boundary: 4, forward: "0" }];

  const forward = interruptedAt[kind];
  if (forward !== undefined) {
    source.faults = [
      {
        boundary: 3,
        forward: String(forward),
        ...(kind === "WM09" ? { recovery: "1" } : {}),
        ...(kind === "WM09-recovery-end" ? { recovery: "1526" } : {}),
      },
    ];
  }
  return { nodes, source: readMigrationSource(source) };
}
