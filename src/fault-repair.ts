import { simulateDeployment } from "./deployment.ts";
import { faultRule } from "./faults.ts";
import type { WorkspaceSnapshot } from "./workspace.ts";

export function previewFaultDisable(snapshot: WorkspaceSnapshot, id: string) {
  const fault = snapshot.faults?.find((entry) => entry.id === id);
  if (!fault?.enabled) throw new Error("Choose an enabled virtual fault");
  if (!snapshot.deployment) throw new Error("Configure a virtual deployment first");
  if (["running", "paused", "ready"].includes(snapshot.deployment.status))
    throw new Error("Stop the simulation before repairing it");
  const altered = structuredClone(snapshot);
  if (altered.faults) {
    altered.faults = altered.faults.map((entry) =>
      entry.id === id ? { ...entry, enabled: false } : entry,
    );
  }
  function outcome(state: WorkspaceSnapshot) {
    if (!state.deployment) throw new Error("Deployment disappeared before preview");
    try {
      const result = simulateDeployment(state, state.deployment);
      return {
        status: result.status,
        events: result.events.map((event) => event.type),
        capacity:
          result.events.find((event) => event.type === "RESOURCE_CHECK_COMPLETED")?.after
            .capacity ?? null,
        allocationCount: result.allocations.length,
      };
    } catch (error) {
      return {
        status: "Unknown",
        reason: error instanceof Error ? error.message : "Unresolved virtual topology",
      };
    }
  }
  return {
    rule: faultRule,
    revision: snapshot.revision,
    target: fault.target,
    id,
    change: { enabled: { before: true, after: false } },
    before: outcome(snapshot),
    after: outcome(altered),
  };
}
