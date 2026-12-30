import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { GiB, type ModelProfile, type TraditionalModel } from "../src/domain.ts";
import type { ExpertChoice, ExpertRequest, ExpertSettings } from "../src/expert-types.ts";
import { faultLimit } from "../src/faults.ts";
import { modelFacts, type RoutingPool } from "../src/instance-routing-source.ts";
import { workspaceModels } from "../src/model-registry.ts";
import { tensorPoolAvailable } from "../src/tensor-source.ts";
import { readTensorExpertSource, tensorExpertPlans } from "../src/tensor-expert-source.ts";
import type { TESource } from "../src/tensor-expert-types.ts";
import type { TensorFault, TensorLink, TensorMember, TensorNode } from "../src/tensor-types.ts";
import "./tensor-expert-editor.css";

type Target = Omit<TensorFault, "step">;
type Model = TraditionalModel & { moe: NonNullable<ModelProfile["moe"]> };
type Direction = Pick<TensorLink, "from" | "to" | "fromGpu" | "toGpu">;
type Confirmation = { title: string; notes: string[]; apply: () => void };
type FieldProps = {
  label: string;
  testId: string;
  value: string;
  check: (raw: string) => string;
  save: (raw: string) => void;
  numeric?: boolean;
};

const max = Number.MAX_SAFE_INTEGER;
const requestID = /^[A-Za-z0-9_-]{1,32}$/;
const customModelID = /^[a-z0-9][a-z0-9.-]{0,79}$/;
const pageSize = 12;
const format = new Intl.NumberFormat("zh-CN").format;
const key = ({ node, gpu }: Target) => JSON.stringify([node, gpu]);
const card = ({ node, gpu }: Target) => gpu === null ? `${node} 整机` : `${node}/${gpu}`;
const directionKey = ({ from, to, fromGpu, toGpu }: Direction) => JSON.stringify([from, to, fromGpu, toGpu]);
const directionName = ({ from, to, fromGpu, toGpu }: Direction) =>
  `${card({ node: from, gpu: fromGpu })} → ${card({ node: to, gpu: toGpu })}`;
const patch = <T,>(rows: T[], index: number, value: T) => rows.map((entry, i) => i === index ? value : entry);
const remove = <T,>(rows: T[], index: number) => rows.filter((_, i) => i !== index);
const seq = (count: number) => Array.from({ length: count }, (_, i) => i);
const tpWidths = (members: TensorMember[]) => [1, 2, 4].filter((t) => members.length >= t);
const modelOptions = workspaceModels.filter(isModel);

function isModel(model: ModelProfile): model is Model {
  return model.architecture === "gqa" && !!model.moe && model.layers <= 256 &&
    model.hidden <= 65536 && model.moe.routedExperts <= 64 && model.moe.activeExperts <= 4;
}

function owners(settings: ExpertSettings, placement: TESource["placement"], degree: number) {
  const groups = settings.members.length / degree;
  const count = settings.manual.length;
  if (placement === "manual") return settings.manual.map((rank) => Math.floor(rank / degree));
  if (placement === "round-robin") return seq(count).map((expert) => expert % groups);
  return seq(groups).flatMap((group) => {
    const start = Math.floor(group * count / groups);
    return Array<number>(Math.floor((group + 1) * count / groups) - start).fill(group);
  });
}

function defaults(count: number, active: number): ExpertChoice[] {
  return seq(Math.min(count, active)).map((expert) => ({
    expert,
    weight: Math.floor(10000 / active) + Number(expert < 10000 % active),
  }));
}

function directionsFor(members: TensorMember[], links: TensorLink[]) {
  const allowed = new Map<string, Direction>();
  for (const from of members) {
    for (const to of members) {
      if (key(from) === key(to)) continue;
      const local = from.node === to.node;
      const edge = { from: from.node, to: to.node, fromGpu: local ? from.gpu : null, toGpu: local ? to.gpu : null };
      allowed.set(directionKey(edge), edge);
    }
  }
  const result = links.filter((link) => allowed.delete(directionKey(link)));
  for (const edge of allowed.values()) result.push({ ...edge, bandwidth: 8, latency: 1, enabled: false });
  return result;
}

function Field({ label, testId, value, check, save, numeric }: FieldProps) {
  const id = useId();
  const [edit, setEdit] = useState<{ anchor: string; raw: string }>();
  const [composing, setComposing] = useState(false);
  const composition = useRef(false);
  const editing = edit?.anchor === value;
  const raw = editing ? edit.raw : value;
  const error = composing ? "请结束输入法组合" : check(raw);
  function input(raw: string) {
    if (composition.current || check(raw)) {
      setEdit({ anchor: value, raw });
      return;
    }
    setEdit(undefined);
    if (raw !== value) save(raw);
  }
  return <label className="te-field">
    <span>{label}</span>
    <input data-testid={testId} data-te-unfinished={(editing || composing) && !!error ? "" : undefined}
      data-te-invalid={!editing && error ? "" : undefined}
      inputMode={numeric ? "numeric" : undefined} value={raw} aria-invalid={Boolean(error)}
      aria-describedby={error ? id : undefined} onChange={(event) => input(event.currentTarget.value)}
      onCompositionStart={() => { composition.current = true; setComposing(true); }}
      onCompositionEnd={(event) => {
        composition.current = false;
        setComposing(false);
        input(event.currentTarget.value);
      }} />
    {error && <small id={id} className="te-error">{error}</small>}
  </label>;
}

function Num({ min = 0, limit, value, save, ...props }: {
  min?: number; limit: number; value: number; save: (value: number) => void;
} & Pick<FieldProps, "label" | "testId">) {
  return <Field {...props} numeric value={String(value)}
    check={(raw) => /^\d+$/.test(raw) && Number(raw) >= min && Number(raw) <= limit && Number.isSafeInteger(Number(raw))
      ? "" : `请输入 ${format(min)}–${format(limit)} 的十进制整数`}
    save={(raw) => save(Number(raw))} />;
}

