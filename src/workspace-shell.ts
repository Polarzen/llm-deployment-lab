import type { DeploymentSettings } from "./deployment.ts";
import { GiB, models } from "./domain.ts";
import type { Action, Workspace } from "./workspace.ts";

type Payload<T = Action> = T extends Action ? Omit<T, "id" | "source" | "expectedRevision"> : never;
function integer(value: string): number {
  const parsed = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed))
    throw new Error("Expected a non-negative integer");
  return parsed;
}

const commands = [
  "help",
  "config show",
  "engine set llama.cpp|ollama",
  "model select dense|gqa",
  "config set context|parallel|gpuLayers <integer>",
  "config set precision fp16|int8",
  "gpu set --vram <integer>GiB",
  "simulate",
  "simulation start|step|pause|resume|reset",
  "service status",
  "service stop",
];

export class WorkspaceShell {
  readonly #workspace: Workspace;
  #sequence = 0;
  constructor(workspace: Workspace) {
    this.#workspace = workspace;
  }

  execute(line: string): string {
    if (line.length > 512 || /[^a-zA-Z0-9_. -]/.test(line))
      throw new Error("Unsupported virtual command characters");
    const snapshot = this.#workspace.snapshot;
    const [command, action, key, value, ...rest] = line.trim().split(/ +/);
    const argc = line.trim().split(/ +/).length;
    const send = (payload: Payload) => {
      const result = this.#workspace.dispatch({
        ...payload,
        expectedRevision: snapshot.revision,
        source: "SHELL",
        id: `workspace-shell-${++this.#sequence}`,
      });
      if (!result.ok) throw new Error(`${result.code}: ${result.message}`);
    };
    const plan = snapshot.deployment;
    function configure(patch: Partial<DeploymentSettings>) {
      if (!plan) throw new Error("Configure a virtual deployment first");
      send({
        type: "CONFIGURE_DEPLOYMENT",
        settings: {
          engineDeviceId: plan.engineDeviceId,
          modelDeviceId: plan.modelDeviceId,
          engine: plan.engine,
          model: plan.model,
          context: plan.context,
          parallel: plan.parallel,
          gpuLayers: plan.gpuLayers,
          precision: plan.precision,
          ...patch,
        },
      });
    }
    if (command === "help" && argc === 1) return `Simulation\n${commands.join("\n")}`;
    if (command === "config" && action === "show" && argc === 2)
      return `Simulation\n${JSON.stringify(plan, null, 2)}`;
    if (command === "simulate" && argc === 1) send({ type: "RUN_SIMULATION" });
    else if (command === "simulation" && argc === 2) {
      if (action === "start") send({ type: "START_SIMULATION" });
      else if (action === "step") send({ type: "STEP_SIMULATION" });
      else if (action === "pause") send({ type: "PAUSE_SIMULATION" });
      else if (action === "resume") send({ type: "RESUME_SIMULATION" });
      else if (action === "reset") send({ type: "RESET_SIMULATION" });
      else throw new Error("Unsupported simulation control");
    } else if (command === "service" && action === "stop" && argc === 2)
      send({ type: "STOP_SIMULATION" });
    else if (command === "service" && action === "status" && argc === 2)
      return `Simulation\n${plan?.status ?? "unconfigured"}`;
    else if (
      command === "gpu" &&
      action === "set" &&
      key === "--vram" &&
      argc === 4 &&
      value.endsWith("GiB")
    ) {
      const device = snapshot.devices.find((entry) => entry.kind === "gpu");
      if (!device) throw new Error("No virtual GPU");
      send({
        type: "UPDATE_DEVICE",
        target: device.id,
        patch: { capacityBytes: integer(value.slice(0, -3)) * GiB },
      });
    } else if (
      command === "engine" &&
      action === "set" &&
      argc === 3 &&
      (key === "llama.cpp" || key === "ollama")
    )
      configure({ engine: key });
    else if (
      command === "model" &&
      action === "select" &&
      argc === 3 &&
      models.some(({ id }) => id === key)
    )
      configure({ model: key });
    else if (command === "config" && action === "set" && argc === 4 && rest.length === 0) {
      if (key === "context" || key === "parallel" || key === "gpuLayers")
        configure({ [key]: integer(value) });
      else if (key === "precision" && (value === "fp16" || value === "int8"))
        configure({ precision: value });
      else throw new Error("Unsupported virtual configuration field");
    } else throw new Error("Unsupported virtual command");
    return `Simulation\n${this.#workspace.snapshot.deployment?.status ?? "unconfigured"}`;
  }
}
