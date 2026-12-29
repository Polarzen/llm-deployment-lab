import React, { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type EditableNode, exportNodeSetup, importNodeSetup } from "../src/cluster-setup.ts";
import { readRebalanceSource } from "../src/expert-rebalance-source.ts";
import {
  type BatchTemplate,
  defaultRebalancePolicy,
  type RebalancePolicy,
  type RebalanceSource,
} from "../src/expert-rebalance-types.ts";
import { initialBalance, type ExpertCopy } from "../src/expert-replication.ts";
import { captureExpert, readExpertSource } from "../src/expert-source.ts";
import type { ExpertSettings } from "../src/expert-types.ts";
import { type ExpertDraft, ExpertEditor } from "./expert-editor.tsx";
import "./rebalance-editor.css";

type EditorValue = { nodes: EditableNode[]; source: RebalanceSource };
type Confirmation = { title: string; items: string[]; apply: () => void };
type Issue = { message: string; template?: BatchTemplate };

const templateId = /^[A-Za-z0-9_-]{1,32}$/;
const policyFields = [
  { key: "window", id: "window", label: "滚动窗口 W（最近批数，含无效批）", min: 1, max: 8 },
  { key: "period", id: "period", label: "固定周期 P₀（批）", min: 1, max: 32 },
  { key: "threshold", id: "threshold", label: "失衡阈值 θ（基点）", min: 10001, max: 80000 },
  { key: "consecutive", id: "consecutive", label: "连续合格 R（批）", min: 1, max: 8 },
  { key: "cooldown", id: "cooldown", label: "冷却 C（边界）", min: 0, max: 31 },
  { key: "minGain", id: "min-gain", label: "最低回测改善率 μ（基点）", min: 0, max: 10000 },
] as const satisfies readonly { key: keyof RebalancePolicy; id: string; label: string; min: number; max: number }[];
const initialLabels = {
  primary: "仅主份",
  manual: "手动额外表",
  auto: "已物化的自动表（先验配置）",
} satisfies Record<RebalanceSource["initial"], string>;

function flow({ requests, overrides, offline }: Pick<BatchTemplate, "requests" | "overrides" | "offline">) {
  return { requests, overrides, offline };
}

function positions(template: BatchTemplate) {
  return template.requests.reduce((sum, request) => sum + request.outputTokens, 0);
}

function canPlace(settings: ExpertSettings, expert: number, rank: number) {
  return expert >= 0 && expert < settings.manual.length && rank >= 0 && rank < settings.members.length &&
    settings.manual[expert] !== rank;
}

function captureBase(nodes: EditableNode[], source: RebalanceSource): RebalanceSource {
  const expert = captureExpert(nodes, source.base.source.settings);
  const { heat } = source.base;
  const compatible = JSON.stringify(heat.model) === JSON.stringify(expert.model) &&
    JSON.stringify(heat.layers) === JSON.stringify(expert.settings.layers) &&
    heat.active === expert.model.definition.moe?.activeExperts;
  return {
    ...source,
    base: {
      ...source.base,
      source: expert,
      heat: compatible || source.initial === "auto" ? heat : initialBalance(expert).heat,
    },
  };
}

function issue(error: unknown, template?: BatchTemplate): Issue {
  return { message: error instanceof Error ? error.message : String(error), template };
}

