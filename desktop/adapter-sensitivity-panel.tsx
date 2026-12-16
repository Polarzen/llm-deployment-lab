import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  analyzeAdapterScratchSensitivity, previewAdapterScratchSensitivity,
  type AdapterScratchSensitivity, type ScratchScope, type ScratchStatus,
} from "../src/adapter-scratch-sensitivity.ts";
import {
  TRANSITION_ORDERS, type AdapterTransitionEstimate, type TransitionOrder,
  type TransitionPeak, type TransitionPosition, type TransitionStep,
} from "../src/adapter-transition.ts";
import { parseTransitionScratch } from "../src/adapter-transition.ts";
import "./adapter-sensitivity.css";
import { AdapterCapacityPanel } from "./adapter-capacity-panel.tsx";

type Source = Parameters<typeof analyzeAdapterScratchSensitivity>[0];
type Nodes = Parameters<typeof analyzeAdapterScratchSensitivity>[1];
type Path = AdapterTransitionEstimate["paths"][TransitionOrder];
type BoundaryKind = "last-feasible" | "first-over" | "guaranteed-over";
type Format = (value: number | null, signed?: boolean) => string;
type PreviewAction = (miB: number, origin: HTMLButtonElement) => void;
type Navigate = (position: TransitionPosition) => void;

const orders: Record<TransitionOrder, string> = {
  "release-first": "先释放旧工作区", "allocate-first": "先申请新缓冲",
};
const shortOrders: Record<TransitionOrder, string> = { "release-first": "先释放", "allocate-first": "先申请" };
const statuses: Record<TransitionPeak["status"], string> = {
  "within-budget": "预算内", "exact-budget": "恰满", "over-budget": "超预算",
  "at-least-over-budget": "至少超预算", "insufficient-evidence": "证据不足",
};
const intervalStatus: Record<ScratchStatus, string> = { within: "未超", over: "确定超预算", unknown: "未定" };
const dominanceLabels = {
  stable: "稳态主导 · 峰值不变", tied: "稳态与切换并列",
  transition: "切换主导 · 暂存每增加 1 MiB，峰值增加 1 MiB",
  unknown: "峰值主导位置未定",
};
const boundaryLabels: Record<BoundaryKind, string> = {
  "last-feasible": "最后可行", "first-over": "首个超限", "guaranteed-over": "必超起点",
};
const firstLabels: Record<Path["first"]["kind"], string> = {
  "starts-over": "起始即超预算", "first-over": "首次超预算",
  "first-uncertain": "首次越界位置未定", "insufficient-evidence": "有未定位置，未发现已确认的超限",
  "all-within": "全程未超预算",
};
const fieldLabels: Record<string, string> = {
  activations: "保存激活", activation: "保存激活", dequantization: "反量化",
  forwardWorkspace: "前反向额外工作区", forwardWorkspaceMiB: "前反向额外工作区",
  updateWorkspace: "更新额外工作区", updateWorkspaceMiB: "更新额外工作区",
};
const operations: Record<TransitionStep["operation"], string> = {
  enter: "进入（驻留与旧工作区）", "allocate-scratch": "申请暂存 S", "release-old-workspace": "释放旧工作区 W",
  "allocate-new-activation": "申请新激活 A", "release-scratch": "释放暂存 S，交接",
};

const numberText = new Intl.NumberFormat("en-US");
const miBText = (value: number) => numberText.format(value) + " MiB";
const intervalText = (start: number, end: number) =>
  start === end ? miBText(start) : numberText.format(start) + "–" + miBText(end);
const positionId = (p: TransitionPosition) => p.kind === "node" ? "node:" + p.index : "transition:" + p.fromIndex + ":" + p.toIndex;
const positionText = (p: TransitionPosition) => p.kind === "node" ? "节点 " + p.index : "切换 " + p.fromIndex + " → " + p.toIndex;
const budgetStatusText = (release: ScratchStatus, allocate: ScratchStatus) => {
  if (release === "within" && allocate === "within") return "两种顺序均未超";
  if (release === "within" && allocate === "over") return "仅先释放未超";
  if (release === "over" && allocate === "over") return "两种顺序均超";
  return "先释放" + intervalStatus[release] + "，先申请" + intervalStatus[allocate];
};

