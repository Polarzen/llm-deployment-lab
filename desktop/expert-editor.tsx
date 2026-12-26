import React, { createContext, useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { standardClusterNode } from "../src/cluster-examples.ts";
import {
  type EditableNode,
  exportNodeSetup,
  importNodeSetup,
  newClusterNode,
} from "../src/cluster-setup.ts";
import { GiB, type ModelProfile } from "../src/domain.ts";
import { captureExpert, expertOwners, expertPlans } from "../src/expert-source.ts";
import { type ExpertChoice, type ExpertRequest, type ExpertSettings, expertColumns } from "../src/expert-types.ts";
import { isNewEngine } from "../src/inference-frameworks.ts";
import { workspaceModels } from "../src/model-registry.ts";
import type { TensorBinding, TensorFault, TensorLink, TensorMember } from "../src/tensor-types.ts";
import type { Action, ConnectionKind, DeviceKind } from "../src/workspace.ts";
import { modelOptions } from "../src/workspace-identity.ts";
import "./expert-editor.css";

export type ExpertDraft = { nodes: EditableNode[]; settings: ExpertSettings };
type PhysicalCard = ExpertRequest["home"];
type Direction = Pick<TensorLink, "from" | "to" | "fromGpu" | "toGpu">;
type FaultTarget = Omit<TensorFault, "step">;
type Override = ExpertSettings["overrides"][number];
type ActionInput<T = Action> = T extends Action ? Omit<T, "source" | "id" | "expectedRevision"> : never;

const blankCard = (): TensorMember => ({ node: "", gpu: "", multiplier: 1 });
const hasCard = ({ node, gpu }: PhysicalCard) => Boolean(node && gpu);
const cardKey = ({ node, gpu }: FaultTarget) => JSON.stringify([node, gpu]);
const cardName = ({ node, gpu }: FaultTarget) => (gpu === null ? `${node} 整机` : `${node}/${gpu}`);
const sameCard = (a: PhysicalCard, b: PhysicalCard) => a.node === b.node && a.gpu === b.gpu;
const directionKey = ({ from, to, fromGpu, toGpu }: Direction) => JSON.stringify([from, fromGpu, to, toGpu]);
const directionName = ({ from, to, fromGpu, toGpu }: Direction) =>
  fromGpu === null ? `${from} → ${to}` : `${from}/${fromGpu} → ${to}/${toGpu}`;
const columnNames = { replica: "全副本本地", linear: "连续放置", "round-robin": "轮转放置", manual: "手动放置" };
const idRule = /^[A-Za-z0-9_-]{1,32}$/;
const steps = (length: number) => Array.from({ length }, (_, index) => index);
const patchAt = <T,>(items: T[], index: number, value: T) => items.map((item, i) => i === index ? value : item);
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const registered = (node: EditableNode) => {
  const { deployment } = node.workspace.snapshot;
  return deployment ? [deployment, ...node.instances] : node.instances;
};
const modelsFor = (nodes: EditableNode[]) => [
  ...new Map(
    [...workspaceModels, ...nodes.flatMap((node) => node.workspace.snapshot.customModels)].map((model) => [model.id, model]),
  ).values(),
];
function epModel(model: ModelProfile | undefined): model is ModelProfile & { moe: NonNullable<ModelProfile["moe"]> } {
  return Boolean(model?.moe && (model.architecture === "gqa" || model.architecture === "mla") &&
    model.layers <= 256 && model.hidden <= 65536 && model.moe.routedExperts <= 64 &&
    model.moe.activeExperts <= 4);
}
const cardsFor = (nodes: EditableNode[]) => nodes.flatMap((node) => node.workspace.snapshot.devices
  .filter((device) => device.kind === "gpu")
  .map((device) => ({ node: node.id, gpu: device.id, name: device.name, enabled: device.enabled })));

function nextId(prefix: string, used: readonly string[]) {
  let index = 1;
  while (used.includes(prefix + index)) index++;
  return prefix + index;
}

function swap<T>(items: T[], index: number, target: number): T[] {
  const result = [...items];
  [result[index], result[target]] = [result[target], result[index]];
  return result;
}

function physicalDirections(members: TensorMember[]) {
  const cards = members.filter(hasCard);
  const edges = new Map<string, Direction>();
  for (const from of cards) {
    for (const to of cards) {
      if (sameCard(from, to)) continue;
      const local = from.node === to.node;
      const edge = { from: from.node, to: to.node, fromGpu: local ? from.gpu : null, toGpu: local ? to.gpu : null };
      edges.set(directionKey(edge), edge);
    }
  }
  return [...edges.values()];
}

function bindingFor(node: EditableNode, modelId: string): TensorBinding {
  const rows = registered(node);
  const match = rows.find((row) => row.model === modelId && isNewEngine(row.engine) && row.precision === "fp16");
  if (match) return { node: node.id, engineDeviceId: match.engineDeviceId, modelDeviceId: match.modelDeviceId };
  const loads = node.workspace.snapshot.connections.filter((edge) => edge.kind === "LOADS" &&
    !rows.some((row) => row.modelDeviceId === edge.to));
  return {
    node: node.id,
    engineDeviceId: loads.length === 1 ? loads[0].from : "",
    modelDeviceId: loads.length === 1 ? loads[0].to : "",
  };
}

function bindingsFor(nodes: EditableNode[], members: TensorMember[], settings: Pick<ExpertSettings, "modelId" | "bindings">) {
  return nodes.filter((node) => members.some((member) => member.node === node.id))
    .map((node) => settings.bindings.find((binding) => binding.node === node.id) ?? bindingFor(node, settings.modelId));
}

function defaults(model: ModelProfile | undefined, group: number) {
  if (!epModel(model)) return { layers: [], manual: [], choices: [] };
  const { expertLayers, routedExperts, activeExperts } = model.moe;
  const share = Math.floor(10000 / activeExperts);
  return {
    layers: steps(expertLayers).map((i) => model.layers - expertLayers + i + 1),
    manual: routedExperts >= group ? expertOwners("linear", routedExperts, group, []) : [],
    choices: steps(activeExperts).map((expert) => ({
      expert,
      weight: share + (expert < 10000 % activeExperts ? 1 : 0),
    })),
  };
}

export function expertDraftFromNodes(
  nodes: EditableNode[],
  links: TensorLink[] = [],
  members?: TensorMember[],
): ExpertDraft {
  // These nodes are owned by the experimental draft, separate from the source preview.
  const selected = nodes.flatMap(registered)[0];
  const model = modelsFor(nodes).find((entry) => entry.id === selected?.model);
  const candidateCards = cardsFor(nodes);
  const candidates = members?.filter(hasCard) ??
    candidateCards.map(({ node, gpu }) => ({ node, gpu, multiplier: 1 }));
  const group = candidates.length <= 2 ? 2 : candidates.length <= 4 ? 4 : 8;
  const modelId = epModel(model) ? model.id : "";
  const assigned = candidates.length <= 8 && nodes.length <= 4 &&
    nodes.every((node) => candidates.filter((card) => card.node === node.id).length <= 4)
    ? candidates : [];
  const ranks = steps(group).map((index) => assigned[index] ?? blankCard());
  const availableDirections = physicalDirections(ranks);
  const directionKeys = new Set(availableDirections.map(directionKey));
  const copiedLinks = links.filter((link) => directionKeys.has(directionKey(link)));
  const initial = defaults(model, group);
  const settings: ExpertSettings = {
    modelId,
    engine: isNewEngine(selected?.engine) ? selected.engine : "sglang",
    context: Math.min(selected?.context ?? 8192, epModel(model) ? model.maxContext : 32768, 32768),
    members: ranks,
    bindings: bindingsFor(nodes, ranks, { modelId, bindings: [] }),
    links: [
      ...copiedLinks,
      ...availableDirections.filter((edge) => edge.fromGpu !== null &&
        !copiedLinks.some((link) => directionKey(link) === directionKey(edge)))
        .map((edge) => ({ ...edge, bandwidth: 4096, latency: 0, enabled: true })),
    ],
    offline: [],
    window: 4,
    common: 2,
    compute: 3,
    merge: 1,
    layers: initial.layers,
    manual: initial.manual,
    requests: [{
      id: "A", arrivalStep: 0, inputTokens: 1, outputTokens: 1,
      home: assigned.length ? { node: assigned[0].node, gpu: assigned[0].gpu } : { node: "", gpu: "" },
      choices: initial.choices,
    }],
    overrides: [],
  };
  return { nodes, settings };
}

const PendingField = createContext<(id: string, invalid: boolean) => void>(() => {});

function Field({ label, testId, value, check, save, numeric }: {
  label: string;
  testId?: string;
  value: string;
  check: (value: string) => string;
  save: (value: string) => void;
  numeric?: boolean;
}) {
  const [edit, setEdit] = useState<{ anchor: string; raw: string }>();
  const [composing, setComposing] = useState(false);
  const composition = useRef(false);
  const id = useId();
  const mark = useContext(PendingField);
  const raw = edit?.anchor === value ? edit.raw : value;
  const error = composing ? "请完成输入" : check(raw);
  // Structural invalidity is reported by capture, while local uncommitted text also blocks actions.
  const pending = composing || Boolean(edit?.anchor === value && error);
  useLayoutEffect(() => {
    if (!pending) return;
    mark(id, true);
    return () => mark(id, false);
  }, [id, mark, pending]);
  function input(text: string) {
    if (composition.current || check(text)) {
      setEdit({ anchor: value, raw: text });
    } else {
      setEdit(undefined);
      if (text !== value) save(text);
    }
  }
  return <label className="expert-field">
    <span>{label}</span>
    <input
      data-testid={testId}
      value={raw}
      inputMode={numeric ? "numeric" : undefined}
      aria-invalid={Boolean(error)}
      aria-describedby={error ? id : undefined}
      onChange={(event) => input(event.currentTarget.value)}
      onCompositionStart={() => { composition.current = true; setComposing(true); }}
      onCompositionEnd={(event) => {
        composition.current = false;
        setComposing(false);
        input(event.currentTarget.value);
      }}
    />
    {error && <small id={id}>{error}</small>}
  </label>;
}

function Num({ min = 0, max, value, save, ...props }: {
  label: string; testId?: string; value: number; min?: number; max: number; save: (value: number) => void;
}) {
  return <Field {...props} numeric value={String(value)} check={(raw) =>
    /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) && Number(raw) >= min && Number(raw) <= max
      ? "" : `请输入 ${min}–${max} 的十进制整数`}
    save={(raw) => save(Number(raw))}
  />;
}

