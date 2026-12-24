import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import { standardClusterNode } from "../src/cluster-examples.ts";
import {
  exportNodeSetup,
  importNodeSetup,
  newClusterNode,
  type EditableNode,
} from "../src/cluster-setup.ts";
import type { ClusterLink } from "../src/cluster-source.ts";
import { resolveDeployment } from "../src/deployment-binding.ts";
import type { ModelProfile } from "../src/domain.ts";
import { faultLimit } from "../src/faults.ts";
import { isNewEngine } from "../src/inference-frameworks.ts";
import { workspaceModels } from "../src/model-registry.ts";
import { tensorPlan } from "../src/tensor-ring.ts";
import { captureTensor } from "../src/tensor-source.ts";
import type {
  TensorBinding,
  TensorFault,
  TensorLink,
  TensorMember,
  TensorSettings,
} from "../src/tensor-types.ts";
import { modelOptions } from "../src/workspace-identity.ts";
import type { Action, ConnectionKind, DeviceKind } from "../src/workspace.ts";
import "./tensor-editor.css";

export type TensorDraft = { nodes: EditableNode[]; settings: TensorSettings };
type ActionInput<T = Action> = T extends Action
  ? Omit<T, "source" | "id" | "expectedRevision">
  : never;
type Direction = Pick<TensorLink, "from" | "to" | "fromGpu" | "toGpu">;

const GiB = 1024 ** 3;
const bandwidthMax = 1_048_576;
const deviceKinds = ["host", "cpu", "ram", "storage", "gpu", "os", "engine", "model"] as const;
const connectionKinds = ["CONTAINS", "RUNS_ON", "LOADS"] as const;
const idPattern = "[A-Za-z0-9_\\-]{1,32}";
const devicePattern = "[A-Za-z0-9][A-Za-z0-9_\\-]{0,79}";
const memberKey = (m: Pick<TensorMember, "node" | "gpu">) => JSON.stringify([m.node, m.gpu]);
const directionKey = (l: Direction) => JSON.stringify([l.from, l.fromGpu, l.to, l.toGpu]);
const direction = (from: TensorMember, to: TensorMember): Direction => ({
  from: from.node,
  to: to.node,
  fromGpu: from.node === to.node ? from.gpu : null,
  toGpu: from.node === to.node ? to.gpu : null,
});
const defaultLink = (edge: Direction): TensorLink => ({
  ...edge,
  bandwidth: 4096,
  latency: 0,
  enabled: true,
});
const directionLabel = ({ from, to, fromGpu, toGpu }: Direction) =>
  fromGpu === null ? `${from} → ${to}` : `${from}/${fromGpu} → ${to}/${toGpu}`;
export const defaultFfn = (id: string) => (id === "gqa" ? 6656 : id === "dense" ? 4608 : 0);
const supported = (m: ModelProfile) =>
  (m.architecture === "mha" || m.architecture === "gqa") &&
  !m.moe &&
  m.layers <= 256 &&
  m.hidden <= 65_536;
const modelsAt = (node: EditableNode) => [
  ...workspaceModels,
  ...node.workspace.snapshot.customModels,
];
const localDirections = (members: TensorMember[]) =>
  members.flatMap((from) =>
    members
      .filter((to) => from.node === to.node && from.gpu !== to.gpu)
      .map((to) => direction(from, to)),
  );

function hasModelConflict(node: EditableNode, modelDeviceId: string, model: string) {
  const deployment = node.workspace.snapshot.deployment;
  return [...node.instances, ...(deployment ? [deployment] : [])].some(
    (binding) => binding.modelDeviceId === modelDeviceId && binding.model !== model,
  );
}

function preferredBinding(
  node: EditableNode,
  model: string,
  engine: TensorSettings["engine"],
): TensorBinding {
  const s = node.workspace.snapshot;
  const candidates = s.devices
    .filter((d) => d.kind === "engine")
    .flatMap((device) =>
      s.connections
        .filter((e) => e.kind === "LOADS" && e.from === device.id)
        .map((e) => ({
          node: node.id,
          engineDeviceId: device.id,
          modelDeviceId: e.to,
        })),
    );
  const valid = candidates.filter(
    (entry) =>
      !hasModelConflict(node, entry.modelDeviceId, model) &&
      !s.allocations.some((a) => a.ownerId === entry.engineDeviceId) &&
      candidates.filter((e) => e.engineDeviceId === entry.engineDeviceId).length === 1 &&
      resolveDeployment(s, {
        ...entry,
        model,
        engine,
        context: 1,
        parallel: 1,
        precision: "fp16",
        gpuLayers: 0,
        sharedPrefixTokens: 0,
      }).ok,
  );
  function matches(entry: TensorBinding) {
    return (
      node.instances.some(
        (i) =>
          i.model === model &&
          i.engine === engine &&
          i.engineDeviceId === entry.engineDeviceId &&
          i.modelDeviceId === entry.modelDeviceId,
      ) ||
      (s.deployment?.model === model &&
        s.deployment.engine === engine &&
        s.deployment.engineDeviceId === entry.engineDeviceId &&
        s.deployment.modelDeviceId === entry.modelDeviceId)
    );
  }
  return (
    valid.find(matches) ??
    valid[0] ??
    candidates.find(matches) ??
    candidates[0] ?? { node: node.id, engineDeviceId: "", modelDeviceId: "" }
  );
}

function initialCards(nodes: EditableNode[]) {
  const groups = nodes
    .map((node) => {
      const cards = node.workspace.snapshot.devices.filter((d) => d.kind === "gpu");
      return [...cards.filter((d) => d.enabled), ...cards.filter((d) => !d.enabled)].map((d) => ({
        node: node.id,
        gpu: d.id,
        multiplier: 1,
      }));
    })
    .filter((group) => group.length);
  const members = groups.map((group) => group[0]);
  for (const group of groups) members.push(...group.slice(1, 5 - members.length));
  const size =
    members.length >= 4 ? 4 : members.length === 3 && groups.length < 3 ? 2 : members.length;
  return members.slice(0, size);
}

