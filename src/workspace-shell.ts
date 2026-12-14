import type { DeploymentSettings } from "./deployment.ts";
import { GiB } from "./domain.ts";
import { referenceModels, workspaceModels } from "./model-registry.ts";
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
  "pwd | ls [path] | cd <path> | cat <path>",
  "mkdir <path> | touch <path> | write <path> <text> | rm <path>",
  "ollama list|show|run|ps|stop",
  "llama-server -m /models/{dense|gqa}.gguf -c <context> -ngl <layers>",
  "config show",
  "engine set llama.cpp|ollama",
  "model list | model show <id> | model select <id> | model register <virtual-path>",
  "config set context|parallel|gpuLayers <integer>",
  "config set precision fp16|int8",
  "gpu set --vram <integer>GiB",
  "simulate",
  "simulation start|step|pause|resume|reset",
  "service status",
  "service stop",
];

import { virtualDirectory, virtualList, virtualPath, virtualRead } from "./workspace-files.ts";

export class WorkspaceShell {
  readonly #workspace: Workspace;
  #sequence = 0;
  #cwd = "/";
  constructor(workspace: Workspace) {
    this.#workspace = workspace;
  }

  execute(line: string): string {
    if (line.length > 512 || /[^a-zA-Z0-9_./: -]/.test(line))
      throw new Error("Unsupported virtual command characters");
    const snapshot = this.#workspace.snapshot;
    const models = [...workspaceModels, ...snapshot.customModels];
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
    function settings(patch: Partial<DeploymentSettings>): DeploymentSettings {
      if (!plan) throw new Error("Configure a virtual deployment first");
      return {
        engineDeviceId: plan.engineDeviceId,
        modelDeviceId: plan.modelDeviceId,
        engine: plan.engine,
        model: plan.model,
        context: plan.context,
        parallel: plan.parallel,
        gpuLayers: plan.gpuLayers,
        precision: plan.precision,
        ...patch,
      };
    }
    function configure(patch: Partial<DeploymentSettings>) {
      send({ type: "CONFIGURE_DEPLOYMENT", settings: settings(patch) });
    }
    if (!virtualDirectory(snapshot.files, this.#cwd)) this.#cwd = "/";
    if (command === "pwd" && argc === 1) return `Simulation\n${this.#cwd}`;
    if (command === "ls" && argc <= 2)
      return `Simulation\n${virtualList(snapshot.files, action ? virtualPath(action, this.#cwd) : this.#cwd).join("\n")}`;
    if (command === "cd" && argc === 2) {
      const path = virtualPath(action, this.#cwd);
      if (!virtualDirectory(snapshot.files, path))
        throw new Error("Virtual directory does not exist");
      this.#cwd = path;
      return `Simulation\n${path}`;
    }
    if (command === "cat" && argc === 2)
      return `Simulation\n${virtualRead(snapshot.files, virtualPath(action, this.#cwd))}`;
    if (command === "echo" && argc >= 2)
      return `Simulation\n${line.trim().split(/ +/).slice(1).join(" ")}`;
    if (
      ((command === "mkdir" || command === "touch" || command === "rm") && argc === 2) ||
      (command === "write" && argc >= 3)
    ) {
      const mode =
        command === "mkdir"
          ? "mkdir"
          : command === "touch"
            ? "touch"
            : command === "rm"
              ? "remove"
              : "write";
      send({
        type: "EDIT_VIRTUAL_FILE",
        mode,
        path: virtualPath(action, this.#cwd),
        text: mode === "write" ? line.trim().split(/ +/).slice(2).join(" ") : undefined,
      });
      return "Simulation\nVirtual file operation complete";
    }
    if (command === "ollama") {
      const virtualId = key?.replace(/:latest$/, "");
      if (action === "list" && argc === 2)
        return `Simulation\n${models.map(({ id }) => `${id}:latest`).join("\n")}`;
      if (action === "ps" && argc === 2)
        return `Simulation\n${plan?.status === "ready" && plan.engine === "ollama" ? plan.model : "No virtual Ollama service"}`;
      const model = models.find(({ id }) => id === virtualId);
      if (action === "pull")
        throw new Error("UNSUPPORTED_ARGUMENT: model downloads are disabled in Simulation");
      if (argc !== 3 || !model)
        throw new Error("INVALID_ARGUMENT: unknown virtual model or arguments");
      if (action === "show") return `Simulation | Model metadata\n${JSON.stringify(model)}`;
      if (action === "run")
        send({
          type: "RUN_ENGINE_COMMAND",
          settings: settings({ engine: "ollama", model: model.id }),
        });
      else if (action === "stop" && plan?.engine === "ollama" && plan.model === model.id)
        send({ type: "STOP_SIMULATION" });
      else
        throw new Error(
          "UNSUPPORTED_ARGUMENT: unsupported virtual Ollama command or inactive model",
        );
      return `Simulation\n${this.#workspace.snapshot.deployment?.status}`;
    }
    if (command === "llama-server") {
      const args = line.trim().split(/ +/).slice(1);
      if (args.length % 2 !== 0) throw new Error("INVALID_ARGUMENT: expected flag and value pairs");
      const flags = new Map<string, string>();
      for (let i = 0; i < args.length; i += 2) {
        const flag = args[i];
        if (["--parallel", "-np", "--batch-size", "-b"].includes(flag))
          throw new Error("UNMODELED_ARGUMENT: flag is outside the synthetic single-slot profile");
        if (!["-m", "-c", "-ngl"].includes(flag))
          throw new Error("UNSUPPORTED_ARGUMENT: unknown llama-server flag");
        if (flags.has(flag)) throw new Error("INVALID_ARGUMENT: duplicate llama-server flag");
        flags.set(flag, args[i + 1]);
      }
      const file = flags.get("-m");
      const match = file?.match(/^\/models\/([a-z0-9.-]+)\.gguf$/);
      const ctx = flags.get("-c");
      const layers = flags.get("-ngl");
      if (
        !match ||
        !models.some(({ id }) => id === match[1]) ||
        ctx === undefined ||
        layers === undefined
      )
        throw new Error("INVALID_ARGUMENT: expected a synthetic model and -c / -ngl");
      send({
        type: "RUN_ENGINE_COMMAND",
        settings: settings({
          engine: "llama.cpp",
          model: match[1],
          parallel: 1,
          context: integer(ctx),
          gpuLayers: integer(layers),
        }),
      });
      return `Simulation\n${this.#workspace.snapshot.deployment?.status}`;
    }
    if (command === "model" && action === "register" && argc === 3) {
      const text = virtualRead(snapshot.files, virtualPath(key, this.#cwd));
      send({ type: "REGISTER_MODEL", metadata: JSON.parse(text) });
      return "Simulation\nVirtual model metadata registered";
    }
    if (command === "model" && action === "list" && argc === 2)
      return `Simulation\n${models.map(({ id }) => id).join("\n")}`;
    if (command === "model" && action === "show" && argc === 3) {
      const data =
        referenceModels.find(({ id }) => id === key) ?? models.find(({ id }) => id === key);
      if (!data) throw new Error("Unknown virtual model");
      return `Simulation | Model metadata\n${JSON.stringify(data)}`;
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