function BindingFields({ node, binding, write }: {
  node: EditableNode; binding: TensorBinding; write: (binding: TensorBinding) => void;
}) {
  const { devices, connections } = node.workspace.snapshot;
  const engines = devices.filter((device) => device.kind === "engine");
  const models = devices.filter((device) => device.kind === "model");
  return <div className="expert-fields">
    <label className="expert-field">引擎设备
      <select data-testid={`expert-node-${node.id}-engine`} value={binding.engineDeviceId}
        aria-invalid={!engines.some((device) => device.id === binding.engineDeviceId)}
        onChange={(event) => {
          const engineDeviceId = event.currentTarget.value;
          const edges = connections.filter((edge) => edge.from === engineDeviceId && edge.kind === "LOADS");
          write({ ...binding, engineDeviceId, modelDeviceId: edges.length === 1 ? edges[0].to : "" });
        }}>
        <option value="">选择引擎设备</option>
        {engines.map((device) => <option key={device.id}>{device.id}</option>)}
      </select>
    </label>
    <label className="expert-field">模型设备
      <select data-testid={`expert-node-${node.id}-model`} value={binding.modelDeviceId}
        aria-invalid={!models.some((device) => device.id === binding.modelDeviceId)}
        onChange={(event) => write({ ...binding, modelDeviceId: event.currentTarget.value })}>
        <option value="">选择模型设备</option>
        {models.map((device) => <option key={device.id}>{device.id}</option>)}
      </select>
    </label>
  </div>;
}