export function tensorDraftFromNodes(
  nodes: EditableNode[],
  links: ClusterLink[] = [],
): TensorDraft {
  const choices = nodes.flatMap((node) => {
    const s = node.workspace.snapshot;
    return [...node.instances, ...(s.deployment ? [s.deployment] : [])].flatMap((row) => {
      const model = [...workspaceModels, ...s.customModels].find((m) => m.id === row.model);
      return model ? [{ row, model }] : [];
    });
  });
  const selected =
    choices.find(({ row, model }) => supported(model) && isNewEngine(row.engine)) ?? choices[0];
  const modelId = selected?.model.id ?? "gqa";
  const engine = isNewEngine(selected?.row.engine) ? selected.row.engine : "sglang";
  const members = initialCards(nodes);
  const initial: TensorSettings = {
    modelId,
    engine,
    context: selected?.row.context ?? 8192,
    ffn: defaultFfn(modelId),
    attention: 16,
    feedForward: 16,
    members,
    bindings: nodes.map((node) => preferredBinding(node, modelId, engine)),
    links: [
      ...localDirections(members).map(defaultLink),
      ...links.map((link) => ({ ...link, fromGpu: null, toGpu: null })),
    ],
    requests: [{ id: "A", arrivalStep: 0, inputTokens: 3, outputTokens: 1 }],
    offline: [],
  };
  return { nodes, settings: updateMembers(nodes, initial, members) };
}

function nextId(prefix: string, ids: string[]) {
  let i = 1;
  while (ids.includes(prefix + i)) i++;
  return prefix + i;
}

function move<T>(rows: T[], index: number, delta: number): T[] {
  const copy = [...rows];
  [copy[index], copy[index + delta]] = [copy[index + delta], copy[index]];
  return copy;
}

function patchRow<T>(rows: T[], index: number, patch: Partial<T>): T[] {
  return rows.map((row, i) => (i === index ? { ...row, ...patch } : row));
}

function DraftInput({
  label,
  testId,
  value,
  numeric,
  validate,
  save,
}: {
  label: string;
  testId?: string;
  value: string;
  numeric?: boolean;
  validate: (value: string) => string;
  save: (value: string) => string | void;
}) {
  const [edit, setEdit] = useState<{ anchor: string; raw: string; error: string }>();
  const input = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const current = edit?.anchor === value ? edit : undefined;
  const raw = current?.raw ?? value;
  const invalid = current?.error || validate(raw);
  useLayoutEffect(() => {
    input.current?.setCustomValidity(invalid);
    if (edit && !current) setEdit(undefined);
  }, [current, edit, invalid]);

  function change(text: string) {
    if (composing.current) {
      setEdit({ anchor: value, raw: text, error: "请完成输入" });
      return;
    }
    let error = validate(text);
    if (!error) error = save(text) ?? "";
    setEdit({ anchor: error ? value : numeric ? String(Number(text)) : text, raw: text, error });
  }

  return (
    <label className="tensor-editor-field">
      <span>{label}</span>
      <input
        ref={input}
        data-testid={testId}
        type="text"
        aria-invalid={Boolean(invalid)}
        inputMode={numeric ? "numeric" : undefined}
        value={raw}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={(event) => {
          composing.current = false;
          change(event.currentTarget.value);
        }}
        onChange={(event) => change(event.currentTarget.value)}
      />
      {invalid && <small>{invalid}</small>}
    </label>
  );
}

function Num({
  label,
  testId,
  value,
  min,
  max,
  save,
  blank,
}: {
  label: string;
  testId?: string;
  value: number;
  min: number;
  max: number;
  save: (value: number) => string | void;
  blank?: boolean;
}) {
  return (
    <DraftInput
      label={label}
      testId={testId}
      value={blank ? "" : String(value)}
      numeric
      validate={(raw) =>
        /^\d+$/.test(raw) &&
        Number.isSafeInteger(Number(raw)) &&
        Number(raw) >= min &&
        Number(raw) <= max
          ? ""
          : `请输入 ${min}–${max} 的十进制整数`
      }
      save={(raw) => save(Number(raw))}
    />
  );
}

