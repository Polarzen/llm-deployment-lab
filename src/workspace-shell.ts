import {
  ConfigError,
  parseLlamaCommand,
  parseOllamaCommand,
  previewConfig,
  readStrictJson,
} from "./config-draft.ts";
import { type DeploymentSettings, workspacePrefixCapacity } from "./deployment.ts";
import { expertParameters, GiB } from "./domain.ts";
import { previewFaultDisable } from "./fault-repair.ts";
import { makeFault } from "./faults.ts";
import { previewFramework } from "./framework-preflight.ts";
import {
  framework,
  isFrameworkId,
  isNewEngine,
  isSimulationEngine,
} from "./inference-frameworks.ts";
import { isKvLayout } from "./kv-layout.ts";
import { referenceModels, workspaceModels } from "./model-registry.ts";
import { applyContext, applyLayout, previewContext, previewLayout } from "./resource-actions.ts";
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
  "ollama list|ps; ollama show|run|stop <virtual-alias[:latest]> (v0.40.22; no prompts, downloads or flags)",
  "llama-server -m /models/<id>.gguf -c <tokens> -ngl <layers> (v1.1.1; explicit settings only)",
  "config show | config validate <path> | config diff <path> | config apply <path> | config cancel",
  "engine set llama.cpp|ollama|vllm|sglang",
  "model list | model show <id> | model select <id> | model register <virtual-path>",
  "config set context|parallel|gpuLayers|sharedPrefixTokens <integer>",
  "config set precision fp16|int8",
  "config set kvLayout f16-f16|q8_0-f16|q8_0-q8_0 (preview); config kv confirm|cancel",
  "resource explain | capacity context | capacity prefix | capacity apply | capacity cancel",
  "fault list | fault add <kind> <id> <target> [parameter] | fault enable|disable|remove <id>",
  "fault preview-disable <id> | fault apply-disable <id> | fault cancel",
  "gpu set --vram <integer>GiB",
  "simulate",
  "simulation start|step|pause|resume|reset",
  "service status",
  "service stop",
];

import { explainConfigOrigin } from "./config-origin.ts";
import { virtualDirectory, virtualList, virtualPath, virtualRead } from "./workspace-files.ts";