function Hardware({ node, binding, modelId, context, change, replace, writeBinding, requestDelete }: {
  node: EditableNode;
  binding?: TensorBinding;
  modelId: string;
  context: number;
  change: () => void;
  replace: (node: EditableNode) => void;
  writeBinding: (binding: TensorBinding) => void;
  requestDelete: (deviceId: string, action: () => boolean) => void;
}) {
  const state = node.workspace.snapshot;
  const [error, setError] = useState("");
  const [kind, setKind] = useState<DeviceKind>("gpu");
  const [deviceId, setDeviceId] = useState("gpu-extra");
  const [edge, setEdge] = useState<ConnectionKind>("CONTAINS");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [pressure, setPressure] = useState("");
  const [bytes, setBytes] = useState(1);
  const prefix = `expert-node-${node.id}`;
  const pressurePools = state.devices.filter((device) => device.kind === "gpu" || device.kind === "ram");
  function send(action: ActionInput, notify = true) {
    const result = node.workspace.dispatch({ ...action, id: "expert-edit", source: "GUI" });
    setError(result.ok ? "" : result.message);
    if (result.ok && notify) change();
    return result.ok;
  }
  function editPressure(id: string, value: number) {
    try {
      const stored = exportNodeSetup(node);
      replace(importNodeSetup({ ...stored, faults: stored.faults.map((fault) =>
        fault.id === id && "bytes" in fault ? { ...fault, bytes: value } : fault) }));
      setError("");
    } catch (error) {
      setError(message(error));
    }
  }
  return <div className="expert-stack">
    <Field label="节点名称" value={node.name} check={(name) =>
      name.trim() && name.length <= 64 ? "" : "请输入 1–64 个字符"}
      save={(name) => replace({ ...node, name })} />
    {binding && <BindingFields node={node} binding={binding} write={writeBinding} />}
    {registered(node).map((row, index) => <p key={index}>
      已登记 {row.engineDeviceId} → {row.modelDeviceId} · {row.model} · {row.engine} · {row.precision}
      {row.model !== modelId && " · 当前模型不同，请检查绑定"}
    </p>)}
    {!state.devices.length && <div><button type="button" data-testid={`${prefix}-scaffold`}
      onClick={() => replace(standardClusterNode(node.id, node.name,
        [workspaceModels.some((model) => model.id === modelId) ? modelId : "lab:moe-gqa-4b"], 16 * GiB, 1, 2, context))}>
      搭建双卡虚拟主机
    </button></div>}
    <details>
      <summary>本地硬件与虚拟操作系统</summary>
      <div className="expert-stack">
        {state.devices.map((device) => <div className="expert-card" key={device.id}>
          <strong>{device.kind} · {device.id} · {device.name}</strong>
          {device.capacityBytes !== undefined && <div className="expert-fields">
            <Num label="容量 B" testId={`${prefix}-${device.id}-capacity`} value={device.capacityBytes}
              min={device.reservedBytes ?? 0} max={Number.MAX_SAFE_INTEGER}
              save={(capacityBytes) => send({ type: "UPDATE_DEVICE", target: device.id, patch: { capacityBytes } })} />
            <Num label="系统预留 B" testId={`${prefix}-${device.id}-reserved`} value={device.reservedBytes ?? 0}
              max={device.capacityBytes}
              save={(reservedBytes) => send({ type: "UPDATE_DEVICE", target: device.id, patch: { reservedBytes } })} />
          </div>}
          <div className="expert-actions">
            <label><input type="checkbox" checked={device.enabled}
              onChange={(event) => send({ type: "UPDATE_DEVICE", target: device.id, patch: { enabled: event.currentTarget.checked } })} />启用</label>
            <button type="button" onClick={() => requestDelete(device.id, () => send({ type: "DELETE_DEVICE", target: device.id }, false))}>删除设备</button>
          </div>
          {device.kind === "os" && <div>
            {state.environments.filter((environment) => environment.deviceId === device.id)
              .map((environment) => <p key={environment.deviceId}>{environment.platform} · {environment.software.map((software) => software.id).join("、") || "暂无框架"}</p>)}
            <div className="expert-actions">
              {(["linux", "windows"] as const).map((platform) => <button type="button" key={platform}
                onClick={() => send({ type: "CONFIGURE_VIRTUAL_OS", target: device.id, platform, version: "virtual", hostname: "virtual-node" })}>
                配置 {platform}</button>)}
              {(["sglang", "vllm"] as const).map((software) => {
                const installed = state.environments.some((environment) => environment.deviceId === device.id &&
                  environment.software.some((entry) => entry.id === software));
                return <button type="button" key={software} onClick={() => send({
                  type: installed ? "UNINSTALL_VIRTUAL_SOFTWARE" : "INSTALL_VIRTUAL_SOFTWARE", target: device.id, software,
                })}>{installed ? "卸载" : "安装"} {software}</button>;
              })}
            </div>
          </div>}
        </div>)}
        <div className="expert-actions">
          <label>设备类型 <select value={kind} onChange={(event) => setKind(event.currentTarget.value as DeviceKind)}>
            {["host", "cpu", "ram", "storage", "gpu", "os", "engine", "model"].map((value) => <option key={value}>{value}</option>)}
          </select></label>
          <label>设备 ID <input value={deviceId} maxLength={80} onChange={(event) => setDeviceId(event.currentTarget.value)} /></label>
          <button type="button" onClick={() => send({ type: "CREATE_DEVICE", device: {
            id: deviceId, name: deviceId, kind, enabled: true,
            ...(["gpu", "ram", "storage"].includes(kind) ? { capacityBytes: 16 * GiB, reservedBytes: 0 } : {}),
          } })}>添加设备</button>
        </div>
        {state.connections.map((entry) => <div className="expert-actions" key={entry.id}>
          <span>{entry.from} → {entry.to} · {entry.kind}</span>
          <button type="button" onClick={() => send({ type: "DISCONNECT_DEVICES", target: entry.id })}>断开</button>
        </div>)}
        <div className="expert-actions">
          {([
            ["源设备", from, setFrom], ["目标设备", to, setTo],
          ] as const).map(([label, value, set]) => <label key={label}>{label}
            <select value={value} onChange={(event) => set(event.currentTarget.value)}>
              <option value="">请选择</option>
              {state.devices.map((device) => <option key={device.id}>{device.id}</option>)}
            </select>
          </label>)}
          <label>连接关系 <select value={edge} onChange={(event) => setEdge(event.currentTarget.value as ConnectionKind)}>
            {["CONTAINS", "RUNS_ON", "LOADS"].map((value) => <option key={value}>{value}</option>)}
          </select></label>
          <button type="button" disabled={!from || !to} onClick={() => send({
            type: "CONNECT_DEVICES", connection: { id: crypto.randomUUID(), from, to, kind: edge },
          })}>连接设备</button>
        </div>
      </div>
    </details>
    <details open>
      <summary>外部占用与压力</summary>
      {state.allocations.map((allocation) => <p key={allocation.id}>
        {allocation.deviceId} · 所有者 {allocation.ownerId} · {allocation.allocatedBytes} B
      </p>)}
      {state.faults?.map((fault) => <div className="expert-actions" key={fault.id}>
        {"bytes" in fault ? <Num label={`${fault.target} · ${fault.id} · 压力 B`}
          testId={`${prefix}-${fault.target}-pressure-${fault.id}`}
          min={1} max={Number.MAX_SAFE_INTEGER} value={fault.bytes} save={(value) => editPressure(fault.id, value)} />
          : <span>{fault.target} · {fault.kind}</span>}
        <label><input type="checkbox" checked={fault.enabled} onChange={(event) =>
          send({ type: "SET_FAULT_ENABLED", target: fault.id, enabled: event.currentTarget.checked })} />启用</label>
        <button type="button" onClick={() => send({ type: "REMOVE_FAULT", target: fault.id })}>移除</button>
      </div>)}
      {pressurePools.length > 0 && <div className="expert-actions">
        <label>压力目标 <select value={pressure} onChange={(event) => setPressure(event.currentTarget.value)}>
          <option value="">选择 GPU/RAM</option>
          {pressurePools.map((device) => <option key={device.id}>{device.id}</option>)}
        </select></label>
        <Num label="新增压力 B" min={1} max={Number.MAX_SAFE_INTEGER} value={bytes} save={setBytes} />
        <button type="button" disabled={!pressurePools.some((device) => device.id === pressure)} onClick={() =>
          send({ type: "PUT_FAULT", fault: { id: nextId("pressure-", state.faults?.map((fault) => fault.id) ?? []),
            target: pressure, kind: pressurePools.find((device) => device.id === pressure)?.kind === "ram" ? "ram-pressure" : "vram-pressure",
            enabled: true, duration: "run", bytes } })}>添加压力</button>
      </div>}
    </details>
    {error && <p role="alert" className="expert-error">{error}</p>}
  </div>;
}

function Choices({ choices, count, active, write, prefix }: {
  choices: ExpertChoice[]; count: number; active: number;
  write: (choices: ExpertChoice[]) => void; prefix: string;
}) {
  const sum = choices.reduce((total, choice) => total + choice.weight, 0);
  const duplicates = new Set(choices.map((choice) => choice.expert)).size !== choices.length;
  const valid = choices.length === active && sum === 10000 && !duplicates &&
    choices.every((choice) => choice.expert >= 0 && choice.expert < count);
  return <div className="expert-stack">
    <p aria-invalid={!valid}>
      {choices.length}/{active} 项 · 权重和 {sum}/10000
      {duplicates && " · 专家编号重复"}
      {choices.length !== active && " · 请按当前模型重置选择项"}
    </p>
    {choices.map((choice, index) => <div className="expert-actions" key={index}>
      <strong>选择 {index + 1}</strong>
      <Num label="专家 ID" testId={`${prefix}-expert-${index}`} value={choice.expert}
        max={Math.max(0, count - 1)} save={(expert) => write(patchAt(choices, index, { ...choice, expert }))} />
      <Num label="权重" testId={`${prefix}-weight-${index}`} value={choice.weight}
        min={1} max={10000} save={(weight) => write(patchAt(choices, index, { ...choice, weight }))} />
      <span>{(choice.weight / 100).toFixed(2)}%</span>
    </div>)}
  </div>;
}