function NodeHardware({
  node,
  changed,
  replace,
  scaffold,
}: {
  node: EditableNode;
  changed: (removed?: string) => void;
  replace: (node: EditableNode) => void;
  scaffold: () => void;
}) {
  const s = node.workspace.snapshot;
  const [kind, setKind] = useState<DeviceKind>("gpu");
  const [deviceId, setDeviceId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [connection, setConnection] = useState<ConnectionKind>("CONTAINS");
  const [message, setMessage] = useState("");
  const test = (key: string) => `tensor-node-${node.id}-${key}`;

  function dispatch(action: ActionInput, removed?: string) {
    const result = node.workspace.dispatch({ ...action, id: "tensor-edit", source: "GUI" });
    if (!result.ok) {
      setMessage(result.message);
      return result.message;
    }
    setMessage("");
    changed(removed);
  }

  return (
    <div className="tensor-editor-stack" data-testid={test("hardware")}>
      {!s.devices.length && (
        <div>
          <button type="button" data-testid={test("scaffold")} onClick={scaffold}>
            搭建双卡虚拟主机
          </button>
        </div>
      )}
      <div className="tensor-editor-cards">
        {s.devices.map((d) => (
          <div className="tensor-editor-card" key={d.id}>
            <strong>
              {d.kind} · {d.id}
            </strong>
            <div className="tensor-editor-fields">
              <DraftInput
                label="设备名"
                value={d.name}
                validate={(name) =>
                  name.trim() && name.length <= 120 ? "" : "请输入设备名（1–120 字符）"
                }
                save={(name) => dispatch({ type: "UPDATE_DEVICE", target: d.id, patch: { name } })}
              />
              {d.capacityBytes !== undefined && (
                <>
                  <Num
                    label="容量 B"
                    testId={test(`${d.id}-capacity`)}
                    value={d.capacityBytes}
                    min={d.reservedBytes ?? 0}
                    max={Number.MAX_SAFE_INTEGER}
                    save={(capacityBytes) =>
                      dispatch({ type: "UPDATE_DEVICE", target: d.id, patch: { capacityBytes } })
                    }
                  />
                  <Num
                    label="系统预留 B"
                    testId={test(`${d.id}-reserved`)}
                    value={d.reservedBytes ?? 0}
                    min={0}
                    max={d.capacityBytes}
                    save={(reservedBytes) =>
                      dispatch({ type: "UPDATE_DEVICE", target: d.id, patch: { reservedBytes } })
                    }
                  />
                </>
              )}
            </div>
            <div className="tensor-editor-actions">
              <label>
                <input
                  type="checkbox"
                  checked={d.enabled}
                  data-testid={test(`${d.id}-enabled`)}
                  onChange={(e) =>
                    dispatch({
                      type: "UPDATE_DEVICE",
                      target: d.id,
                      patch: { enabled: e.target.checked },
                    })
                  }
                />{" "}
                启用
              </label>
              <button
                type="button"
                onClick={() => {
                  if (window.confirm(`删除设备 ${node.id}/${d.id}？`))
                    dispatch({ type: "DELETE_DEVICE", target: d.id }, d.id);
                }}
              >
                删除设备
              </button>
            </div>
            {d.kind === "os" && (
              <div className="tensor-editor-stack">
                {s.environments
                  .filter((os) => os.deviceId === d.id)
                  .map((os) => (
                    <p key={os.deviceId}>
                      {os.platform} · {os.software.map((item) => item.id).join(", ") || "暂无框架"}
                    </p>
                  ))}
                <div className="tensor-editor-actions">
                  {(["linux", "windows"] as const).map((platform) => (
                    <button
                      type="button"
                      key={platform}
                      onClick={() =>
                        dispatch({
                          type: "CONFIGURE_VIRTUAL_OS",
                          target: d.id,
                          platform,
                          version: "virtual",
                          hostname: "virtual-node",
                        })
                      }
                    >
                      配置 {platform}
                    </button>
                  ))}
                  {(["sglang", "vllm"] as const).map((software) => {
                    const installed = s.environments
                      .find((os) => os.deviceId === d.id)
                      ?.software.some((item) => item.id === software);
                    return (
                      <button
                        type="button"
                        key={software}
                        onClick={() =>
                          dispatch({
                            type: installed
                              ? "UNINSTALL_VIRTUAL_SOFTWARE"
                              : "INSTALL_VIRTUAL_SOFTWARE",
                            target: d.id,
                            software,
                          })
                        }
                      >
                        {installed ? "卸载" : "安装"} {software}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            {s.allocations
              .filter((a) => a.deviceId === d.id)
              .map((a) => (
                <p key={a.id}>
                  所有者 {a.ownerId} · {a.allocatedBytes} B
                </p>
              ))}
          </div>
        ))}
      </div>
      <div className="tensor-editor-actions">
        <label>
          设备类型{" "}
          <select value={kind} onChange={(e) => setKind(e.target.value as DeviceKind)}>
            {deviceKinds.map((item) => (
              <option key={item}>{item}</option>
            ))}
          </select>
        </label>
        <label>
          新设备 ID{" "}
          <input
            data-testid={test("device-id")}
            value={deviceId}
            pattern={devicePattern}
            onChange={(e) => setDeviceId(e.target.value)}
          />
        </label>
        <button
          type="button"
          data-testid={test("device-add")}
          disabled={!new RegExp(`^${devicePattern}$`).test(deviceId)}
          onClick={() => {
            const pool = kind === "gpu" || kind === "ram" || kind === "storage";
            if (
              !dispatch({
                type: "CREATE_DEVICE",
                device: {
                  id: deviceId,
                  name: deviceId,
                  enabled: true,
                  kind,
                  ...(pool ? { capacityBytes: 8 * GiB } : {}),
                },
              })
            )
              setDeviceId("");
          }}
        >
          添加设备
        </button>
      </div>
      <div className="tensor-editor-stack">
        {s.connections.map((edge) => (
          <div className="tensor-editor-actions" key={edge.id}>
            <span>
              {edge.from} → {edge.to} · {edge.kind}
            </span>
            <button
              type="button"
              onClick={() => dispatch({ type: "DISCONNECT_DEVICES", target: edge.id })}
            >
              断开
            </button>
          </div>
        ))}
        <div className="tensor-editor-actions">
          <label>
            连接源{" "}
            <select value={from} onChange={(e) => setFrom(e.target.value)}>
              <option value="">请选择</option>
              {s.devices.map((d) => (
                <option key={d.id}>{d.id}</option>
              ))}
            </select>
          </label>
          <label>
            目标{" "}
            <select value={to} onChange={(e) => setTo(e.target.value)}>
              <option value="">请选择</option>
              {s.devices.map((d) => (
                <option key={d.id}>{d.id}</option>
              ))}
            </select>
          </label>
          <label>
            关系{" "}
            <select
              value={connection}
              onChange={(e) => setConnection(e.target.value as ConnectionKind)}
            >
              {connectionKinds.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={
              !s.devices.some((d) => d.id === from) ||
              !s.devices.some((d) => d.id === to) ||
              from === to
            }
            onClick={() =>
              dispatch({
                type: "CONNECT_DEVICES",
                connection: { id: crypto.randomUUID(), from, to, kind: connection },
              })
            }
          >
            连接本地设备
          </button>
        </div>
      </div>
      <div className="tensor-editor-stack">
        {s.faults?.map((fault) => (
          <div className="tensor-editor-actions" key={fault.id}>
            <span>
              {fault.target} · {fault.kind}
            </span>
            {"bytes" in fault && (
              <>
                <Num
                  label="压力 B"
                  testId={test(`${fault.target}-pressure-${fault.id}`)}
                  value={fault.bytes}
                  min={1}
                  max={Number.MAX_SAFE_INTEGER}
                  save={(bytes) => {
                    try {
                      const stored = exportNodeSetup(node);
                      replace(
                        importNodeSetup({
                          ...stored,
                          faults: stored.faults.map((item) =>
                            item.id === fault.id ? { ...fault, bytes } : item,
                          ),
                        }),
                      );
                    } catch (error) {
                      return error instanceof Error ? error.message : String(error);
                    }
                  }}
                />
                <label>
                  <input
                    type="checkbox"
                    checked={fault.enabled}
                    onChange={(e) =>
                      dispatch({
                        type: "SET_FAULT_ENABLED",
                        target: fault.id,
                        enabled: e.target.checked,
                      })
                    }
                  />{" "}
                  启用
                </label>
              </>
            )}
            <button
              type="button"
              onClick={() => dispatch({ type: "REMOVE_FAULT", target: fault.id })}
            >
              移除压力/故障
            </button>
          </div>
        ))}
        <label>
          新增压力目标{" "}
          <select
            data-testid={test("pressure-add")}
            value=""
            disabled={(s.faults?.length ?? 0) >= faultLimit}
            onChange={(e) => {
              const device = s.devices.find((d) => d.id === e.target.value);
              if (!device) return;
              dispatch({
                type: "PUT_FAULT",
                fault: {
                  id: nextId("tp-pressure-", s.faults?.map((f) => f.id) ?? []),
                  enabled: true,
                  duration: "run",
                  target: device.id,
                  bytes: 1,
                  kind: device.kind === "ram" ? "ram-pressure" : "vram-pressure",
                },
              });
            }}
          >
            <option value="">选择 GPU/RAM</option>
            {s.devices
              .filter((d) => d.kind === "gpu" || d.kind === "ram")
              .map((d) => (
                <option key={d.id}>{d.id}</option>
              ))}
          </select>
        </label>
      </div>
      {message && (
        <p role="alert" className="tensor-editor-error">
          {message}
        </p>
      )}
    </div>
  );
}

function compatibleDirections(nodes: EditableNode[], members: TensorMember[]) {
  const assigned = nodes.filter((node) => members.some((member) => member.node === node.id));
  return [
    ...localDirections(members),
    ...assigned.flatMap((from) =>
      assigned
        .filter((to) => to.id !== from.id)
        .map((to) => ({
          from: from.id,
          to: to.id,
          fromGpu: null,
          toGpu: null,
        })),
    ),
  ];
}

function faultKey(f: Pick<TensorFault, "node" | "gpu">) {
  return JSON.stringify([f.node, f.gpu]);
}

function degreesFor(members: TensorMember[]) {
  return [1, 2, 4].filter((p) => p <= members.length);
}

function updateMembers(
  nodes: EditableNode[],
  settings: TensorSettings,
  members: TensorMember[],
): TensorSettings {
  const active = nodes.filter((n) => members.some((m) => m.node === n.id));
  const directions = new Set(compatibleDirections(nodes, members).map(directionKey));
  return {
    ...settings,
    members,
    bindings: active.map(
      (n) =>
        settings.bindings.find((b) => b.node === n.id) ??
        preferredBinding(n, settings.modelId, settings.engine),
    ),
    links: settings.links.filter((link) => directions.has(directionKey(link))),
    offline: settings.offline.filter((f) =>
      members.some((m) => f.node === m.node && (f.gpu === null || f.gpu === m.gpu)),
    ),
  };
}

function NodeBinding({
  node,
  binding,
  model,
  update,
  replace,
}: {
  node: EditableNode;
  binding: TensorBinding;
  model: string;
  update: (value: Partial<TensorBinding>) => void;
  replace: (node: EditableNode, binding: TensorBinding) => void;
}) {
  const s = node.workspace.snapshot;
  const [message, setMessage] = useState("");
  const conflict = hasModelConflict(node, binding.modelDeviceId, model);
  const test = (name: string) => `tensor-node-${node.id}-${name}`;
  function createModelBinding() {
    try {
      // Apply the reconnect to an isolated copy so the editor only publishes a complete binding.
      const copy = importNodeSetup(exportNodeSetup(node));
      const modelDeviceId = nextId(
        "tp-model-",
        s.devices.map((d) => d.id),
      );
      function dispatch(action: ActionInput) {
        const result = copy.workspace.dispatch({ ...action, id: "tensor-bind", source: "GUI" });
        if (!result.ok) throw Error(result.message);
      }
      dispatch({
        type: "CREATE_DEVICE",
        device: { id: modelDeviceId, name: model, kind: "model", enabled: true },
      });
      for (const edge of s.connections.filter(
        (e) => e.kind === "LOADS" && e.from === binding.engineDeviceId,
      ))
        dispatch({ type: "DISCONNECT_DEVICES", target: edge.id });
      dispatch({
        type: "CONNECT_DEVICES",
        connection: {
          id: crypto.randomUUID(),
          kind: "LOADS",
          from: binding.engineDeviceId,
          to: modelDeviceId,
        },
      });
      setMessage("");
      replace(copy, { ...binding, modelDeviceId });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }
  return (
    <div className="tensor-editor-stack">
      <div className="tensor-editor-actions">
        <label>
          引擎设备{" "}
          <select
            data-testid={test("engine")}
            value={binding.engineDeviceId}
            required
            onChange={(e) => {
              const engineDeviceId = e.target.value;
              const links = s.connections.filter(
                (link) => link.kind === "LOADS" && link.from === engineDeviceId,
              );
              update({ engineDeviceId, modelDeviceId: links.length === 1 ? links[0].to : "" });
            }}
          >
            <option value="">选择引擎</option>
            {s.devices
              .filter((d) => d.kind === "engine")
              .map((d) => (
                <option key={d.id}>{d.id}</option>
              ))}
          </select>
        </label>
        <label>
          模型设备{" "}
          <select
            data-testid={test("model")}
            value={binding.modelDeviceId}
            required
            onChange={(e) => update({ modelDeviceId: e.target.value })}
          >
            <option value="">选择模型设备</option>
            {s.devices
              .filter((d) => d.kind === "model")
              .map((d) => (
                <option key={d.id}>{d.id}</option>
              ))}
          </select>
        </label>
        {conflict && (
          <button type="button" data-testid={test("bind-model")} onClick={createModelBinding}>
            建立 {model} 模型绑定
          </button>
        )}
      </div>
      {conflict && (
        <p className="tensor-editor-error">
          {binding.modelDeviceId} 已登记为其他模型。可连接所选模型的新设备。
        </p>
      )}
      {message && (
        <p role="alert" className="tensor-editor-error">
          {message}
        </p>
      )}
    </div>
  );
}

function DirectionEditor({
  nodes,
  settings,
  update,
}: {
  nodes: EditableNode[];
  settings: TensorSettings;
  update: (patch: Partial<TensorSettings>) => void;
}) {
  const { members, links } = settings;
  const [bandwidth, setBandwidth] = useState(4096);
  const [latency, setLatency] = useState(0);
  const bulk = useRef<HTMLDivElement>(null);
  const local = localDirections(members);
  const added = new Map(links.map((link) => [directionKey(link), link]));
  const free = compatibleDirections(nodes, members).filter(
    (edge) => !added.has(directionKey(edge)),
  );
  const ringCandidates = degreesFor(members)
    .filter((p) => p > 1)
    .map((p) => {
      const edges = members.slice(0, p).map((from, i) => {
        const to = members[(i + 1) % p];
        const edge = direction(from, to);
        return { from: i, to: (i + 1) % p, edge, key: directionKey(edge) };
      });
      return { degree: p, edges };
    });
  return (
    <details className="tensor-editor-section">
      <summary>有向互连与候选环 · {links.length} 条方向</summary>
      <div className="tensor-editor-stack">
        {ringCandidates.length ? (
          ringCandidates.map(({ degree, edges }) => (
            <div className="tensor-editor-stack" key={degree}>
              <strong>TP={degree}</strong>
              <div className="tensor-editor-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>逻辑边</th>
                      <th>实际方向</th>
                      <th>同方向逻辑边</th>
                      <th>带宽 / 固定延迟</th>
                    </tr>
                  </thead>
                  <tbody>
                    {edges.map(({ from, to, edge, key }) => {
                      const link = added.get(key);
                      const share = edges.filter((e) => e.key === key);
                      return (
                        <tr key={from}>
                          <td>
                            Rank {from} → {to}
                          </td>
                          <td>{directionLabel(edge)}</td>
                          <td>
                            {share.length > 1
                              ? share.map((e) => `Rank ${e.from} → ${e.to}`).join("、")
                              : "1"}
                          </td>
                          <td>
                            {link?.enabled ? (
                              `${link.bandwidth} B/步 · ${link.latency} 步`
                            ) : (
                              <span className="tensor-editor-error">
                                {link ? "已停用" : "缺失"}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ))
        ) : (
          <p>选中至少两张卡后可预览有向环。TP=1 无集合通信。</p>
        )}
        {local.length > 0 && (
          <div className="tensor-editor-actions" ref={bulk}>
            <Num
              label="批量本地带宽 B/步"
              testId="tensor-local-bandwidth"
              value={bandwidth}
              min={1}
              max={bandwidthMax}
              save={setBandwidth}
            />
            <Num
              label="批量固定延迟"
              testId="tensor-local-latency"
              value={latency}
              min={0}
              max={64}
              save={setLatency}
            />
            <button
              type="button"
              data-testid="tensor-local-apply"
              onClick={() => {
                if (
                  [...(bulk.current?.querySelectorAll("input") ?? [])].some(
                    (input) => !input.reportValidity(),
                  )
                )
                  return;
                update({
                  links: [
                    ...links.filter((link) => link.fromGpu === null),
                    ...local.map((edge) => ({ ...edge, bandwidth, latency, enabled: true })),
                  ],
                });
              }}
            >
              批量填入本地方向
            </button>
          </div>
        )}
        <label>
          添加单向互连{" "}
          <select
            data-testid="tensor-link-add"
            value=""
            disabled={!free.length}
            onChange={(e) => {
              const edge = free.find((d) => directionKey(d) === e.target.value);
              if (edge) update({ links: [...links, defaultLink(edge)] });
            }}
          >
            <option value="">{free.length ? "选择方向" : "没有可添加方向"}</option>
            {free.map((edge) => (
              <option value={directionKey(edge)} key={directionKey(edge)}>
                {directionLabel(edge)}
              </option>
            ))}
          </select>
        </label>
        {links.map((link, i) => (
          <div className="tensor-editor-line" key={directionKey(link)}>
            <strong>{directionLabel(link)}</strong>
            <Num
              label="带宽 B/步"
              testId={`tensor-link-bandwidth-${i}`}
              value={link.bandwidth}
              min={1}
              max={bandwidthMax}
              save={(bandwidth) => update({ links: patchRow(links, i, { bandwidth }) })}
            />
            <Num
              label="固定延迟（步）"
              testId={`tensor-link-latency-${i}`}
              value={link.latency}
              min={0}
              max={64}
              save={(latency) => update({ links: patchRow(links, i, { latency }) })}
            />
            <label>
              <input
                type="checkbox"
                data-testid={`tensor-link-enabled-${i}`}
                checked={link.enabled}
                onChange={(e) =>
                  update({ links: patchRow(links, i, { enabled: e.target.checked }) })
                }
              />{" "}
              启用
            </label>
            <button
              type="button"
              data-testid={`tensor-link-remove-${i}`}
              onClick={() => update({ links: links.filter((_, j) => i !== j) })}
            >
              删除方向
            </button>
          </div>
        ))}
      </div>
    </details>
  );
}

function RequestEditor({
  settings,
  contextMax,
  update,
}: {
  settings: TensorSettings;
  contextMax: number;
  update: (patch: Partial<TensorSettings>) => void;
}) {
  const { requests } = settings;
  const [keys, setKeys] = useState(() => requests.map(() => crypto.randomUUID()));
  const output = requests.reduce((sum, request) => sum + request.outputTokens, 0);
  const set = (index: number, patch: Partial<TensorSettings["requests"][number]>) =>
    update({ requests: patchRow(requests, index, patch) });
  function reorder(index: number, delta: number) {
    setKeys(move(keys, index, delta));
    update({ requests: move(requests, index, delta) });
  }
  return (
    <details className="tensor-editor-section">
      <summary>
        请求队列 · {requests.length} 条 / {output} 个计划输出
      </summary>
      <div className="tensor-editor-stack">
        <p>
          同一到达步按列表顺序处理。每条输入与输出合计最多 {contextMax} 个 Token，整批最多输出 64
          个。
        </p>
        {requests.map((request, index) => (
          <div className="tensor-editor-line" key={keys[index]}>
            <DraftInput
              label="请求 ID"
              testId={`tensor-request-id-${index}`}
              value={request.id}
              validate={(value) =>
                !new RegExp(`^${idPattern}$`).test(value)
                  ? "使用 1–32 个字母、数字、下划线或短横线"
                  : requests.some((r, i) => i !== index && r.id === value)
                    ? "请求 ID 已存在"
                    : ""
              }
              save={(id) => set(index, { id })}
            />
            <Num
              label="到达步"
              testId={`tensor-request-arrival-${index}`}
              value={request.arrivalStep}
              min={0}
              max={4096}
              save={(arrivalStep) => set(index, { arrivalStep })}
            />
            <Num
              label="输入 Token"
              testId={`tensor-request-input-${index}`}
              value={request.inputTokens}
              min={1}
              max={Math.max(1, contextMax - request.outputTokens)}
              save={(inputTokens) => set(index, { inputTokens })}
            />
            <Num
              label="输出 Token"
              testId={`tensor-request-output-${index}`}
              value={request.outputTokens}
              min={1}
              max={Math.max(
                1,
                Math.min(contextMax - request.inputTokens, 64 - output + request.outputTokens),
              )}
              save={(outputTokens) => set(index, { outputTokens })}
            />
            <div className="tensor-editor-actions">
              <button
                type="button"
                aria-label={`上移请求 ${index + 1}`}
                disabled={index === 0}
                data-testid={`tensor-request-up-${index}`}
                onClick={() => reorder(index, -1)}
              >
                上移
              </button>
              <button
                type="button"
                aria-label={`下移请求 ${index + 1}`}
                disabled={index + 1 === requests.length}
                data-testid={`tensor-request-down-${index}`}
                onClick={() => reorder(index, 1)}
              >
                下移
              </button>
              <button
                type="button"
                aria-label={`删除请求 ${index + 1}`}
                data-testid={`tensor-request-remove-${index}`}
                onClick={() => {
                  setKeys(keys.filter((_, j) => index !== j));
                  update({ requests: requests.filter((_, j) => index !== j) });
                }}
              >
                删除
              </button>
            </div>
          </div>
        ))}
        <div>
          <button
            type="button"
            data-testid="tensor-request-add"
            disabled={requests.length >= 16 || output >= 64}
            onClick={() => {
              setKeys([...keys, crypto.randomUUID()]);
              update({
                requests: [
                  ...requests,
                  {
                    id: nextId(
                      "R",
                      requests.map((r) => r.id),
                    ),
                    arrivalStep: 0,
                    inputTokens: 1,
                    outputTokens: 1,
                  },
                ],
              });
            }}
          >
            添加请求
          </button>
        </div>
      </div>
    </details>
  );
}

function FaultEditor({
  settings,
  bound,
  update,
}: {
  settings: TensorSettings;
  bound: number | null;
  update: (patch: Partial<TensorSettings>) => void;
}) {
  const { members, offline } = settings;
  const options = [
    ...[...new Set(members.map((m) => m.node))].map((node) => ({ node, gpu: null })),
    ...members.map(({ node, gpu }) => ({ node, gpu })),
  ];
  const keys = new Set(offline.map(faultKey));
  const [target, setTarget] = useState("");
  const chosen = options.find((option) => faultKey(option) === target && !keys.has(target));
  const label = (f: Pick<TensorFault, "node" | "gpu">) =>
    f.gpu ? `${f.node}/${f.gpu}` : `${f.node} 整机`;
  return (
    <details className="tensor-editor-section">
      <summary>计算离线脚本 · {offline.length} 项</summary>
      <div className="tensor-editor-stack">
        <p>{bound === null ? "补全可运行配置后可查看故障步上界。" : `当前故障步范围 0–${bound}`}</p>
        {offline.map((fault, i) => {
          const affected = degreesFor(members).filter((p) =>
            members
              .slice(0, p)
              .some((m) => m.node === fault.node && (fault.gpu === null || fault.gpu === m.gpu)),
          );
          return (
            <div className="tensor-editor-line" key={faultKey(fault)}>
              <label>
                离线目标{" "}
                <select
                  value={faultKey(fault)}
                  data-testid={`tensor-fault-target-${i}`}
                  onChange={(e) => {
                    const option = options.find((option) => faultKey(option) === e.target.value);
                    if (option) update({ offline: patchRow(offline, i, option) });
                  }}
                >
                  {options
                    .filter(
                      (option) =>
                        faultKey(option) === faultKey(fault) || !keys.has(faultKey(option)),
                    )
                    .map((option) => (
                      <option value={faultKey(option)} key={faultKey(option)}>
                        {label(option)}
                      </option>
                    ))}
                </select>
              </label>
              <Num
                label="离线步"
                testId={`tensor-fault-step-${i}`}
                value={fault.step}
                min={0}
                max={bound ?? Number.MAX_SAFE_INTEGER}
                save={(step) => update({ offline: patchRow(offline, i, { step }) })}
              />
              <span>涉及 {affected.map((p) => `TP=${p}`).join("、")}</span>
              <button
                type="button"
                data-testid={`tensor-fault-remove-${i}`}
                onClick={() => update({ offline: offline.filter((_, j) => i !== j) })}
              >
                删除离线项
              </button>
            </div>
          );
        })}
        <div className="tensor-editor-actions">
          <label>
            新增离线目标{" "}
            <select
              value={chosen ? target : ""}
              data-testid="tensor-fault-add-target"
              onChange={(e) => setTarget(e.target.value)}
              disabled={offline.length >= 8}
            >
              <option value="">选择整机或卡</option>
              {options
                .filter((option) => !keys.has(faultKey(option)))
                .map((option) => (
                  <option value={faultKey(option)} key={faultKey(option)}>
                    {label(option)}
                  </option>
                ))}
            </select>
          </label>
          <button
            type="button"
            data-testid="tensor-fault-add"
            disabled={!chosen || offline.length >= 8}
            onClick={() => {
              if (!chosen) return;
              update({ offline: [...offline, { ...chosen, step: 0 }] });
              setTarget("");
            }}
          >
            添加离线项
          </button>
        </div>
      </div>
    </details>
  );
}

export function TensorEditor({
  draft,
  onChange,
}: {
  draft: TensorDraft;
  onChange: (draft: TensorDraft) => void;
}) {
  const { nodes, settings } = draft;
  const { members, modelId, engine } = settings;
  const [message, setMessage] = useState("");
  const models = useMemo(
    () => [
      ...new Map(
        [...workspaceModels, ...nodes.flatMap((n) => n.workspace.snapshot.customModels)].map(
          (model) => [model.id, model],
        ),
      ).values(),
    ],
    [nodes],
  );
  const model = models.find((m) => m.id === modelId);
  const contextMax = Math.min(32768, model?.maxContext ?? 32768);
  const bound = useMemo(() => {
    try {
      const source = captureTensor(draft.nodes, { ...draft.settings, offline: [] });
      const definition = source.model.definition;
      if (definition.architecture === "mla") return null;
      const dimensions = [
        definition.hidden,
        definition.heads,
        definition.kvHeads,
        source.settings.ffn,
      ];
      const plans = degreesFor(source.settings.members)
        .filter((p) => dimensions.every((n) => n % p === 0))
        .map((p) => tensorPlan(source, p));
      return Math.max(
        0,
        ...plans.filter((plan) => !plan.blockers.length).map((plan) => plan.bound),
      );
    } catch {
      return null;
    }
  }, [draft]);
  const cards = nodes.flatMap((n) =>
    n.workspace.snapshot.devices
      .filter((d) => d.kind === "gpu")
      .map((d) => ({
        node: n.id,
        gpu: d.id,
        name: d.name,
        nodeName: n.name,
        multiplier: 1,
        enabled: d.enabled,
      })),
  );
  const unavailable = new Set(members.map(memberKey));
  const free = cards.filter((c) => !unavailable.has(memberKey(c)));
  const options = modelOptions(models);

  function update(patch: Partial<TensorSettings>) {
    onChange({ nodes, settings: { ...settings, ...patch } });
  }

  function publishMembers(next: TensorMember[], nextNodes = nodes, previous = settings) {
    onChange({ nodes: nextNodes, settings: updateMembers(nextNodes, previous, next) });
  }

  function changeModel(id: string) {
    const definition = models.find((m) => m.id === id);
    update({
      modelId: id,
      ffn: defaultFfn(id),
      context: Math.min(settings.context, definition?.maxContext ?? 32768),
      bindings: settings.bindings.map((b) => {
        const node = nodes.find((n) => n.id === b.node);
        return node ? preferredBinding(node, id, engine) : b;
      }),
    });
  }

  function changeEngine(value: TensorSettings["engine"]) {
    update({
      engine: value,
      bindings: settings.bindings.map((b) => {
        const node = nodes.find((n) => n.id === b.node);
        return node ? preferredBinding(node, modelId, value) : b;
      }),
    });
  }

  function addNode(original?: EditableNode) {
    try {
      const id = nextId(
        "H",
        nodes.map((n) => n.id),
      );
      let copy = newClusterNode(id, id);
      if (original) {
        const stored = exportNodeSetup(original);
        const name = `${original.name.slice(0, 60)} 副本`;
        copy = importNodeSetup({
          ...stored,
          id,
          name,
          workspace: { ...stored.workspace, projectId: id, name },
        });
      }
      setMessage("");
      onChange({ nodes: [...nodes, copy], settings });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }

  function replaceNode(node: EditableNode, binding?: TensorBinding) {
    onChange({
      nodes: nodes.map((n) => (n.id === node.id ? node : n)),
      settings: binding
        ? {
            ...settings,
            bindings: settings.bindings.map((b) => (b.node === node.id ? binding : b)),
          }
        : settings,
    });
  }

  function editHardware(node: EditableNode, removed?: string) {
    const old = settings.bindings.find((b) => b.node === node.id);
    const refresh =
      old &&
      (!old.engineDeviceId ||
        !old.modelDeviceId ||
        removed === old.engineDeviceId ||
        removed === old.modelDeviceId);
    const selection = refresh ? preferredBinding(node, modelId, engine) : old;
    const next = !removed
      ? members
      : members.filter((m) => m.node !== node.id || m.gpu !== removed);
    publishMembers(
      next,
      [...nodes],
      selection
        ? {
            ...settings,
            bindings: settings.bindings.map((b) => (b.node === node.id ? selection : b)),
          }
        : settings,
    );
  }

  function scaffold(node: EditableNode) {
    const id =
      model && supported(model) && workspaceModels.some((m) => m.id === modelId) ? modelId : "gqa";
    replaceNode(
      standardClusterNode(
        node.id,
        node.name,
        [id],
        8 * GiB,
        1,
        2,
        Math.min(settings.context, contextMax),
      ),
    );
  }

  function cardOption(card: (typeof cards)[number]) {
    return (
      <option value={memberKey(card)} key={memberKey(card)}>
        {card.node}/{card.gpu}
        {card.name === card.gpu ? "" : ` · ${card.name}`}
        {card.enabled ? "" : " · 已停用"}
      </option>
    );
  }

  function selectCard(index: number, key: string) {
    const chosen = free.find((card) => memberKey(card) === key);
    if (!chosen) return;
    const member = { node: chosen.node, gpu: chosen.gpu, multiplier: 1 };
    publishMembers(
      index === members.length ? [...members, member] : patchRow(members, index, member),
    );
  }

  return (
    <section
      className="tensor-editor"
      data-testid="tensor-editor"
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.code !== "Enter" && event.code !== "NumpadEnter") return;
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
          event.stopPropagation();
        } else if (event.target instanceof HTMLInputElement) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      <details className="tensor-editor-section" open>
        <summary>模型与计算</summary>
        <div className="tensor-editor-fields">
          <label className="tensor-editor-field">
            模型定义
            <select
              data-testid="tensor-model"
              value={modelId}
              onChange={(e) => changeModel(e.target.value)}
              required
            >
              {options.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                  {models.some((m) => m.id === option.id && !supported(m)) ? " · TP 不适用" : ""}
                </option>
              ))}
            </select>
          </label>
          <label className="tensor-editor-field">
            运行框架
            <select
              data-testid="tensor-engine"
              value={engine}
              onChange={(e) => {
                if (isNewEngine(e.target.value)) changeEngine(e.target.value);
              }}
            >
              <option value="sglang">SGLang</option>
              <option value="vllm">vLLM</option>
            </select>
          </label>
          <Num
            label="部署上下文"
            testId="tensor-context"
            value={settings.context}
            min={1}
            max={contextMax}
            save={(context) => update({ context })}
          />
          <Num
            label="门控前馈宽度 F"
            testId="tensor-ffn"
            value={settings.ffn}
            min={1}
            max={262144}
            blank={settings.ffn === 0}
            save={(ffn) => update({ ffn })}
          />
          <Num
            label="注意力 a（步）"
            testId="tensor-attention"
            value={settings.attention}
            min={1}
            max={4096}
            save={(attention) => update({ attention })}
          />
          <Num
            label="前馈 f（步）"
            testId="tensor-feed-forward"
            value={settings.feedForward}
            min={1}
            max={4096}
            save={(feedForward) => update({ feedForward })}
          />
        </div>
        <p>
          全层 GPU · FP16 权重、KV 与通信 · 共享前缀 0。
          {defaultFfn(modelId) > 0
            ? `合成模型 F=${defaultFfn(modelId)} 为 TP 教学设定，可手动调整。`
            : "F 由用户填写。"}
        </p>
        {model && !supported(model) && (
          <p className="tensor-editor-error">
            此模型不适用。TP 支持 1–256 层、隐藏宽度至多 65,536 的无 MoE MHA 或 GQA。
          </p>
        )}
      </details>

      <details className="tensor-editor-section" open>
        <summary>有序成员 · {members.length} 张卡</summary>
        <div className="tensor-editor-stack">
          <p>选择 2 或 4 张不同物理卡。各列从列表开头取卡，Rank 从 0 编号。</p>
          {members.map((m, index) => {
            const card = cards.find((d) => memberKey(d) === memberKey(m));
            return (
              <div
                className="tensor-editor-line"
                data-testid={`tensor-member-${index}`}
                key={memberKey(m)}
              >
                <label>
                  Rank {index}{" "}
                  <select
                    data-testid={`tensor-member-device-${index}`}
                    value={memberKey(m)}
                    onChange={(e) => selectCard(index, e.target.value)}
                  >
                    {card ? (
                      cardOption(card)
                    ) : (
                      <option value={memberKey(m)}>
                        {m.node}/{m.gpu} · 设备缺失
                      </option>
                    )}
                    {free.map(cardOption)}
                  </select>
                </label>
                <Num
                  label="耗时倍率 m"
                  testId={`tensor-member-multiplier-${index}`}
                  value={m.multiplier}
                  min={1}
                  max={8}
                  save={(multiplier) =>
                    update({ members: patchRow(members, index, { multiplier }) })
                  }
                />
                <div className="tensor-editor-actions">
                  <button
                    type="button"
                    aria-label={`上移 Rank ${index}`}
                    data-testid={`tensor-member-up-${index}`}
                    disabled={!index}
                    onClick={() => update({ members: move(members, index, -1) })}
                  >
                    上移
                  </button>
                  <button
                    type="button"
                    aria-label={`下移 Rank ${index}`}
                    data-testid={`tensor-member-down-${index}`}
                    disabled={index + 1 === members.length}
                    onClick={() => update({ members: move(members, index, 1) })}
                  >
                    下移
                  </button>
                  <button
                    type="button"
                    aria-label={`移除 Rank ${index}`}
                    data-testid={`tensor-member-remove-${index}`}
                    onClick={() => publishMembers(members.filter((_, i) => i !== index))}
                  >
                    移除
                  </button>
                </div>
              </div>
            );
          })}
          <label>
            添加成员{" "}
            <select
              data-testid="tensor-member-add"
              value=""
              disabled={!free.length || members.length >= 4}
              onChange={(e) => selectCard(members.length, e.target.value)}
            >
              <option value="">选择物理卡</option>
              {free.map(cardOption)}
            </select>
          </label>
          <div className="tensor-editor-cards" data-testid="tensor-member-preview">
            {degreesFor(members).map((p) => (
              <div className="tensor-editor-card" key={p}>
                <strong>TP={p}</strong>
                <p>
                  {members
                    .slice(0, p)
                    .map(({ node, gpu }, index) => `Rank ${index} · ${node}/${gpu}`)
                    .join("、")}
                </p>
              </div>
            ))}
          </div>
        </div>
      </details>

      <details className="tensor-editor-section">
        <summary>主机与设备绑定 · {nodes.length} 台</summary>
        <div className="tensor-editor-stack">
          <div>
            <button
              type="button"
              data-testid="tensor-node-add"
              disabled={nodes.length >= 4}
              onClick={() => addNode()}
            >
              添加空白节点
            </button>
          </div>
          {message && (
            <p role="alert" className="tensor-editor-error">
              {message}
            </p>
          )}
          {nodes.map((node, index) => {
            const binding = settings.bindings.find((b) => b.node === node.id);
            return (
              <details
                className="tensor-editor-card"
                data-testid={`tensor-node-${node.id}`}
                key={node.id}
              >
                <summary>
                  {node.name} · {node.id}
                </summary>
                <div className="tensor-editor-stack">
                  <div className="tensor-editor-actions">
                    <DraftInput
                      label="节点名"
                      testId={`tensor-node-${node.id}-name`}
                      value={node.name}
                      validate={(name) =>
                        name.trim() && name.length <= 64 ? "" : "请输入节点名（1–64 字符）"
                      }
                      save={(name) => replaceNode({ ...node, name })}
                    />
                    <button
                      type="button"
                      data-testid={`tensor-node-${node.id}-clone`}
                      disabled={nodes.length >= 4}
                      onClick={() => addNode(node)}
                    >
                      复制节点
                    </button>
                    <button
                      type="button"
                      data-testid={`tensor-node-${node.id}-up`}
                      disabled={!index}
                      onClick={() => onChange({ nodes: move(nodes, index, -1), settings })}
                    >
                      上移节点
                    </button>
                    <button
                      type="button"
                      data-testid={`tensor-node-${node.id}-down`}
                      disabled={index + 1 === nodes.length}
                      onClick={() => onChange({ nodes: move(nodes, index, 1), settings })}
                    >
                      下移节点
                    </button>
                    <button
                      type="button"
                      data-testid={`tensor-node-${node.id}-remove`}
                      onClick={() => {
                        if (window.confirm(`删除节点 ${node.id} 并移除相关成员、方向和离线项？`))
                          publishMembers(
                            members.filter((m) => m.node !== node.id),
                            nodes.filter((n) => n.id !== node.id),
                          );
                      }}
                    >
                      删除节点
                    </button>
                  </div>
                  {binding && (
                    <NodeBinding
                      node={node}
                      binding={binding}
                      model={modelId}
                      update={(patch) =>
                        update({
                          bindings: settings.bindings.map((b) =>
                            b.node === node.id ? { ...b, ...patch } : b,
                          ),
                        })
                      }
                      replace={replaceNode}
                    />
                  )}
                  <NodeHardware
                    node={node}
                    changed={(removed) => editHardware(node, removed)}
                    replace={replaceNode}
                    scaffold={() => scaffold(node)}
                  />
                </div>
              </details>
            );
          })}
        </div>
      </details>
      <DirectionEditor nodes={nodes} settings={settings} update={update} />
      <RequestEditor settings={settings} contextMax={contextMax} update={update} />
      <FaultEditor settings={settings} bound={bound} update={update} />
    </section>
  );
}