function focusField(input: HTMLElement) {
  for (let node = input.parentElement; node; node = node.parentElement) {
    if (node instanceof HTMLDetailsElement) node.open = true;
  }
  input.focus();
  input.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/** Keep the editor mounted while leaving its tab. Call before validating or freezing its draft. */
export function focusTensorExpertIssue(root: ParentNode = document): boolean {
  const field = root.querySelector<HTMLElement>(".te-editor [data-te-unfinished]") ??
    root.querySelector<HTMLElement>(".te-editor [data-te-invalid]");
  if (!field) return false;
  focusField(field);
  return true;
}

function Block({ title, children, open = false, testId }: {
  title: string; children: React.ReactNode; open?: boolean; testId?: string;
}) {
  return <details className="te-section" open={open} data-testid={testId}>
    <summary>{title}</summary>
    <div className="te-stack">{children}</div>
  </details>;
}

function Confirm({ proposal, close }: { proposal: Confirmation; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    const trigger = document.activeElement;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (trigger instanceof HTMLElement) trigger.focus();
    };
  }, []);
  return <dialog className="te-confirm" aria-label={proposal.title} ref={ref}
    onCancel={(event) => { event.preventDefault(); close(); }}
    onKeyDown={(event) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) event.stopPropagation();
    }}>
    <h3>{proposal.title}</h3>
    <ul>{proposal.notes.map((note, index) => <li key={index}>{note}</li>)}</ul>
    <div className="te-actions">
      <button type="button" onClick={close} autoFocus>返回</button>
      <button type="button" data-testid="te-editor-confirm" onClick={() => { proposal.apply(); close(); }}>确认</button>
    </div>
  </dialog>;
}

function ChoiceFields({ choices, count, id, update }: {
  choices: ExpertChoice[]; count: number; id: string; update: (choices: ExpertChoice[]) => void;
}) {
  const invalid = new Set(choices.map((choice) => choice.expert)).size !== choices.length;
  const sum = choices.reduce((total, choice) => total + choice.weight, 0);
  return <div className="te-stack">
    <div className="te-choice-grid">
      {choices.map((choice, index) => <div className="te-choice" key={index}>
        <label className="te-field">第 {index + 1} 选择
          <select value={choice.expert} data-testid={`${id}-choice-${index}-expert`}
            aria-invalid={choices.some((entry, j) => j !== index && entry.expert === choice.expert)}
            data-te-invalid={invalid && index === 0 ? "" : undefined}
            onChange={(event) => update(patch(choices, index, { ...choice, expert: Number(event.currentTarget.value) }))}>
            {seq(count).map((expert) => <option key={expert} value={expert}>E{expert}</option>)}
          </select>
        </label>
        <div data-te-choice-weight={index}>
          <Num label="权重 / 10,000" testId={`${id}-choice-${index}-weight`} value={choice.weight}
            min={1} limit={10000} save={(weight) => update(patch(choices, index, { ...choice, weight }))} />
        </div>
      </div>)}
    </div>
    {invalid && <small className="te-error">每份选择需要不同的专家，请修改重复项。</small>}
    {sum !== 10000 && <button type="button" className="te-issue" data-te-invalid="" onClick={(event) => {
      const weight = event.currentTarget.parentElement?.querySelector<HTMLElement>("[data-te-choice-weight] input");
      if (weight) focusField(weight);
    }}>权重合计 {format(sum)}，请调整为 10,000</button>}
  </div>;
}