function Placement({ settings, model, update }: {
  settings: ExpertSettings;
  model: ModelProfile & { moe: NonNullable<ModelProfile["moe"]> };
  update: (patch: Partial<ExpertSettings>) => void;
}) {
  const { members, manual, layers, requests, overrides } = settings;
  const group = members.length;
  const count = model.moe.routedExperts;
  const [layer, setLayer] = useState(layers[0] ?? 1);
  const [range, setRange] = useState({ from: 0, to: 0, rank: 0 });
  const expertLayer = layers.includes(layer);
  const manualValid = manual.length === count && manual.every((rank) => rank >= 0 && rank < group) &&
    new Set(manual).size === group;
  const owners = count >= group ? {
    linear: expertOwners("linear", count, group, []),
    "round-robin": expertOwners("round-robin", count, group, []),
  } : undefined;
  const hits = steps(count).map(() => 0);
  if (expertLayer) {
    for (const request of requests) {
      for (let token = 1; token <= request.outputTokens; token++) {
        const choices = overrides.find((row) => row.request === request.id && row.token === token && row.layer === layer)?.choices ?? request.choices;
        for (const choice of choices) if (choice.expert >= 0 && choice.expert < count) hits[choice.expert]++;
      }
    }
  }
  function assign(from: number, to: number, rank: number) {
    if (!owners || from > to || to >= count || rank >= group) return;
    update({ manual: steps(count).map((expert) =>
      expert >= from && expert <= to ? rank : manual[expert] ?? -1) });
  }
  return <details className="expert-section" open>
    <summary>专家放置与选中次数</summary>
    <div className="expert-stack">
      <div className="expert-actions">
        <label>全局层 <select data-testid="expert-placement-layer" value={layer} onChange={(event) => setLayer(Number(event.currentTarget.value))}>
          {steps(model.layers).map((index) => <option key={index} value={index + 1}>
            {index + 1} · {layers.includes(index + 1) ? "专家层" : "共享层"}
          </option>)}
        </select></label>
        <button type="button" data-testid="expert-manual-copy-linear" disabled={!owners}
          onClick={() => owners && update({ manual: owners.linear })}>复制连续到手动表</button>
        <button type="button" data-testid="expert-manual-copy-round-robin" disabled={!owners}
          onClick={() => owners && update({ manual: owners["round-robin"] })}>复制轮转到手动表</button>
      </div>
      <p aria-invalid={!manualValid}>{manualValid ? "每张卡至少常驻 1 位专家，放置应用到所有专家层。" :
        "手动表需要为每位专家设置有效 Rank，每张卡至少分配 1 位专家。"}</p>
      <div className="expert-actions">
        <Num label="起始专家" testId="expert-range-start" value={range.from} max={count - 1}
          save={(from) => setRange({ ...range, from })} />
        <Num label="末尾专家" testId="expert-range-end" value={range.to} max={count - 1}
          save={(to) => setRange({ ...range, to })} />
        <label>目标 Rank <select value={range.rank} data-testid="expert-range-rank"
          onChange={(event) => setRange({ ...range, rank: Number(event.currentTarget.value) })}>
          {steps(group).map((rank) => <option value={rank} key={rank}>Rank {rank}</option>)}
        </select></label>
        <button type="button" data-testid="expert-range-assign" disabled={!owners || range.from > range.to || range.to >= count || range.rank >= group}
          onClick={() => assign(range.from, range.to, range.rank)}>分配编号范围</button>
      </div>
      {expertLayer ? <div className="expert-scroll expert-experts" role="region" tabIndex={0} aria-label="专家放置表">
        <table>
          <thead><tr><th scope="col">专家 ID</th><th scope="col">连续</th><th scope="col">轮转</th><th scope="col">手动</th><th scope="col">计划选中</th></tr></thead>
          <tbody>{steps(count).map((expert) => <tr key={expert}>
            <th scope="row">{expert}</th>
            <td>{owners ? `Rank ${owners.linear[expert]}` : "—"}</td>
            <td>{owners ? `Rank ${owners["round-robin"][expert]}` : "—"}</td>
            <td><select data-testid={`expert-manual-${expert}`} aria-label={`专家 ${expert} 手动 Rank`}
              disabled={!owners} value={manual[expert] >= 0 && manual[expert] < group ? manual[expert] : -1}
              onChange={(event) => {
                const rank = Number(event.currentTarget.value);
                if (rank >= 0) assign(expert, expert, rank);
              }}>
              <option value={-1} disabled>请选择</option>
              {members.map((member, rank) => <option value={rank} key={rank}>Rank {rank}{hasCard(member) ? ` · ${cardName(member)}` : ""}</option>)}
            </select></td>
            <td>{hits[expert] || "0 · 未使用"}</td>
          </tr>)}</tbody>
        </table>
      </div> : <p>第 {layer} 层是共享计算层，无专家。</p>}
    </div>
  </details>;
}

function LinkSettings({ settings, update }: {
  settings: ExpertSettings; update: (patch: Partial<ExpertSettings>) => void;
}) {
  const { links, members } = settings;
  const available = physicalDirections(members);
  const keys = new Set(links.map(directionKey));
  const rows = [...links, ...available.filter((direction) => !keys.has(directionKey(direction)))];
  return <details className="expert-section" open>
    <summary>有向链路 · {links.length}/{rows.length} 已定义</summary>
    <p>机内按 GPU 对，机间按节点对。正向和返回方向分别定义。保守预检按所有计划选择检查所需方向。</p>
    {rows.length === 0 && <p>至少选两张卡后才能定义方向。</p>}
    {rows.map((edge, row) => {
      const link = links[row];
      const prefix = `expert-link-${row}`;
      return <div className="expert-line" key={directionKey(edge)}>
        <strong>{directionName(edge)}</strong>
        {link ? <>
          <label><input type="checkbox" data-testid={`${prefix}-enabled`} checked={link.enabled}
            onChange={(event) => update({ links: patchAt(links, row, { ...link, enabled: event.currentTarget.checked }) })} />
            {link.enabled ? "已启用" : "已禁用"}</label>
          <Num label="带宽 B/步" testId={`${prefix}-bandwidth`} value={link.bandwidth} min={1} max={1048576}
            save={(bandwidth) => update({ links: patchAt(links, row, { ...link, bandwidth }) })} />
          <Num label="固定延迟 步" testId={`${prefix}-latency`} value={link.latency} max={64}
            save={(latency) => update({ links: patchAt(links, row, { ...link, latency }) })} />
          <button type="button" data-testid={`${prefix}-remove`} onClick={() => update({ links: links.filter((_, index) => index !== row) })}>移除方向</button>
        </> : <>
          <span>未定义</span>
          <button type="button" data-testid={`${prefix}-add`} onClick={() => update({ links: [...links, { ...edge, bandwidth: 4096, latency: 0, enabled: true }] })}>
            定义方向
          </button>
        </>}
      </div>;
    })}
  </details>;
}

function FaultSettings({ settings, bound, update }: {
  settings: ExpertSettings; bound: number | undefined; update: (patch: Partial<ExpertSettings>) => void;
}) {
  const cards = settings.members.filter(hasCard);
  const targets: FaultTarget[] = [
    ...new Set(cards.map((card) => card.node)),
  ].map((node) => ({ node, gpu: null }));
  targets.push(...cards.map(({ node, gpu }) => ({ node, gpu })));
  const used = new Set(settings.offline.map(cardKey));
  const available = targets.find((target) => !used.has(cardKey(target)));
  return <details className="expert-section">
    <summary>离线事件 · {settings.offline.length}/8</summary>
    <div className="expert-stack">
      <p>{bound === undefined ? "完成输入后显示离线步上限。" : `当前离线步上限 ${bound}。`}</p>
      <div><button type="button" data-testid="expert-offline-add" disabled={!available || settings.offline.length >= 8}
        onClick={() => available && update({ offline: [...settings.offline, { ...available, step: 0 }] })}>添加离线事件</button></div>
      {settings.offline.map((fault, index) => {
        const impact = settings.members.flatMap((card, rank) =>
          card.node === fault.node && (fault.gpu === null || fault.gpu === card.gpu) ? [`Rank ${rank}`] : []);
        return <div className="expert-line" key={cardKey(fault)}>
          <label>物理目标 <select data-testid={`expert-offline-${index}-target`} value={cardKey(fault)}
            onChange={(event) => {
              const target = targets.find((entry) => cardKey(entry) === event.currentTarget.value);
              if (target) update({ offline: patchAt(settings.offline, index, { ...target, step: fault.step }) });
            }}>
            {targets.map((target) => <option key={cardKey(target)} value={cardKey(target)}
              disabled={cardKey(target) !== cardKey(fault) && used.has(cardKey(target))}>{cardName(target)}</option>)}
          </select></label>
          <Num label="离线步" testId={`expert-offline-${index}-step`} value={fault.step}
            max={bound ?? Number.MAX_SAFE_INTEGER} save={(step) => update({ offline: patchAt(settings.offline, index, { ...fault, step }) })} />
          <span>影响 {impact.join("、") || "无参与 Rank"}</span>
          <button type="button" data-testid={`expert-offline-${index}-remove`}
            onClick={() => update({ offline: settings.offline.filter((_, row) => row !== index) })}>移除离线事件</button>
        </div>;
      })}
    </div>
  </details>;
}

