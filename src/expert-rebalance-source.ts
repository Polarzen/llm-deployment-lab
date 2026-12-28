import { clusterArray, clusterFields } from "./cluster-source.ts";
import {
  type BatchTemplate,
  defaultRebalancePolicy,
  type RebalancePolicy,
  type RebalanceSource,
} from "./expert-rebalance-types.ts";
import {
  type BalanceSource,
  type ExpertCopy,
  planReplication,
  readBalanceSource,
} from "./expert-replication.ts";
import { readExpertSource } from "./expert-source.ts";
import type { ExpertSource } from "./expert-types.ts";
import { routingInteger } from "./instance-routing-source.ts";

function templateId(raw: unknown, path: string): string {
  if (typeof raw !== "string" || !/^[A-Za-z0-9_-]{1,32}$/.test(raw))
    throw Error(`${path}: invalid template ID`);
  return raw;
}

function readPolicy(raw: unknown): RebalancePolicy {
  const policy = clusterFields(
    raw,
    ["window", "period", "threshold", "consecutive", "cooldown", "minGain"],
    "rebalance.policy",
  );
  return {
    window: routingInteger(policy.window, 1, 8, "rebalance.policy.window"),
    period: routingInteger(policy.period, 1, 32, "rebalance.policy.period"),
    threshold: routingInteger(policy.threshold, 10001, 80000, "rebalance.policy.threshold"),
    consecutive: routingInteger(policy.consecutive, 1, 8, "rebalance.policy.consecutive"),
    cooldown: routingInteger(policy.cooldown, 0, 31, "rebalance.policy.cooldown"),
    minGain: routingInteger(policy.minGain, 0, 10000, "rebalance.policy.minGain"),
  };
}

function withTemplate(
  base: ExpertSource,
  { requests, overrides, offline }: Record<keyof Omit<BatchTemplate, "id">, unknown>,
) {
  return { ...base, settings: { ...base.settings, requests, overrides, offline } };
}

export function readRebalanceSource(raw: unknown): RebalanceSource {
  const input = clusterFields(
    raw,
    ["rule", "heatRule", "initial", "base", "templates", "sequence", "policy"],
    "rebalance",
  );
  if (input.rule !== "expert-rebalance-v1" || input.heatRule !== "expert-heat-window-v1")
    throw Error("rebalance: unsupported rule");
  const initial = input.initial;
  if (initial !== "primary" && initial !== "manual" && initial !== "auto")
    throw Error("rebalance.initial: invalid layout source");
  const base = readBalanceSource(input.base);
  if (initial === "primary" && base.copies.length)
    throw Error("rebalance.initial: primary layout cannot have copies");

  const positions = new Map<string, number>();
  let coverage = 0;
  const templates = Array.from(
    clusterArray(input.templates, 1, 8, "rebalance.templates"),
    (raw, index): BatchTemplate => {
      const path = `rebalance.templates[${index}]`;
      const row = clusterFields(raw, ["id", "requests", "overrides", "offline"], path);
      const id = templateId(row.id, `${path}.id`);
      if (positions.has(id)) throw Error(`${path}: duplicate template ${id}`);
      const { requests, overrides, offline } = readExpertSource(
        withTemplate(base.source, {
          requests: row.requests,
          overrides: row.overrides,
          offline: row.offline,
        }),
      ).settings;
      positions.set(
        id,
        requests.reduce((sum, request) => sum + request.outputTokens, 0),
      );
      coverage += overrides.length;
      return { id, requests, overrides, offline };
    },
  );
  if (coverage > 256) throw Error("rebalance.templates: total coverage exceeds 256");

  let expanded = 0;
  const sequence = Array.from(
    clusterArray(input.sequence, 1, 32, "rebalance.sequence"),
    (raw, index) => {
      const path = `rebalance.sequence[${index}]`;
      const id = templateId(raw, path);
      const size = positions.get(id);
      if (size === undefined) throw Error(`${path}: unknown template ${id}`);
      expanded += size;
      return id;
    },
  );
  if (expanded > 256) throw Error("rebalance.sequence: total output positions exceed 256");

  return {
    rule: input.rule,
    heatRule: input.heatRule,
    initial,
    base,
    templates,
    sequence,
    policy: readPolicy(input.policy),
  };
}

export function batchSource(
  source: RebalanceSource,
  templateId: string,
  copies: ExpertCopy[],
): BalanceSource {
  const template = source.templates.find((item) => item.id === templateId);
  if (!template) throw Error(`rebalance: unknown template ${templateId}`);
  return readBalanceSource({
    ...source.base,
    copies,
    source: withTemplate(source.base.source, template),
  });
}

export function initialRebalance(
  raw: BalanceSource,
  initial: RebalanceSource["initial"] = "manual",
): RebalanceSource {
  const base = readBalanceSource(raw);
  const { requests, overrides, offline } = base.source.settings;
  if (initial === "primary") base.copies = [];
  if (initial === "auto") base.copies = planReplication(base).copies;
  return readRebalanceSource({
    rule: "expert-rebalance-v1",
    heatRule: "expert-heat-window-v1",
    initial,
    base,
    templates: [{ id: "A", requests, overrides, offline }],
    sequence: ["A"],
    policy: defaultRebalancePolicy,
  });
}

export function loadRebalanceFlow(
  rawCurrent: RebalanceSource,
  rawHistory: RebalanceSource,
): RebalanceSource {
  const current = readRebalanceSource(rawCurrent);
  const history = readRebalanceSource(rawHistory);
  const target = current.base.source;
  const origin = history.base.source;
  if (
    JSON.stringify(target.model) !== JSON.stringify(origin.model) ||
    JSON.stringify(target.settings.layers) !== JSON.stringify(origin.settings.layers)
  )
    throw Error("rebalance: incompatible model revision or expert layer table");
  return readRebalanceSource({
    ...current,
    templates: history.templates,
    sequence: history.sequence,
  });
}
