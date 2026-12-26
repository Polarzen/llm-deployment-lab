import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import { standardClusterNode } from "../src/cluster-examples.ts";
import {
  copyClusterNode,
  exportNodeSetup,
  importNodeSetup,
  newClusterNode,
  type EditableNode,
} from "../src/cluster-setup.ts";
import type { ClusterLink } from "../src/cluster-source.ts";
import { GiB } from "../src/domain.ts";
import { isNewEngine } from "../src/inference-frameworks.ts";
import { captureHybrid, hybridDirection, hybridPlans } from "../src/hybrid-source.ts";
import type {
  HybridColumn,
  HybridPlan,
  HybridSettings,
  HybridSource,
} from "../src/hybrid-types.ts";
import { workspaceModels } from "../src/model-registry.ts";
import type { TensorBinding, TensorFault, TensorLink, TensorMember } from "../src/tensor-types.ts";
import { modelOptions } from "../src/workspace-identity.ts";
import { NodeEditor, NumericDraftContext } from "./cluster-panel.tsx";
import { defaultFfn } from "./tensor-editor.tsx";
import "./hybrid-editor.css";

export type HybridDraft = { nodes: EditableNode[]; settings: HybridSettings };
type Direction = Pick<TensorLink, "from" | "to" | "fromGpu" | "toGpu">;

const columns: Record<HybridColumn, string> = {
  "hybrid-serial": "混合窗口 1",
  "hybrid-pipeline": "混合窗口 P",
  "tp-only": "纯 TP",
  "pp-only": "纯 PP",
};
const requestId = /^[A-Za-z0-9_-]{1,32}$/;
const bandwidthMax = 1_048_576;
const vacant = (): TensorMember => ({ node: "", gpu: "", multiplier: 1 });
const occupied = (card: TensorMember | undefined): card is TensorMember =>
  Boolean(card?.node && card.gpu);
const identity = ({ node, gpu }: TensorMember) => JSON.stringify([node, gpu]);
const cardLabel = ({ node, gpu }: TensorMember) => `${node}/${gpu}`;
const directionKey = ({ from, fromGpu, to, toGpu }: Direction) =>
  JSON.stringify([from, fromGpu, to, toGpu]);
const faultKey = ({ node, gpu }: Omit<TensorFault, "step">) => JSON.stringify([node, gpu]);
const directionLabel = ({ from, fromGpu, to, toGpu }: Direction) =>
  fromGpu === null ? `${from} → ${to}` : `${from}/${fromGpu} → ${to}/${toGpu}`;
const faultLabel = ({ node, gpu }: Omit<TensorFault, "step">) =>
  gpu ? `${node}/${gpu}` : `${node} 整机`;
const direction = (from: TensorMember, to: TensorMember): Direction => ({
  from: from.node,
  to: to.node,
  fromGpu: from.node === to.node ? from.gpu : null,
  toGpu: from.node === to.node ? to.gpu : null,
});
const defaultDirection = (edge: Direction): TensorLink => ({
  ...edge,
  bandwidth: 4096,
  latency: 0,
  enabled: true,
});
const equivalent = (a: TensorMember, b: TensorMember) => identity(a) === identity(b);
const balancedLayers = (layers: number, stages: number) =>
  Array.from(
    { length: stages },
    (_, i) => Math.floor(((i + 1) * layers) / stages) - Math.floor((i * layers) / stages),
  );
const updateRow = <T,>(rows: T[], index: number, value: T) =>
  rows.map((row, i) => (i === index ? value : row));
const swap = <T,>(rows: T[], first: number, second: number) =>
  rows.map((row, i) => (i === first ? rows[second] : i === second ? rows[first] : row));
const deviceCards = (nodes: EditableNode[]) =>
  nodes.flatMap((node) =>
    node.workspace.snapshot.devices
      .filter((device) => device.kind === "gpu")
      .map((device) => ({
        node: node.id,
        gpu: device.id,
        multiplier: 1,
        name: device.name,
        enabled: device.enabled,
      })),
  );
const matchingFault = (card: TensorMember, fault: TensorFault) =>
  card.node === fault.node && (fault.gpu === null || card.gpu === fault.gpu);

function nextId(prefix: string, existing: string[]) {
  let i = 1;
  while (existing.includes(prefix + i)) i++;
  return prefix + i;
}

function physicalDirections(members: TensorMember[]) {
  const cards = members.filter(occupied);
  const edges = new Map<string, Direction>();
  for (const from of cards) {
    for (const to of cards) {
      if (equivalent(from, to)) continue;
      const edge = direction(from, to);
      edges.set(directionKey(edge), edge);
    }
  }
  return [...edges.values()];
}

function bindingFor(node: EditableNode, modelId: string): TensorBinding {
  const snapshot = node.workspace.snapshot;
  const candidates = [snapshot.deployment, ...node.instances];
  const selected = candidates.find((row) => row?.model === modelId);
  if (selected && isNewEngine(selected.engine) && selected.precision === "fp16") {
    return {
      node: node.id,
      engineDeviceId: selected.engineDeviceId,
      modelDeviceId: selected.modelDeviceId,
    };
  }
  const registered = candidates.some(Boolean);
  const loads = snapshot.connections.filter((edge) => edge.kind === "LOADS");
  if (!registered && loads.length === 1) {
    return { node: node.id, engineDeviceId: loads[0].from, modelDeviceId: loads[0].to };
  }
  return { node: node.id, engineDeviceId: "", modelDeviceId: "" };
}

function bindingsFor(nodes: EditableNode[], settings: HybridSettings, members: TensorMember[]) {
  return nodes
    .filter((node) => members.some((card) => card.node === node.id))
    .map(
      (node) =>
        settings.bindings.find((binding) => binding.node === node.id) ??
        bindingFor(node, settings.modelId),
    );
}

export function hybridDraftFromNodes(
  nodes: EditableNode[],
  links: ClusterLink[] = [],
): HybridDraft {
  const selected = nodes.flatMap(({ workspace, instances }) => {
    const state = workspace.snapshot;
    return [state.deployment, ...instances].filter((row) => row !== null);
  })[0];
  const modelId = selected?.model ?? "gqa";
  const model = [
    ...workspaceModels,
    ...nodes.flatMap((n) => n.workspace.snapshot.customModels),
  ].find((entry) => entry.id === modelId);
  const members = nodes
    .flatMap((node) => deviceCards([node]).slice(0, 4))
    .map(({ node, gpu, multiplier }) => ({ node, gpu, multiplier }));
  const degree = members.length <= 8 ? 2 : 4;
  const stages = Math.min(4, Math.max(2, Math.ceil(members.length / degree)));
  while (members.length < stages * degree) members.push(vacant());
  const ffn = defaultFfn(modelId);
  const settings: HybridSettings = {
    modelId,
    engine: isNewEngine(selected?.engine) ? selected.engine : "sglang",
    context: Math.min(selected?.context ?? 8192, model?.maxContext ?? 32768, 32768),
    ffn,
    ffnSource: ffn ? "teaching" : "manual",
    attention: 16,
    feedForward: 16,
    degree,
    window: 2,
    layers: balancedLayers(model?.layers ?? 32, stages),
    members,
    bindings: [],
    links: [
      ...physicalDirections(members)
        .filter((edge) => edge.fromGpu !== null)
        .map(defaultDirection),
      ...links
        .filter(
          (link) =>
            members.some((card) => card.node === link.from) &&
            members.some((card) => card.node === link.to),
        )
        .map((link) => ({ ...link, fromGpu: null, toGpu: null })),
    ],
    requests: [{ id: "A", arrivalStep: 0, inputTokens: 3, outputTokens: 1 }],
    offline: [],
  };
  settings.bindings = bindingsFor(nodes, settings, members);
  return { nodes, settings };
}