function RequestOverrides({ request, settings, defaults, count, active, update, prefix }: {
  request: ExpertRequest; settings: ExpertSettings; defaults: ExpertChoice[]; count: number; active: number;
  update: (patch: Partial<ExpertSettings>) => void; prefix: string;
}) {
  const [token, setToken] = useState(1);
  const [selectedLayer, setLayer] = useState<number>();
  const position = Math.min(token, request.outputTokens);
  const layer = selectedLayer !== undefined && settings.layers.includes(selectedLayer) ? selectedLayer : settings.layers[0];
  const matching = settings.overrides.findIndex((row) => row.request === request.id && row.token === position && row.layer === layer);
  const override = settings.overrides[matching];
  const countForRequest = settings.overrides.filter((row) => row.request === request.id).length;
  return <div className="expert-stack">
    <div className="expert-actions">
      <label>输出位置 <select value={position} data-testid={`${prefix}-override-position`}
        onChange={(event) => setToken(Number(event.currentTarget.value))}>
        {steps(request.outputTokens).map((index) => <option key={index} value={index + 1}>{index + 1}</option>)}
      </select></label>
      <label>专家层 <select value={layer ?? ""} data-testid={`${prefix}-override-layer`}
        onChange={(event) => setLayer(Number(event.currentTarget.value))}>
        {settings.layers.length === 0 && <option value="">暂无专家层</option>}
        {settings.layers.map((value) => <option value={value} key={value}>{value}</option>)}
      </select></label>
      <span>{countForRequest} 个覆盖 · 此处{override ? "使用覆盖" : "使用请求模板"}</span>
      {override ? <button type="button" data-testid={`${prefix}-override-remove`}
        onClick={() => update({ overrides: settings.overrides.filter((_, index) => index !== matching) })}>
        恢复模板
      </button> : <button type="button" data-testid={prefix === "expert-request-0" ? "expert-override-add" : `${prefix}-override-add`}
        disabled={layer === undefined || settings.overrides.length >= 256 || !active}
        onClick={() => layer !== undefined && update({ overrides: [...settings.overrides, {
          request: request.id, token: position, layer, choices: request.choices.length === active ? request.choices : defaults,
        }] })}>添加覆盖</button>}
    </div>
    {override && <>
      <Choices key={`${position}/${layer}`} choices={override.choices} count={count} active={active}
        prefix={`${prefix}-override`} write={(choices) => update({ overrides: patchAt(settings.overrides, matching, { ...override, choices }) })} />
      <div><button type="button" onClick={() => update({ overrides: patchAt(settings.overrides, matching, { ...override, choices: defaults }) })}>
        重置此处选择项
      </button></div>
    </>}
  </div>;
}

type ConfirmChange = (title: string, items: string[], apply: () => void) => void;
const overrideLabel = ({ request, token, layer }: Override) => `${request} · 位置 ${token} · 第 ${layer} 层`;
const slotCount = (engine: ExpertSettings["engine"], length: number) => engine === "vllm" ? 16 * Math.ceil(length / 16) : length;

function Requests({ settings, model, update, confirm }: {
  settings: ExpertSettings; model: ModelProfile | undefined;
  update: (patch: Partial<ExpertSettings>) => void; confirm: ConfirmChange;
}) {
  const { requests, overrides, members, engine, context } = settings;
  const initial = defaults(model, members.length);
  const count = model?.moe?.routedExperts ?? 0;
  const active = model?.moe?.activeExperts ?? 0;
  const contextMax = Math.min(model?.maxContext ?? 32768, 32768);
  const outputs = requests.reduce((total, request) => total + request.outputTokens, 0);
  function patch(index: number, request: ExpertRequest, rest: Partial<ExpertSettings> = {}) {
    update({ requests: patchAt(requests, index, request), ...rest });
  }
  function beforeLosing(lost: Override[], next: ExpertRequest[], title: string) {
    const apply = () => update({ requests: next, overrides: overrides.filter((row) => !lost.includes(row)) });
    if (lost.length) confirm(title, lost.map(overrideLabel), apply);
    else apply();
  }
  return <details className="expert-section" open>
    <summary>请求归属、Top-K 模板与覆盖</summary>
    <div className="expert-stack">
      <p>请求 {requests.length}/16 · 总输出 {outputs}/64 · 覆盖 {overrides.length}/256。选择按输入顺序合并。</p>
      <div><button type="button" data-testid="expert-request-add" disabled={requests.length >= 16 || outputs >= 64}
        onClick={() => {
          const first = members.find(hasCard);
          update({ requests: [...requests, { id: nextId("R", requests.map((request) => request.id)),
            arrivalStep: 0, inputTokens: 1, outputTokens: 1,
            home: first ? { node: first.node, gpu: first.gpu } : { node: "", gpu: "" }, choices: initial.choices }] });
        }}>添加请求</button></div>
      {requests.map((request, index) => {
        const rank = members.findIndex((card) => hasCard(card) && sameCard(card, request.home));
        const prefix = `expert-request-${index}`;
        const length = request.inputTokens + request.outputTokens;
        return <details className="expert-card" key={index} open={index === 0 || undefined}>
          <summary>{request.id} · {rank < 0 ? "待选归属卡" : `Rank ${rank} · ${cardName(request.home)}`} · 输出 {request.outputTokens}</summary>
          <div className="expert-stack">
            <div className="expert-fields">
              <Field label="请求 ID" testId={`${prefix}-id`} value={request.id}
                check={(raw) => !idRule.test(raw) ? "请输入 1–32 位 ASCII 字母、数字、短横线或下划线" :
                  requests.some((other, row) => row !== index && other.id === raw) ? "请求 ID 重复" : ""}
                save={(id) => patch(index, { ...request, id }, {
                  overrides: overrides.map((row) => row.request === request.id ? { ...row, request: id } : row),
                })} />
              <label className="expert-field">归属 GPU
                <select data-testid={`${prefix}-home`} aria-invalid={rank < 0} value={rank < 0 ? "" : cardKey(request.home)}
                  onChange={(event) => {
                    const card = members.find((entry) => cardKey(entry) === event.currentTarget.value);
                    if (card) patch(index, { ...request, home: { node: card.node, gpu: card.gpu } });
                  }}>
                  <option value="">选择归属卡</option>
                  {members.map((card, rank) => hasCard(card) &&
                    <option key={cardKey(card)} value={cardKey(card)}>Rank {rank} · {cardName(card)}</option>)}
                </select>
              </label>
              <Num label="到达步 t" testId={`${prefix}-arrival`} value={request.arrivalStep} max={4096}
                save={(arrivalStep) => patch(index, { ...request, arrivalStep })} />
              <Num label="输入 I" testId={`${prefix}-input`} value={request.inputTokens} min={1}
                max={Math.max(1, contextMax - request.outputTokens)} save={(inputTokens) => patch(index, { ...request, inputTokens })} />
              <Num label="输出 O" testId={`${prefix}-output`} value={request.outputTokens} min={1}
                max={Math.max(1, Math.min(64 - outputs + request.outputTokens, contextMax - request.inputTokens))}
                save={(outputTokens) => beforeLosing(overrides.filter((row) => row.request === request.id && row.token > outputTokens),
                  patchAt(requests, index, { ...request, outputTokens }), "缩减输出会移除以下位置覆盖")} />
            </div>
            <p aria-invalid={length > contextMax}>逻辑长度 {length} · 实际槽数 {slotCount(engine, length)}
              {length > context && ` · 高于部署上下文 ${context}，到达时拒绝`}</p>
            <div className="expert-actions">
              <button type="button" data-testid={`${prefix}-up`} disabled={index === 0}
                onClick={() => update({ requests: swap(requests, index, index - 1) })}>请求上移</button>
              <button type="button" data-testid={`${prefix}-down`} disabled={index === requests.length - 1}
                onClick={() => update({ requests: swap(requests, index, index + 1) })}>请求下移</button>
              <button type="button" data-testid={`${prefix}-remove`} disabled={requests.length === 1}
                onClick={() => beforeLosing(overrides.filter((row) => row.request === request.id),
                  requests.filter((_, row) => row !== index), "删除请求会移除以下覆盖")}>删除请求</button>
              <button type="button" disabled={!active}
                onClick={() => patch(index, { ...request, choices: initial.choices })}>重置模板选择项</button>
            </div>
            <Choices choices={request.choices} count={count} active={active} prefix={prefix}
              write={(choices) => patch(index, { ...request, choices })} />
            <RequestOverrides request={request} settings={settings} defaults={initial.choices}
              count={count} active={active} update={update} prefix={prefix} />
          </div>
        </details>;
      })}
    </div>
  </details>;
}