function Amount({ field, value, format, signed = false }: { field: string; value: number | null; format: Format; signed?: boolean }) {
  // The existing sequence formatter includes exact bytes in every unit.
  return <span data-sensitivity-bytes={field} data-value={value ?? "unknown"}>{format(value, signed)}</span>;
}

function Positions({ positions, onSelect }: { positions: readonly TransitionPosition[]; onSelect?: Navigate }) {
  return positions.length > 0 ? <span className="ad-sensitivity-positions">
    {positions.map((position, i) => <React.Fragment key={positionId(position)}>
      {i > 0 && "、"}
      {onSelect ? <button type="button" data-action="sensitivity-jump" data-position={positionId(position)}
        aria-label={"定位" + positionText(position)} onClick={() => onSelect(position)}>{positionText(position)}</button> : positionText(position)}
    </React.Fragment>)}
  </span> : <>无</>;
}

function StepButtons({ miB, max, onPreview }: { miB: number; max: number; onPreview: PreviewAction }) {
  return <div className="ad-sensitivity-actions" role="group" aria-label={"从 " + miBText(miB) + " 查看相邻假设值"}>
    {([-1, 1] as const).map(delta => {
      const next = miB + delta;
      return next < 0 || next > max ? null : <button key={delta} type="button" data-action="sensitivity-step" data-delta={delta}
        data-mib={next} aria-label={"预览 " + miBText(next) + "（" + (delta < 0 ? "减" : "加") + " 1 MiB）"}
        onClick={event => onPreview(next, event.currentTarget)}>{delta < 0 ? "−1" : "+1"} MiB</button>;
    })}
  </div>;
}

function PathEvidence({ result, order, format, onSelect }: {
  result: AdapterTransitionEstimate; order: TransitionOrder; format: Format; onSelect: Navigate;
}) {
  const { first, maximum, positions } = result.paths[order];
  const exact = maximum.peakBytes !== null;
  const sources = exact ? maximum.peakPositions : maximum.lowerBoundPositions;
  return <div className="ad-sensitivity-path" data-sensitivity-path="" data-order={order} data-status={maximum.status}>
    <p><strong>{statuses[maximum.status]}</strong> · 路径峰值 <Amount field="peakBytes" value={maximum.peakBytes} format={format}/>；
      {exact ? "下界（等于峰值） " : "已知下界 "}<Amount field="lowerBoundBytes" value={maximum.lowerBoundBytes} format={format}/></p>
    <p>{maximum.marginBytes === null || maximum.marginBytes === 0 ? "精确预算差 "
      : maximum.marginBytes < 0 ? "预算差（负值为缺口） " : "预算余量 "}
      <Amount field="marginBytes" value={maximum.marginBytes} format={format} signed/>
    {maximum.minimumExcessBytes !== null && <>；最低缺口 <Amount field="minimumExcessBytes" value={maximum.minimumExcessBytes} format={format}/></>}</p>
    <p data-sensitivity-maximum="" data-peak-positions={maximum.peakPositions.map(positionId).join(",")}
      data-lower-bound-positions={maximum.lowerBoundPositions.map(positionId).join(",")}>
      {exact ? "峰值位置：" : "下界来源："}<Positions positions={sources} onSelect={onSelect}/>
    </p>
    <div data-sensitivity-first="" data-kind={first.kind} data-first-over={first.firstOver ? positionId(first.firstOver) : ""}
      data-first-unknown={first.firstUnknown ? positionId(first.firstUnknown) : ""}>
      <strong>沿路径：{firstLabels[first.kind]}</strong>
      {first.firstOver && <p>{first.kind === "first-uncertain" ? "最早确定超限：" : "首次超限位置："}
        <Positions positions={[first.firstOver]} onSelect={onSelect}/>；
        {first.excessIsLowerBound ? "至少超出 " : "超出 "}
        <Amount field="excessBytes" value={first.excessBytes} format={format}/></p>}
      {first.firstUnknown && <p>最早未定：<Positions positions={[first.firstUnknown]} onSelect={onSelect}/></p>}
    </div>
    <details>
      <summary>核对 {positions.length} 个原路径位置及步骤</summary>
      <ol className="ad-sensitivity-audit">{positions.map(({ position, status, peakBytes, lowerBoundBytes }) => {
        const cut = position.kind === "transition"
          ? result.boundaries.find(b => b.fromIndex === position.fromIndex && b.toIndex === position.toIndex)?.orders[order] : undefined;
        return <li key={positionId(position)}>{positionText(position)}：{statuses[status]}；{peakBytes === null ? "下界 " : "峰值 "}{format(peakBytes ?? lowerBoundBytes)}
          {cut && <ol start={0}>{cut.steps.map(step => <li key={step.index}>{operations[step.operation]}：
            {step.bytes === null ? "下界 " : ""}{format(step.bytes ?? step.lowerBoundBytes)}
            {cut.peakSteps.includes(step.index) ? "（峰值）" : cut.peakBytes === null && cut.lowerBoundSteps.includes(step.index) ? "（最大下界）" : ""}
          </li>)}</ol>}
        </li>;
      })}</ol>
    </details>
  </div>;
}