function ModelFields({ source, update, confirm }: {
  source: TESource; update: (source: TESource) => void; confirm: (proposal: Confirmation) => void;
}) {
  const { settings, model: { definition, revision } } = source.expert;
  const [initial] = useState(definition);
  if (!isModel(definition)) return <p className="te-error">请选择支持的 MoE GQA 模型。</p>;
  const model = definition;
  const options = [...new Map([initial, model, ...modelOptions].map((entry) => [entry.id, entry])).values()]
    .filter((entry) => isModel(entry) && entry.moe.routedExperts >= settings.members.length);
  const custom = revision === null;
  const routed = BigInt(model.moe.expertLayers) * BigInt(model.moe.routedExperts) * BigInt(model.moe.parametersPerExpert);
  const common = BigInt(model.parameters) - routed;
  const unreplicated = common - BigInt(source.replicated);
  const invalid = model.hidden !== model.heads * model.headDim || model.kvHeads >= model.heads || model.heads % model.kvHeads !== 0;
  const replace = (next: Model, settings: ExpertSettings, replicated = source.replicated) => {
    const updated = {
      ...source, replicated, expert: { ...source.expert, model: modelFacts(next), settings: { ...settings, modelId: next.id } },
    };
    if (JSON.stringify(updated.expert.model) !== JSON.stringify(source.expert.model)) delete updated.fileBytes;
    update(updated);
  };
  function choose(next: Model) {
    confirm({
      title: "切换 MoE GQA 模型",
      notes: [
        `${model.id} → ${next.id}`,
        "重新生成专家层、连续手动锚点和等权选择，清空位置覆盖、复制参数与虚拟模型文件大小。物理卡、方向、请求标识、到达和离线脚本随原草稿保留。",
      ],
      apply: () => {
        const { expertLayers, routedExperts, activeExperts } = next.moe;
        const manual = owners({ ...settings, manual: Array(routedExperts).fill(0) }, "linear", 1);
        replace(next, {
          ...settings, context: Math.min(settings.context, next.maxContext),
          layers: seq(expertLayers).map((i) => next.layers - expertLayers + i + 1),
          manual, overrides: [],
          requests: settings.requests.map((row) => ({ ...row, choices: defaults(routedExperts, activeExperts) })),
        }, 0);
      },
    });
  }
  function changeMoE(field: "expertLayers" | "routedExperts" | "activeExperts", value: number) {
    const moe = { ...model.moe, [field]: value };
    const next = { ...model, moe };
    if (field === "expertLayers") {
      const selected = settings.layers.slice(0, value);
      const vacant = seq(model.layers).map((index) => index + 1).filter((layer) => !selected.includes(layer));
      const layers = [...selected, ...vacant.slice(0, value - selected.length)].sort((a, b) => a - b);
      const lost = settings.overrides.filter((row) => !layers.includes(row.layer));
      const apply = () => replace(next, { ...settings, layers,
        overrides: settings.overrides.filter((row) => !lost.includes(row)) });
      if (lost.length) confirm({ title: "确认变更专家层数量", notes: lost.map(overrideName), apply });
      else apply();
      return;
    }
    confirm({
      title: field === "routedExperts" ? "确认变更每层专家数" : "确认变更 Top-K",
      notes: [
        "重建请求等权选择，清空位置覆盖。",
        ...(field === "routedExperts" ? ["按连续放置重建手动锚点。"] : []),
        ...settings.overrides.map(overrideName),
      ],
      apply: () => replace(next, {
        ...settings,
        manual: field === "routedExperts"
          ? owners({ ...settings, manual: Array(moe.routedExperts).fill(0) }, "linear", 1) : settings.manual,
        requests: settings.requests.map((row) => ({ ...row, choices: defaults(moe.routedExperts, moe.activeExperts) })),
        overrides: [],
      }),
    });
  }
  type Dim = { field: "parameters" | "layers" | "heads" | "kvHeads" | "headDim" | "maxContext";
    label: string; min: number; limit: number };
  const dims: Dim[] = [
    { field: "parameters", label: "总参数 N", min: 1, limit: Math.floor(max / 2) },
    { field: "layers", label: "总层数 L", min: model.moe.expertLayers, limit: 256 },
    { field: "heads", label: "查询头 Q", min: 2, limit: Math.floor(65536 / model.headDim) },
    { field: "kvHeads", label: "KV 头 J", min: 1, limit: Math.max(1, model.heads - 1) },
    { field: "headDim", label: "头维 d", min: 1, limit: Math.floor(65536 / model.heads) },
    { field: "maxContext", label: "模型上下文上限", min: 1, limit: max },
  ];
  return <Block title="模型与计算预算" open>
    <div className="te-grid">
      <label className="te-field">MoE GQA 模型
        <select data-testid="te-model" value={model.id} onChange={(event) => {
          const selected = options.find((entry) => entry.id === event.currentTarget.value);
          if (selected && isModel(selected)) choose(selected);
        }}>
          {options.map((entry) => <option key={entry.id} value={entry.id}>{entry.id}</option>)}
        </select>
      </label>
      <Num label="共享复制参数 R" testId="te-replicated" value={source.replicated}
        limit={Math.max(0, Number(common))} save={(replicated) => update({ ...source, replicated })} />
      <Field label="虚拟模型文件 B（留空为未知）" testId="te-file-bytes" numeric value={source.fileBytes?.toString() ?? ""}
        check={(raw) => raw === "" || (/^\d+$/.test(raw) && Number(raw) > 0 && Number.isSafeInteger(Number(raw)))
          ? "" : `请输入 1–${format(max)} 的十进制整数，或留空`}
        save={(raw) => {
          const updated = { ...source };
          if (raw === "") delete updated.fileBytes;
          else updated.fileBytes = Number(raw);
          update(updated);
        }} />
    </div>
    <dl className="te-stats">
      <div><dt>专家参数 S</dt><dd>{format(routed)}</dd></div>
      <div><dt>共享参数 C</dt><dd>{format(common)}</dd></div>
      <div><dt>待切分共享参数 U</dt><dd>{format(unreplicated)}</dd></div>
      <div><dt>向量宽度 H</dt><dd>{format(model.hidden)}</dd></div>
    </dl>
    <small>全层 GPU · FP16 · 共享前缀 0。参数按模型登记预算分配，完整向量在各通道复制，各阶段按逻辑步顺序执行。</small>
    <details className="te-card">
      <summary>GQA 几何与专家参数</summary>
      {custom ? <>
        <div className="te-grid">
          <Field label="自定义模型 ID" testId="te-model-id" value={model.id}
            check={(id) => customModelID.test(id) && !id.includes("..") &&
              !workspaceModels.some((entry) => entry.id === id) ? "" : "使用 1–80 位小写字母、数字、点或短横线，且需与登记模型不同"}
            save={(id) => replace({ ...model, id }, settings)} />
          {dims.map(({ field, ...props }) => <Num {...props} key={field} testId={`te-model-${field}`} value={model[field]}
            save={(value) => {
              const next = { ...model, [field]: value };
              replace({ ...next, hidden: next.heads * next.headDim }, settings);
            }} />)}
          <Num label="专家层数 M" testId="te-model-expert-layers" value={model.moe.expertLayers}
            min={1} limit={model.layers} save={(value) => changeMoE("expertLayers", value)} />
          <Num label="每层专家数 E" testId="te-model-routed-experts" value={model.moe.routedExperts}
            min={Math.max(settings.members.length, model.moe.activeExperts)} limit={64}
            save={(value) => changeMoE("routedExperts", value)} />
          <Num label="活跃专家数 K" testId="te-model-active-experts" value={model.moe.activeExperts}
            min={1} limit={Math.min(4, model.moe.routedExperts)} save={(value) => changeMoE("activeExperts", value)} />
          <Num label="每层每专家参数 Ne" testId="te-model-expert-parameters" value={model.moe.parametersPerExpert}
            min={1} limit={max} save={(parametersPerExpert) => replace({ ...model, moe: { ...model.moe, parametersPerExpert } }, settings)} />
        </div>
        {(invalid || common < 0n) && <button type="button" className="te-issue" data-te-invalid=""
          onClick={(event) => {
            const input = event.currentTarget.parentElement?.querySelector<HTMLElement>(
              invalid ? '[data-testid="te-model-kvHeads"]' : '[data-testid="te-model-parameters"]');
            if (input) focusField(input);
          }}>{invalid ? "请使 J 小于 Q，且 J 能整除 Q" : "专家参数超过 N，请提高总参数或降低 Ne"}</button>}
      </> : <div className="te-actions">
        <span>修订 {revision} · L {model.layers} · Q {model.heads} · J {model.kvHeads} · d {model.headDim} · Ne {format(model.moe.parametersPerExpert)}</span>
        <button type="button" onClick={() => replace({ ...model, id: "custom-tensor-expert" }, settings)}>复制为可编辑模型</button>
      </div>}
      <small>专家层 {model.moe.expertLayers} / {model.layers} · 每层 {model.moe.routedExperts} 位专家 · Top-{model.moe.activeExperts}</small>
    </details>
    <div className="te-grid">
      <Field label={`专家层（${model.moe.expertLayers} 项，逗号分隔）`} testId="te-layers" value={settings.layers.join(",")}
        check={(raw) => {
          const parts = raw.split(/[,，]/).map((part) => part.trim());
          if (parts.length !== model.moe.expertLayers || !parts.every((part) => /^\d+$/.test(part)))
            return `请输入 ${model.moe.expertLayers} 个层号，用逗号分隔`;
          const layers = parts.map(Number);
          return layers.some((layer, i) => layer < 1 || layer > model.layers || (i > 0 && layer <= layers[i - 1]))
            ? `层号须在 1–${model.layers} 内严格递增` : "";
        }} save={(raw) => {
          const layers = raw.split(/[,，]/).map(Number);
          const lost = settings.overrides.filter((row) => !layers.includes(row.layer));
          const apply = () => replace(model, { ...settings, layers,
            overrides: settings.overrides.filter((row) => !lost.includes(row)) });
          if (lost.length) confirm({ title: "确认移除已改为共享层上的覆盖", notes: lost.map(overrideName), apply });
          else apply();
        }} />
      <label className="te-field">推理引擎
        <select data-testid="te-engine" value={settings.engine}
          onChange={(event) => replace(model, { ...settings, engine: event.currentTarget.value === "vllm" ? "vllm" : "sglang" })}>
          <option value="sglang">SGLang</option><option value="vllm">vLLM</option>
        </select>
      </label>
      <Num label="运行上下文" testId="te-context" value={settings.context} min={1}
        limit={Math.min(32768, model.maxContext)} save={(context) => replace(model, { ...settings, context })} />
      {([
        ["window", "活动上限 P", 8], ["common", "单行共享 a（步）", 4096],
        ["compute", "单选择专家 x（步）", 4096], ["merge", "单行合并 c（步）", 4096],
      ] as const).map(([field, label, limit]) => <Num key={field} label={label} testId={`te-cost-${field}`}
        min={1} limit={limit} value={settings[field]} save={(value) => replace(model, { ...settings, [field]: value })} />)}
    </div>
  </Block>;
}