function preview(draft: ExpertDraft) {
  try {
    // Fault coordinates are checked separately so the editor can show the current admissible bound.
    const source = captureExpert(draft.nodes, { ...draft.settings, offline: [] });
    const plans = expertPlans(source);
    const bound = plans[0]?.bound;
    const invalidFault = draft.settings.offline.find((fault) => bound !== undefined && fault.step > bound);
    return { source, plans, bound,
      error: invalidFault ? `${cardName(invalidFault)} 的离线步 ${invalidFault.step} 超出上限 ${bound}。` : "" };
  } catch (error) {
    return { error: message(error), source: undefined, plans: [], bound: undefined };
  }
}

function budget(bytes: number | bigint) {
  return `${bytes.toLocaleString("en-US")} B（${(Number(bytes) / GiB).toFixed(3)} GiB）`;
}

function BudgetPreview({ value }: { value: ReturnType<typeof preview> }) {
  if (!value.source) return null;
  const source = value.source;
  const { requests } = source.settings;
  const needs = (blocker: string) => blocker.replace(/Missing enabled direction (\[[^\]]+\])/, (_, coordinate) => {
    const [from, fromGpu, to, toGpu] = JSON.parse(coordinate) as [string, string | null, string, string | null];
    return `所需方向未启用 ${directionName({ from, to, fromGpu, toGpu })}`;
  }).replace("dispatch,", "分发，").replace("combine,", "回送，");
  return <details className="expert-section" data-testid="expert-budget">
    <summary>四列资源、请求试放与方向预检</summary>
    <div className="expert-stack">
      {value.plans.map((plan) => <details key={plan.column} className="expert-card">
        <summary>{columnNames[plan.column]} · {plan.blockers.length ? `${plan.blockers.length} 项阻断` : "预检通过"}</summary>
        {plan.blockers.length > 0 && <ul>{plan.blockers.map((blocker, index) => <li key={index}>{needs(blocker)}</li>)}</ul>}
        <div className="expert-stack">
          {plan.pools.map((pool) => <p key={`${pool.node}/${pool.id}`}>
            {pool.node}/{pool.id} · {pool.kind} · {pool.available === null ? "余量未知" : `余量 ${budget(pool.available)}`}
            {pool.required !== null && ` · 所需 ${budget(pool.required)}`}
          </p>)}
          {plan.cards.map((card) => {
            const facts = source.nodes.find((node) => node.node === card.node);
            const pool = facts?.pools.find((entry) => entry.id === card.gpu);
            const available = BigInt(card.available) - BigInt(card.weight) - BigInt(card.buffer);
            const pressure = facts?.faults.reduce((total, fault) => fault.target === card.gpu && "bytes" in fault ?
              total + BigInt(fault.bytes) : total, 0n) ?? 0n;
            return <details key={card.rank} className="expert-card">
              <summary>Rank {card.rank} · {cardName(card)} · {card.experts.length} 位专家 · {available < 0 ? `常驻缺 ${-available} B` : `空闲 ${available} B`}</summary>
              <p>每个专家层持有 {card.experts.join("、")}</p>
              <p>容量 {budget(pool?.capacity ?? 0)} · 系统预留 {budget(pool?.reserved ?? 0)} · 压力 {budget(pressure)}</p>
              {pool?.owners.map((owner) => <p key={owner.id}>旧所有者 {owner.ownerId} · {owner.id} · {budget(owner.bytes)}</p>)}
              <p>净可用 {budget(card.available)} · 常驻权重 W {budget(card.weight)} · 交换区 B {budget(card.buffer)}</p>
              <p>向量 {budget(plan.vector)} · 每槽 KV {budget(card.kvPerSlot)}</p>
              {plan.requests.filter((row) => row.home === card.rank).map((row) => {
                const request = requests.find((entry) => entry.id === row.id);
                const kv = BigInt(row.slots) * BigInt(card.kvPerSlot);
                const shortage = BigInt(row.bytes) - available;
                return <p key={row.id}>{row.id} · {row.slots} 槽 · 增量 J {budget(row.bytes)}
                  {" · "}KV {budget(kv)} · 工作区 {budget(BigInt(row.bytes) - kv)}
                  {shortage > 0n && ` · 空闲缺 ${shortage} B`}
                  {request && request.inputTokens + request.outputTokens > source.settings.context && " · 超出部署上下文"}</p>;
              })}
            </details>;
          })}
        </div>
      </details>)}
    </div>
  </details>;
}