export class WorkspaceShell {
  readonly #workspace: Workspace;
  #sequence = 0;
  #cwd = "/";
  #faultPreview?: { id: string; revision: number };
  #configPreview?: { path: string; revision: number };
  #layoutPreview?: ReturnType<typeof previewLayout>;
  #capacityPreview?: ReturnType<typeof previewContext>;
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
    const send = (payload: Payload, expectedRevision = snapshot.revision) => {
      const result = this.#workspace.dispatch({
        ...payload,
        expectedRevision,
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
        ...(plan.sharedPrefixTokens ? { sharedPrefixTokens: plan.sharedPrefixTokens } : {}),
        ...(plan.gpuPlacement ? { gpuPlacement: plan.gpuPlacement } : {}),
        gpuLayers: plan.gpuLayers,
        precision: plan.precision,
        ...patch,
      };
    }
    function configure(
      patch: Partial<DeploymentSettings>,
      raw: import("./config-origin.ts").DirectInput = patch,
    ) {
      send({ type: "CONFIGURE_DEPLOYMENT", settings: settings(patch), raw });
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
      let parsed: ReturnType<typeof parseOllamaCommand>;
      try {
        parsed = parseOllamaCommand(line.trim().split(/ +/).slice(1));
      } catch (error) {
        if (error instanceof ConfigError)
          throw new Error(`${error.code} at ${error.at}: ${error.message}`);
        throw error;
      }
      if (parsed.action === "list")
        return `Simulation\n${models.map(({ id }) => `${id}:latest`).join("\n")}`;
      if (parsed.action === "ps")
        return `Simulation\n${plan?.status === "ready" && plan.engine === "ollama" ? plan.model : "No virtual Ollama service"}`;
      const model = models.find(({ id }) => id === parsed.model);
      if (!model)
        throw new Error(
          "INVALID at model: unknown virtual alias; downloads are disabled in Simulation",
        );
      if (parsed.action === "show") return `Simulation | Model metadata\n${JSON.stringify(model)}`;
      if (parsed.action === "run")
        send({
          type: "RUN_ENGINE_COMMAND",
          settings: settings({ engine: "ollama", model: model.id }),
          raw: { engine: "ollama", model: parsed.rawModel },
        });
      else if (
        parsed.action === "stop" &&
        plan?.engine === "ollama" &&
        plan.model === model.id &&
        plan.status === "ready"
      )
        send({ type: "STOP_SIMULATION" });
      else throw new Error("INVALID at stop: the selected virtual Ollama service is not ready");
      return `Simulation\n${this.#workspace.snapshot.deployment?.status}`;
    }
    if (command === "llama-server") {
      try {
        const input = parseLlamaCommand(line.trim().split(/ +/).slice(1));
        if (!models.some(({ id }) => id === input.model)) throw new Error("Unknown virtual model");
        const args = line.trim().split(/ +/).slice(1);
        const rawValue = (matching: readonly string[]) =>
          args.findIndex((value, index) => index % 2 === 0 && matching.includes(value));
        send({
          type: "RUN_ENGINE_COMMAND",
          settings: settings(input),
          raw: {
            engine: input.engine,
            parallel: input.parallel,
            model: args[rawValue(["-m", "--model"]) + 1],
            context: args[rawValue(["-c", "--ctx-size"]) + 1],
            gpuLayers: args[rawValue(["-ngl", "--gpu-layers", "--n-gpu-layers"]) + 1],
          },
        });
      } catch (error) {
        if (error instanceof ConfigError) {
          const category =
            error.code === "UNKNOWN_ARGUMENT" ? `UNSUPPORTED_ARGUMENT/${error.code}` : error.code;
          throw new Error(`${category} at ${error.at}: ${error.message}`);
        }
        throw error;
      }
      return `Simulation\n${this.#workspace.snapshot.deployment?.status}`;
    }
    if (command === "model" && action === "register" && argc === 3) {
      const text = virtualRead(snapshot.files, virtualPath(key, this.#cwd));
      send({ type: "REGISTER_MODEL", metadata: readStrictJson(text, 16_384, 8) });
      return "Simulation\nVirtual model metadata registered";
    }
    if (command === "model" && action === "list" && argc === 2)
      return `Simulation\n${models.map(({ id }) => id).join("\n")}`;
    if (command === "model" && action === "show" && argc === 3) {
      const data =
        referenceModels.find(({ id }) => id === key) ?? models.find(({ id }) => id === key);
      if (!data) throw new Error("Unknown virtual model");
      const experts = expertParameters(data);
      return `Simulation | Model metadata\n${JSON.stringify(experts ? { ...data, expertParameters: experts } : data)}`;
    }
    if (command === "help" && argc === 1) return `Simulation\n${commands.join("\n")}`;
    if (command === "config" && action === "show" && argc === 2)
      return (
        "Simulation\n" +
        JSON.stringify(
          snapshot.configOrigin
            ? {
                deployment: plan,
                ...(snapshot.resourceProfile ? { resourceProfile: snapshot.resourceProfile } : {}),
                origin: {
                  ...snapshot.configOrigin,
                  fields: snapshot.configOrigin.fields.map((entry) => ({
                    ...entry,
                    reason: explainConfigOrigin(entry.kind),
                  })),
                },
              }
            : plan,
          null,
          2,
        )
      );
    if (
      command === "config" &&
      action === "kv" &&
      argc === 3 &&
      (key === "confirm" || key === "cancel")
    ) {
      const pending = this.#layoutPreview;
      this.#layoutPreview = undefined;
      if (key === "cancel") return "Simulation\nK/V preview canceled";
      if (!pending) throw new Error("Preview a K/V layout first");
      applyLayout(this.#workspace, pending, "SHELL");
      return "Simulation\nK/V layout applied; simulation not started";
    }
    if (command === "capacity" && argc === 2) {
      if (action === "prefix") {
        this.#capacityPreview = undefined;
        return `Simulation\n${JSON.stringify(workspacePrefixCapacity(snapshot), null, 2)}`;
      }
      if (action === "context") {
        this.#capacityPreview = undefined;
        const pending = previewContext(this.#workspace);
        this.#capacityPreview = pending;
        return `Simulation\n${JSON.stringify({ context: pending.context, ...pending.result }, null, 2)}`;
      }
      if (action === "apply" || action === "cancel") {
        const pending = this.#capacityPreview;
        this.#capacityPreview = undefined;
        if (action === "cancel") return "Simulation\nCapacity preview canceled";
        if (!pending) throw new Error("Preview context capacity first");
        applyContext(this.#workspace, pending, "SHELL");
        return "Simulation\nContext applied; simulation not started";
      }
    }
    if (command === "resource" && action === "explain" && argc === 2) {
      if (!plan) throw new Error("Configure a virtual deployment first");
      const resourceEvents = plan.events.filter(
        (e) =>
          e.type === "WEIGHTS_MEMORY_ESTIMATED" ||
          e.type === "KV_CACHE_ESTIMATED" ||
          e.type === "RESOURCE_CHECK_COMPLETED",
      );
      const preview =
        isNewEngine(plan.engine) && !resourceEvents.length
          ? previewFramework(snapshot, {
              ...settings({}),
              context: String(plan.context),
              parallel: String(plan.parallel),
              sharedPrefixTokens: String(plan.sharedPrefixTokens ?? 0),
              gpuLayers: String(plan.gpuLayers),
            })
          : undefined;
      return `Simulation\n${JSON.stringify({ profile: snapshot.resourceProfile ?? { rule: "phase2-resource-v1", kvLayout: "f16-f16" }, ...(isNewEngine(plan.engine) ? { engine: plan.engine, rule: framework(plan.engine).rule, version: framework(plan.engine).version } : {}), ...(preview?.kind === "simulation" ? { estimated: preview.evidence, conditions: preview.binding?.ok === false ? preview.binding.issue.message : preview.note } : {}), observed: resourceEvents.map((e) => e.diagnostic), note: resourceEvents.length ? "Recorded run, not runtime measurements" : preview ? "Conditional simulation estimate, not a deployed service" : "No run evidence yet. Run or query context capacity." }, null, 2)}`;
    }
    if (command === "config" && action === "cancel" && argc === 2) {
      this.#configPreview = undefined;
      return "Simulation\nConfiguration preview canceled";
    }
    if (command === "config" && argc === 3 && ["validate", "diff", "apply"].includes(action)) {
      const path = virtualPath(key, this.#cwd);
      if (action === "apply") {
        const preview = this.#configPreview;
        this.#configPreview = undefined;
        if (preview?.path !== path)
          throw new Error("Preview this virtual file with config diff first");
        send({ type: "APPLY_CONFIG_FILE", path }, preview.revision);
        return "Simulation\nConfiguration applied; simulation not started";
      }
      if (action === "diff") this.#configPreview = undefined;
      try {
        const preview = previewConfig(snapshot, path);
        if (action === "diff") this.#configPreview = { path, revision: preview.revision };
        const result =
          action === "validate"
            ? { path, rule: preview.rule, engineVersion: preview.engineVersion, valid: true }
            : preview;
        return `Simulation\n${JSON.stringify(result, null, 2)}`;
      } catch (error) {
        if (error instanceof ConfigError)
          return (
            "Simulation\n" +
            JSON.stringify({
              valid: false,
              path,
              code: error.code,
              at: error.at,
              message: error.message,
            })
          );
        throw error;
      }
    }
    if (command === "fault") {
      if (action === "list" && argc === 2)
        return `Simulation\n${JSON.stringify(snapshot.faults ?? [], null, 2)}`;
      if (action === "add" && (argc === 5 || argc === 6)) {
        send({ type: "PUT_FAULT", fault: makeFault(key, value, rest[0], rest[1]) });
        return "Simulation\nVirtual fault added";
      }
      if (action === "cancel" && argc === 2) {
        this.#faultPreview = undefined;
        return "Simulation\nFault repair preview canceled";
      }
      if (action === "preview-disable" && argc === 3) {
        this.#faultPreview = undefined;
        const preview = previewFaultDisable(snapshot, key);
        this.#faultPreview = preview;
        return `Simulation\n${JSON.stringify(preview, null, 2)}`;
      }
      if (action === "apply-disable" && argc === 3) {
        const preview = this.#faultPreview;
        this.#faultPreview = undefined;
        if (preview?.id !== key) throw new Error("Preview this repair first");
        send({ type: "SET_FAULT_ENABLED", target: key, enabled: false }, preview.revision);
        return "Simulation\nFault disabled; simulation not started";
      }
      if ((action === "enable" || action === "disable") && argc === 3) {
        send({ type: "SET_FAULT_ENABLED", target: key, enabled: action === "enable" });
        return "Simulation\nVirtual fault state updated";
      }
      if (action === "remove" && argc === 3) {
        send({ type: "REMOVE_FAULT", target: key });
        return "Simulation\nVirtual fault removed";
      }
      throw new Error("Unsupported virtual fault command");
    }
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
    } else if (command === "engine" && action === "set" && argc === 3) {
      if (!isSimulationEngine(key))
        throw new Error(
          isFrameworkId(key)
            ? `${framework(key).label} is reference-only`
            : "Unsupported virtual framework",
        );
      configure({ engine: key });
    } else if (
      command === "model" &&
      action === "select" &&
      argc === 3 &&
      models.some(({ id }) => id === key)
    )
      configure({ model: key });
    else if (command === "config" && action === "set" && argc === 4 && rest.length === 0) {
      if (key === "kvLayout") {
        this.#layoutPreview = undefined;
        if (!isKvLayout(value)) throw new Error("Unsupported simulated K/V layout");
        const pending = previewLayout(this.#workspace, value, "Shell");
        this.#layoutPreview = pending;
        return `Simulation\n${JSON.stringify({ before: pending.before, after: pending.after, profile: pending.profile, confirmWith: "config kv confirm" }, null, 2)}`;
      }
      if (
        key === "context" ||
        key === "parallel" ||
        key === "gpuLayers" ||
        key === "sharedPrefixTokens"
      )
        configure({ [key]: integer(value) }, { [key]: value });
      else if (key === "precision" && (value === "fp16" || value === "int8"))
        configure({ precision: value });
      else throw new Error("Unsupported virtual configuration field");
    } else throw new Error("Unsupported virtual command");
    return `Simulation\n${this.#workspace.snapshot.deployment?.status ?? "unconfigured"}`;
  }
}
