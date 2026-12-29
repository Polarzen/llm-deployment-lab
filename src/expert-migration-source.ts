import { clusterArray, clusterFields } from "./cluster-source.ts";
import type { MigrationFault, MigrationSource } from "./expert-migration-types.ts";
import { loadRebalanceFlow, readRebalanceSource } from "./expert-rebalance-source.ts";
import type { RebalanceSource } from "./expert-rebalance-types.ts";
import { replicaWeight } from "./expert-replication.ts";
import { routingInteger } from "./instance-routing-source.ts";

export function initialMigration(flow: RebalanceSource): MigrationSource {
  return {
    rule: "expert-migration-v1",
    flow: readRebalanceSource(flow),
    driver: "threshold",
    packet: 4194304,
    commit: 10,
    rollback: 4,
    horizon: 0,
    faults: [],
  };
}

function faultStep(raw: unknown, limit: bigint, path: string) {
  if (
    typeof raw !== "string" ||
    raw.length > String(limit).length ||
    !/^(0|[1-9][0-9]*)$/.test(raw) ||
    BigInt(raw) > limit
  )
    throw Error(`${path}: expected an exact decimal step in 0…${limit}`);
  return raw;
}

export function readMigrationSource(raw: unknown): MigrationSource {
  const input = clusterFields(
    raw,
    ["rule", "flow", "driver", "packet", "commit", "rollback", "horizon", "faults"],
    "migration",
  );
  if (input.rule !== "expert-migration-v1") throw Error("migration.rule: unsupported rule");
  const { driver } = input;
  if (driver !== "periodic" && driver !== "threshold" && driver !== "guarded")
    throw Error("migration.driver: invalid policy");
  const flow = readRebalanceSource(input.flow);
  const last = flow.sequence.length - 1;
  const limit = 64n * 65n * replicaWeight(flow.base.source);
  const seen = new Set<number>();
  const faults = Array.from(
    clusterArray(input.faults, 0, last, "migration.faults"),
    (item, i): MigrationFault => {
      const path = `migration.faults[${i}]`;
      const recovery = !!item && typeof item === "object" && Object.hasOwn(item, "recovery");
      const row = clusterFields(
        item,
        recovery ? ["boundary", "forward", "recovery"] : ["boundary", "forward"],
        path,
      );
      const boundary = routingInteger(row.boundary, 1, last, `${path}.boundary`);
      if (seen.has(boundary)) throw Error(`${path}.boundary: duplicate boundary ${boundary}`);
      seen.add(boundary);
      const forward = faultStep(row.forward, limit, `${path}.forward`);
      return recovery
        ? { boundary, forward, recovery: faultStep(row.recovery, limit, `${path}.recovery`) }
        : { boundary, forward };
    },
  );
  return {
    rule: input.rule,
    flow,
    driver,
    packet: routingInteger(input.packet, 1, 4194304, "migration.packet"),
    commit: routingInteger(input.commit, 0, 4096, "migration.commit"),
    rollback: routingInteger(input.rollback, 0, 4096, "migration.rollback"),
    horizon: routingInteger(input.horizon, 0, 32, "migration.horizon"),
    faults: faults.sort((a, b) => a.boundary - b.boundary),
  };
}

export function loadMigrationFlow(
  rawCurrent: MigrationSource,
  rawHistory: MigrationSource,
): MigrationSource {
  const current = readMigrationSource(rawCurrent);
  const history = readMigrationSource(rawHistory);
  return readMigrationSource({ ...current, flow: loadRebalanceFlow(current.flow, history.flow) });
}