function IntervalActions({ from, to, action, onPreview }: {
  from: number; to: number; action: "sensitivity-interval" | "sensitivity-dominance"; onPreview: PreviewAction;
}) {
  return <div className="ad-sensitivity-actions">{(from === to ? [from] : [from, to]).map(miB => (
    <button type="button" key={miB} data-action={action} data-mib={miB} onClick={event => onPreview(miB, event.currentTarget)}>
      预览 {miBText(miB)}
    </button>
  ))}</div>;
}

function BudgetAxis({ analysis, current, preview, onPreview }: {
  analysis: AdapterScratchSensitivity; current: number | null; preview: number | null; onPreview: PreviewAction;
}) {
  const domain = analysis.maxMiB + 1;
  return <section className="ad-sensitivity-axis" data-sensitivity-axis="" aria-label="共同暂存整数轴与联合预算区间">
    <h6>联合预算区间 · 共用整数 MiB 轴</h6>
    <p>每一段包含两端；未超包含恰满。以数值列表为准，窄区间也能用键盘查看。</p>
    <div className="ad-sensitivity-chart" aria-hidden="true">
      <div className="ad-sensitivity-lanes">
        {TRANSITION_ORDERS.map(order => <div className="ad-sensitivity-lane" key={order}>
          <span>{shortOrders[order]}</span>
          <div className="ad-sensitivity-track">
            {analysis.intervals.map(segment => <i key={segment.fromMiB} data-status={segment[order]}
              style={{ width: (segment.toMiB - segment.fromMiB + 1) * 100 / domain + "%" }}/>)}
          </div>
        </div>)}
        <div className="ad-sensitivity-axis-endpoints"><span>0</span><span>{miBText(analysis.maxMiB)}</span></div>
        <div className="ad-sensitivity-axis-points">
          {current !== null && <i data-marker="current" style={{ left: (current + .5) * 100 / domain + "%" }}/>}
          {preview !== null && <i data-marker="preview" style={{ left: (preview + .5) * 100 / domain + "%" }}/>}
        </div>
      </div>
    </div>
    <p className="ad-sensitivity-legend" aria-hidden="true">
      <span><i data-status="within"/> 未超</span><span><i data-status="over"/> 确定超</span><span><i data-status="unknown"/> 未定</span>
      {current !== null && <span>│ 当前输入</span>}{preview !== null && <span>┆ 临时预览</span>}
    </p>
    <ul className="ad-sensitivity-list">
      {analysis.intervals.map(segment => <li key={segment.fromMiB} data-sensitivity-interval="" data-from-mib={segment.fromMiB}
        data-to-mib={segment.toMiB} data-release-first={segment["release-first"]} data-allocate-first={segment["allocate-first"]}>
        <strong>{intervalText(segment.fromMiB, segment.toMiB)}：{budgetStatusText(segment["release-first"], segment["allocate-first"])}</strong>
        <div>{TRANSITION_ORDERS.map((order, i) => <React.Fragment key={order}>
          {i > 0 && "；"}<span data-sensitivity-interval-status={order} data-status={segment[order]}>
            {shortOrders[order]}：{intervalStatus[segment[order]]}</span>
        </React.Fragment>)}</div>
        <IntervalActions from={segment.fromMiB} to={segment.toMiB} action="sensitivity-interval" onPreview={onPreview}/>
      </li>)}
    </ul>
  </section>;
}