function validate({ nodes, source }: EditorValue): Issue | null {
  let captured: RebalanceSource;
  try {
    captured = captureBase(nodes, source);
  } catch (error) {
    const failure = issue(error);
    return /requests\[|overrides\[|\.offline/.test(failure.message)
      ? { ...failure, template: source.templates[0] } : failure;
  }
  try {
    readRebalanceSource(captured);
    return null;
  } catch (error) {
    const expert = captured.base.source;
    for (const template of source.templates) {
      try {
        readExpertSource({ ...expert, settings: { ...expert.settings, ...flow(template) } });
      } catch (templateError) {
        return issue(templateError, template);
      }
    }
    return issue(error);
  }
}

function references(sequence: string[], id: string) {
  return sequence.flatMap((template, index) => template === id ? [index + 1] : []);
}

function referenceLabel(sequence: string[], id: string) {
  const batches = references(sequence, id);
  return batches.length ? `第 ${batches.join("、")} 批` : "尚无引用";
}

function parseDecimal(raw: string, min: number, max: number) {
  const value = Number(raw);
  return /^\d+$/.test(raw) && Number.isSafeInteger(value) && value >= min && value <= max;
}

export function DraftInput({ id, label, value, check, save, mark, numeric, children }: {
  id: string;
  label: string;
  value: string;
  check: (raw: string) => string;
  save: (raw: string) => void;
  mark: (id: string, pending: boolean) => void;
  numeric?: boolean;
  children?: React.ReactNode;
}) {
  const [edit, setEdit] = useState<{ anchor: string; raw: string }>();
  const [composing, setComposing] = useState(false);
  const composition = useRef(false);
  const messageId = useId();
  const raw = edit?.anchor === value ? edit.raw : value;
  const error = composing ? "请完成输入" : check(raw);
  const pending = composing || Boolean(edit?.anchor === value && error);
  useLayoutEffect(() => {
    if (!pending) return;
    mark(id, true);
    return () => mark(id, false);
  }, [id, mark, pending]);
  function change(text: string) {
    if (composition.current || check(text)) {
      setEdit({ anchor: value, raw: text });
    } else {
      setEdit(undefined);
      if (text !== value) save(text);
    }
  }
  return <label className="rb-field">
    <span>{label}</span>
    <input
      data-testid={id}
      inputMode={numeric ? "numeric" : undefined}
      value={raw}
      aria-invalid={Boolean(error)}
      aria-describedby={error ? messageId : undefined}
      onChange={(event) => change(event.currentTarget.value)}
      onCompositionStart={() => {
        composition.current = true;
        setComposing(true);
      }}
      onCompositionEnd={(event) => {
        composition.current = false;
        setComposing(false);
        change(event.currentTarget.value);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !composition.current && edit) {
          event.stopPropagation();
          event.preventDefault();
          setEdit(undefined);
        }
      }}
    />
    {error ? <small id={messageId}>{error}</small> : children}
  </label>;
}

export function IntegerInput({ value, save, min, max, ...field }: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  save: (value: number) => void;
  mark: (id: string, pending: boolean) => void;
  children?: React.ReactNode;
}) {
  return <DraftInput
    {...field}
    numeric
    value={String(value)}
    check={(raw) => parseDecimal(raw, min, max) ? "" : `请输入 ${min}–${max} 的十进制整数`}
    save={(raw) => save(Number(raw))}
  />;
}

function cardPresent(members: ExpertSettings["members"], { node, gpu }: { node: string; gpu: string | null }) {
  return members.some((card) => card.node && card.gpu && card.node === node && (gpu === null || card.gpu === gpu));
}

function remapFlow(
  template: BatchTemplate, before: ExpertSettings, next: ExpertSettings, impacts: string[], label: string,
) {
  function lost(target: { node: string; gpu: string | null }) {
    return cardPresent(before.members, target) && !cardPresent(next.members, target);
  }
  const requests = template.requests.map((request) => {
    if (!lost(request.home)) return request;
    impacts.push(`${label} · 请求 ${request.id} 需重新指定归属卡 ${request.home.node}/${request.home.gpu}`);
    return { ...request, home: { node: "", gpu: "" } };
  });
  const overrides = template.overrides.filter((row) => {
    if (next.layers.includes(row.layer) || !before.layers.includes(row.layer)) return true;
    impacts.push(`${label} · 移除请求 ${row.request}、位置 ${row.token}、第 ${row.layer} 层的覆盖`);
    return false;
  });
  const offline = template.offline.filter((fault) => {
    if (!lost(fault)) return true;
    impacts.push(`${label} · 移除 ${fault.node}/${fault.gpu ?? "整机"} 在第 ${fault.step} 步的离线事件`);
    return false;
  });
  return { ...template, requests, overrides, offline };
}

function issueTarget(message: string) {
  const match = /requests\[(\d+)\](?:\.(\w+))?/.exec(message);
  if (match) {
    const field = { home: "home", choices: "expert-0", arrivalStep: "arrival", outputTokens: "output", id: "id" }[
      match[2] as "home" | "choices" | "arrivalStep" | "outputTokens" | "id"
    ] ?? "input";
    return `expert-request-${match[1]}-${field}`;
  }
  if (message.includes(".offline")) return "expert-offline-add";
  return "rb-expert-toggle";
}