function CardBudget({ node, pool, change, id }: {
  node: TensorNode; pool: RoutingPool; change: (node: TensorNode) => void; id: string;
}) {
  const known = pool.owners.reduce((sum, owner) => sum + owner.bytes, 0);
  const pressure = node.faults.filter((fault) => fault.kind === "vram-pressure" && fault.target === pool.id);
  const available = tensorPoolAvailable(pool, node.faults);
  function write(updated: RoutingPool) {
    change({ ...node, pools: node.pools.map((previous) => previous.id === pool.id ? updated : previous) });
  }
  return <details className="te-card">
    <summary>{card({ node: node.node, gpu: pool.id })} · 净可用 {format(available)} B</summary>
    <div className="te-grid">
      <Num label="物理容量 B" testId={`${id}-capacity`} value={pool.capacity} min={pool.reserved + known}
        limit={max} save={(capacity) => write({ ...pool, capacity })} />
      <Num label="系统预留 B" testId={`${id}-reserved`} value={pool.reserved}
        limit={pool.capacity - known} save={(reserved) => write({ ...pool, reserved })} />
      {pressure.map((fault, index) => fault.kind === "vram-pressure" && <div className="te-stack" key={fault.id}>
        <Num label={`显存压力 B · ${fault.id}`} testId={`${id}-pressure-${index}`} value={fault.bytes} min={1} limit={max}
          save={(bytes) => change({ ...node, faults: node.faults.map((entry) => entry.id === fault.id ? { ...fault, bytes } : entry) })} />
        <button type="button" onClick={() => change({ ...node, faults: node.faults.filter((entry) => entry.id !== fault.id) })}>移除压力</button>
      </div>)}
    </div>
    <div className="te-actions">
      <label><input type="checkbox" checked={!node.disabled.includes(pool.id)} onChange={(event) =>
        change({ ...node, disabled: event.currentTarget.checked ? node.disabled.filter((id) => id !== pool.id) : [...node.disabled, pool.id] })} /> GPU 可用</label>
      <button type="button" disabled={node.faults.length >= faultLimit} onClick={() => {
        let number = 1;
        while (node.faults.some((fault) => fault.id === `pressure-${number}`)) number++;
        change({ ...node, faults: [...node.faults,
          { kind: "vram-pressure", id: `pressure-${number}`, target: pool.id, enabled: true, duration: "run", bytes: 1 }] });
      }}>添加显存压力</button>
    </div>
    {pool.owners.length > 0 && <small>外部占用 {format(known)} B（{pool.owners.map((owner) => `${owner.ownerId}：${format(owner.bytes)} B`).join("、")}）</small>}
  </details>;
}