function TextField({
  label,
  testId,
  value,
  check,
  save,
  numeric = false,
}: {
  label: string;
  testId?: string;
  value: string;
  check: (value: string) => string;
  save: (value: string) => void;
  numeric?: boolean;
}) {
  const [edit, setEdit] = useState<{ raw: string; anchor: string }>();
  const [composing, setComposing] = useState(false);
  const composition = useRef(false);
  const active = edit?.anchor === value;
  const raw = active ? edit.raw : value;
  const error = composing ? "请完成输入" : check(raw);
  function input(text: string) {
    if (composition.current || check(text)) {
      setEdit({ raw: text, anchor: value });
      return;
    }
    save(text);
    setEdit({ raw: text, anchor: numeric ? String(Number(text)) : text });
  }
  return (
    <label className="hybrid-field">
      <span>{label}</span>
      <input
        data-testid={testId}
        value={raw}
        inputMode={numeric ? "numeric" : undefined}
        aria-invalid={Boolean(error)}
        onCompositionStart={() => {
          composition.current = true;
          setComposing(true);
        }}
        onCompositionEnd={(event) => {
          composition.current = false;
          setComposing(false);
          input(event.currentTarget.value);
        }}
        onChange={(event) => input(event.currentTarget.value)}
      />
      {error && <small>{error}</small>}
    </label>
  );
}