export function RebalanceEditor({
  value, onChange, onEditing, disabled, sequenceImpacts,
}: {
  value: EditorValue;
  onChange: (next: EditorValue) => void;
  onEditing: (blocked: boolean) => void;
  disabled: boolean;
  sequenceImpacts?: (next: string[]) => string[];
}) {
  const { nodes, source } = value;
  const { base, templates, sequence, policy } = source;
  const settings = base.source.settings;
  const [selectedId, setSelectedId] = useState(templates[0]?.id);
  const [copyExpert, setCopyExpert] = useState(0);
  const [repeat, setRepeat] = useState(1);
  const [localPending, setLocalPending] = useState<Set<string>>(() => new Set());
  const [expertPending, setExpertPending] = useState(false);
  const [reset, setReset] = useState(0);
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const root = useRef<HTMLElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const expertDetails = useRef<HTMLDetailsElement>(null);
  const lastControl = useRef<HTMLElement | null>(null);
  const nextFocus = useRef<string | null>(null);
  const dialogTitle = useId();
  const selected = templates.find((entry) => entry.id === selectedId) ?? templates[0];
  const budgetMax = Math.min(64, Math.max(0, settings.manual.length * (settings.members.length - 1)));
  const chosenExpert = copyExpert < settings.manual.length ? copyExpert : 0;
  const byId = new Map(templates.map((template) => [template.id, template]));
  const counts = new Map(templates.map((template) => [template.id, positions(template)]));
  const coverage = templates.reduce((total, template) => total + template.overrides.length, 0);
  const expanded = sequence.reduce((total, id) => total + (counts.get(id) ?? 0), 0);
  const canAppend = selected && sequence.length + repeat <= 32 && expanded + repeat * positions(selected) <= 256;
  const copyConflicts = base.copies.filter(({ expert, rank }) => !canPlace(settings, expert, rank));
  const currentIssue = useMemo(() => validate(value), [value]);
  const pending = localPending.size > 0 || expertPending;
  const blocked = pending || Boolean(currentIssue || confirmation);
  // Some ExpertEditor actions dispatch to their node workspace before publishing. Stage those actions on draft copies.
  const editorNodes = useMemo(() => nodes.map((node) => importNodeSetup(exportNodeSetup(node))), [nodes, reset]);
  const expertDraft = useMemo<ExpertDraft>(() => ({
    nodes: editorNodes,
    settings: selected ? { ...settings, ...flow(selected) } : settings,
  }), [editorNodes, settings, selected]);

  const mark = useCallback((id: string, isPending: boolean) => setLocalPending((old) => {
    if (isPending === old.has(id)) return old;
    const next = new Set(old);
    if (isPending) next.add(id);
    else next.delete(id);
    return next;
  }), []);

  useLayoutEffect(() => onEditing(blocked), [blocked, onEditing]);
  useLayoutEffect(() => {
    const modal = dialog.current;
    if (confirmation && modal && !modal.open) {
      modal.showModal();
    } else if (!confirmation && modal?.open) {
      modal.close();
      if (lastControl.current?.isConnected && !lastControl.current.matches(":disabled")) {
        lastControl.current.focus();
      } else {
        nextFocus.current ??= "rb-template-select";
      }
    }
  }, [confirmation]);
  useLayoutEffect(() => {
    if (!nextFocus.current) return;
    const target = root.current?.querySelector<HTMLElement>(`[data-testid="${nextFocus.current}"]`)
      ?? root.current?.querySelector<HTMLElement>('[data-testid="rb-expert-toggle"]');
    nextFocus.current = null;
    let details = target?.closest("details");
    while (details) {
      details.open = true;
      details = details.parentElement?.closest("details") ?? null;
    }
    target?.focus();
  });

  function publish(next: RebalanceSource, nextNodes = nodes) {
    const first = next.templates[0];
    if (first) {
      const expert = next.base.source;
      next = { ...next, base: { ...next.base, source: { ...expert, settings: { ...expert.settings, ...flow(first) } } } };
    }
    try {
      next = captureBase(nextNodes, next);
    } catch {
      // Keep incomplete input available for correction; validation above blocks capture and execution.
    }
    onChange({ nodes: nextNodes, source: next });
  }

  function editExpert(draft: ExpertDraft) {
    const impacts: string[] = [];
    const nextTemplates = templates.map((template) => template === selected
      ? { ...template, ...flow(draft.settings) }
      : remapFlow(template, settings, draft.settings, impacts, `${template.id} · ${referenceLabel(sequence, template.id)}`));
    const after = draft.settings.members;
    const before = settings.members;
    const sameCards = before.length === after.length && before.every((card) => cardPresent(after, card));
    if (sameCards) {
      after.forEach((card, rank) => {
        if (card.node === before[rank].node && card.gpu === before[rank].gpu) return;
        const main = draft.settings.manual.flatMap((owner, expert) => owner === rank ? [`E${expert}`] : []);
        const copies = base.copies.filter((copy) => copy.rank === rank).map((copy) => `E${copy.expert}`);
        impacts.push(`Rank ${rank} → ${card.node}/${card.gpu} · 主份 ${main.join("、") || "无"} · 额外 ${copies.join("、") || "无"}`);
      });
    }
    const next = { ...source, templates: nextTemplates, base: { ...base, source: { ...base.source, settings: draft.settings } } };
    const apply = () => publish(next, draft.nodes);
    if (impacts.length) setConfirmation({ title: "确认公共硬件或专家层变更", items: impacts, apply });
    else apply();
  }

  function select(id: string, target = "rb-template-select") {
    nextFocus.current = target;
    setSelectedId(id);
    if (id === selectedId) {
      const field = root.current?.querySelector<HTMLElement>(`[data-testid="${target}"]`);
      field?.focus();
    }
  }

  function rename(id: string) {
    if (!selected) return;
    setSelectedId(id);
    publish({
      ...source,
      templates: templates.map((template) => template === selected ? { ...template, id } : template),
      sequence: sequence.map((template) => template === selected.id ? id : template),
    });
  }

  function changeSequence(updated: string[], apply: () => void, prompt?: Omit<Confirmation, "apply">) {
    const impacts = sequenceImpacts?.(updated) ?? [];
    if (prompt || impacts.length) setConfirmation({
      title: prompt?.title ?? "确认批次顺序及中断脚本影响",
      items: [...(prompt?.items ?? []), ...impacts],
      apply,
    });
    else apply();
  }

  function copyTemplate(template: BatchTemplate, batch?: number) {
    if (templates.length >= 8 || coverage + template.overrides.length > 256) return;
    let number = 1;
    while (byId.has(`T${number}`)) number++;
    const id = `T${number}`;
    const updated = batch === undefined ? sequence : sequence.map((entry, index) => index === batch ? id : entry);
    changeSequence(updated, () => {
      setSelectedId(id);
      nextFocus.current = "rb-template-id";
      publish({ ...source, templates: [...templates, { ...structuredClone(template), id }], sequence: updated });
    });
  }

  function deleteTemplate(template: BatchTemplate) {
    if (templates.length <= 1) return;
    const remaining = templates.filter((entry) => entry !== template);
    const nextSequence = sequence.filter((id) => id !== template.id);
    const items = [`删除 ${template.requests.length} 条请求、${template.overrides.length} 处覆盖、${template.offline.length} 个离线事件。`];
    if (sequence.includes(template.id)) items.push(`同时删除 ${referenceLabel(sequence, template.id)} 的引用。`);
    if (!nextSequence.length) items.push("请添加至少一个批次后再运行。");
    changeSequence(nextSequence, () => {
      setSelectedId(remaining[0].id);
      publish({ ...source, templates: remaining, sequence: nextSequence });
    }, { title: `删除模板 ${template.id}？`, items });
  }

  function move(index: number, target: number) {
    const updated = [...sequence];
    [updated[index], updated[target]] = [updated[target], updated[index]];
    changeSequence(updated, () => {
      nextFocus.current = `rb-batch-edit-${target + 1}`;
      publish({ ...source, sequence: updated });
    });
  }

  function replace(index: number, id: string) {
    if (!byId.has(id)) return;
    const updated = sequence.map((entry, i) => index === i ? id : entry);
    changeSequence(updated, () => {
      setSelectedId(id);
      publish({ ...source, sequence: updated });
    });
  }

  function remove(index: number) {
    const updated = sequence.filter((_, i) => index !== i);
    changeSequence(updated, () => {
      nextFocus.current = updated.length ? `rb-batch-edit-${Math.min(index + 1, updated.length)}` : "rb-batch-append";
      publish({ ...source, sequence: updated });
    });
  }

  function setCopies(copies: ExpertCopy[], initial: RebalanceSource["initial"] = "manual") {
    publish({ ...source, initial, base: { ...base, copies } });
  }

  function toggleCopy(expert: number, rank: number) {
    const present = base.copies.some((copy) => copy.expert === expert && copy.rank === rank);
    if (present) setCopies(base.copies.filter((copy) => copy.expert !== expert || copy.rank !== rank));
    else if (canPlace(settings, expert, rank) && base.copies.length < base.budget) {
      setCopies([...base.copies, { expert, rank }]);
    }
  }

  function locateIssue(failure: Issue) {
    if (failure.template) {
      if (expertDetails.current) expertDetails.current.open = true;
      select(failure.template.id, issueTarget(failure.message));
      return;
    }
    const wanted = failure.message.includes("budget") ? "rb-budget"
      : failure.message.includes("copies") ? "rb-copy-expert"
      : failure.message.includes("sequence") ? "rb-batch-append"
      : failure.message.includes("templates") ? "rb-template-select"
      : "rb-expert-toggle";
    root.current?.querySelector<HTMLElement>(`[data-testid="${wanted}"]`)?.focus();
  }

  return <section ref={root} className="rb-editor" data-testid="rb-editor-form"
    onFocusCapture={(event) => {
      if (!event.target.closest("dialog")) lastControl.current = event.target;
    }}
    onKeyDown={(event) => {
      if (event.key === "Enter" && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }}>
    <fieldset disabled={disabled} className="rb-controls">
      <legend className="rb-heading">{sequenceImpacts ? "公共拓扑、布局与批次" : "动态重平衡配置"}</legend>
      {pending && <div className="rb-line">
        <span role="status">请完成当前字段编辑。</span>
        <button type="button" data-testid="rb-fields-revert" onClick={() => {
          setReset((old) => old + 1);
          setExpertPending(false);
          nextFocus.current = "rb-template-select";
        }}>恢复未提交字段</button>
      </div>}
      {currentIssue && <div className="rb-line rb-error" role="alert" data-testid="rb-validation">
        <span>{currentIssue.template && `模板 ${currentIssue.template.id} · ${referenceLabel(sequence, currentIssue.template.id)} · `}
          {currentIssue.message}</span>
        <button type="button" disabled={pending} onClick={() => locateIssue(currentIssue)}>定位输入</button>
      </div>}

      <details className="rb-section" open>
        <summary>重平衡策略</summary>
        <div key={reset} className="rb-fields">
          {policyFields.map(({ key, id, label, min, max }) => <IntegerInput
            key={key}
            id={`rb-${id}`}
            label={label}
            min={min}
            max={max}
            mark={mark}
            value={policy[key]}
            save={(next) => publish({ ...source, policy: { ...policy, [key]: next } })}
          >
            {key === "threshold" && <small>{(policy.threshold / 10000).toFixed(4)} 倍 · {(policy.threshold / 100).toFixed(2)}%</small>}
            {key === "minGain" && <small>{(policy.minGain / 100).toFixed(2)}%</small>}
          </IntegerInput>)}
        </div>
        <button type="button" data-testid="rb-policy-reset" onClick={() => {
          setReset((old) => old + 1);
          setExpertPending(false);
          publish({ ...source, policy: defaultRebalancePolicy });
        }}>恢复默认策略</button>
      </details>

      <details className="rb-section" open>
        <summary>初始主份与额外份</summary>
        <p>初始布局来源 {initialLabels[source.initial]}。
          {source.initial === "auto" && ` 生成依据 ${{ planned: "预先可见的计划热度", manual: "手动冻结热度", history: "历史冻结热度" }[base.heat.kind]}。`}
        </p>
        <div className="rb-line">
          <IntegerInput
            key={reset}
            id="rb-budget"
            label="额外预算 D"
            value={base.budget}
            min={0}
            max={budgetMax}
            mark={mark}
            save={(budget) => publish({ ...source, base: { ...base, budget } })}
          />
          <span>已放置 {base.copies.length}/{base.budget} 份额外权重</span>
          {source.initial === "auto" && <button type="button" data-testid="rb-initial-manual"
            onClick={() => setCopies(base.copies)}>转为手动额外表</button>}
          <button type="button" data-testid="rb-copies-clear" disabled={base.copies.length === 0 && source.initial === "primary"}
            onClick={() => setConfirmation({
              title: "使用仅主份布局？",
              items: [`移除 ${base.copies.length} 份初始额外权重。`],
              apply: () => setCopies([], "primary"),
            })}>使用仅主份布局</button>
        </div>
        {(copyConflicts.length > 0 || base.copies.length > base.budget) && <p className="rb-error">
          请移除冲突额外份或修正预算。
          {copyConflicts.map(({ expert, rank }) => ` E${expert}@R${rank}`).join("、")}
        </p>}
        <div className="rb-line">
          <label className="rb-field">专家
            <select data-testid="rb-copy-expert" value={settings.manual.length ? chosenExpert : ""}
              onChange={(event) => setCopyExpert(Number(event.currentTarget.value))}>
              {settings.manual.length === 0 && <option value="">待设置主表</option>}
              {settings.manual.map((_, expert) => <option key={expert} value={expert}>E{expert}</option>)}
            </select>
          </label>
          {settings.members.map((card, rank) => {
            const present = base.copies.some((copy) => copy.expert === chosenExpert && copy.rank === rank);
            const primary = settings.manual[chosenExpert] === rank;
            return <button type="button" key={rank} data-testid={`rb-copy-rank-${rank}`} aria-pressed={present}
              disabled={!present && (!card.node || !card.gpu || !canPlace(settings, chosenExpert, rank) || base.copies.length >= base.budget)}
              onClick={() => toggleCopy(chosenExpert, rank)}>
              R{rank} {card.node && card.gpu ? `${card.node}/${card.gpu}` : "待选卡"} · {primary ? "主份" : present ? "额外份" : "未持有"}
            </button>;
          })}
        </div>
        {base.copies.length > 0 && <div className="rb-line" aria-label="初始额外份">
          {base.copies.map(({ expert, rank }) => <button type="button" key={`${expert}/${rank}`}
            data-testid={`rb-copy-remove-${expert}-${rank}`} onClick={() => toggleCopy(expert, rank)}>移除 E{expert}@R{rank}</button>)}
        </div>}
      </details>

      <details className="rb-section" open>
        <summary>模板与批次顺序</summary>
        <p role="status" data-testid="rb-sequence-totals">
          已用模板 {new Set(sequence).size} · 模板库 {templates.length}/8 · 批次 {sequence.length}/32
          {" · "}展开输出 {expanded}/256 · 模板覆盖 {coverage}/256
        </p>
        <div className="rb-line">
          <label className="rb-field">编辑模板
            <select data-testid="rb-template-select" value={selected?.id ?? ""} disabled={pending || templates.length === 0}
              onChange={(event) => setSelectedId(event.currentTarget.value)}>
              {templates.length === 0 && <option value="">暂无模板</option>}
              {templates.map((template) => <option key={template.id} value={template.id}>
                {template.id} · {referenceLabel(sequence, template.id)}
              </option>)}
            </select>
          </label>
          {selected && <>
            <DraftInput key={reset} id="rb-template-id" label="模板 ID" value={selected.id} mark={mark}
              check={(id) => !templateId.test(id) ? "请输入 1–32 位 ASCII 字母、数字、短横线或下划线"
                : id !== selected.id && byId.has(id) ? "模板 ID 重复" : ""}
              save={rename} />
            <button type="button" data-testid="rb-template-copy" disabled={pending || templates.length >= 8 || coverage + selected.overrides.length > 256}
              onClick={() => copyTemplate(selected)}>复制为新模板</button>
            <button type="button" data-testid="rb-template-delete" disabled={pending || templates.length <= 1}
              onClick={() => deleteTemplate(selected)}>删除模板</button>
          </>}
        </div>
        {selected && <p data-testid="rb-template-references">
          编辑 {selected.id}，影响 {referenceLabel(sequence, selected.id)}。脚本包含 {selected.requests.length} 条请求、
          {positions(selected)} 个输出位置、{selected.overrides.length} 处覆盖、{selected.offline.length} 个离线事件。
        </p>}
        <div className="rb-line">
          <IntegerInput key={reset} id="rb-batch-repeat" label="追加批次数" value={repeat}
            min={1} max={32} mark={mark} save={setRepeat} />
          <button type="button" data-testid="rb-batch-append" disabled={pending || !canAppend}
            onClick={() => {
              if (!selected) return;
              const updated = [...sequence, ...Array<string>(repeat).fill(selected.id)];
              changeSequence(updated, () => publish({ ...source, sequence: updated }));
            }}>
            追加所选模板
          </button>
        </div>
        {sequence.length > 0 && <div className="rb-scroll" role="region" aria-label="批次顺序" tabIndex={0}>
          <table>
            <thead><tr><th scope="col">批次</th><th scope="col">模板及引用</th><th scope="col">操作</th></tr></thead>
            <tbody>{sequence.map((id, index) => {
              const template = byId.get(id);
              const batch = index + 1;
              return <tr key={index} data-testid={`rb-batch-${batch}`}>
                <th scope="row">{batch}</th>
                <td>
                  <button type="button" data-testid={`rb-batch-edit-${batch}`}
                    aria-label={`编辑第 ${batch} 批模板 ${id}`} disabled={pending || !template}
                    onClick={() => select(id)}>{id}</button>
                  {" · "}{counts.get(id) ?? "待选"} 位置
                </td>
                <td><div className="rb-line">
                  <label>替换为 <select value={id} aria-label={`替换第 ${batch} 批模板`} data-testid={`rb-batch-replace-${batch}`}
                    disabled={pending} onChange={(event) => replace(index, event.currentTarget.value)}>
                    {!template && <option value={id}>{id} · 未找到</option>}
                    {templates.map((entry) => <option key={entry.id} value={entry.id}>{entry.id}</option>)}
                  </select></label>
                  <button type="button" data-testid={`rb-batch-copy-${batch}`} disabled={pending || !template || templates.length >= 8 || coverage + template.overrides.length > 256}
                    onClick={() => template && copyTemplate(template, index)}>复制并替换</button>
                  <button type="button" data-testid={`rb-batch-up-${batch}`} aria-label={`上移第 ${batch} 批`}
                    disabled={pending || index === 0} onClick={() => move(index, index - 1)}>上移</button>
                  <button type="button" data-testid={`rb-batch-down-${batch}`} aria-label={`下移第 ${batch} 批`}
                    disabled={pending || batch === sequence.length} onClick={() => move(index, index + 1)}>下移</button>
                  <button type="button" data-testid={`rb-batch-remove-${batch}`} aria-label={`删除第 ${batch} 批`}
                    disabled={pending} onClick={() => remove(index)}>删除</button>
                </div></td>
              </tr>;
            })}</tbody>
          </table>
        </div>}
      </details>

      <details ref={expertDetails} className="rb-section" data-testid="rb-expert-config">
        <summary data-testid="rb-expert-toggle">公共硬件、主表、方向与模板 {selected?.id ?? "请求"} 脚本</summary>
        {selected && <p>模板 {selected.id} · {referenceLabel(sequence, selected.id)}。各批先检查所需方向和常驻容量，再在到达时检查部署上下文。</p>}
        <div data-testid="rb-expert-editor">
          <ExpertEditor key={`${selected?.id}/${reset}`} balanceMode
            draft={expertDraft} onChange={editExpert} onPending={setExpertPending} />
        </div>
      </details>

      <dialog ref={dialog} className="rb-dialog" aria-labelledby={dialogTitle}
        onCancel={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setConfirmation(undefined);
        }}
        onKeyDown={(event) => { if (event.key === "Escape") event.stopPropagation(); }}>
        {confirmation && <>
          <strong id={dialogTitle}>{confirmation.title}</strong>
          <ul>{confirmation.items.map((item) => <li key={item}>{item}</li>)}</ul>
          <div className="rb-line">
            <button type="button" autoFocus data-testid="rb-edit-cancel" onClick={() => setConfirmation(undefined)}>取消</button>
            <button type="button" data-testid="rb-edit-confirm" onClick={() => {
              confirmation.apply();
              setConfirmation(undefined);
            }}>确认</button>
          </div>
        </>}
      </dialog>
    </fieldset>
  </section>;
}