function OrderOverview({ analysis, boundaries, onPreview }: {
  analysis: AdapterScratchSensitivity;
  boundaries: ReadonlyMap<number, AdapterTransitionEstimate>;
  onPreview: PreviewAction;
}) {
  return <div className="ad-sensitivity-overview" role="group" aria-label="两个顺序的暂存上下限">
    {TRANSITION_ORDERS.map(order => {
      const data = analysis.orders[order];
      const limitingMiB = data.minOverMiB ?? data.guaranteedOverFromMiB ?? data.maxFeasibleMiB;
      const limitingPath = limitingMiB === null ? undefined : boundaries.get(limitingMiB)?.paths[order];
      const maximum = limitingPath?.maximum;
      const exact = maximum?.peakBytes != null;
      const locations = maximum ? (exact ? maximum.peakPositions : maximum.lowerBoundPositions) : [];
      return <section key={order} className="ad-sensitivity-order" data-sensitivity-order={order} data-classification={data.classification}
        data-domain-limited={String(data.domainLimited)} aria-label={orders[order] + "的临界值"}>
        <h6>{orders[order]}</h6>
        <dl className="ad-sensitivity-boundaries">
          {([
            ["last-feasible", data.maxFeasibleMiB], ["first-over", data.minOverMiB], ["guaranteed-over", data.guaranteedOverFromMiB],
          ] as const).map(([kind, value]) => (
            <div key={kind}><dt>{boundaryLabels[kind]}</dt><dd>{value === null ? "无可证值" :
              <button type="button" data-action="sensitivity-boundary" data-kind={kind} data-mib={value}
                aria-label={orders[order] + " · " + boundaryLabels[kind] + " · 预览 " + miBText(value)}
                onClick={event => onPreview(value, event.currentTarget)}>{miBText(value)}</button>}</dd></div>
          ))}
        </dl>
        {data.classification === "none-within" && <p>从 0 MiB 起确定超限，没有可行暂存值。</p>}
        {data.classification === "all-within" && <p>{data.domainLimited ? "至输入上限均未超；只验证域内，域外未分析。" : "整个输入域均未超。"}</p>}
        {data.classification === "lower-bound" && <p>必超起点来自下界；之前未定，没有可证的可行值。</p>}
        {data.classification === "insufficient" && <p>范围内证据不足，无法证明可行上限或必超起点。</p>}
        {limitingPath && <p>
          {limitingPath.first.firstOver && <>
            {limitingPath.first.kind === "first-uncertain" ? "最早确定超限：" : "沿路径首次超限："}{positionText(limitingPath.first.firstOver)}；</>}
          {exact ? "限制位置（路径峰值）：" : "最大下界来源："}<Positions positions={locations}/>
        </p>}
        {data.missing.length !== 0 && <ul className="ad-sensitivity-missing" aria-label={orders[order] + "的缺项"}>
          {data.missing.map(({ position, field, originNode }) => <li key={positionId(position) + ":" + field + ":" + (originNode ?? "")}>
            缺项：{positionText(position)} · {fieldLabels[field] ?? field} 未设定
            {originNode !== null && position.kind === "transition" && "（来自节点 " + originNode + "）"}
          </li>)}
        </ul>}
      </section>;
    })}
  </div>;
}

function Dominance({ analysis, onPreview }: { analysis: AdapterScratchSensitivity; onPreview: PreviewAction }) {
  const hasCut = analysis.orders["release-first"].cut !== null;
  return <section aria-label={hasCut ? "峰值主导位置变化" : "单节点稳态峰值"}>
    <h6>{hasCut ? "峰值位置何时换位？" : "单节点稳态峰值"}</h6>
    {hasCut && <p>峰值换位与预算越界是两个独立事件。区间按整数暂存量标注，不表示耗时。</p>}
    <div className="ad-sensitivity-pair">{TRANSITION_ORDERS.map(order => (
      <div key={order} className="ad-sensitivity-card" data-sensitivity-dominance="" data-order={order}>
        <p><strong>{orders[order]}</strong></p>
        <ul className="ad-sensitivity-list">{analysis.orders[order].dominance.map(({ fromMiB, toMiB, kind, positions }) => (
          <li key={fromMiB} data-dominance-kind={kind} data-from-mib={fromMiB} data-to-mib={toMiB}>
            <strong>{intervalText(fromMiB, toMiB)}：{dominanceLabels[kind]}</strong>
            {positions.length > 0 && <div>{kind === "unknown" ? "下界来源：" : "峰值位置："}<Positions positions={positions}/></div>}
            <IntervalActions from={fromMiB} to={toMiB} action="sensitivity-dominance" onPreview={onPreview}/>
          </li>
        ))}</ul>
      </div>
    ))}</div>
  </section>;
}