export function ExpertEditor({ draft, onChange, onPending, balanceMode = false }: {
  balanceMode?: boolean;
  draft: ExpertDraft;
  onChange: (draft: ExpertDraft) => void;
  onPending: (pending: boolean) => void;
}) {
  const { nodes, settings } = draft;
  const { members, modelId, layers } = settings;
  const models = modelsFor(nodes).filter(epModel);
  const model = models.find((entry) => entry.id === modelId);
  const contextMax = Math.min(model?.maxContext ?? 32768, 32768);
  const cards = cardsFor(nodes);
  const check = useMemo(() => preview(draft), [draft]);
  const [nodeError, setNodeError] = useState("");
  const [pendingFields, setPendingFields] = useState<Set<string>>(() => new Set());
  const [confirmation, setConfirmation] = useState<{
    title: string; items: string[]; anchor: ExpertDraft; apply: () => void;
  }>();
  const dialog = useRef<HTMLDialogElement>(null);
  const activator = useRef<HTMLElement>();
  const confirmId = useId();
  const awaitingConfirmation = confirmation?.anchor === draft;
  const mark = useCallback((id: string, invalid: boolean) => setPendingFields((old) => {
    if (old.has(id) === invalid) return old;
    const next = new Set(old);
    if (invalid) next.add(id); else next.delete(id);
    return next;
  }), []);
  useLayoutEffect(() => {
    onPending(pendingFields.size > 0 || awaitingConfirmation);
  }, [onPending, pendingFields.size, awaitingConfirmation]);
  useLayoutEffect(() => {
    const modal = dialog.current;
    if (awaitingConfirmation && modal && !modal.open) {
      modal.showModal();
    } else if (!awaitingConfirmation && modal?.open) {
      modal.close();
      activator.current?.focus();
    }
  }, [awaitingConfirmation]);

  function update(patch: Partial<ExpertSettings>) {
    onChange({ nodes, settings: { ...settings, ...patch } });
  }
  const confirm: ConfirmChange = (title, items, apply) => {
    activator.current = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    setConfirmation({ title, items, apply, anchor: draft });
  };
  function remap(nextMembers: TensorMember[], nextNodes = nodes, title?: string, extra: string[] = [], before?: () => boolean) {
    const keys = new Set(physicalDirections(nextMembers).map(directionKey));
    const lostLinks = settings.links.filter((link) => !keys.has(directionKey(link)));
    const lostFaults = settings.offline.filter((fault) => !nextMembers.some((card) => hasCard(card) &&
      card.node === fault.node && (fault.gpu === null || card.gpu === fault.gpu)));
    const lostRequests = settings.requests.filter((request) => hasCard(request.home) &&
      !nextMembers.some((card) => sameCard(card, request.home)));
    const lostCards = members.filter((card) => hasCard(card) && !nextMembers.some((next) => sameCard(card, next)));
    const affected = [
      ...extra,
      ...lostCards.map((card) => `移出 ${cardName(card)}`),
      ...lostRequests.map((request) => `请求 ${request.id} · 清空归属 ${cardName(request.home)}`),
      ...lostLinks.map((link) => `移除方向 ${directionName(link)}`),
      ...lostFaults.map((fault) => `移除离线事件 ${cardName(fault)} · 第 ${fault.step} 步`),
    ];
    function apply() {
      if (before && !before()) return;
      const staged = bindingsFor(nextNodes, nextMembers, settings).map((binding) => {
        const devices = nextNodes.find((node) => node.id === binding.node)?.workspace.snapshot.devices ?? [];
        return { ...binding,
          engineDeviceId: devices.some((device) => device.id === binding.engineDeviceId) ? binding.engineDeviceId : "",
          modelDeviceId: devices.some((device) => device.id === binding.modelDeviceId) ? binding.modelDeviceId : "",
        };
      });
      onChange({ nodes: nextNodes, settings: {
        ...settings, members: nextMembers, bindings: staged,
        requests: settings.requests.map((request) => lostRequests.includes(request) ?
          { ...request, home: { node: "", gpu: "" } } : request),
        links: settings.links.filter((link) => !lostLinks.includes(link)),
        offline: settings.offline.filter((fault) => !lostFaults.includes(fault)),
      } });
    }
    if (title || affected.length) confirm(title ?? "确认调整物理卡与相关引用", affected, apply);
    else apply();
  }
  function resize(group: number) {
    const orphaned = settings.manual.flatMap((rank, expert) => rank >= group ? [expert] : []);
    remap(steps(group).map((rank) => members[rank] ?? blankCard()), nodes,
      orphaned.length ? "确认调整专家组规模" : undefined,
      orphaned.length ? [`手动表需要重新分配专家 ${orphaned.join("、")}`] : []);
  }
  function setModel(id: string) {
    const next = models.find((entry) => entry.id === id);
    if (!next) return;
    const initial = defaults(next, members.length);
    const lost = settings.overrides.filter((row) => !initial.layers.includes(row.layer));
    const context = Math.min(settings.context, next.maxContext);
    const bindings = bindingsFor(nodes, members, { modelId: id, bindings: [] });
    const changes: string[] = [];
    for (const binding of bindings) {
      if (binding.engineDeviceId) continue;
      const node = nodes.find(item => item.id === binding.node)!;
      const prior = settings.bindings.find(item => item.node === node.id);
      const edges = node.workspace.snapshot.connections.filter(edge => edge.kind === "LOADS");
      const selected = edges.find(edge => edge.from === prior?.engineDeviceId && edge.to === prior.modelDeviceId)
        ?? (edges.length === 1 ? edges[0] : undefined);
      if (!selected) continue;
      binding.engineDeviceId = selected.from;
      binding.modelDeviceId = selected.to;
      changes.push(node.id + " · " + selected.from + " → " + selected.to + " · 改为 " + id + "（FP16）");
    }
    const apply = () => {
      try {
        // Modify independent copies so a failed node cannot leave a partially rebound draft.
        const updated = nodes.map(node => {
          const binding = bindings.find(item => item.node === node.id);
          if (!binding?.modelDeviceId || !registered(node).some(row =>
            row.modelDeviceId === binding.modelDeviceId && (row.model !== id || row.precision !== "fp16"))) return node;
          const copy = importNodeSetup(exportNodeSetup(node));
          const gpu = members.find(item => item.node === node.id)?.gpu;
          if (!gpu) throw new Error(node.id + " 请先选择 GPU");
          const replacement = {
            model: id, engine: settings.engine, context, parallel: 1, precision: "fp16" as const,
            sharedPrefixTokens: 0,
          };
          copy.instances = copy.instances.map(row => row.modelDeviceId === binding.modelDeviceId
            ? { ...row, ...replacement, shards: [{ deviceId: gpu, layers: next.layers }] } : row);
          if (copy.workspace.snapshot.deployment?.modelDeviceId === binding.modelDeviceId) {
            const outcome = copy.workspace.dispatch({
              type: "CONFIGURE_DEPLOYMENT", id: "expert-rebind", source: "GUI",
              settings: { ...replacement, engineDeviceId: binding.engineDeviceId,
                modelDeviceId: binding.modelDeviceId, gpuLayers: next.layers },
            });
            if (!outcome.ok) throw new Error(node.id + " · " + outcome.message);
          }
          return copy;
        });
        setNodeError("");
        onChange({ nodes: updated, settings: {
          ...settings, modelId: id, context, layers: initial.layers, bindings,
          manual: settings.manual.length ? settings.manual : initial.manual,
          requests: settings.requests.map(request => request.choices.length ? request : { ...request, choices: initial.choices }),
          overrides: settings.overrides.filter(row => !lost.includes(row)),
        } });
      } catch (error) {
        setNodeError(message(error));
      }
    };
    if (modelId || changes.length) confirm("仅切换草稿模型与默认专家层，核对手动表及选择项",
      [...changes, ...lost.map(row => "删除失效覆盖 · " + overrideLabel(row))], apply);
    else apply();
  }
  function setLayers(next: number[]) {
    const lost = settings.overrides.filter((row) => !next.includes(row.layer));
    const apply = () => update({ layers: next, overrides: settings.overrides.filter((row) => !lost.includes(row)) });
    if (lost.length) confirm("修改专家层会移除以下覆盖", lost.map(overrideLabel), apply);
    else apply();
  }
  function addNode(original?: EditableNode) {
    const id = nextId("H", nodes.map((node) => node.id));
    try {
      const name = original ? `${original.name.slice(0, 60)} 副本` : id;
      let added = newClusterNode(id, name);
      if (original) {
        const data = exportNodeSetup(original);
        added = importNodeSetup({ ...data, id, name, workspace: { ...data.workspace, projectId: id, name } });
      }
      onChange({ nodes: [...nodes, added], settings });
      setNodeError("");
    } catch (error) {
      setNodeError(message(error));
    }
  }
  function replaceNode(node: EditableNode) {
    const nextNodes = nodes.map((entry) => entry.id === node.id ? node : entry);
    const previous = settings.bindings.find((entry) => entry.node === node.id);
    const nextSettings = previous && !previous.engineDeviceId && !previous.modelDeviceId ?
      { ...settings, bindings: settings.bindings.filter((binding) => binding.node !== node.id) } : settings;
    onChange({ nodes: nextNodes, settings: { ...settings, bindings: bindingsFor(nextNodes, members, nextSettings) } });
  }
  const selectedCount = members.filter(hasCard).length;
  const expertise = model?.moe;
  const shared = model && expertise ? BigInt(model.parameters) -
    BigInt(expertise.expertLayers) * BigInt(expertise.routedExperts) * BigInt(expertise.parametersPerExpert) : null;
  return <PendingField.Provider value={mark}>
    <section className="expert-editor" data-testid="expert-editor"
      onKeyDown={(event) => {
        if ((event.key === "Enter" || event.code === "Enter" || event.code === "NumpadEnter") &&
          (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}>
      <details className="expert-section" open>
        <summary>模型与解码条件</summary>
        <div className="expert-stack">
          <p>每条请求固定一张归属卡，KV 留在该卡。脚本按输出位置选择专家，全组按轮同步。</p>
          <div className="expert-fields">
            <label className="expert-field">MoE 模型
              <select data-testid="expert-model" value={model?.id ?? ""} aria-invalid={!model}
                onChange={(event) => setModel(event.currentTarget.value)}>
                <option value="" disabled>选择 GQA 或 MLA MoE 模型</option>
                {modelOptions(models).map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
              </select>
            </label>
            <label className="expert-field">框架
              <select data-testid="expert-engine" value={settings.engine}
                onChange={(event) => {
                  const engine = event.currentTarget.value;
                  if (isNewEngine(engine)) update({ engine });
                }}><option value="sglang">SGLang</option><option value="vllm">vLLM</option></select>
            </label>
            <Num label="部署上下文 Ctx" testId="expert-context" min={1} max={contextMax} value={settings.context}
              save={(context) => update({ context })} />
            <Num label="并发窗口 P" testId="expert-window" min={1} max={8} value={settings.window}
              save={(window) => update({ window })} />
            <Num label="共享计算 步" testId="expert-common" min={1} max={4096} value={settings.common}
              save={(common) => update({ common })} />
            <Num label="单份专家计算 步" testId="expert-compute" min={1} max={4096} value={settings.compute}
              save={(compute) => update({ compute })} />
            <Num label="单位置合并 步" testId="expert-merge" min={1} max={4096} value={settings.merge}
              save={(merge) => update({ merge })} />
          </div>
          {model && expertise && <>
            <p>FP16 · 全层 GPU · {model.layers} 层 · 每层 {expertise.routedExperts} 位专家 · Top-{expertise.activeExperts}
              {" · "}单层单专家参数 {expertise.parametersPerExpert.toLocaleString("en-US")} · 共享参数 {shared?.toLocaleString("en-US")}</p>
            <div className="expert-actions">
              <Field label="专家全局层号（逗号分隔）" testId="expert-layers" value={layers.join(",")}
                check={(raw) => {
                  const list = raw.split(",").map(Number);
                  return /^\d+(,\s*\d+)*$/.test(raw) && list.length === expertise.expertLayers &&
                    list.every((layer, index) => layer >= 1 && layer <= model.layers && (index === 0 || layer > list[index - 1]))
                    ? "" : `请输入 ${expertise.expertLayers} 个严格递增的 1–${model.layers} 层号`;
                }}
                save={(raw) => setLayers(raw.split(",").map(Number))} />
              <button type="button" data-testid="expert-layers-default"
                onClick={() => setLayers(defaults(model, members.length).layers)}>恢复末尾专家层</button>
            </div>
          </>}
        </div>
      </details>
      <details className="expert-section" open>
        <summary>物理卡顺序 · {selectedCount}/{members.length} 已选择</summary>
        <div className="expert-stack">
          <div className="expert-actions">
            <label>专家组卡数 <select data-testid="expert-group" value={members.length}
              onChange={(event) => resize(Number(event.currentTarget.value))}>
              {[2, 4, 8].map((group) => <option key={group} value={group}>{group}</option>)}
            </select></label>
            <span>移动卡时，归属、倍率、链路和故障跟随物理卡，手动专家表仍指向 Rank。</span>
          </div>
          {members.map((card, rank) => <div className="expert-line" key={hasCard(card) ? cardKey(card) : `vacant-${rank}`}>
            <strong>Rank {rank}</strong>
            <label className="expert-field">物理 GPU
              <select data-testid={`expert-card-${rank}-select`} value={hasCard(card) ? cardKey(card) : ""}
                aria-invalid={!hasCard(card) || !cards.some((entry) => sameCard(entry, card))}
                onChange={(event) => {
                  const found = cards.find((entry) => cardKey(entry) === event.currentTarget.value);
                  remap(patchAt(members, rank, found ? { node: found.node, gpu: found.gpu, multiplier: 1 } : blankCard()));
                }}>
                <option value="">待选 GPU</option>
                {cards.map((entry) => <option key={cardKey(entry)} value={cardKey(entry)}
                  disabled={members.some((other, index) => index !== rank && sameCard(other, entry)) ||
                    members.filter((other, index) => index !== rank && other.node === entry.node).length >= 4}>
                  {cardName(entry)} · {entry.name}{entry.enabled ? "" : " · 已禁用"}
                </option>)}
              </select>
            </label>
            {hasCard(card) && <Num label="耗时倍率" testId={`expert-card-${rank}-multiplier`}
              min={1} max={8} value={card.multiplier} save={(multiplier) =>
                update({ members: patchAt(members, rank, { ...card, multiplier }) })} />}
            <button type="button" data-testid={`expert-card-${rank}-up`} disabled={rank === 0}
              onClick={() => update({ members: swap(members, rank, rank - 1) })}>Rank 上移</button>
            <button type="button" data-testid={`expert-card-${rank}-down`} disabled={rank === members.length - 1}
              onClick={() => update({ members: swap(members, rank, rank + 1) })}>Rank 下移</button>
            {hasCard(card) && <span>归属 {settings.requests.filter((request) => sameCard(request.home, card)).map((request) => request.id).join("、") || "无"}</span>}
          </div>)}
        </div>
      </details>
      <details className="expert-section" open>
        <summary>虚拟节点、设备绑定与压力</summary>
        <div className="expert-stack">
          <div><button type="button" data-testid="expert-node-add" disabled={nodes.length >= 4} onClick={() => addNode()}>添加空白节点</button></div>
          {nodeError && <p role="alert" className="expert-error">{nodeError}</p>}
          {nodes.map((node) => {
            const binding = settings.bindings.find((entry) => entry.node === node.id);
            return <details key={node.id} className="expert-card" data-testid={`expert-node-${node.id}`}>
              <summary>{node.name} · {node.id}</summary>
              <div className="expert-stack">
                <div className="expert-actions">
                  <button type="button" data-testid={`expert-node-${node.id}-clone`} disabled={nodes.length >= 4}
                    onClick={() => addNode(node)}>复制节点</button>
                  <button type="button" data-testid={`expert-node-${node.id}-remove`}
                    onClick={() => remap(members.map((member) => member.node === node.id ? blankCard() : member),
                      nodes.filter((entry) => entry.id !== node.id), `删除虚拟节点 ${node.id}`)}>删除节点</button>
                </div>
                <Hardware node={node} binding={binding} modelId={modelId} context={settings.context}
                  change={() => onChange({ nodes: [...nodes], settings })} replace={replaceNode}
                  writeBinding={(value) => update({ bindings: settings.bindings.map((entry) => entry.node === node.id ? value : entry) })}
                  requestDelete={(deviceId, action) => remap(
                    members.map((member) => member.node === node.id && member.gpu === deviceId ? blankCard() : member),
                    nodes, `删除设备 ${node.id}/${deviceId}`,
                    binding && (binding.engineDeviceId === deviceId || binding.modelDeviceId === deviceId) ? ["清除受影响的引擎或模型绑定"] : [],
                    action,
                  )} />
              </div>
            </details>;
          })}
        </div>
      </details>
      {model && <Placement key={modelId} settings={settings} model={model} update={update} />}
      <Requests settings={settings} model={model} update={update} confirm={confirm} />
      <LinkSettings settings={settings} update={update} />
      <FaultSettings settings={settings} bound={check.bound} update={update} />
      {pendingFields.size > 0 ? <p role="status">请先完成当前字段编辑。</p> :
        check.error && <p role="status" className="expert-error" data-testid="expert-precheck-error">{check.error}</p>}
      {!balanceMode && pendingFields.size === 0 && <BudgetPreview value={check} />}
      <dialog ref={dialog} className="expert-confirm" aria-labelledby={confirmId}
        onCancel={(event) => { event.preventDefault(); event.stopPropagation(); setConfirmation(undefined); }}
        onKeyDown={(event) => { if (event.key === "Escape") event.stopPropagation(); }}>
        {confirmation && <>
          <strong id={confirmId}>{confirmation.title}</strong>
          {confirmation.items.length > 0 && <ul>{confirmation.items.map((item, index) => <li key={index}>{item}</li>)}</ul>}
          <div className="expert-actions">
            <button type="button" autoFocus data-testid="expert-edit-cancel" onClick={() => setConfirmation(undefined)}>取消</button>
            <button type="button" data-testid="expert-edit-confirm" onClick={() => {
              if (awaitingConfirmation) confirmation.apply();
              setConfirmation(undefined);
            }}>确认</button>
          </div>
        </>}
      </dialog>
    </section>
  </PendingField.Provider>;
}
