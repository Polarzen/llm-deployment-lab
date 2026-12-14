import { assertSettings, simulateDeployment, workspaceContextCapacity } from "./deployment.ts";
import type { KvLayout } from "./kv-layout.ts";
import { phase3ResourceRules, resourceRules } from "./resource-evidence.ts";
import { readResourceProfile } from "./resource-profile.ts";
import type { Workspace } from "./workspace.ts";

function idle(workspace: Workspace) {
  const state = workspace.snapshot;
  const plan = state.deployment;
  if (!plan || plan.status !== "idle") throw new Error("Stop the virtual deployment first");
  const { status: _status, events: _events, ...settings } = plan;
  return { state, settings };
}

export function previewLayout(workspace: Workspace, layout: KvLayout, source: "GUI" | "Shell") {
  const { state, settings } = idle(workspace);
  const profile = readResourceProfile({
    rule: phase3ResourceRules,
    kvLayout: layout,
    source,
    location: "kvLayout",
  });
  assertSettings(settings, state.customModels, profile);
  const before = simulateDeployment(state, settings);
  const after = simulateDeployment({ ...state, resourceProfile: profile }, settings);
  const observe = (value: typeof before) => ({
    status: value.status,
    cache: value.events.find((event) => event.type === "KV_CACHE_ESTIMATED")?.after.kvBytes ?? null,
    capacity:
      value.events.find((event) => event.type === "RESOURCE_CHECK_COMPLETED")?.after.capacity ??
      null,
  });
  return {
    workspace,
    revision: state.revision,
    profile,
    before: {
      rule: state.resourceProfile?.rule ?? resourceRules,
      layout: state.resourceProfile?.kvLayout ?? "f16-f16",
      ...observe(before),
    },
    after: observe(after),
  };
}

export function applyLayout(
  workspace: Workspace,
  preview: ReturnType<typeof previewLayout>,
  source: "GUI" | "SHELL",
) {
  if (workspace !== preview.workspace)
    throw new Error("The resource preview belongs to a different scene");
  idle(workspace);
  const result = workspace.dispatch({
    type: "SET_RESOURCE_PROFILE",
    profile: preview.profile,
    expectedRevision: preview.revision,
    source,
    id: "confirm-kv-preview",
  });
  if (!result.ok) throw new Error(result.message);
  return result;
}

export function previewContext(workspace: Workspace) {
  const { state, settings } = idle(workspace);
  const result = workspaceContextCapacity(state);
  return { workspace, revision: state.revision, context: settings.context, result };
}

export function applyContext(
  workspace: Workspace,
  preview: ReturnType<typeof previewContext>,
  source: "GUI" | "SHELL",
) {
  if (workspace !== preview.workspace)
    throw new Error("The capacity preview belongs to a different scene");
  if (preview.result.status !== "bounded") throw new Error("There is no applicable context bound");
  const { settings } = idle(workspace);
  const context = preview.result.max.context;
  const result = workspace.dispatch({
    type: "CONFIGURE_DEPLOYMENT",
    settings: { ...settings, context },
    raw: { context },
    expectedRevision: preview.revision,
    source,
    id: "confirm-context-preview",
  });
  if (!result.ok) throw new Error(result.message);
  return result;
}