type Props = {
  source: Source;
  nodes: Nodes;
  selectedIndex: number;
  /** Stable ordered row identities distinguish an explicit same-content reload from a rerender. */
  sequenceKey?: string;
  currentScratch: number | null;
  scratchInvalid?: boolean;
  format: Format;
  onSelect: Navigate;
};

export function AdapterSensitivityPanel({ source, nodes, selectedIndex, sequenceKey, currentScratch, scratchInvalid = false, format, onSelect }: Props) {
  const [open, setOpen] = useState(false);
  const [scopeMode, setScopeMode] = useState<ScratchScope["kind"]>("full");
  const [fellBack, setFellBack] = useState(false);
  const [picked, setPicked] = useState<{ context: string; miB: number } | null>(null);
  const labelId = useId();
  const contentId = useId();
  const scopeHintId = useId();
  const [draft, setDraft] = useState<{ context: string; text: string } | null>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const origin = useRef<HTMLButtonElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusHeading = useRef(false);
  const noPredecessor = !Number.isInteger(selectedIndex) || selectedIndex < 2 || (nodes !== null && selectedIndex > nodes.length);
  const canUseAdjacent = !noPredecessor;
  const toIndex = scopeMode === "adjacent" && canUseAdjacent ? selectedIndex : null;
  const scope = useMemo<ScratchScope>(() => toIndex === null ? { kind: "full" } : { kind: "adjacent", toIndex }, [toIndex]);
  // The renderer reparses drafts on every render. Bind preview and calculation to content, not array identity or display units.
  const inputsKey = JSON.stringify([source, nodes]);
  const [snapshot, rows] = useMemo(() => JSON.parse(inputsKey) as [Source, Nodes], [inputsKey]);
  const context = JSON.stringify([inputsKey, selectedIndex, sequenceKey, scopeMode, currentScratch, scratchInvalid]);
  const previewValue = open && picked?.context === context ? picked.miB : null;
  const draftText = open && draft?.context === context ? draft.text : "";
  let directPoint: number | null = null;
  try { if(draftText.trim()) directPoint=parseTransitionScratch(draftText); }
  catch { /* Invalid direct preview is disabled; the current scratch value is not affected. */ }

  useEffect(() => {
    if (scopeMode === "adjacent" && noPredecessor) {
      setScopeMode("full");
      setFellBack(true);
    }
  }, [scopeMode, noPredecessor]);
  useEffect(() => {
    if (picked && picked.context !== context) {
      setPicked(null);
      origin.current = null;
      focusHeading.current = false;
    }
  }, [context, picked]);
  useEffect(() => {
    if (previewValue !== null && focusHeading.current) {
      heading.current?.focus();
      focusHeading.current = false;
    }
  }, [previewValue]);

  const { analysis, boundaries, error } = useMemo(() => {
    const ledger = new Map<number, AdapterTransitionEstimate>();
    let analysis: AdapterScratchSensitivity | null = null;
    let error: string | null = null;
    if (open && rows) {
      try {
        analysis = analyzeAdapterScratchSensitivity(snapshot, rows, scope);
        for (const order of TRANSITION_ORDERS) {
          const { maxFeasibleMiB, minOverMiB, guaranteedOverFromMiB } = analysis.orders[order];
          for (const point of [maxFeasibleMiB, minOverMiB, guaranteedOverFromMiB]) {
            if (point !== null && !ledger.has(point)) ledger.set(point, previewAdapterScratchSensitivity(snapshot, rows, scope, point));
          }
        }
      } catch (err) {
        analysis = null;
        error = err instanceof Error ? err.message : String(err);
      }
    }
    return { analysis, boundaries: ledger, error };
  }, [open, rows, scope, snapshot]);
  const preview = useMemo(() => {
    if (!analysis || !rows || previewValue === null) return null;
    return boundaries.get(previewValue) ?? previewAdapterScratchSensitivity(snapshot, rows, scope, previewValue);
  }, [analysis, rows, previewValue, boundaries, snapshot, scope]);

  const clearPreview = (restoreFocus = false) => {
    setPicked(null);
    focusHeading.current = false;
    const button = origin.current;
    origin.current = null;
    if (restoreFocus) {
      if (button?.isConnected && !button.disabled) button.focus();
      else toggle.current?.focus();
    }
  };
  const showPreview: PreviewAction = (miB, button) => {
    if (!analysis || !Number.isInteger(miB) || miB < 0 || miB > analysis.maxMiB) return;
    const insidePreview = Boolean(button.closest("[data-sensitivity-preview]"));
    if (!insidePreview) origin.current = button;
    // Keep focus on a repeatable +/- button; at an endpoint the outgoing button disappears.
    const moveFocus = !insidePreview || miB === 0 || miB === analysis.maxMiB;
    if (miB === previewValue && moveFocus) heading.current?.focus();
    else focusHeading.current = moveFocus;
    setPicked({ context, miB });
  };
  const pickScope = (kind: ScratchScope["kind"]) => {
    if (scopeMode === kind) return;
    clearPreview();
    setScopeMode(kind);
    setFellBack(false);
  };
  const scopeDescription = scope.kind === "adjacent"
    ? "仅分析相邻两行：原 " + (scope.toIndex - 1) + " → " + scope.toIndex + "（含两个稳定端点）"
    : "完整路径" + (nodes ? " · " + nodes.length + " 个稳定节点" : "");
  const currentMark = scratchInvalid || currentScratch === null || !analysis ||
    !Number.isInteger(currentScratch) || currentScratch < 0 || currentScratch > analysis.maxMiB ? null : currentScratch;
  const bothStartOver = analysis !== null && TRANSITION_ORDERS.every(order => analysis.orders[order].minOverMiB === 0);
  return <section className="ad-sensitivity" data-adapter-sensitivity="" aria-labelledby={labelId}>
    <h5 id={labelId}><button type="button" ref={toggle} data-action="sensitivity-toggle" aria-controls={contentId} aria-expanded={open}
      onClick={() => { if (open) { clearPreview(); setDraft(null); } setOpen(!open); }}>暂存临界值 <span aria-hidden="true">{open ? "▾" : "▸"}</span></button></h5>
    <p data-sensitivity-scope={scope.kind} role="status">范围：{scopeDescription}。</p>
    <div id={contentId} hidden={!open}>{open && <>
      <div className="ad-sensitivity-actions" role="group" aria-label="分析范围">
        <button type="button" data-action="sensitivity-scope" data-scope="full" aria-pressed={scope.kind === "full"}
          onClick={() => pickScope("full")}>完整路径</button>
        <button type="button" data-action="sensitivity-scope" data-scope="adjacent" aria-pressed={scope.kind === "adjacent"}
          disabled={!canUseAdjacent} aria-describedby={scopeHintId} onClick={() => pickScope("adjacent")}>仅分析相邻两行</button>
      </div>
      <p id={scopeHintId}>{(fellBack || (scopeMode === "adjacent" && noPredecessor)) && "已返回完整路径。"}
        {noPredecessor ? "选中行没有可用的直接前驱。"
          : "相邻范围保留原序号和两个稳定端点；不裁剪原序列。"}</p>
      <p data-sensitivity-current="" data-input-state={scratchInvalid ? "invalid" : currentScratch === null ? "unknown" : "known"} data-mib={scratchInvalid ? "invalid" : currentScratch ?? "unknown"}>
        当前输入：{scratchInvalid ? "草稿无效，已隐藏当前标记" : currentScratch === null ? "未知" : miBText(currentScratch)}。
        {currentMark !== null && <> <button type="button" data-action="sensitivity-current" data-mib={currentMark}
          onClick={event => showPreview(currentMark, event.currentTarget)}>预览当前值</button></>}
      </p>
      <AdapterCapacityPanel source={snapshot} nodes={rows} scope={scope} currentScratch={currentScratch}
        scratchInvalid={scratchInvalid} previewScratch={previewValue} contextKey={context} format={format} onSelect={onSelect}/>
      <p>以下为条件分析：同一暂存量用于每个切换，不改写当前输入。合成估算不代表实际硬件上限。</p>
      {error && <p className="ad-error" role="alert">暂存临界值无法计算：{error}</p>}
      {analysis && !error && <>
        <p>有效预算 <Amount field="budgetBytes" value={analysis.budgetBytes} format={format}/>；规则 {analysis.ruleId}。</p>
        {nodes?.length === 1 && <p>只有一个稳定节点；无切换，暂存不影响峰值。</p>}
        {bothStartOver && <p data-sensitivity-already-over=""><strong>两种顺序从 0 MiB 起均确定超限；仅调暂存无法使所选路径满足预算。</strong></p>}
        <OrderOverview analysis={analysis} boundaries={boundaries} onPreview={showPreview}/>
        {analysis.upperDifferenceMiB !== null && <p data-sensitivity-upper-difference={analysis.upperDifferenceMiB}>
          两种顺序的可行上限相差 {miBText(analysis.upperDifferenceMiB)}（先释放减先申请）。
          {TRANSITION_ORDERS.some(order => analysis.orders[order].domainLimited) && "仅比较当前输入域。"}
        </p>}
        <div className="ad-sensitivity-actions">
          <label className="ad-field">临时预览（MiB）<input data-field="sensitivityPreviewMiB" inputMode="numeric"
            value={draftText} aria-invalid={Boolean(draftText.trim()&&directPoint===null)}
            onChange={event=>setDraft({context,text:event.currentTarget.value})}
            onKeyDown={event=>{if(event.key==="Enter"&&directPoint!==null){event.preventDefault();submit.current?.click();}}}/></label>
          <button type="button" ref={submit} data-action="sensitivity-preview-mib" disabled={directPoint===null}
            onClick={event=>{if(directPoint!==null)showPreview(directPoint,event.currentTarget);}}>预览指定暂存量</button>
          {draftText.trim()&&directPoint===null&&<small>请输入 0–16,384 MiB 的整数。</small>}
        </div>
        <BudgetAxis analysis={analysis} current={currentMark} preview={previewValue} onPreview={showPreview}/>
        {TRANSITION_ORDERS.some(order => analysis.orders[order].dominance.length > 0) &&
          <Dominance analysis={analysis} onPreview={showPreview}/>}
        {preview && previewValue !== null && <section className="ad-sensitivity-preview" data-sensitivity-preview="" data-mib={previewValue}
          aria-label={"临时预览 " + miBText(previewValue)}>
          <h6 ref={heading} tabIndex={-1}>临时预览：{miBText(previewValue)}</h6>
          <p>范围：{scopeDescription}。关闭预览后仍保留当前输入。</p>
          <div className="ad-sensitivity-actions">
            <button type="button" data-action="sensitivity-preview-close" onClick={() => clearPreview(true)}>关闭预览</button>
            <StepButtons miB={previewValue} max={analysis.maxMiB} onPreview={showPreview}/>
          </div>
          <div className="ad-sensitivity-pair">{TRANSITION_ORDERS.map(order => (
            <div key={order} className="ad-sensitivity-card"><p><strong>{orders[order]}</strong></p>
              <PathEvidence result={preview} order={order} format={format} onSelect={onSelect}/>
            </div>
          ))}</div>
        </section>}
        <section aria-label="临界点账单">
          <h6>临界点账单 · 精确字节核对</h6>
          <div className="ad-sensitivity-pair">{TRANSITION_ORDERS.flatMap(order => {
            const data = analysis.orders[order];
            const points = [
              ["last-feasible", data.maxFeasibleMiB], ["first-over", data.minOverMiB],
              ["guaranteed-over", data.minOverMiB === data.guaranteedOverFromMiB ? null : data.guaranteedOverFromMiB],
            ] as const;
            return points.flatMap(([kind, miB]) => {
              const result = miB === null ? undefined : boundaries.get(miB);
              return result && miB !== null ? <section key={order + ":" + kind} className="ad-sensitivity-card"
                data-sensitivity-card={kind} data-order={order} data-mib={miB} aria-label={orders[order] + " · " + boundaryLabels[kind]}>
                <p><strong>{orders[order]} · {boundaryLabels[kind]}：{miBText(miB)}</strong></p>
                <p>范围：{scopeDescription}。</p>
                <PathEvidence result={result} order={order} format={format} onSelect={onSelect}/>
                <StepButtons miB={miB} max={analysis.maxMiB} onPreview={showPreview}/>
              </section> : [];
            });
          })}</div>
          {boundaries.size === 0 && <p>没有可证的临界点。仍可选择区间端点查看条件账单。</p>}
        </section>
      </>}
    </>}</div>
  </section>;
}