type UpdateSettings = (changes: Partial<ExpertSettings>) => void;
type Override = ExpertSettings["overrides"][number];
type ConfirmChange = (proposal: Confirmation) => void;
const overrideName = ({ request, token, layer }: Override) => `${request} · 位置 ${token} · 第 ${layer} 层`;
const usedKeys = (members: TensorMember[]) => new Set(members.map(key));
const nextId = (stem: string, used: Iterable<string>) => {
  const ids = new Set(used);
  let slot = 0;
  while (ids.has(stem + slot)) slot++;
  return stem + slot;
};
function swap<T,>(rows: T[], from: number, to: number) {
  const next = rows.slice();
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

function newGPU(id: string): RoutingPool {
  return { id, kind: "gpu", capacity: 8 * GiB, reserved: 0, owners: [] };
}

function Hardware({ source, onChange, confirm }: {
  source: TESource; onChange: (source: TESource) => void; confirm: ConfirmChange;
}) {
  const { settings, nodes, model: { definition } } = source.expert;
  const { members, bindings, manual, links, offline, requests } = settings;
  const [width, setWidth] = useState(2);
  const degree = Math.min(width, members.length);
  const nodeNames = nodes.map((node) => node.node);
  const changeNode = (node: TensorNode) => onChange({
    ...source, expert: { ...source.expert, nodes: nodes.map((old) => old.node === node.node ? node : old) },
  });
  function addCard(next: TensorMember[], host: string) {
    const onHost = next.filter((entry) => entry.node === host);
    const original = nodes.find((node) => node.node === host);
    const gpu = nextId("gpu-", [...onHost.map((entry) => entry.gpu),
      ...(original?.pools.map((pool) => pool.id) ?? []),
      ...bindings.filter((binding) => binding.node === host).flatMap((binding) => [binding.engineDeviceId, binding.modelDeviceId])]);
    return { node: host, gpu, multiplier: 1 };
  }
  function remap(next: TensorMember[], title: string) {
    const physical = usedKeys(next);
    const sameCards = next.length === members.length && members.every((entry) => physical.has(key(entry)));
    const nextHosts = new Set(next.map((member) => member.node));
    const nextLinks = sameCards ? links : directionsFor(next, links);
    const nextOffline = offline.filter((fault) => fault.gpu === null ? nextHosts.has(fault.node) : physical.has(key(fault)));
    const nextRequests = requests.map((request) => physical.has(key(request.home)) ? request : {
      ...request, home: { node: next[0].node, gpu: next[0].gpu },
    });
    const nextManual = manual.map((rank) => members[rank] ? next.findIndex((entry) => key(entry) === key(members[rank])) : -1);
    const missingRanks = seq(next.length).filter((rank) => !nextManual.includes(rank));
    for (const rank of missingRanks) {
      const free = nextManual.indexOf(-1);
      const donor = free >= 0 ? free : nextManual.findIndex((owner, expert) => nextManual.lastIndexOf(owner) !== expert);
      nextManual[donor] = rank;
    }
    const anchors = nextManual.map((rank) => Math.max(0, rank));
    const notes = seq(Math.max(members.length, next.length)).flatMap((rank) => {
      const from = members[rank];
      const to = next[rank];
      return from === to ? [] : [`Rank ${rank} · ${from ? card(from) : "空"} → ${to ? card(to) : "空"}`];
    });
    for (const [index, request] of requests.entries()) {
      if (nextRequests[index] !== request)
        notes.push(`请求 ${request.id} · ${card(request.home)} → ${card(nextRequests[index].home)}`);
    }
    for (const [expert, rank] of manual.entries()) {
      if (members[rank] && key(members[rank]) !== key(next[anchors[expert]]))
        notes.push(`手动锚点 E${expert} · ${card(members[rank])} → ${card(next[anchors[expert]])}`);
    }
    for (const fault of offline.filter((entry) => !nextOffline.includes(entry)))
      notes.push(`移除离线事件 ${card(fault)} · 第 ${format(fault.step)} 步`);
    for (const link of links.filter((entry) => !nextLinks.includes(entry)))
      notes.push(`移除方向 ${directionName(link)}`);
    for (const link of nextLinks.filter((entry) => !links.includes(entry)))
      notes.push(`新增禁用方向 ${directionName(link)}`);
    for (const node of nodes) {
      if (!nextHosts.has(node.node)) notes.push(`${node.node} · 移除文件、内存及主机故障事实`);
      for (const pool of node.pools.filter((entry) => entry.kind === "gpu" && !physical.has(key({ node: node.node, gpu: entry.id })))) {
        notes.push(`${node.node}/${pool.id} · 移除容量、倍率、占用及 GPU 状态`);
        for (const fault of node.faults.filter((entry) => entry.target === pool.id))
          notes.push(`移除 ${node.node}/${pool.id} 上的故障 ${fault.id}`);
      }
    }
    if (sameCards) {
      for (const tp of tpWidths(next)) {
        const before = owners(settings, source.placement, tp);
        const after = owners({ ...settings, members: next, manual: anchors }, source.placement, tp);
        const moved = before.flatMap((group, expert) => group !== after[expert]
          ? [`E${expert} G${group} → G${after[expert]}`] : []);
        notes.push(`TP ${tp} · ${moved.length ? moved.join("、") : "各专家组号一致"}`);
      }
      notes.push("按物理身份保留手动锚点、请求、离线脚本、压力、倍率与方向。");
    }
    confirm({ title, notes, apply: () => {
      const nextBindings = sameCards ? bindings : Array.from(nextHosts, (node) =>
        bindings.find((binding) => binding.node === node) ?? { node, engineDeviceId: "engine", modelDeviceId: "model" });
      const nextNodes = sameCards ? nodes : Array.from(nextHosts, (host): TensorNode => {
        const old = nodes.find((node) => node.node === host);
        const cards = next.filter((member) => member.node === host).map((member) => member.gpu);
        const gpuPools = cards.map((id) => old?.pools.find((pool) => pool.id === id) ?? newGPU(id));
        const common: RoutingPool[] = old?.pools.filter((pool) => pool.kind !== "gpu") ?? [
          { id: "ram", kind: "ram", capacity: 32 * GiB, reserved: 0, owners: [] },
          { id: "storage", kind: "storage", capacity: 64 * GiB, reserved: 0, owners: [] },
        ];
        const retained = new Set([...common.map((pool) => pool.id), ...cards,
          ...nextBindings.filter((binding) => binding.node === host).flatMap((binding) => [binding.engineDeviceId, binding.modelDeviceId])]);
        return { node: host, pools: [...gpuPools, ...common],
          disabled: old?.disabled.filter((gpu) => cards.includes(gpu)) ?? [],
          faults: old?.faults.filter((fault) => retained.has(fault.target)) ?? [] };
      });
      onChange({ ...source, expert: { ...source.expert, nodes: nextNodes, settings: {
        ...settings, members: next, bindings: nextBindings, manual: anchors,
        requests: nextRequests, links: nextLinks, offline: nextOffline,
      } } });
    } });
  }
  function resize(count: number) {
    if (count === members.length) return;
    const next = members.slice(0, count);
    while (next.length < count) {
      const hosts = [...new Set(next.map((entry) => entry.node))];
      const target = hosts.find((host) => next.filter((entry) => entry.node === host).length < 4) ?? nextId("N", hosts);
      next.push(addCard(next, target));
    }
    remap(next, "确认调整参与卡数量");
  }
  return <Block title={`物理卡与可用显存 · ${members.length} 张`} testId="te-hardware" open>
    <div className="te-actions">
      <label>参与卡数 <select data-testid="te-card-count" value={members.length}
        onChange={(event) => resize(Number(event.currentTarget.value))}>
        {[2, 4, 8].map((count) => <option value={count} key={count}
          disabled={count > (definition.moe?.routedExperts ?? 0)}>{count}</option>)}
      </select></label>
      <label>查看卡表 <select data-testid="te-layout-degree" value={degree}
        onChange={(event) => setWidth(Number(event.currentTarget.value))}>
        {tpWidths(members).map((tp) => <option value={tp} key={tp}>TP {tp} × EP {members.length / tp}</option>)}
      </select></label>
    </div>
    <div className="te-editor-scroll" role="region" tabIndex={0} aria-label="物理卡序与并行坐标">
      <table>
        <thead><tr><th>全局 Rank</th><th>TP 组</th><th>组内 Rank / EP 通道</th><th>物理卡</th><th>计算倍率</th><th>调整卡序</th></tr></thead>
        <tbody>{members.map((member, rank) => <tr key={key(member)}>
          <th scope="row">R{rank}</th>
          <td>G{Math.floor(rank / degree)}</td><td>j={rank % degree}</td>
          <td>{card(member)}</td>
          <td><Num label="倍率" testId={`te-member-${rank}-multiplier`} min={1} limit={8} value={member.multiplier}
            save={(multiplier) => onChange({ ...source, expert: { ...source.expert, settings: {
              ...settings, members: patch(members, rank, { ...member, multiplier }),
            } } })} /></td>
          <td><div className="te-actions">
            <button type="button" aria-label={`上移 ${card(member)}`} disabled={rank === 0} data-testid={`te-member-${rank}-up`}
              onClick={() => remap(swap(members, rank, rank - 1), "确认调整物理卡序")}>上移</button>
            <button type="button" aria-label={`下移 ${card(member)}`} disabled={rank === members.length - 1}
              data-testid={`te-member-${rank}-down`}
              onClick={() => remap(swap(members, rank, rank + 1), "确认调整物理卡序")}>下移</button>
          </div></td>
        </tr>)}</tbody>
      </table>
    </div>
    <Block title="更换参与卡">
      {members.map((member, rank) => {
        const hosts = nodeNames.filter((host) => host !== member.node && members.filter((entry) => entry.node === host).length < 4);
        if (nodeNames.length < 4 || members.filter((entry) => entry.node === member.node).length === 1) {
          hosts.push(nextId("N", nodeNames));
        }
        return <label className="te-field" key={key(member)}>
          Rank {rank} · {card(member)}
          <select value="" data-testid={`te-member-${rank}-host`} disabled={!hosts.length}
            onChange={(event) => remap(patch(members, rank, addCard(members, event.currentTarget.value)), "确认更换参与卡")}>
            <option value="" disabled>在目标主机创建虚拟卡</option>
            {hosts.map((host) => <option value={host} key={host}>{host}{nodeNames.includes(host) ? "" : "（新主机）"}</option>)}
          </select>
        </label>;
      })}
    </Block>
    {members.map((member, rank) => {
      const node = nodes.find((entry) => entry.node === member.node);
      const pool = node?.pools.find((entry) => entry.id === member.gpu);
      return node && pool && <CardBudget key={key(member)} node={node} pool={pool} change={changeNode} id={`te-gpu-${rank}`} />;
    })}
  </Block>;
}

function Placement({ source, update, onChange }: {
  source: TESource; update: UpdateSettings; onChange: (source: TESource) => void;
}) {
  const { members, manual } = source.expert.settings;
  const missing = members.filter((_, index) => !manual.includes(index));
  const columns = tpWidths(members).map((degree) => ({ degree, assignments: owners(source.expert.settings, source.placement, degree) }));
  return <Block title="专家放置与手动锚点" testId="te-placement-fields">
    <div className="te-actions">
      <label>放置策略 <select value={source.placement} data-testid="te-placement" onChange={(event) => {
        const placement = event.currentTarget.value;
        if (placement === "linear" || placement === "round-robin" || placement === "manual")
          onChange({ ...source, placement });
      }}>
        <option value="linear">连续</option><option value="round-robin">轮转</option><option value="manual">手动</option>
      </select></label>
      {(["linear", "round-robin"] as const).map((rule) => <button type="button" key={rule}
        onClick={() => update({ manual: owners(source.expert.settings, rule, 1) })}>
        将{rule === "linear" ? "连续" : "轮转"}放置写入手动表
      </button>)}
    </div>
    {missing.length > 0 && <p className="te-error">手动表需覆盖每张参与卡。未分配专家：{missing.map(card).join("、")}</p>}
    <div className="te-editor-scroll te-editor-anchors" role="region" tabIndex={0} aria-label="手动锚点与各列专家组">
      <table>
        <thead><tr><th>专家</th><th>手动物理锚点</th>{columns.map(({ degree }) => <th key={degree}>TP {degree}</th>)}</tr></thead>
        <tbody>{manual.map((rank, expert) => <tr key={expert}><th scope="row">E{expert}</th>
          <td><select aria-label={`E${expert} 手动物理锚点`} data-testid={`te-manual-${expert}`} value={rank}
            data-te-invalid={missing.length && expert === 0 ? "" : undefined}
            onChange={(event) => update({ manual: patch(manual, expert, Number(event.currentTarget.value)) })}>
            {members.map((member, index) => <option key={key(member)} value={index}>R{index} · {card(member)}</option>)}
          </select></td>
          {columns.map(({ degree, assignments }) => <td key={degree}>G{assignments[expert]}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
  </Block>;
}

function Links({ settings, update }: { settings: ExpertSettings; update: UpdateSettings }) {
  const { members, links } = settings;
  const rows = directionsFor(members, links);
  return <Block title={`有向链路 · ${links.filter((link) => link.enabled).length}/${rows.length} 启用`} testId="te-links" open>
    <small>同机按卡对，跨机按主机对。往返两方向独立填写。</small>
    {rows.map((link, index) => {
      const prefix = `te-link-${index}`;
      const write = (changes: Partial<TensorLink>) =>
        update({ links: links[index] ? patch(links, index, { ...link, ...changes }) : [...links, { ...link, ...changes }] });
      return <div className="te-editor-row" key={directionKey(link)}>
        <strong>{directionName(link)}</strong>
        <div className="te-grid">
          <label className="te-toggle"><input type="checkbox" checked={link.enabled} data-testid={`${prefix}-enabled`}
            onChange={(event) => write({ enabled: event.currentTarget.checked })} />启用</label>
          <Num label="带宽 B/步" testId={`${prefix}-bandwidth`} min={1} limit={1048576}
            value={link.bandwidth} save={(bandwidth) => write({ bandwidth })} />
          <Num label="延迟（步）" testId={`${prefix}-latency`} limit={64}
            value={link.latency} save={(latency) => write({ latency })} />
        </div>
      </div>;
    })}
  </Block>;
}

function Overrides({ settings, request, count, prefix, update }: {
  settings: ExpertSettings; request: ExpertRequest; count: number; prefix: string; update: UpdateSettings;
}) {
  const { layers, overrides } = settings;
  const [position, setPosition] = useState(1);
  const [selectedLayer, setLayer] = useState<number>();
  const [page, setPage] = useState(0);
  const token = Math.min(position, request.outputTokens);
  const layer = selectedLayer !== undefined && layers.includes(selectedLayer) ? selectedLayer : layers[0];
  const rows = overrides.filter((row) => row.request === request.id);
  const matching = rows.findIndex((row) => row.token === token && row.layer === layer);
  const chosen = rows[matching];
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const shown = Math.min(page, pages - 1);
  function canSwitch(control: HTMLElement) {
    const pending = control.closest(".te-overrides")?.querySelector<HTMLElement>("[data-te-unfinished]");
    if (pending) focusField(pending);
    return !pending;
  }
  function location(token: number, layer: number) {
    setPosition(token);
    setLayer(layer);
  }
  const invalidRows = rows.filter(({ choices }) => choices.reduce((total, choice) => total + choice.weight, 0) !== 10000 ||
    new Set(choices.map((choice) => choice.expert)).size !== choices.length);
  return <details className="te-card te-overrides">
    <summary>位置覆盖 · {rows.length} 项</summary>
    <div className="te-stack">
      <div className="te-actions">
        <label>输出位置 <select data-testid={`${prefix}-override-position`} value={token} onChange={(event) => {
          if (canSwitch(event.currentTarget)) setPosition(Number(event.currentTarget.value));
        }}>
          {seq(request.outputTokens).map((value) => <option key={value} value={value + 1}>{value + 1}</option>)}
        </select></label>
        <label>全局专家层 <select data-testid={`${prefix}-override-layer`} value={layer} onChange={(event) => {
          if (canSwitch(event.currentTarget)) setLayer(Number(event.currentTarget.value));
        }}>
          {layers.map((value) => <option key={value} value={value}>{value}</option>)}
        </select></label>
        {chosen ? <button type="button" data-testid={`${prefix}-override-remove`}
          onClick={() => update({ overrides: overrides.filter((row) => row !== chosen) })}>恢复请求模板</button>
          : <button type="button" data-testid={`${prefix}-override-add`} disabled={overrides.length >= 256 || layer === undefined}
            onClick={() => update({ overrides: [...overrides, { request: request.id, token, layer, choices: request.choices }] })}>
            添加完整覆盖
          </button>}
      </div>
      {chosen ? <ChoiceFields key={`${token}/${layer}`} choices={chosen.choices} count={count} id={`${prefix}-override`}
        update={(choices) => update({ overrides: overrides.map((row) => row === chosen ? { ...row, choices } : row) })} />
        : <small>当前位置使用请求模板。</small>}
      {invalidRows.some((row) => row !== chosen) &&
        <div className="te-actions">{invalidRows.filter((row) => row !== chosen).map((row) =>
          <button type="button" className="te-issue" key={`${row.token}/${row.layer}`} data-te-invalid=""
            onClick={(event) => {
              if (canSwitch(event.currentTarget)) location(row.token, row.layer);
            }}>修正位置 {row.token} · 第 {row.layer} 层的选择</button>)}</div>}
      {rows.length > 0 && <div className="te-actions">
        {rows.slice(shown * pageSize, (shown + 1) * pageSize).map((row) =>
          <button type="button" key={`${row.token}/${row.layer}`} aria-pressed={row === chosen}
            onClick={(event) => {
              if (canSwitch(event.currentTarget)) location(row.token, row.layer);
            }}>{row.token} · L{row.layer}</button>)}
        {pages > 1 && <label>覆盖列表 <select data-testid={`${prefix}-override-page`} value={shown}
          onChange={(event) => setPage(Number(event.currentTarget.value))}>
          {seq(pages).map((page) => <option key={page} value={page}>{page + 1} / {pages}</option>)}
        </select></label>}
      </div>}
    </div>
  </details>;
}

function Requests({ source, update, confirm }: { source: TESource; update: UpdateSettings; confirm: ConfirmChange }) {
  const { settings, model: { definition } } = source.expert;
  const { requests, overrides, members, context, engine } = settings;
  const count = definition.moe?.routedExperts ?? 0;
  const active = definition.moe?.activeExperts ?? 0;
  const contextMax = Math.min(32768, definition.maxContext);
  const outputs = requests.reduce((total, request) => total + request.outputTokens, 0);
  const rowKeys = useRef(new WeakMap<ExpertRequest, number>());
  const nextKey = useRef(0);
  function rowKey(request: ExpertRequest) {
    let id = rowKeys.current.get(request);
    if (id === undefined) {
      id = nextKey.current++;
      rowKeys.current.set(request, id);
    }
    return id;
  }
  function requestRows(index: number, next: ExpertRequest) {
    rowKeys.current.set(next, rowKey(requests[index]));
    return patch(requests, index, next);
  }
  function changeRequests(next: ExpertRequest[], lost: Override[], title: string) {
    const apply = () => update({ requests: next, overrides: overrides.filter((row) => !lost.includes(row)) });
    if (lost.length) confirm({ title, notes: lost.map(overrideName), apply });
    else apply();
  }
  return <Block title={`请求与完整覆盖 · ${requests.length}/16 · ${overrides.length}/256`} testId="te-request-fields" open>
    <div className="te-actions">
      <button type="button" data-testid="te-request-add" disabled={requests.length >= 16 || outputs >= 64 || contextMax < 2}
        onClick={() => {
          const { node, gpu } = members[0];
          update({ requests: [...requests, { id: nextId("R", requests.map((row) => row.id)), home: { node, gpu },
            arrivalStep: 0, inputTokens: 1, outputTokens: 1, choices: defaults(count, active) }] });
        }}>添加请求</button>
      <span>总输出 {outputs}/64</span>
    </div>
    {requests.map((request, index) => {
      const prefix = `te-request-${index}`;
      const rank = members.findIndex((member) => key(member) === key(request.home));
      const length = request.inputTokens + request.outputTokens;
      const slots = engine === "vllm" ? 16 * Math.ceil(length / 16) : length;
      const write = (changes: Partial<ExpertRequest>) => update({ requests: requestRows(index, { ...request, ...changes }) });
      return <details className="te-card" key={rowKey(request)} open={index === 0 || undefined}>
        <summary>{request.id} · R{rank} · {card(request.home)} · 输出 {request.outputTokens}</summary>
        <div className="te-stack">
          <div className="te-grid">
            <Field label="请求 ID" testId={`${prefix}-id`} value={request.id}
              check={(raw) => !requestID.test(raw) ? "请输入 1–32 位 ASCII 字母、数字、短横线或下划线" :
                requests.some((row, i) => i !== index && row.id === raw) ? "请求 ID 重复" : ""}
              save={(id) => update({ requests: requestRows(index, { ...request, id }),
                overrides: overrides.map((row) => row.request === request.id ? { ...row, request: id } : row) })} />
            <label className="te-field">物理归属卡
              <select data-testid={`${prefix}-home`} value={key(request.home)} onChange={(event) => {
                const member = members.find((entry) => key(entry) === event.currentTarget.value);
                if (member) write({ home: { node: member.node, gpu: member.gpu } });
              }}>
                {members.map((member, rank) => <option value={key(member)} key={key(member)}>R{rank} · {card(member)}</option>)}
              </select>
            </label>
            <Num label="到达步 t" testId={`${prefix}-arrival`} limit={4096} value={request.arrivalStep}
              save={(arrivalStep) => write({ arrivalStep })} />
            <Num label="输入 I" testId={`${prefix}-input`} min={1} limit={contextMax - request.outputTokens}
              value={request.inputTokens} save={(inputTokens) => write({ inputTokens })} />
            <Num label="输出 O" testId={`${prefix}-output`} min={1}
              limit={Math.min(64 - outputs + request.outputTokens, contextMax - request.inputTokens)}
              value={request.outputTokens} save={(outputTokens) => changeRequests(requestRows(index, { ...request, outputTokens }),
                overrides.filter((row) => row.request === request.id && row.token > outputTokens), "确认移除超出输出范围的覆盖")} />
          </div>
          <small>逻辑长度 {length} · 实际 KV 槽 {slots}{length > context && ` · 超过运行上下文 ${context}，到达时拒绝`}</small>
          <div className="te-actions">
            <button type="button" data-testid={`${prefix}-up`} disabled={index === 0}
              onClick={() => update({ requests: swap(requests, index, index - 1) })}>上移请求</button>
            <button type="button" data-testid={`${prefix}-down`} disabled={index === requests.length - 1}
              onClick={() => update({ requests: swap(requests, index, index + 1) })}>下移请求</button>
            <button type="button" data-testid={`${prefix}-remove`} disabled={requests.length === 1}
              onClick={() => changeRequests(remove(requests, index), overrides.filter((row) => row.request === request.id),
                "确认删除请求与覆盖")}>删除请求</button>
          </div>
          <ChoiceFields choices={request.choices} count={count} id={prefix} update={(choices) => write({ choices })} />
          <Overrides settings={settings} request={request} count={count} prefix={prefix} update={update} />
        </div>
      </details>;
    })}
  </Block>;
}

function Faults({ source, update }: { source: TESource; update: UpdateSettings }) {
  const { members, offline } = source.expert.settings;
  const targets: Target[] = [...new Set(members.map((member) => member.node))].map((node) => ({ node, gpu: null }));
  targets.push(...members.map(({ node, gpu }) => ({ node, gpu })));
  const used = new Set(offline.map(key));
  const available = targets.find((entry) => !used.has(key(entry)));
  let limit: number | undefined;
  if (offline.length) {
    try {
      const expert = { ...source.expert, settings: { ...source.expert.settings, offline: [] } };
      limit = tensorExpertPlans(readTensorExpertSource({ ...source, expert }))[0]?.bound;
    } catch {
      // Other editor fields can be incomplete while the offline script is being edited.
    }
  }
  return <Block title={`离线脚本 · ${offline.length}/8`} testId="te-offline">
    <div className="te-actions">
      <button type="button" data-testid="te-offline-add" disabled={offline.length >= 8 || !available}
        onClick={() => available && update({ offline: [...offline, { ...available, step: 0 }] })}>添加离线事件</button>
      {limit !== undefined && <small>离线步上限 {format(limit)}</small>}
    </div>
    {offline.map((fault, index) => {
      const prefix = `te-offline-${index}`;
      const ranks = members.flatMap((member, rank) => member.node === fault.node && (fault.gpu === null || fault.gpu === member.gpu) ? [`R${rank}`] : []);
      return <div className="te-editor-row" key={index}>
        <div className="te-grid">
          <label className="te-field">物理目标
            <select data-testid={`${prefix}-target`} value={key(fault)} onChange={(event) => {
              const target = targets.find((entry) => key(entry) === event.currentTarget.value);
              if (target) update({ offline: patch(offline, index, { ...target, step: fault.step }) });
            }}>
              {targets.map((entry) => <option value={key(entry)} key={key(entry)}
                disabled={key(entry) !== key(fault) && used.has(key(entry))}>{card(entry)}</option>)}
            </select>
          </label>
          <Num label="离线步" testId={`${prefix}-step`} limit={limit ?? max} value={fault.step}
            save={(step) => update({ offline: patch(offline, index, { ...fault, step }) })} />
        </div>
        <div className="te-actions"><span>影响 {ranks.join("、")}</span>
          <button type="button" data-testid={`${prefix}-remove`}
            onClick={() => update({ offline: remove(offline, index) })}>移除离线事件</button>
        </div>
      </div>;
    })}
  </Block>;
}

export function TensorExpertEditor({ source, onChange, disabled, onEditing }: {
  source: TESource;
  onChange: (source: TESource) => void;
  disabled: boolean;
  onEditing?: (dirty: boolean) => void;
}) {
  const [confirmation, setConfirmation] = useState<{ source: TESource; proposal: Confirmation }>();
  const root = useRef<HTMLFieldSetElement>(null);
  const proposal = confirmation?.source === source ? confirmation.proposal : undefined;
  const confirm: ConfirmChange = (proposal) => {
    const pending = Array.from(root.current?.querySelectorAll<HTMLElement>("[data-te-unfinished]") ?? [])
      .find((field) => field !== document.activeElement);
    if (pending) {
      focusField(pending);
      return;
    }
    setConfirmation({ source, proposal });
  };
  const update: UpdateSettings = (changes) => onChange({
    ...source, expert: { ...source.expert, settings: { ...source.expert.settings, ...changes } },
  });
  useLayoutEffect(() => {
    const editor = root.current;
    if (!editor || !onEditing) return;
    function report() {
      onEditing(Boolean(proposal || editor?.querySelector("[data-te-unfinished]")));
    }
    report();
    const observer = new MutationObserver(report);
    observer.observe(editor, { childList: true, attributes: true, attributeFilter: ["data-te-unfinished"], subtree: true });
    return () => observer.disconnect();
  }, [onEditing, proposal]);
  return <>
    <fieldset className="te-editor" disabled={disabled} ref={root} data-testid="te-editor-fields" aria-label="TP+EP 比较草稿">
      <Hardware source={source} onChange={onChange} confirm={confirm} />
      <ModelFields source={source} update={onChange} confirm={confirm} />
      <Placement source={source} update={update} onChange={onChange} />
      <Links settings={source.expert.settings} update={update} />
      <Requests source={source} update={update} confirm={confirm} />
      <Faults source={source} update={update} />
    </fieldset>
    {proposal && <Confirm proposal={proposal} close={() => setConfirmation(undefined)} />}
  </>;
}