function Num({
  label,
  testId,
  value,
  min = 0,
  max,
  save,
  blank,
}: {
  label: string;
  testId?: string;
  value: number;
  min?: number;
  max: number;
  save: (value: number) => void;
  blank?: boolean;
}) {
  return (
    <TextField
      label={label}
      testId={testId}
      value={blank ? "" : String(value)}
      numeric
      check={(raw) =>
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

function referenceLoss(settings: HybridSettings, members: TensorMember[]) {
  const validKeys = new Set(physicalDirections(members).map(directionKey));
  return {
    links: settings.links.filter((edge) => !validKeys.has(directionKey(edge))),
    offline: settings.offline.filter(
      (fault) => !members.some((card) => occupied(card) && matchingFault(card, fault)),
    ),
  };
}

function referenceLabels(lost: ReturnType<typeof referenceLoss>) {
  return [
    ...lost.links.map((edge) => `方向 ${directionLabel(edge)}`),
    ...lost.offline.map((fault) => `离线 ${faultLabel(fault)} · 第 ${fault.step} 步`),
  ];
}

function preview(draft: HybridDraft) {
  try {
    const source = captureHybrid(draft.nodes, { ...draft.settings, offline: [] });
    return { source, plans: hybridPlans(source), error: "" };
  } catch (error) {
    return {
      source: null,
      plans: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

type GridEdge = {
  kind: "ring" | "forward" | "feedback";
  from: number;
  to: number;
  caption: string;
};
const edgeLabels: Record<GridEdge["kind"], string> = {
  ring: "TP 集合",
  forward: "PP 前向",
  feedback: "反馈",
};

function logicalEdges(layers: number[], degree: number) {
  const edges: GridEdge[] = [];
  for (const [stage] of layers.entries()) {
    for (let rank = 0; rank < degree; rank++) {
      const from = stage * degree + rank;
      if (degree > 1)
        edges.push({
          kind: "ring",
          from,
          to: stage * degree + ((rank + 1) % degree),
          caption: `段 ${stage} · Rank ${rank} → ${(rank + 1) % degree}`,
        });
      if (stage + 1 < layers.length)
        edges.push({
          kind: "forward",
          from,
          to: from + degree,
          caption: `段 ${stage} → ${stage + 1} · Rank ${rank}`,
        });
    }
  }
  if (layers.length > 1)
    edges.push({
      kind: "feedback",
      from: (layers.length - 1) * degree,
      to: 0,
      caption: `段 ${layers.length - 1} → 0 · Rank 0`,
    });
  return edges;
}

function variants(settings: HybridSettings) {
  const total = settings.layers.reduce((sum, n) => sum + n, 0);
  return [
    { name: "混合窗口 1 / P", layers: settings.layers, degree: settings.degree },
    ...(settings.members.length === 4 && settings.members.every(occupied)
      ? [
          { name: "纯 TP", layers: [total], degree: 4 },
          ...(total >= 4 ? [{ name: "纯 PP", layers: balancedLayers(total, 4), degree: 1 }] : []),
        ]
      : []),
  ];
}

function DirectionEditor({
  settings,
  update,
}: {
  settings: HybridSettings;
  update: (patch: Partial<HybridSettings>) => void;
}) {
  const { members, links } = settings;
  const [kind, setKind] = useState<GridEdge["kind"] | "all">("all");
  const [bandwidth, setBandwidth] = useState(4096);
  const [latency, setLatency] = useState(0);
  const bulk = useRef<HTMLDivElement>(null);
  const registered = new Map(links.map((link) => [directionKey(link), link]));
  const options = physicalDirections(members);
  const local = options.filter((edge) => edge.fromGpu !== null);
  const free = options.filter((edge) => !registered.has(directionKey(edge)));
  const validOptions = new Set(options.map(directionKey));
  const groups = new Map<
    string,
    { edge: Direction; descriptions: { kind: GridEdge["kind"]; label: string }[] }
  >();

  for (const variant of variants(settings)) {
    for (const edge of logicalEdges(variant.layers, variant.degree)) {
      const from = members[edge.from],
        to = members[edge.to];
      if (!occupied(from) || !occupied(to) || equivalent(from, to)) continue;
      const key = hybridDirection(from, to);
      const group = groups.get(key) ?? { edge: direction(from, to), descriptions: [] };
      group.descriptions.push({
        kind: edge.kind,
        label: `${variant.name} · ${edgeLabels[edge.kind]} · ${edge.caption}`,
      });
      groups.set(key, group);
    }
  }

  const changeLink = (index: number, patch: Partial<TensorLink>) =>
    update({ links: updateRow(links, index, { ...links[index], ...patch }) });
  return (
    <details className="hybrid-section">
      <summary>有向互连 · {links.length} 条方向</summary>
      <div className="hybrid-stack">
        <label>
          消息类型
          <select
            data-testid="hybrid-link-kind"
            value={kind}
            onChange={(e) => setKind(e.currentTarget.value as typeof kind)}
          >
            <option value="all">全部</option>
            {Object.entries(edgeLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {groups.size > 0 && (
          <div className="hybrid-scroll">
            <table>
              <thead>
                <tr>
                  <th>物理方向</th>
                  <th>共享逻辑边</th>
                  <th>带宽与延迟</th>
                </tr>
              </thead>
              <tbody>
                {[...groups].map(([key, group]) => {
                  if (kind !== "all" && !group.descriptions.some((entry) => entry.kind === kind))
                    return null;
                  const link = registered.get(key);
                  return (
                    <tr key={key}>
                      <th scope="row">{directionLabel(group.edge)}</th>
                      <td>
                        <ul>
                          {group.descriptions.map(({ label }) => (
                            <li key={label}>{label}</li>
                          ))}
                        </ul>
                      </td>
                      <td>
                        {link?.enabled ? (
                          `${link.bandwidth} B/步 · ${link.latency} 步`
                        ) : (
                          <span className="hybrid-error">{link ? "已停用" : "缺失"}</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="hybrid-actions" ref={bulk}>
          <Num
            label="批量本地带宽 B/步"
            testId="hybrid-local-bandwidth"
            value={bandwidth}
            min={1}
            max={bandwidthMax}
            save={setBandwidth}
          />
          <Num
            label="批量固定延迟（步）"
            testId="hybrid-local-latency"
            value={latency}
            max={64}
            save={setLatency}
          />
          <button
            type="button"
            disabled={!local.length}
            data-testid="hybrid-local-apply"
            onClick={() => {
              const invalid =
                bulk.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]');
              if (invalid) {
                invalid.focus();
                return;
              }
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
        <label>
          添加单向互连
          <select
            data-testid="hybrid-link-add"
            value=""
            disabled={!free.length}
            onChange={(e) => {
              const edge = free.find(
                (candidate) => directionKey(candidate) === e.currentTarget.value,
              );
              if (edge) update({ links: [...links, defaultDirection(edge)] });
            }}
          >
            <option value="">{free.length ? "选择方向" : "没有可添加方向"}</option>
            {free.map((edge) => (
              <option key={directionKey(edge)} value={directionKey(edge)}>
                {directionLabel(edge)}
              </option>
            ))}
          </select>
        </label>
        {links.map((link, i) => (
          <div className="hybrid-line" key={directionKey(link)}>
            <strong aria-invalid={!validOptions.has(directionKey(link))}>
              {directionLabel(link)}
              {validOptions.has(directionKey(link)) ? "" : " · 端点已移除"}
            </strong>
            <Num
              label="带宽 B/步"
              testId={`hybrid-link-bandwidth-${i}`}
              value={link.bandwidth}
              min={1}
              max={bandwidthMax}
              save={(value) => changeLink(i, { bandwidth: value })}
            />
            <Num
              label="固定延迟（步）"
              testId={`hybrid-link-latency-${i}`}
              value={link.latency}
              max={64}
              save={(value) => changeLink(i, { latency: value })}
            />
            <label>
              <input
                type="checkbox"
                data-testid={`hybrid-link-enabled-${i}`}
                checked={link.enabled}
                onChange={(e) => changeLink(i, { enabled: e.currentTarget.checked })}
              />
              启用
            </label>
            <button
              type="button"
              data-testid={`hybrid-link-remove-${i}`}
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

function slotsFor(settings: HybridSettings, request: HybridSettings["requests"][number]) {
  const tokens = request.inputTokens + request.outputTokens;
  return settings.engine === "vllm" ? 16 * Math.ceil(tokens / 16) : tokens;
}

function RequestEditor({
  settings,
  contextMax,
  plans,
  update,
}: {
  settings: HybridSettings;
  contextMax: number;
  plans: HybridPlan[];
  update: (patch: Partial<HybridSettings>) => void;
}) {
  const { requests } = settings;
  const [keys, setKeys] = useState(() => requests.map(() => crypto.randomUUID()));
  const total = requests.reduce((sum, row) => sum + row.outputTokens, 0);
  function set(index: number, patch: Partial<HybridSettings["requests"][number]>) {
    update({ requests: updateRow(requests, index, { ...requests[index], ...patch }) });
  }
  function move(index: number, delta: number) {
    setKeys(swap(keys, index, index + delta));
    update({ requests: swap(requests, index, index + delta) });
  }
  return (
    <details className="hybrid-section" open>
      <summary>
        请求队列 · {requests.length} 条 / {total} 个计划输出
      </summary>
      <div className="hybrid-stack">
        <p>
          同一步按行序到达。输入与输出总计最多 {contextMax} 个 Token，部署上下文 {settings.context}{" "}
          个，整批计划输出最多 64 个。
        </p>
        {requests.map((request, i) => {
          const slots = slotsFor(settings, request);
          const context = request.inputTokens + request.outputTokens;
          const feasible =
            context > settings.context
              ? []
              : plans.filter(
                  (plan) =>
                    !plan.blockers.length &&
                    plan.cards.every(
                      (card) =>
                        BigInt(card.available) >=
                        BigInt(card.weight) +
                          BigInt(card.kvPerSlot) * BigInt(slots) +
                          BigInt(card.activation + card.scratch),
                    ),
                );
          return (
            <div className="hybrid-stack hybrid-cell" key={keys[i] ?? request.id}>
              <div className="hybrid-actions">
                <TextField
                  label="请求 ID"
                  testId={`hybrid-request-id-${i}`}
                  value={request.id}
                  check={(id) =>
                    !requestId.test(id)
                      ? "使用 1–32 个 ASCII 字母、数字、下划线或短横线"
                      : requests.some((row, j) => i !== j && row.id === id)
                        ? "请求 ID 已存在"
                        : ""
                  }
                  save={(id) => set(i, { id })}
                />
                <Num
                  label="到达步"
                  testId={`hybrid-request-arrival-${i}`}
                  value={request.arrivalStep}
                  max={4096}
                  save={(arrivalStep) => set(i, { arrivalStep })}
                />
                <Num
                  label="输入 Token"
                  testId={`hybrid-request-input-${i}`}
                  value={request.inputTokens}
                  min={1}
                  max={Math.max(0, contextMax - request.outputTokens)}
                  save={(inputTokens) => set(i, { inputTokens })}
                />
                <Num
                  label="输出 Token"
                  testId={`hybrid-request-output-${i}`}
                  value={request.outputTokens}
                  min={1}
                  max={Math.max(
                    0,
                    Math.min(contextMax - request.inputTokens, 64 - total + request.outputTokens),
                  )}
                  save={(outputTokens) => set(i, { outputTokens })}
                />
                <button
                  type="button"
                  aria-label={`上移请求 ${request.id}`}
                  data-testid={`hybrid-request-up-${i}`}
                  disabled={!i}
                  onClick={() => move(i, -1)}
                >
                  上移
                </button>
                <button
                  type="button"
                  aria-label={`下移请求 ${request.id}`}
                  data-testid={`hybrid-request-down-${i}`}
                  disabled={i + 1 === requests.length}
                  onClick={() => move(i, 1)}
                >
                  下移
                </button>
                <button
                  type="button"
                  aria-label={`删除请求 ${request.id}`}
                  data-testid={`hybrid-request-remove-${i}`}
                  disabled={requests.length === 1}
                  onClick={() => {
                    setKeys(keys.filter((_, j) => i !== j));
                    update({ requests: requests.filter((_, j) => i !== j) });
                  }}
                >
                  删除
                </button>
              </div>
              <p>
                对齐 {slots} 槽 ·{" "}
                {context > settings.context
                  ? "到达时拒绝：超过部署上下文"
                  : !plans.length
                    ? "补全布置后检查单请求容量"
                    : feasible.length
                      ? `单请求可放入 ${feasible.map(({ column }) => columns[column]).join("、")}`
                      : "当前各列均不可放入或受阻"}
              </p>
            </div>
          );
        })}
        <div>
          <button
            type="button"
            data-testid="hybrid-request-add"
            disabled={requests.length >= 16 || total >= 64}
            onClick={() => {
              setKeys([...keys, crypto.randomUUID()]);
              const id = nextId(
                "R",
                requests.map((r) => r.id),
              );
              update({
                requests: [...requests, { id, arrivalStep: 0, inputTokens: 1, outputTokens: 1 }],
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
  plans,
  update,
}: {
  settings: HybridSettings;
  plans: HybridPlan[];
  update: (patch: Partial<HybridSettings>) => void;
}) {
  const { members, offline } = settings;
  const [target, setTarget] = useState("");
  const cards = members.filter(occupied);
  const targets = [
    ...[...new Set(cards.map((card) => card.node))].map((node) => ({ node, gpu: null })),
    ...cards.map(({ node, gpu }) => ({ node, gpu })),
  ];
  const taken = new Set(offline.map(faultKey));
  const free = targets.filter((entry) => !taken.has(faultKey(entry)));
  const chosen = free.find((entry) => faultKey(entry) === target);
  const bound = Math.max(-1, ...plans.flatMap((plan) => (plan.bound === null ? [] : [plan.bound])));
  return (
    <details className="hybrid-section">
      <summary>计算离线脚本 · {offline.length} 项</summary>
      <div className="hybrid-stack">
        <p>故障按物理设备生效。依赖故障设备且尚未移交最终结果的请求失效，已移交的反馈继续。</p>
        <p data-testid="hybrid-fault-bound">
          {bound < 0
            ? "补全条件后查看离线步上界。"
            : `允许 0–${bound} 步 · ${plans.map((plan) => `${columns[plan.column]} ${plan.bound ?? "不可推导"}`).join("、")}`}
        </p>
        {offline.map((fault, i) => {
          const matching = cards.some((card) => matchingFault(card, fault));
          const choices = [...free, fault];
          return (
            <div className="hybrid-line" key={faultKey(fault)}>
              <label>
                离线目标
                <select
                  data-testid={`hybrid-fault-target-${i}`}
                  value={faultKey(fault)}
                  aria-invalid={!matching || bound < 0}
                  onChange={(e) => {
                    const entry = choices.find(
                      (option) => faultKey(option) === e.currentTarget.value,
                    );
                    if (entry)
                      update({
                        offline: updateRow(offline, i, {
                          ...fault,
                          node: entry.node,
                          gpu: entry.gpu,
                        }),
                      });
                  }}
                >
                  {choices.map((entry) => (
                    <option key={faultKey(entry)} value={faultKey(entry)}>
                      {faultLabel(entry)}
                    </option>
                  ))}
                </select>
              </label>
              <Num
                label="离线步"
                testId={`hybrid-fault-step-${i}`}
                value={fault.step}
                max={Math.max(0, bound)}
                save={(step) => update({ offline: updateRow(offline, i, { ...fault, step }) })}
              />
              <span>
                {matching
                  ? members
                      .flatMap((card, j) =>
                        matchingFault(card, fault)
                          ? [`段 ${Math.floor(j / settings.degree)} / Rank ${j % settings.degree}`]
                          : [],
                      )
                      .join("、")
                  : "目标已移除"}
              </span>
              <button
                type="button"
                data-testid={`hybrid-fault-remove-${i}`}
                onClick={() => update({ offline: offline.filter((_, j) => i !== j) })}
              >
                删除离线项
              </button>
            </div>
          );
        })}
        <div className="hybrid-actions">
          <label>
            新增离线目标{" "}
            <select
              data-testid="hybrid-fault-add-target"
              value={chosen ? target : ""}
              disabled={offline.length >= 8 || !free.length}
              onChange={(e) => setTarget(e.currentTarget.value)}
            >
              <option value="">选择整机或卡</option>
              {free.map((entry) => (
                <option key={faultKey(entry)} value={faultKey(entry)}>
                  {faultLabel(entry)}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            data-testid="hybrid-fault-add"
            disabled={!chosen || offline.length >= 8 || bound < 0}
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

function ResourcePreview({
  source,
  plan,
  selected,
}: {
  source: HybridSource | null;
  plan: HybridPlan | undefined;
  selected: number;
}) {
  const [layer, setLayer] = useState(1);
  const [projection, setProjection] = useState("Wq");
  const [requestId, setRequestId] = useState("");
  if (!source || !plan) return <p>补全层界、卡表和节点绑定后查看逐卡账单。</p>;
  const { definition: model, revision } = source.model;
  if (model.architecture === "mla") return null;
  const { degree, layers } = plan;
  const rank = selected % degree;
  const stage = Math.floor(selected / degree);
  const start = layers.slice(0, stage).reduce((sum, width) => sum + width, 0);
  const end = start + layers[stage];
  const globalLayer = Math.min(layer, model.layers);
  const card = plan.cards.find(({ global }) => global === selected);
  const node = card && source.nodes.find((entry) => entry.node === card.node);
  const pool = node?.pools.find((entry) => entry.kind === "gpu" && entry.id === card?.gpu);
  const available = card ? BigInt(card.available) : 0n;
  const owners = pool?.owners.reduce((sum, owner) => sum + BigInt(owner.bytes), 0n) ?? 0n;
  const pressure =
    node?.faults.reduce(
      (sum, fault) =>
        fault.target === card?.gpu && fault.kind === "vram-pressure"
          ? sum + BigInt(fault.bytes)
          : sum,
      0n,
    ) ?? 0n;
  const participating = globalLayer > start && globalLayer <= end;
  const queryWidth = model.heads * model.headDim;
  const kvWidth = model.kvHeads * model.headDim;
  const ffn = source.settings.ffn;
  const m = model.hidden;
  const projections = [
    {
      id: "Wq",
      shape: `${m} × ${queryWidth}`,
      local: `${m} × ${queryWidth / degree}`,
      count: model.heads,
      lane: "查询头",
    },
    {
      id: "Wk",
      shape: `${m} × ${kvWidth}`,
      local: `${m} × ${kvWidth / degree}`,
      count: model.kvHeads,
      lane: "KV 头",
    },
    {
      id: "Wv",
      shape: `${m} × ${kvWidth}`,
      local: `${m} × ${kvWidth / degree}`,
      count: model.kvHeads,
      lane: "KV 头",
    },
    {
      id: "Wo",
      shape: `${queryWidth} × ${m}`,
      local: `${queryWidth / degree} × ${m}`,
      count: model.heads,
      lane: "查询头",
    },
    {
      id: "Wgate",
      shape: `${m} × ${ffn}`,
      local: `${m} × ${ffn / degree}`,
      count: ffn,
      lane: "前馈通道",
    },
    {
      id: "Wup",
      shape: `${m} × ${ffn}`,
      local: `${m} × ${ffn / degree}`,
      count: ffn,
      lane: "前馈通道",
    },
    {
      id: "Wdown",
      shape: `${ffn} × ${m}`,
      local: `${ffn / degree} × ${m}`,
      count: ffn,
      lane: "前馈通道",
    },
  ];
  const project = projections.find((entry) => entry.id === projection) ?? projections[0];
  const range = (count: number) => `[${(rank * count) / degree}, ${((rank + 1) * count) / degree})`;
  const request =
    source.settings.requests.find((entry) => entry.id === requestId) ?? source.settings.requests[0];
  const slots = slotsFor(source.settings, request);
  const add = card
    ? BigInt(card.kvPerSlot) * BigInt(slots) + BigInt(card.activation + card.scratch)
    : 0n;
  const required = card ? BigInt(card.weight) + add : 0n;
  const extra = 2n * BigInt(degree - 1) * BigInt(plan.geometry.replicated);
  return (
    <div className="hybrid-stack" data-testid="hybrid-resource-preview">
      <p>
        {model.id} · {revision ?? "自定义规范定义"} · 段 {stage} · Rank {rank} · 全局编号 {selected}
        {card ? ` · ${cardLabel(card)}` : ""} · 第 {start + 1}–{end} 层 [{start}, {end})
      </p>
      <div className="hybrid-actions">
        <Num
          label="全局层"
          testId="hybrid-layer"
          value={globalLayer}
          min={1}
          max={model.layers}
          save={setLayer}
        />
        <label>
          投影
          <select
            data-testid="hybrid-projection"
            value={projection}
            onChange={(e) => setProjection(e.currentTarget.value)}
          >
            {projections.map(({ id }) => (
              <option key={id}>{id}</option>
            ))}
          </select>
        </label>
        <label>
          试放请求
          <select
            data-testid="hybrid-resource-request"
            value={request.id}
            onChange={(e) => setRequestId(e.currentTarget.value)}
          >
            {source.settings.requests.map(({ id }) => (
              <option key={id}>{id}</option>
            ))}
          </select>
        </label>
      </div>
      <p data-testid="hybrid-projection-shape">
        {project.id} 整层 {project.shape} ·{" "}
        {!participating
          ? `此卡不参与全局第 ${globalLayer} 层。`
          : !card
            ? "段内几何不可整分。"
            : `局部 ${project.local} · ${project.lane} ${range(project.count)}`}
      </p>
      {card && participating && (
        <p>
          查询头 {range(model.heads)} · KV 头 {range(model.kvHeads)} · 前馈通道 {range(ffn)}
        </p>
      )}
      {card && (
        <div className="hybrid-scroll">
          <table>
            <tbody>
              <tr>
                <th scope="row">段内切分参数 Sᵢ</th>
                <td>
                  {card.split} ÷ {degree} = {card.split / degree} 参数/卡
                </td>
              </tr>
              <tr>
                <th scope="row">段内复制参数 Rᵢ</th>
                <td>
                  ⌊{plan.geometry.replicated} × {end} ÷ {model.layers}⌋ − ⌊
                  {plan.geometry.replicated} × {start} ÷ {model.layers}⌋ = {card.replicated} 参数/卡
                </td>
              </tr>
              <tr>
                <th scope="row">卡权重</th>
                <td>
                  2 × ({card.split / degree} + {card.replicated}) = {card.weight} B
                </td>
              </tr>
              <tr>
                <th scope="row">全组权重</th>
                <td>
                  2 × ({plan.geometry.split} + {degree} × {plan.geometry.replicated}) ={" "}
                  {(
                    2n *
                    (BigInt(plan.geometry.split) +
                      BigInt(degree) * BigInt(plan.geometry.replicated))
                  ).toString()}{" "}
                  B · 相对单份增加 {extra.toString()} B
                </td>
              </tr>
              <tr>
                <th scope="row">每槽 KV / 激活 V / 临时块 C</th>
                <td>
                  {card.kvPerSlot} B / {card.activation} B / {card.scratch} B
                </td>
              </tr>
              <tr>
                <th scope="row">容量 / 系统保留 / 外部占用 / 有效压力</th>
                <td>
                  {pool?.capacity ?? "未知"} B / {pool?.reserved ?? 0} B / {owners.toString()} B /{" "}
                  {pressure.toString()} B
                </td>
              </tr>
              <tr>
                <th scope="row">净可用 · 可驻留单请求</th>
                <td>
                  {card.available} B /{" "}
                  {(available > BigInt(card.weight)
                    ? available - BigInt(card.weight)
                    : 0n
                  ).toString()}{" "}
                  B
                </td>
              </tr>
              <tr>
                <th scope="row">
                  {request.id} · {slots} 槽
                </th>
                <td>
                  {card.kvPerSlot} × {slots} + {card.activation} + {card.scratch} = {add.toString()}{" "}
                  B 增量
                </td>
              </tr>
              <tr>
                <th scope="row">试放总额 · {required > available ? "缺口" : "余量"}</th>
                <td>
                  {required.toString()} B ·{" "}
                  {(required > available ? required - available : available - required).toString()}{" "}
                  B
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
      <p>1 GB = 1,000,000,000 B · 1 GiB = 1,073,741,824 B。每个参与节点核算一份完整模型文件。</p>
      {plan.pools.length > 0 && (
        <ul>
          {plan.pools.map((row) => (
            <li key={JSON.stringify([row.node, row.id])}>
              {row.node}/{row.id} · {row.kind} · 净可用{" "}
              {row.available === null ? "未知" : `${row.available} B`} · 常驻需求{" "}
              {row.required === null ? "未知" : `${row.required} B`}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function BoundNode({
  node,
  binding,
  modelId,
  setBinding,
  changed,
  replace,
}: {
  node: EditableNode;
  binding?: TensorBinding;
  modelId: string;
  setBinding: (binding: TensorBinding) => void;
  changed: () => void;
  replace: (node: EditableNode) => void;
}) {
  const [raw, setRaw] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const state = node.workspace.snapshot;
  const registered = [...node.instances, ...(state.deployment ? [state.deployment] : [])];
  const updatePressure = (id: string, bytes: number) => {
    try {
      const stored = exportNodeSetup(node);
      replace(
        importNodeSetup({
          ...stored,
          faults: stored.faults.map((fault) =>
            fault.id === id && "bytes" in fault ? { ...fault, bytes } : fault,
          ),
        }),
      );
      setMessage("");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  };
  return (
    <div className="hybrid-stack">
      {binding && (
        <div className="hybrid-actions">
          <label>
            引擎设备
            <select
              data-testid={`hybrid-node-${node.id}-engine`}
              value={binding.engineDeviceId}
              aria-invalid={
                !state.devices.some((d) => d.id === binding.engineDeviceId && d.kind === "engine")
              }
              onChange={(event) => {
                const engineDeviceId = event.currentTarget.value;
                const loading = state.connections.filter(
                  (edge) => edge.from === engineDeviceId && edge.kind === "LOADS",
                );
                setBinding({
                  ...binding,
                  engineDeviceId,
                  modelDeviceId: loading.length === 1 ? loading[0].to : "",
                });
              }}
            >
              <option value="">选择引擎设备</option>
              {state.devices
                .filter((d) => d.kind === "engine")
                .map((d) => (
                  <option key={d.id}>{d.id}</option>
                ))}
            </select>
          </label>
          <label>
            模型设备
            <select
              data-testid={`hybrid-node-${node.id}-model`}
              value={binding.modelDeviceId}
              aria-invalid={
                !state.devices.some((d) => d.id === binding.modelDeviceId && d.kind === "model")
              }
              onChange={(e) => setBinding({ ...binding, modelDeviceId: e.currentTarget.value })}
            >
              <option value="">选择模型设备</option>
              {state.devices
                .filter((d) => d.kind === "model")
                .map((d) => (
                  <option key={d.id}>{d.id}</option>
                ))}
            </select>
          </label>
        </div>
      )}
      {registered.length > 0 && (
        <ul>
          {registered.map((row, index) => (
            <li key={index}>
              登记 {row.engineDeviceId} → {row.modelDeviceId} · {row.model} · {row.engine} ·{" "}
              {row.precision}
              {row.model !== modelId ? " · 与所选模型不同" : ""}
            </li>
          ))}
        </ul>
      )}
      {state.allocations.length > 0 && (
        <ul>
          {state.allocations.map((allocation) => (
            <li key={allocation.id}>
              {allocation.deviceId} · 所有者 {allocation.ownerId} · {allocation.allocatedBytes} B
            </li>
          ))}
        </ul>
      )}
      {state.faults?.map(
        (fault) =>
          "bytes" in fault && (
            <Num
              key={fault.id}
              label={`${fault.target} · ${fault.id} 压力 B`}
              testId={`hybrid-node-${node.id}-${fault.target}-pressure-${fault.id}`}
              value={fault.bytes}
              min={1}
              max={Number.MAX_SAFE_INTEGER}
              save={(bytes) => updatePressure(fault.id, bytes)}
            />
          ),
      )}
      {message && (
        <p role="alert" className="hybrid-error">
          {message}
        </p>
      )}
      <NumericDraftContext.Provider
        value={{
          node: node.id,
          drafts: raw,
          set: (key, value) =>
            setRaw((previous) => {
              const next = { ...previous };
              if (value === undefined) delete next[key];
              else next[key] = value;
              return next;
            }),
        }}
      >
        <NodeEditor
          node={node}
          change={changed}
          report={setMessage}
          replace={replace}
          hideInstances
        />
      </NumericDraftContext.Provider>
    </div>
  );
}

type Confirmation = { title: string; items: string[]; draft: HybridDraft; apply: () => void };

export function HybridEditor({
  draft,
  onChange,
}: {
  draft: HybridDraft;
  onChange: (draft: HybridDraft) => void;
}) {
  const { settings, nodes } = draft;
  const { modelId, engine, degree, layers } = settings;
  const models = [
    ...new Map(
      [...workspaceModels, ...nodes.flatMap((node) => node.workspace.snapshot.customModels)].map(
        (entry) => [entry.id, entry],
      ),
    ).values(),
  ];
  const model = models.find(({ id }) => id === modelId);
  const contextMax = Math.min(model?.maxContext ?? 32768, 32768);
  const context = useMemo(() => preview(draft), [draft]);
  const members = Array.from(
    { length: layers.length * degree },
    (_, i) => settings.members[i] ?? vacant(),
  );
  const cards = deviceCards(nodes);
  const free = cards.filter((card) => !members.some((entry) => equivalent(card, entry)));
  const [selectedIndex, setSelected] = useState(0);
  const selected = Math.min(selectedIndex, members.length - 1);
  const [confirm, setConfirm] = useState<Confirmation>();
  const [nodeMessage, setNodeMessage] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const focus = useRef<HTMLElement | null>(null);
  const multipliers = useRef(new Map<string, number>());
  const total = layers.reduce((sum, count) => sum + count, 0);
  const boundaries = layers.map((_, i) =>
    layers.slice(0, i + 1).reduce((sum, count) => sum + count, 0),
  );
  const supported =
    model &&
    (model.architecture === "mha" || model.architecture === "gqa") &&
    !model.moe &&
    model.layers >= layers.length &&
    model.layers <= 256 &&
    model.hidden <= 65_536;

  useLayoutEffect(() => {
    const physical = new Set(deviceCards(nodes).map(identity));
    for (const key of multipliers.current.keys()) {
      if (!physical.has(key)) multipliers.current.delete(key);
    }
    for (const card of settings.members) {
      if (occupied(card) && physical.has(identity(card)))
        multipliers.current.set(identity(card), card.multiplier);
    }
  }, [nodes, settings.members]);

  useLayoutEffect(() => {
    if (confirm?.draft === draft && dialog.current && !dialog.current.open)
      dialog.current.showModal();
    if ((!confirm || confirm.draft !== draft) && dialog.current?.open) {
      dialog.current.close();
      focus.current?.focus();
    }
  }, [confirm, draft]);

  function update(patch: Partial<HybridSettings>) {
    onChange({ nodes, settings: { ...settings, ...patch } });
  }

  function requestConfirmation(title: string, items: string[], apply: () => void) {
    focus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setConfirm({ title, items, draft, apply });
  }

  function changeGrid(
    nextMembers: TensorMember[],
    patch: Partial<HybridSettings> = {},
    nextNodes = nodes,
    removal?: string,
  ) {
    const lost = referenceLoss(settings, nextMembers);
    const entries = referenceLabels(lost);
    const removed = members.filter(
      (card) => occupied(card) && !nextMembers.some((entry) => equivalent(card, entry)),
    );
    function apply() {
      onChange({
        nodes: nextNodes,
        settings: {
          ...settings,
          ...patch,
          members: nextMembers,
          bindings: bindingsFor(nextNodes, settings, nextMembers),
          links: settings.links.filter((link) => !lost.links.includes(link)),
          offline: settings.offline.filter((fault) => !lost.offline.includes(fault)),
        },
      });
    }
    if (entries.length || removal) {
      requestConfirmation(
        removal ?? "确认移除下列布置与引用",
        [...removed.map((card) => `移出 ${cardLabel(card)}`), ...entries],
        apply,
      );
    } else apply();
  }

  function resize(nextStages: number, nextDegree: HybridSettings["degree"]) {
    const next = Array.from({ length: nextStages * nextDegree }, (_, index) => {
      const stage = Math.floor(index / nextDegree),
        rank = index % nextDegree;
      return stage < layers.length && rank < degree ? members[stage * degree + rank] : vacant();
    });
    const nextLayers =
      nextStages === layers.length ? layers : balancedLayers(model?.layers ?? total, nextStages);
    const willUnassign = members.some(
      (card) => occupied(card) && !next.some((entry) => equivalent(card, entry)),
    );
    changeGrid(
      next,
      { degree: nextDegree, layers: nextLayers },
      nodes,
      willUnassign ? "调整布局会移出以下成员" : undefined,
    );
  }

  function moveStage(stage: number, delta: number) {
    const rows = layers.map((_, i) => members.slice(i * degree, (i + 1) * degree));
    const target = stage + delta;
    update({ layers: swap(layers, stage, target), members: swap(rows, stage, target).flat() });
    setSelected((old) =>
      Math.floor(old / degree) === stage
        ? target * degree + (old % degree)
        : Math.floor(old / degree) === target
          ? stage * degree + (old % degree)
          : old,
    );
  }

  function changeModel(id: string) {
    const definition = models.find((entry) => entry.id === id);
    const ffn = defaultFfn(id);
    update({
      modelId: id,
      ffn,
      ffnSource: ffn ? "teaching" : "manual",
      context: Math.min(settings.context, definition?.maxContext ?? 32768),
      bindings: nodes
        .filter((node) => members.some((card) => card.node === node.id))
        .map((node) => bindingFor(node, id)),
    });
  }

  function addNode(original?: EditableNode) {
    try {
      const id = nextId(
        "H",
        nodes.map((node) => node.id),
      );
      const copy = original
        ? copyClusterNode(original, id, `${original.name.slice(0, 60)} 副本`)
        : newClusterNode(id, id);
      onChange({ nodes: [...nodes, copy], settings });
      setNodeMessage("");
    } catch (error) {
      setNodeMessage(error instanceof Error ? error.message : String(error));
    }
  }

  function replaceNode(node: EditableNode) {
    const previous = nodes.find((entry) => entry.id === node.id);
    let next = node;
    if (
      previous &&
      !previous.workspace.snapshot.devices.length &&
      node.workspace.snapshot.devices.length
    ) {
      const scaffoldModel = workspaceModels.some((m) => m.id === modelId) ? modelId : "gqa";
      next = standardClusterNode(
        node.id,
        node.name,
        [scaffoldModel],
        8 * GiB,
        1,
        2,
        settings.context,
      );
    }
    const nextNodes = nodes.map((entry) => (entry.id === node.id ? next : entry));
    onChange({
      nodes: nextNodes,
      settings: { ...settings, bindings: bindingsFor(nextNodes, settings, members) },
    });
  }

  function place(index: number, key: string) {
    const { node, gpu } = cards.find((card) => identity(card) === key) ?? vacant();
    const other = members.findIndex(
      (card) => occupied(card) && card.node === node && card.gpu === gpu,
    );
    if (other >= 0) update({ members: swap(members, index, other) });
    else
      changeGrid(
        updateRow(members, index, { node, gpu, multiplier: multipliers.current.get(key) ?? 1 }),
      );
  }

  function selectCard(card: TensorMember) {
    const live = cards.find((row) => equivalent(row, card));
    const label =
      live && live.name !== live.gpu ? `${cardLabel(card)} · ${live.name}` : cardLabel(card);
    return (
      <option key={identity(card)} value={identity(card)}>
        {label}
        {!live ? " · 设备缺失" : !live.enabled ? " · 已停用" : ""}
      </option>
    );
  }

  return (
    <section
      className="hybrid-editor"
      data-testid="hybrid-editor"
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.code !== "Enter" && e.code !== "NumpadEnter") return;
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) e.stopPropagation();
        else if (e.target instanceof HTMLInputElement) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      <details className="hybrid-section" open>
        <summary>模型与计算</summary>
        <div className="hybrid-fields">
          <label className="hybrid-field">
            模型定义
            <select
              data-testid="hybrid-model"
              value={modelId}
              aria-invalid={!supported}
              onChange={(e) => changeModel(e.currentTarget.value)}
            >
              {!model && <option value={modelId}>{modelId} · 定义缺失</option>}
              {modelOptions(models).map(({ id, label }) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="hybrid-field">
            运行框架
            <select
              data-testid="hybrid-engine"
              value={engine}
              onChange={(e) => {
                if (isNewEngine(e.currentTarget.value)) update({ engine: e.currentTarget.value });
              }}
            >
              <option value="sglang">SGLang</option>
              <option value="vllm">vLLM</option>
            </select>
          </label>
          <Num
            label="部署上下文"
            testId="hybrid-context"
            value={settings.context}
            min={1}
            max={contextMax}
            save={(value) => update({ context: value })}
          />
          <Num
            label="门控前馈宽度 F"
            testId="hybrid-ffn"
            value={settings.ffn}
            min={1}
            max={262144}
            blank={settings.ffn === 0}
            save={(value) => update({ ffn: value, ffnSource: "manual" })}
          />
          <Num
            label="注意力 a（步）"
            testId="hybrid-attention"
            value={settings.attention}
            min={1}
            max={4096}
            save={(value) => update({ attention: value })}
          />
          <Num
            label="前馈 f（步）"
            testId="hybrid-feed-forward"
            value={settings.feedForward}
            min={1}
            max={4096}
            save={(value) => update({ feedForward: value })}
          />
        </div>
        <p>
          全层 GPU · FP16 权重、KV 与激活 · 共享前缀 0 · F{" "}
          {settings.ffnSource === "teaching" ? "采用合成模型教学设定" : "由用户指定"}。
        </p>
        {!supported && (
          <p className="hybrid-error">
            请选择无 MoE 的 MHA 或 GQA，层数须覆盖全部阶段且最多 256 层，隐藏宽度最多 65,536。
          </p>
        )}
      </details>
      <details className="hybrid-section" open>
        <summary>
          阶段与 Rank · {layers.length} × {degree}
        </summary>
        <div className="hybrid-stack">
          <div className="hybrid-actions">
            <label>
              PP 段数
              <select
                data-testid="hybrid-stages"
                value={layers.length}
                onChange={(e) => resize(Number(e.currentTarget.value), degree)}
              >
                {[2, 3, 4].map((count) => (
                  <option key={count}>{count}</option>
                ))}
              </select>
            </label>
            <label>
              TP 度
              <select
                data-testid="hybrid-degree"
                value={degree}
                onChange={(e) => resize(layers.length, e.currentTarget.value === "4" ? 4 : 2)}
              >
                <option value="2">2</option>
                <option value="4">4</option>
              </select>
            </label>
            <Num
              label="混合窗口 P"
              testId="hybrid-window"
              value={settings.window}
              min={1}
              max={8}
              save={(value) => update({ window: value })}
            />
            <button
              type="button"
              data-testid="hybrid-balance"
              disabled={!model || model.layers < layers.length}
              onClick={() =>
                model && update({ layers: balancedLayers(model.layers, layers.length) })
              }
            >
              均分层数
            </button>
          </div>
          <p tabIndex={-1} aria-invalid={total !== model?.layers}>
            已分配 {total} 层 · 模型 {model?.layers ?? "未知"} 层。
          </p>
          <div className="hybrid-scroll hybrid-topology">
            <table data-testid="hybrid-topology">
              <thead>
                <tr>
                  <th>阶段 / 全局层</th>
                  {Array.from({ length: degree }, (_, rank) => (
                    <th key={rank} scope="col">
                      Rank {rank}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {layers.map((count, stage) => (
                  <tr key={stage} data-testid={`hybrid-stage-${stage}`}>
                    <th scope="row">
                      <strong>段 {stage}</strong>
                      <span>
                        第 {(boundaries[stage - 1] ?? 0) + 1}–{boundaries[stage]} 层
                      </span>
                      <span>
                        [{boundaries[stage - 1] ?? 0}, {boundaries[stage]})
                      </span>
                      <Num
                        label="层数"
                        testId={`hybrid-stage-layers-${stage}`}
                        value={count}
                        min={1}
                        max={model?.layers ?? 256}
                        save={(value) => update({ layers: updateRow(layers, stage, value) })}
                      />
                      <div className="hybrid-actions">
                        <button
                          type="button"
                          aria-label={`上移阶段 ${stage}`}
                          disabled={!stage}
                          data-testid={`hybrid-stage-up-${stage}`}
                          onClick={() => moveStage(stage, -1)}
                        >
                          上移
                        </button>
                        <button
                          type="button"
                          aria-label={`下移阶段 ${stage}`}
                          disabled={stage + 1 === layers.length}
                          data-testid={`hybrid-stage-down-${stage}`}
                          onClick={() => moveStage(stage, 1)}
                        >
                          下移
                        </button>
                      </div>
                    </th>
                    {members.slice(stage * degree, (stage + 1) * degree).map((card, rank) => {
                      const index = stage * degree + rank;
                      const live = cards.some((entry) => equivalent(entry, card));
                      const duplicate =
                        occupied(card) &&
                        members.some((entry, i) => i !== index && equivalent(entry, card));
                      const neighboring = [
                        ...(stage ? [`上游 g${index - degree}`] : []),
                        ...(stage + 1 < layers.length ? [`下游 g${index + degree}`] : []),
                        `环 g${stage * degree + ((rank + degree - 1) % degree)} → g${index} → g${stage * degree + ((rank + 1) % degree)}`,
                      ];
                      return (
                        <td key={rank} data-testid={`hybrid-member-${index}`}>
                          <button
                            type="button"
                            data-testid={`hybrid-card-${index}`}
                            aria-pressed={selected === index}
                            onClick={() => setSelected(index)}
                          >
                            g{index}
                            {occupied(card) ? ` · ${cardLabel(card)}` : " · 未分配"}
                          </button>
                          <label className="hybrid-field">
                            物理卡
                            <select
                              data-testid={`hybrid-member-device-${index}`}
                              aria-label={`段 ${stage} Rank ${rank} 物理卡`}
                              value={occupied(card) ? identity(card) : ""}
                              aria-invalid={!live || duplicate}
                              onChange={(e) => place(index, e.currentTarget.value)}
                            >
                              <option value="">未分配</option>
                              {!live && occupied(card) && selectCard(card)}
                              {free.map(selectCard)}
                              {members
                                .filter((entry, i) =>
                                  i === index
                                    ? occupied(entry) && live
                                    : occupied(entry) && !equivalent(entry, card),
                                )
                                .map((entry, i) => (
                                  <option key={`${identity(entry)}-${i}`} value={identity(entry)}>
                                    {cardLabel(entry)}
                                    {equivalent(entry, card) ? "" : " · 交换"}
                                  </option>
                                ))}
                            </select>
                          </label>
                          {duplicate && <small>物理卡重复</small>}
                          {occupied(card) && (
                            <Num
                              key={identity(card)}
                              label="耗时倍率 m"
                              testId={`hybrid-member-multiplier-${index}`}
                              value={card.multiplier}
                              min={1}
                              max={8}
                              save={(value) =>
                                update({
                                  members: updateRow(members, index, {
                                    ...card,
                                    multiplier: value,
                                  }),
                                })
                              }
                            />
                          )}
                          <p>{neighboring.join(" · ")}</p>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {free.length > 0 && <p>未分配物理卡：{free.map(cardLabel).join("、")}</p>}
          {context.error && (
            <p className="hybrid-error" role="status" data-testid="hybrid-preflight-error">
              {context.error}
            </p>
          )}
          {context.plans.length > 0 && (
            <div className="hybrid-fields" data-testid="hybrid-columns-preview">
              {context.plans.map((plan) => (
                <details
                  className="hybrid-cell"
                  key={plan.column}
                  open={Boolean(plan.blockers.length)}
                >
                  <summary>
                    {columns[plan.column]} · {plan.blockers.length ? "受阻" : "可运行"}
                  </summary>
                  <p>
                    {plan.layers.length} × {plan.degree} · {plan.layers.join("/")} 层 · 窗口{" "}
                    {plan.window}
                  </p>
                  {plan.blockers.length > 0 && (
                    <ul>
                      {plan.blockers.map((reason, i) => (
                        <li key={i}>{reason}</li>
                      ))}
                    </ul>
                  )}
                </details>
              ))}
            </div>
          )}
        </div>
      </details>
      <details className="hybrid-section" open>
        <summary>矩阵与逐卡资源</summary>
        <ResourcePreview source={context.source} plan={context.plans[0]} selected={selected} />
      </details>
      <details className="hybrid-section">
        <summary>主机与设备绑定 · {nodes.length} 台</summary>
        <div className="hybrid-stack">
          <div>
            <button
              type="button"
              data-testid="hybrid-node-add"
              disabled={nodes.length >= 4}
              onClick={() => addNode()}
            >
              添加空白节点
            </button>
          </div>
          {nodeMessage && (
            <p role="alert" className="hybrid-error">
              {nodeMessage}
            </p>
          )}
          {nodes.map((node) => {
            const nodeRefs = referenceLabels(
              referenceLoss(
                settings,
                members.filter((card) => card.node !== node.id),
              ),
            );
            const unsupported = [node.workspace.snapshot.deployment, ...node.instances].some(
              (row) =>
                row?.model === modelId && (!isNewEngine(row.engine) || row.precision !== "fp16"),
            );
            return (
              <details className="hybrid-cell" key={node.id} data-testid={`hybrid-node-${node.id}`}>
                <summary>
                  {node.name} · {node.id}
                </summary>
                <div className="hybrid-stack">
                  <div className="hybrid-actions">
                    <button
                      type="button"
                      data-testid={`hybrid-node-${node.id}-clone`}
                      disabled={nodes.length >= 4}
                      onClick={() => addNode(node)}
                    >
                      复制节点
                    </button>
                    <button
                      type="button"
                      data-testid={`hybrid-node-${node.id}-remove`}
                      onClick={() =>
                        changeGrid(
                          members.map((card) => (card.node === node.id ? vacant() : card)),
                          {},
                          nodes.filter((entry) => entry.id !== node.id),
                          `删除虚拟节点 ${node.id}`,
                        )
                      }
                    >
                      删除节点
                    </button>
                  </div>
                  {unsupported && (
                    <p className="hybrid-error">
                      此来源登记了混合工作台不支持的引擎或精度。请显式选择符合当前实验的绑定。
                    </p>
                  )}
                  {nodeRefs.length > 0 && (
                    <p>此节点涉及 {nodeRefs.join("、")}。删除本地设备后请核对其 Rank 和方向。</p>
                  )}
                  <BoundNode
                    node={node}
                    modelId={modelId}
                    binding={settings.bindings.find((entry) => entry.node === node.id)}
                    setBinding={(binding) =>
                      update({
                        bindings: settings.bindings.map((entry) =>
                          entry.node === node.id ? binding : entry,
                        ),
                      })
                    }
                    changed={() => onChange({ nodes: [...nodes], settings })}
                    replace={replaceNode}
                  />
                </div>
              </details>
            );
          })}
        </div>
      </details>
      <DirectionEditor settings={settings} update={update} />
      <RequestEditor
        settings={settings}
        contextMax={contextMax}
        plans={context.plans}
        update={update}
      />
      <FaultEditor settings={settings} plans={context.plans} update={update} />
      <dialog
        ref={dialog}
        className="hybrid-confirm"
        aria-labelledby="hybrid-grid-confirm"
        onCancel={(e) => {
          e.preventDefault();
          setConfirm(undefined);
        }}
      >
        {confirm && (
          <>
            <strong id="hybrid-grid-confirm">{confirm.title}</strong>
            {confirm.items.length > 0 && (
              <ul>
                {confirm.items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            )}
            <div className="hybrid-actions">
              <button
                type="button"
                data-testid="hybrid-grid-cancel"
                autoFocus
                onClick={() => setConfirm(undefined)}
              >
                取消
              </button>
              <button
                type="button"
                data-testid="hybrid-grid-confirm"
                onClick={() => {
                  if (confirm.draft === draft) confirm.apply();
                  setConfirm(undefined);
                }}
              >
                确认
              </button>
            </div>
          </>
        )}
      </dialog>
    </section>
  );
}
