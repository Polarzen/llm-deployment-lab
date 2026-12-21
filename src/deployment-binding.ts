import type { DeploymentSettings } from "./deployment.ts";
import { readGpuPlacement } from "./gpu-sharding.ts";
import { isNewEngine } from "./inference-frameworks.ts";
import type { Connection, Device, WorkspaceSnapshot } from "./workspace.ts";

type Reason =
  | "deployment"
  | "host"
  | "cpu"
  | "ram"
  | "gpu"
  | "engine"
  | "model"
  | "os"
  | "software"
  | "storage"
  | "RUNS_ON"
  | "LOADS";
export interface StartIssue {
  reason: Reason;
  message: string;
  hint: string;
  device?: Device;
  missing?: { kind: Connection["kind"]; from: string; to: string };
}
type Topology = Pick<WorkspaceSnapshot, "devices" | "connections" | "environments" | "deployment">;

// One ordered decision for both the executor and its read-only explanation.
export function resolveDeployment(
  state: Topology,
  plan: DeploymentSettings | null = state.deployment,
) {
  const reject = (
    reason: Reason,
    message: string,
    hint: string,
    device?: Device,
    missing?: StartIssue["missing"],
  ) => ({ ok: false as const, issue: { reason, message, hint, device, missing } });
  if (!plan)
    return reject(
      "deployment",
      "Configure a deployment first",
      "从设备库添加设备，连接后选择引擎和模型并应用部署。",
    );
  const active = (id: string, kind: Device["kind"]) =>
    state.devices.find((d) => d.id === id && d.kind === kind && d.enabled);
  const candidates = (kind: Device["kind"]) => state.devices.filter((d) => d.kind === kind);
  const unique = (rows: Device[]) => (rows.length === 1 ? rows[0] : undefined);
  const host = candidates("host").find((d) => d.enabled);
  if (!host)
    return reject(
      "host",
      "Enable a virtual host before running a deployment",
      "请创建或启用虚拟主机",
      unique(candidates("host")),
    );
  if (isNewEngine(plan.engine) && candidates("host").filter((d) => d.enabled).length !== 1)
    return reject(
      "host",
      "New framework requires exactly one enabled host",
      "仅支持单虚拟主机",
      host,
    );
  const contains = state.connections.filter((e) => e.kind === "CONTAINS" && e.from === host.id);
  const attached = (kind: Device["kind"]) =>
    contains.map((e) => active(e.to, kind)).filter((d) => d !== undefined);
  const need = (kind: "cpu" | "ram" | "gpu", message: string) => {
    const all = candidates(kind);
    const target =
      unique(all.filter((d) => contains.some((e) => e.to === d.id))) ??
      unique(all.filter((d) => d.enabled)) ??
      unique(all);
    const hint =
      attached(kind).length > 1
        ? "只保留一个已启用的连接"
        : !all.length
          ? "请创建设备"
          : !target
            ? "请核对设备与主机连接，无法唯一定位"
            : !target.enabled
              ? "请启用设备"
              : "缺少主机连接";
    return reject(
      kind,
      message,
      kind.toUpperCase() + " · " + hint,
      target,
      target?.enabled && !attached(kind).length
        ? { kind: "CONTAINS", from: host.id, to: target.id }
        : undefined,
    );
  };
  const cpus = attached("cpu"),
    rams = attached("ram");
  const required = "Attach exactly one enabled CPU and RAM device to the host";
  if (cpus.length !== 1) return need("cpu", required);
  if (rams.length !== 1) return need("ram", required);
  const [cpu] = cpus,
    [ram] = rams;
  const allGpus = candidates("gpu");
  let selectedGpus: { device: Device; layers: number }[] = [];
  if (plan.gpuPlacement) {
    const placement = readGpuPlacement(plan.gpuPlacement, plan.gpuLayers);
    for (const shard of placement.shards) {
      const device = allGpus.find((a) => a.id === shard.deviceId);
      if (!device)
        return reject("gpu", "GPU binding is missing: " + shard.deviceId, "请重新绑定有效 GPU");
      if (!device.enabled)
        return reject("gpu", "Selected GPU is disabled: " + device.id, "启用已选 GPU", device);
      if (!contains.some((edge) => edge.to === device.id))
        return reject(
          "gpu",
          "Selected GPU is not attached: " + device.id,
          "将已选 GPU 接回主机",
          device,
          { kind: "CONTAINS", from: host.id, to: device.id },
        );
      selectedGpus.push({ device, layers: shard.layers });
    }
  } else if (plan.gpuLayers > 0) {
    const attachedGpus = attached("gpu");
    if (allGpus.length > 1)
      return reject(
        "gpu",
        "Select GPU devices explicitly in a multi-GPU workspace",
        "在部署中指定 GPU 分片",
      );
    if (isNewEngine(plan.engine) && attachedGpus.length !== 1)
      return need("gpu", "New framework requires exactly one attached enabled GPU");
    if (!attachedGpus[0]) return need("gpu", "GPU layers require an enabled attached GPU");
    selectedGpus = [{ device: attachedGpus[0], layers: plan.gpuLayers }];
  }
  // CPU-only legacy runs used the attached GPU for historical metadata, not allocations.
  const gpu = selectedGpus[0]?.device ?? (allGpus.length === 1 ? attached("gpu")[0] : undefined);
  const engine = active(plan.engineDeviceId, "engine"),
    modelDevice = active(plan.modelDeviceId, "model");
  const enable = "Enable the selected engine and model devices";
  if (!engine)
    return reject(
      "engine",
      enable,
      "请选择可用引擎或启用已选引擎",
      candidates("engine").find((d) => d.id === plan.engineDeviceId),
    );
  if (!modelDevice)
    return reject(
      "model",
      enable,
      "请选择可用模型或启用已选模型",
      candidates("model").find((d) => d.id === plan.modelDeviceId),
    );
  const runs = state.connections.filter((e) => e.kind === "RUNS_ON" && e.from === engine.id);
  const osMessage = "Install the selected virtual engine in its linked operating system";
  if (runs.length !== 1) {
    const target = unique(attached("os")) ?? unique(candidates("os"));
    return reject(
      "RUNS_ON",
      osMessage,
      runs.length ? "请核对引擎的多条 RUNS_ON" : "需要引擎 → 操作系统 RUNS_ON，请确认唯一目标",
      engine,
      !runs.length && target ? { kind: "RUNS_ON", from: engine.id, to: target.id } : undefined,
    );
  }
  const os = candidates("os").find((d) => d.id === runs[0].to);
  if (!os?.enabled) return reject("os", osMessage, "请创建或启用关联操作系统", os);
  if (!attached("os").includes(os))
    return reject("os", osMessage, "操作系统未连接到当前主机", os, {
      kind: "CONTAINS",
      from: host.id,
      to: os.id,
    });
  const environment = state.environments.find((entry) => entry.deviceId === os.id);
  if (!environment?.software.some(({ id }) => id === plan.engine))
    return reject("software", osMessage, "请配置虚拟系统并登记 " + plan.engine, os);
  const loads = state.connections.find(
    (e) => e.kind === "LOADS" && e.from === engine.id && e.to === modelDevice.id,
  );
  if (!loads)
    return reject(
      "LOADS",
      "Link the engine to the selected model device",
      "缺少引擎 → 模型连接",
      engine,
      { kind: "LOADS", from: engine.id, to: modelDevice.id },
    );
  const storage = attached("storage");
  if (storage.length > 1)
    return reject(
      "storage",
      "Only one enabled storage device is supported by this simulator",
      "仅支持一个已启用的存储设备",
      host,
    );
  const resources = [
    cpu,
    ram,
    os,
    gpu,
    storage[0],
    ...selectedGpus.map(({ device }) => device),
  ].filter((d) => d !== undefined);
  const edges = [...contains.filter((e) => resources.some((d) => d.id === e.to)), runs[0], loads];
  return {
    ok: true as const,
    host,
    cpu,
    ram,
    gpu,
    selectedGpus,
    engine,
    os,
    modelDevice,
    storage,
    platform: environment.platform,
    edges,
  };
}
export type Binding = Extract<ReturnType<typeof resolveDeployment>, { ok: true }>;
