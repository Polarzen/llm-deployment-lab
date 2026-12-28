import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { compareBalanceTiming, type BalanceRun, type ExpertShare } from "../src/expert-balance.ts";
import { locateRebalanceAsync, observeRebalanceAsync } from "../src/expert-rebalance.ts";
import {
  rebalanceColumns,
  type DecisionReason,
  type RebalanceBatch,
  type RebalanceColumn,
  type RebalanceComparison,
  type RebalancePolicy,
  type RebalanceRun,
} from "../src/expert-rebalance-types.ts";
import { explainWindowReplication, plannedHeat, replicaWeight, type ExpertCopy } from "../src/expert-replication.ts";
import type { ExpertPhase, ExpertTicket } from "../src/expert-types.ts";
import "./rebalance-results.css";

type Point = {column: RebalanceColumn; batch: number; step: number};
type Props = {comparison: RebalanceComparison; onPoint: (point: Point | null) => void};
type Coordinate = Pick<ExpertTicket, "request" | "token" | "layer" | "choice">;
type Observation = NonNullable<Awaited<ReturnType<typeof observeRebalanceAsync>>>;
type View = {column: RebalanceColumn; batch: number | null; step: number | null; target: Coordinate | null; phase: ExpertPhase};
type ReturnView = {view: View; coordinate: Coordinate | null; focus: HTMLElement; scroll: {element: HTMLElement; x: number; y: number}[]};
type Selection = {
  source: RebalanceComparison["source"];
  view: View;
  observed: {batch: RebalanceBatch; value: Observation} | null;
};
type Navigation = {
  locate?: boolean;
  trigger?: HTMLElement;
  prior?: ReturnView;
  coordinate?: Coordinate;
};
type ObservationJob = {focus: HTMLElement | null};

const labels: Record<RebalanceColumn, string> = {
  static: "静态", periodic: "固定周期", threshold: "失衡阈值", guarded: "阈值与冷却",
};
const reasons: Record<DecisionReason, string> = {
  end: "序列结束", static: "静态列只观察", invalid: "本批无有效样本",
  period: "还没到检查点", low: "本批未达到失衡阈值", streak: "连续超限次数不足",
  cooldown: "仍在冷却期", same: "候选与当前表相同", incomplete: "回测未完整交付",
  gain: "回测收益不足", approved: "已批准",
};
const phases = {
  idle: "空闲", common: "共享", dispatch: "分发", compute: "专家", combine: "回送", merge: "合并",
} as const;
const phaseOrder = ["idle", "common", "dispatch", "compute", "combine", "merge"] as const;
const coordinateOf = ({request, token, layer, choice}: Coordinate) => ({request, token, layer, choice});
const sameCoordinate = (a: Coordinate, b: Coordinate | null) =>
  b !== null && a.request === b.request && a.token === b.token && a.layer === b.layer && a.choice === b.choice;
const coordinateLabel = (c: Coordinate) => [c.request, c.token, c.layer, c.choice].join("/");
const number = new Intl.NumberFormat("en-US");
const fmt = (value: number | bigint) => number.format(value);
const signed = (value: number | bigint) => value > 0 ? "+" + fmt(value) : value < 0 ? "−" + fmt(-value) : fmt(value);
const stepText = (step: number | null) => step === null ? "—" : fmt(step);
const percent = (count: number, total: number) => total > 0 ? (100 * count / total).toLocaleString("en-US", {maximumFractionDigits: 4}) + "%" : "—";
const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
const copies = (values: readonly ExpertCopy[]) => values.map(({expert, rank}) => "E" + expert + "@R" + rank).join("、") || "无";
const hasCopy = (list: readonly ExpertCopy[], copy: ExpertCopy) => list.some(item => item.expert === copy.expert && item.rank === copy.rank);
const planReasons: Record<string, string> = {
  cold: "跳过窗口零热度专家", "all-ranks": "专家已覆盖全部卡",
  "resident-capacity": "候选卡常驻余量不足", "primary-resident-blocked": "主表无法驻留",
};
const copyKey = (copy: ExpertCopy) => copy.expert + "/" + copy.rank;
const unsigned = (text: string) => /^\d+$/.test(text) && Number.isSafeInteger(Number(text)) ? Number(text) : null;
const maxWork = (batch: RebalanceBatch) => Math.max(0, ...batch.work);
const imbalance = (batch: RebalanceBatch) => batch.valid && sum(batch.work) > 0 ? batch.work.length * maxWork(batch) / sum(batch.work) : null;

function Table({label, columns, children, testId}: {label: string; columns: ReactNode[]; children: ReactNode; testId?: string}) {
  return <div className="rb-scroll" role="region" aria-label={label} tabIndex={0}>
    <table data-testid={testId} aria-label={label}>
      <thead><tr>{columns.map((name, i) => <th key={i} scope="col">{name}</th>)}</tr></thead>
      <tbody>{children}</tbody>
    </table>
  </div>;
}

function failure(run: BalanceRun) {
  if (run.result.plan.blockers.length) return run.result.plan.blockers.join("；");
  return run.result.rows.filter(row => row.status !== "delivered").map(row =>
    row.id + " · " + (row.status === "rejected" ? "拒绝" : "中断") + (row.reason ? " · " + row.reason : "")
  ).join("；") || "无完整交付样本";
}

function actualStep(batch: RebalanceBatch) {
  return batch.valid ? batch.run.result.lastDelivery : null;
}

function footprint(run: BalanceRun) {
  const values = run.result.ranks;
  if (values.length === 0) return "—";
  const peak = [...values].sort((a, b) => b.peak - a.peak || a.peakStep - b.peakStep || a.peakOrder - b.peakOrder || a.rank - b.rank)[0];
  return "R" + peak.rank + " · " + fmt(peak.peak) + " B @ " + fmt(peak.peakStep);
}

// Only the two-card, two-hot-expert teaching fixtures have an unambiguous target table.
// This retrospective view never supplies targets to the simulator.
function Adaptation({comparison}: {comparison: RebalanceComparison}) {
  const { source, runs } = comparison;
  const { settings } = source.base.source;
  if (settings.members.length !== 2 || source.base.budget !== 2) return null;
  const segments: {id: string; first: number; last: number; experts: number[]}[] = [];
  for (const [index,id] of source.sequence.entries()) {
    const previous = segments.at(-1);
    if (previous?.id === id) { previous.last = index; continue; }
    const template = source.templates.find(item => item.id === id);
    if (!template || template.overrides.length || template.offline.length) return null;
    const experts = template.requests[0].choices.map(choice => choice.expert);
    if (experts.length !== 2 || !template.requests.every(row =>
      row.choices.every((choice,i) => choice.expert === experts[i]))) return null;
    segments.push({id,first:index,last:index,experts});
  }
  if (segments.length < 2) return null;
  return <details className="rb-box" data-testid="rb-adaptation">
    <summary>分段复盘 · 各策略首次适应的批号</summary>
    <p>此处用双卡样例的目标布局作事后对照。两位热点专家均已在另一张卡上有额外份时，记为首次适应。初始表匹配也计入。</p>
    <Table label="热点片段首次适应" testId="rb-adaptation-table" columns={["批次","模板","目标专家",...runs.map(run=>labels[run.column])]}>
      {segments.map(({first,last,id,experts}) => <tr key={first}>
        <th scope="row">{first + 1}–{last + 1}</th><td>{id}</td><td>{experts.map(e=>"E"+e).join("、")}</td>
        {runs.map(run => <td key={run.column}>{run.batches.slice(first,last + 1).find(batch =>
          experts.every(e => batch.run.layout.copies.some(copy => copy.expert === e)))?.index ?? "未适应"}</td>)}
      </tr>)}
    </Table>
  </details>;
}

function Overview({runs, batch, settledThrough, complete, column, choose}: {
  runs: RebalanceRun[]; batch: number; settledThrough: number; complete: boolean; column: RebalanceColumn;
  choose: (column: RebalanceColumn, trigger: HTMLElement) => void;
}) {
  const staticRun = runs.find(run => run.column === "static");
  const staticTotal = complete ? staticRun?.total ?? null : null;
  const totals = complete ? runs.flatMap(run => run.total === null ? [] : [run.total]) : [];
  return <section className="rb-box" aria-label="四列比较">
    <h3>四列比较</h3>
    <div className="rb-overview" data-testid="rb-overview">
      {rebalanceColumns.map(key => {
        const run = runs.find(item => item.column === key);
        const current = run?.batches[batch - 1];
        const visible = run?.batches.slice(0, settledThrough) ?? [];
        const settled = current !== undefined && batch <= settledThrough;
        const total = complete ? run?.total ?? null : null;
        const gain = total === null || staticTotal === null ? null : staticTotal - total;
        const changes = visible.filter(b => b.reason === "approved");
        const weight = current ? replicaWeight(current.source.source) : 0n;
        const added = BigInt(sum(changes.map(b => b.added.length))) * weight;
        const removed = BigInt(sum(changes.map(b => b.removed.length))) * weight;
        const outcomes = visible.map((b, i) => {
          const other = staticRun?.batches[i];
          const base = other ? actualStep(other) : null;
          const then = actualStep(b);
          return base === null || then === null ? null : Math.sign(base - then);
        });
        const extra = visible.filter(b => b.valid).flatMap(b => b.run.shares.filter(s => !s.primary));
        const invalid = visible.filter(b => !b.valid).map(b => b.index);
        const firstInvalid = visible.findIndex(b => !b.valid);
        const prefix = firstInvalid < 0 ? visible : visible.slice(0, firstInvalid);
        const sent = sum(visible.map(b => b.run.result.sent));
        const waiting = sum(visible.flatMap(b => b.run.result.directions.map(d => d.queued)));
        const ranked = total !== null ? 1 + totals.filter(value => value < total).length : null;
        return <article key={key} data-active={column === key} data-testid={"rb-overview-" + key}>
          <button type="button" data-testid={"rb-column-" + key} aria-pressed={column === key} onClick={e => choose(key, e.currentTarget)}>
            {labels[key]}
          </button>
          <p className="rb-total" data-testid={"rb-total-" + key}>{complete ? total === null ? "不可排名" : fmt(total) + " 步" : "前缀 " + fmt(sum(prefix.map(b => actualStep(b) ?? 0))) + " 步"}</p>
          <dl>
            <div><dt>本批耗时 / 首峰</dt><dd>{settled ? (actualStep(current) === null ? "不完整" : fmt(actualStep(current)!) + " 步") + " / " + footprint(current.run) : "待结算"}</dd></div>
            <div><dt>本批决定 / 失衡</dt><dd>{settled ? reasons[current.reason] + " / " + (imbalance(current)?.toFixed(4) ?? "不适用") : "待结算"}</dd></div>
            <div><dt>本批实发 / 包</dt><dd>{settled && current.run.result.end !== null ? fmt(current.run.result.sent) + " B / " + fmt(current.run.result.messages) : settled ? "预检阻断" : "待结算"}</dd></div>
            <div><dt>批准 / 权重增删</dt><dd>{changes.length} 次 · +{fmt(added)} B / −{fmt(removed)} B</dd></div>
            <div><dt>累计实发 / 方向等待</dt><dd>{fmt(sent)} B / {fmt(waiting)} 步</dd></div>
            <div><dt>额外份闲置率</dt><dd>{percent(extra.filter(s => s.assigned === 0).length, extra.length)}</dd></div>
            <div><dt>改善 / 持平 / 退化 / 不可比</dt><dd>{[1, 0, -1, null].map(value => outcomes.filter(outcome => outcome === value).length).join(" / ")}</dd></div>
            {invalid.length > 0 && <div><dt>无效批</dt><dd>{invalid.join("、")}</dd></div>}
            {complete && <><div><dt>排名 / 相对静态节省</dt><dd>{ranked ?? "—"} / {gain === null ? "不可比" : signed(gain) + " 步"}</dd></div>
              <div><dt>可容忍的总额外开销</dt><dd>{gain !== null && gain > 0 && changes.length > 0 ? "小于 " + fmt(gain) + " 步；每次最多 " + fmt(Math.floor((gain - 1) / changes.length)) + " 步" : "不适用"}</dd></div></>}
          </dl>
        </article>;
      })}
    </div>
  </section>;
}

function Contribution({batch, expert, trace}: {
  batch: RebalanceBatch; expert: number; trace: (coordinate: Coordinate, trigger: HTMLElement) => void;
}) {
  const {requests, layers, overrides} = batch.source.source.settings;
  const mapped = useMemo(() => new Map(overrides.map(o => [[o.request, o.token, o.layer].join("/"), o.choices])), [overrides]);
  const [request, setRequest] = useState(requests[0]?.id ?? "");
  const [token, setToken] = useState(1);
  const row = requests.find(r => r.id === request) ?? requests[0];
  const facts = batch.run.result.rows.find(r => r.id === row?.id);
  if (!row) return null;
  const selectedToken = Math.min(token, row.outputTokens);
  const output = facts?.outputs[selectedToken - 1];
  const contributions = layers.flatMap(layer =>
    (mapped.get([row.id, selectedToken, layer].join("/")) ?? row.choices).flatMap((choice, i) =>
      choice.expert === expert ? [{request: row.id, token: selectedToken, layer, choice: i + 1}] : []
    )
  );
  return <div className="rb-stack" data-testid="rb-contributions">
    <div className="rb-controls">
      <label>贡献请求<select data-testid="rb-contribution-request" value={row.id} onChange={e => { setRequest(e.target.value); setToken(1); }}>
        {requests.map(r => <option key={r.id}>{r.id}</option>)}
      </select></label>
      <label>输出位置<select data-testid="rb-contribution-token" value={selectedToken} onChange={e => setToken(Number(e.target.value))}>
        {Array.from({length: row.outputTokens}, (_, i) => <option key={i}>{i + 1}</option>)}
      </select></label>
    </div>
    <p>E{expert} 在 {row.id}/{selectedToken} 的脚本选择 {fmt(contributions.length)} 份 · {output === undefined ? "未交付" : "已在步 " + fmt(output) + " 交付"} · {batch.valid ? "属于有效批样本" : "整批从窗口排除"}</p>
    {contributions.length > 0 && <Table label="逐层贡献" columns={["请求/位置/层/选择", "交付贡献", "原始选择"]}>
      {contributions.map(c => <tr key={coordinateLabel(c)}><th scope="row">{coordinateLabel(c)}</th>
        <td>{output === undefined ? 0 : 1}</td><td><button type="button" data-testid={"rb-contribution-" + coordinateLabel(c)} onClick={e => trace(c, e.currentTarget)}>定位执行</button></td></tr>)}
    </Table>}
  </div>;
}

function WindowDetails({batch, previous, run, policy, expert, setExpert, go, trace}: {
  batch: RebalanceBatch; previous: RebalanceBatch | undefined; run: RebalanceRun; policy: RebalancePolicy;
  expert: number; setExpert: (expert: number) => void;
  go: (batch: number, trigger: HTMLElement) => void;
  trace: (coordinate: Coordinate, trigger: HTMLElement) => void;
}) {
  const first = Math.max(1, batch.index - policy.window + 1);
  const departed = first > 1 ? run.batches[first - 2] : undefined;
  const members = run.batches.slice(first - 1, batch.index);
  const total = sum(batch.counts);
  const prevTotal = previous ? sum(previous.counts) : 0;
  const drift = total > 0 && previous && prevTotal > 0 ?
    batch.counts.reduce((n, count, e) => n + Math.abs(count / total - previous.counts[e] / prevTotal), 0) / 2 : null;
  const heat = batch.counts.map((count, e) => ({count, e})).sort((a, b) => b.count - a.count || a.e - b.e);
  return <section className="rb-box" data-testid="rb-window-stats" aria-label="滚动窗口">
    <h3>滚动窗口</h3>
    <p data-testid="rb-window-summary">批次 {first}–{batch.index} · 有效样本 {batch.validSamples}/{members.length} · 合计 {fmt(total)} · {total === 0 ? "无热点" : "相邻窗口变化 " + (drift === null ? "不适用" : percent(drift, 1))}</p>
    <p data-testid="rb-window-movement">入窗第 {batch.index} 批 {batch.valid ? fmt(sum(batch.heat)) + " 份" : "无有效样本（窗口贡献 0）"} · 出窗 {departed ? "第 " + departed.index + " 批 " + fmt(departed.valid ? sum(departed.heat) : 0) + " 份" : "无"}</p>
    <div className="rb-controls"><label>追踪专家<select data-testid="rb-window-expert" value={expert} onChange={e => setExpert(Number(e.target.value))}>{batch.counts.map((_, e) => <option key={e} value={e}>E{e}</option>)}</select></label></div>
    <Table label="逻辑专家热度" testId="rb-heat" columns={["专家", "Q", "占比", "入窗", "出窗", "变化"]}>
      {heat.map(({count, e}, i) => {
        const tied = count > 0 && (heat[i - 1]?.count === count || heat[i + 1]?.count === count);
        const enter = batch.valid ? batch.heat[e] : 0;
        const exit = departed?.valid ? departed.heat[e] : 0;
        return <tr key={e} data-selected={e === expert} data-testid={"rb-heat-" + e}>
          <th scope="row"><button type="button" aria-pressed={e === expert} onClick={() => setExpert(e)}>E{e}</button></th>
          <td>{fmt(count)}{tied && " · 并列"}</td><td>{percent(count, total)}</td><td>{fmt(enter)}</td><td>{fmt(exit)}</td><td>{signed(enter - exit)}</td>
        </tr>;
      })}
    </Table>
    <Table label={"E" + expert + " 的窗口来源"} testId="rb-window-sources" columns={["批次 / 模板", "窗口关系", "实绩 / 样本贡献", "观察"]}>
      {(departed ? [departed, ...members] : members).map(item => <tr key={item.index}>
        <th scope="row">第 {item.index} 批 · {item.template}</th><td>{item === departed ? "出窗" : item === batch ? "新入窗" : "保留"}</td>
        <td>{fmt(item.heat[expert])} / {item.valid ? fmt(item.heat[expert]) : "0（无有效样本）"}</td>
        <td>{item !== batch && <button type="button" data-testid={"rb-window-source-" + item.index} onClick={e => go(item.index, e.currentTarget)}>追踪第 {item.index} 批</button>}</td>
      </tr>)}
    </Table>
    <details data-testid="rb-contribution-details"><summary>第 {batch.index} 批 E{expert} 的请求与逐层贡献</summary><Contribution batch={batch} expert={expert} trace={trace}/></details>
  </section>;
}

function StageDifference({from, to}: {from: BalanceRun; to: BalanceRun}) {
  const result = compareBalanceTiming(from, to);
  if (!result.comparable) return null;
  return <Table label="墙钟差额（新表减对照表）" columns={["空闲", "共享", "分发", "专家", "回送", "合并", "总步", "实发 B", "包"]}>
    <tr>{phaseOrder.map(phase => <td key={phase}>{signed(result.deltas[phase])}</td>)}
      <td>{signed(result.elapsed!)}</td><td>{signed(result.bytes)}</td><td>{signed(result.packets)}</td></tr>
  </Table>;
}

function CandidateScores({batch}: {batch: RebalanceBatch}) {
  const [pick, setPick] = useState(0);
  const decisions = batch.candidate?.decisions ?? [];
  const index = Math.min(pick, decisions.length - 1);
  const detail = useMemo(() => index < 0 ? [] :
    explainWindowReplication(batch.source.source, batch.source.budget, batch.counts, index), [batch, index]);
  if (decisions.length === 0) return null;
  const skip = {cold: "窗口零热度", "already-hosted": "已持有", "resident-capacity": "常驻余量不足"};
  return <div className="rb-stack">
    <label>规划步骤<select data-testid="rb-placement-step" value={index} onChange={e => setPick(Number(e.target.value))}>
      {decisions.map((d, i) => <option key={i} value={i}>{i + 1}. E{d.expert}@R{d.rank} · {d.numerator}/{d.denominator}</option>)}
    </select></label>
    <p>从主表起步 · 最大化 Q/[n×(n+1)]，同分选较小专家号 · 可容纳卡按持有数、Rank 升序</p>
    <Table label="候选整数评分与选址" testId="rb-placement-scores" columns={["专家", "整数评分", "已持有", "可选 Rank", "逐卡常驻余量和原因"]}>
      {detail.map(row => <tr key={row.expert} data-selected={row.chosen}>
        <th scope="row">E{row.expert}</th><td>{row.numerator}/{row.denominator} {row.chosen ? "胜出" : row.tied ? "同分" : ""}</td>
        <td>{row.holders.map(rank => "R" + rank).join("、")}</td><td>{row.candidateRank === null ? "无" : "R" + row.candidateRank}</td>
        <td>{row.destinations.map(d => <div key={d.rank}>R{d.rank} · 持有 {d.held} · {fmt(BigInt(d.free))} B · {d.reason ? skip[d.reason] : "加入后 " + fmt(BigInt(d.after)) + " B"}</div>)}</td>
      </tr>)}
    </Table>
  </div>;
}

function Decision({batch, previous, column, policy, lastApproval, canNext, goto, goApplied}: {
  batch: RebalanceBatch; previous: RebalanceBatch | undefined; column: RebalanceColumn; policy: RebalancePolicy;
  lastApproval: number | null; canNext: boolean;
  goto: (batch: number, trigger: HTMLElement) => void; goApplied: (batch: number, trigger: HTMLElement) => void;
}) {
  const [explaining, setExplaining] = useState(false);
  const elapsed = actualStep(batch);
  const kept = batch.run.layout.copies.filter(copy => hasCopy(batch.candidate?.copies ?? [], copy));
  const weight = replicaWeight(batch.source.source);
  const checkpoints = batch.index % policy.period === 0;
  const streakBefore = column === "guarded" && previous?.reason === "approved" ? 0 : previous?.streak ?? 0;
  const steps: {text: string; stop?: DecisionReason}[] = [
    {text: "结算当前批、更新独立窗口和门槛状态"},
    {text: batch.reason === "end" ? "序列结束" : "序列还有下一批", stop: "end"},
    {text: column === "static" ? "静态列只观察" : "当前列允许重新评估", stop: "static"},
    {text: batch.valid ? "本批样本有效" : "本批无有效样本", stop: "invalid"},
  ];
  if (column === "periodic") steps.push({text: "绝对批号 " + batch.index + " mod " + policy.period + " = " + (batch.index % policy.period), stop: "period"});
  if (column === "threshold" || column === "guarded") steps.push({text: batch.high ? "当前失衡达到门槛" : "当前失衡未达到门槛", stop: "low"});
  if (column === "guarded") {
    steps.push({text: "连续计数 " + batch.streak + " / " + policy.consecutive, stop: "streak"});
    steps.push({text: batch.remaining > 0 ? "仍处于冷却中" : "冷却许可", stop: "cooldown"});
  }
  steps.push({text: batch.reason === "same" ? "规范化候选与当前表相同" : "评估窗口候选及表差异", stop: "same"});
  steps.push({text: batch.reason === "incomplete" ? "候选回测未完整执行" : "候选回测完整执行", stop: "incomplete"});
  if (column === "guarded") steps.push({text: batch.reason === "gain" ? "回测收益条件未通过" : "回测收益通过保护门槛", stop: "gain"});
  steps.push({text: "批准不同布局，于下一批开始生效", stop: "approved"});
  const finalCheck = steps.findIndex(check => check.stop === batch.reason);
  return <section className="rb-box rb-stack" aria-label="决定与回测">
    <h3>决定与回测</h3>
    <p className="rb-status" data-testid="rb-decision">第 {batch.index} 批 · {labels[column]} · {reasons[batch.reason]}{batch.reason === "approved" && " · 第 " + (batch.index + 1) + " 批生效"}</p>
    <p>绝对周期 {batch.index} mod {policy.period} = {batch.index % policy.period}（{checkpoints ? "检查点" : "非检查点"}） · 失衡{batch.high ? "命中" : "未命中"} · 连续 {streakBefore} → {batch.streak} / {policy.consecutive}</p>
    {column === "guarded" && <p data-testid="rb-cooldown-status">
      冷却剩余 {batch.remaining} 个边界（含当前） · {lastApproval === null ? "此前无批准" : policy.cooldown === 0 ?
        "上次批准边界 " + lastApproval + "，冷却长度为 0" :
        "上次批准边界 " + lastApproval + "，限制边界 " + (lastApproval + 1) + "–" + (lastApproval + policy.cooldown)}
    </p>}
    <details data-testid="rb-why" onToggle={e => setExplaining(e.currentTarget.open)}>
      <summary>为什么是这一步</summary>
      <ol>{steps.map(({text}, i) => <li key={i}>{i > finalCheck ? "跳过" : i === finalCheck ? "主理由" : "经过"} · {text}</li>)}</ol>
      {batch.candidate && <>
        <p>规划保留 {batch.candidate.unused} 个预算名额 · {batch.candidate.reasons.map(reason => planReasons[reason] ?? reason).join("、") || "已按预算完成"}</p>
        {explaining && <CandidateScores key={batch.index} batch={batch}/>}
      </>}
    </details>
    <p>本批实际额外表：{copies(batch.run.layout.copies)}</p>
    {batch.candidate && <div data-testid="rb-bill" className="rb-stack">
      <p>候选额外表：{copies(batch.candidate.copies)}</p>
      <Table label="调整账单" columns={["差异", "额外份", "份数", "字节 B"]}>
        <tr><th scope="row">新增</th><td>{copies(batch.added)}</td><td>{batch.added.length}</td><td>{fmt(BigInt(batch.added.length) * weight)}</td></tr>
        <tr><th scope="row">移除</th><td>{copies(batch.removed)}</td><td>{batch.removed.length}</td><td>{fmt(BigInt(batch.removed.length) * weight)}</td></tr>
        <tr><th scope="row">保留</th><td>{copies(kept)}</td><td>{kept.length}</td><td>{fmt(BigInt(kept.length) * weight)}</td></tr>
        <tr><th scope="row">净变化</th><td>{batch.reason === "approved" ? "已批准" : "候选差异"}</td><td>{signed(batch.added.length - batch.removed.length)}</td><td>{signed(BigInt(batch.added.length - batch.removed.length) * weight)}</td></tr>
      </Table>
      <p>批间零成本替换假设。未计权重搬运、双份峰值和停机。</p>
    </div>}
    <p data-testid="rb-backtest">
      {batch.trial ? "同批回测 · 旧表 " + stepText(elapsed) + " 步 · 候选 " +
        (batch.saving === null || elapsed === null ? "不可比 · " + failure(batch.trial) :
          fmt(elapsed - batch.saving) + " 步 · 节省 " + signed(batch.saving) + " 步（" + percent(batch.saving, elapsed) + "）") :
        "跳过回测 · " + reasons[batch.reason]}
    </p>
    {column === "guarded" && batch.saving !== null && elapsed !== null && <p>
      保护门槛 {policy.minGain} 基点 · S&gt;0 {batch.saving > 0 ? "通过" : "未通过"} · 10,000×S≥μ×T旧：{fmt(10000n * BigInt(batch.saving))} ≥ {fmt(BigInt(policy.minGain) * BigInt(elapsed))} {10000n * BigInt(batch.saving) >= BigInt(policy.minGain) * BigInt(elapsed) ? "成立" : "不成立"}
    </p>}
    {batch.trial && batch.saving !== null && <details><summary>回测阶段与通信差额</summary><StageDifference from={batch.run} to={batch.trial}/></details>}
    {batch.reason === "approved" && <div className="rb-controls">
      <button type="button" data-testid="rb-apply-next" disabled={!canNext} onClick={e => goApplied(batch.index + 1, e.currentTarget)}>查看第 {batch.index + 1} 批生效</button>
      <small>事后评价在第 {batch.index + 1} 批终结后可用。</small>
    </div>}
    {batch.retained && <div className="rb-stack" data-testid="rb-after">
      <p className="rb-status">第 {batch.index - 1} 批批准的调整 · 第 {batch.index} 批事后节省 {batch.realized === null ? "不可比" : signed(batch.realized) + " 步"}</p>
      <p>实际 {elapsed === null ? failure(batch.run) : fmt(elapsed) + " 步"} · 沿用旧表 {batch.realized === null ?
        batch.retained.result.lastDelivery === null || batch.retained.result.rows.some(row => row.status !== "delivered") ? failure(batch.retained) : fmt(batch.retained.result.lastDelivery) + " 步" :
        fmt(elapsed! + batch.realized) + " 步"}</p>
      {batch.realized !== null && <details><summary>事后阶段与通信差额</summary><StageDifference from={batch.retained} to={batch.run}/></details>}
      <button type="button" data-testid="rb-return-approval" onClick={e => goto(batch.index - 1, e.currentTarget)}>追踪决定依据</button>
    </div>}
  </section>;
}

function Layout({batch, previous, tracePeak}: {
  batch: RebalanceBatch; previous: RebalanceBatch | undefined;
  tracePeak: ((step: number, trigger: HTMLElement) => void) | null;
}) {
  return <details className="rb-box" data-testid="rb-layout">
    <summary>当前驻留表{tracePeak && "、首峰与活动请求"}</summary>
    <p>{batch.run.result.plan.blockers.length ? "预检阻断，以下为计划表。 " : ""}布局来源：{batch.index === 1 ? "显式初始表" : previous?.reason === "approved" ? "边界 " + previous.index + " 批准" : "沿用上一批"}</p>
    <Table label="实际布局和卡首峰" columns={["卡", "主份", "额外份", "权重 + 交换区 / 可用 B", ...(tracePeak ? ["首峰 B / 局部步", "首峰活动请求"] : [])]}>
      {batch.run.result.plan.cards.map(card => {
        const peak = tracePeak ? batch.run.result.ranks.find(r => r.rank === card.rank) : undefined;
        return <tr key={card.rank}><th scope="row">R{card.rank} · {card.node}/{card.gpu}</th>
          <td>{card.experts.filter(e => batch.run.layout.primary[e] === card.rank).map(e => "E" + e).join("、") || "无"}</td>
          <td>{copies(batch.run.layout.copies.filter(c => c.rank === card.rank))}</td>
          <td>{fmt(card.weight)} + {fmt(card.buffer)} / {fmt(card.available)}</td>
          {tracePeak && <><td>{peak && <button type="button" data-testid={"rb-peak-" + card.rank} onClick={e => tracePeak(peak.peakStep, e.currentTarget)}>{fmt(peak.peak)} @ {fmt(peak.peakStep)}</button>}</td>
            <td>{peak?.peakRequests.join("、") || "无"}</td></>}
        </tr>;
      })}
    </Table>
  </details>;
}

function BatchFacts({batch, policy, shares, complete, expert, setExpert}: {
  batch: RebalanceBatch; policy: RebalancePolicy; shares: ExpertShare[] | null; complete: boolean;
  expert: number; setExpert: (value: number) => void;
}) {
  const source = batch.source.source;
  const planned = useMemo(() => plannedHeat(source).counts, [source]);
  const result = batch.run.result;
  const cols = ["分派", "完成", "交付"];
  const counts = (rows: ExpertShare[]) => [sum(rows.map(s => s.assigned)), sum(rows.map(s => s.computed)), sum(rows.map(s => s.delivered))];
  const show = (values: number[]) => values.map((value, index) => <td key={index}>{shares ? fmt(value) : "—"}</td>);
  const peak = complete && batch.valid ? batch.run.peakImbalance : undefined;
  const max = maxWork(batch);
  const workTotal = sum(batch.work);
  const cross = 10000n * BigInt(batch.work.length) * BigInt(max) - BigInt(policy.threshold) * BigInt(workTotal);
  return <section className="rb-box rb-stack" aria-label="本批实绩">
    <h3>本批实绩</h3>
    {complete && <p data-testid="rb-batch-status" role={batch.valid ? undefined : "status"}>{batch.valid ? "有效样本" : "无有效样本 · " + failure(batch.run)}</p>}
    <p data-testid="rb-service-total">计划 {fmt(sum(planned))} · {shares ? counts(shares).map((value, i) => cols[i] + " " + fmt(value)).join(" · ") : "累计量待结算"}</p>
    {complete && <p data-testid="rb-imbalance">
      {batch.valid && workTotal > 0 ? "I = " + fmt(batch.work.length) + "×" + fmt(max) + "/" + fmt(workTotal) + " = " + imbalance(batch)!.toFixed(4) +
        " · 最高工作量 " + batch.work.flatMap((work, rank) => work === max ? ["R" + rank] : []).join("、") +
        " · 交叉乘差 " + signed(cross) + " · " + (batch.high ? "命中" : "未命中") : "I 不适用"}
      {" · θ " + policy.threshold + " 基点 · " + (policy.threshold > batch.work.length * 10000 ? "该卡数下不会触发" : (policy.threshold / 10000).toFixed(4) + " 倍")}
    </p>}
    {peak && <p data-testid="rb-layer-peak">最失衡单层首次出现于局部步 {fmt(peak.step)} · 第 {peak.layer} 层 · 各卡工作量 {peak.work.map(fmt).join(" / ")} · 单层失衡 {(peak.work.length * Math.max(...peak.work) / sum(peak.work)).toFixed(4)}。触发条件只用整批工作量。</p>}
    <details data-testid="rb-services"><summary>逻辑专家、卡负载与物理份</summary>
      <Table label="按逻辑专家" testId="rb-logical" columns={["专家", "计划", ...cols]}>
        {planned.map((value, e) => <tr key={e} data-selected={expert === e}>
          <th scope="row"><button type="button" aria-pressed={expert === e} onClick={() => setExpert(e)}>E{e}</button></th><td>{fmt(value)}</td>
          {show(counts(shares?.filter(s => s.expert === e) ?? []))}
        </tr>)}
      </Table>
      <Table label="各卡实际工作量" testId="rb-work" columns={["卡", ...cols, "倍率", "专家工作量"]}>
        {source.settings.members.map((m, rank) => {
          const count = counts(shares?.filter(s => s.rank === rank) ?? []);
          return <tr key={rank}><th scope="row">R{rank}</th>{show(count)}<td>{m.multiplier}</td>
            <td>{shares ? fmt(count[1] * source.settings.compute * m.multiplier) : "—"}</td></tr>;
        })}
      </Table>
      {shares && <Table label="物理份" testId="rb-shares" columns={["专家", "Rank", "类型", ...cols]}>
        {shares.map(s => <tr key={copyKey(s)} data-selected={expert === s.expert}>
          <th scope="row"><button type="button" aria-pressed={expert === s.expert} onClick={() => setExpert(s.expert)}>E{s.expert}</button></th>
          <td>R{s.rank}</td><td>{s.primary ? "主份" : "额外"}</td><td>{fmt(s.assigned)}</td><td>{fmt(s.computed)}</td><td>{fmt(s.delivered)}</td>
        </tr>)}
      </Table>}
    </details>
    {complete && result.end !== null && <details data-testid="rb-actual"><summary>实际交付、阶段及方向汇总</summary>
      <p>最后交付 {stepText(result.lastDelivery)} · 服务停止 {stepText(result.landmarks.fault)} · 全部终结 {stepText(result.end)} · 实发 {fmt(result.sent)} B · 跨机 {fmt(result.remote)} B</p>
      <Table label="实际阶段墙钟" columns={phaseOrder.map(phase => phases[phase])}>
        <tr>{phaseOrder.map(phase => <td key={phase}>{fmt(result.times[phase])}</td>)}</tr>
      </Table>
      <Table label="实际请求终态" columns={["请求", "到达 / 获准 / 终结", "交付位置", "终态"]}>
        {result.rows.map(row => <tr key={row.id}><th scope="row">{row.id}</th>
          <td>{fmt(row.arrival)} / {stepText(row.start)} / {fmt(row.end)}</td>
          <td>{row.outputs.map((step, i) => (i + 1) + "@" + fmt(step)).join("、") || "无"}</td>
          <td>{row.status === "delivered" ? "交付" : row.status === "rejected" ? "拒绝" : "中断"} {row.reason}</td></tr>)}
      </Table>
      <Table label="实际方向统计" testId="rb-directions" columns={["阶段", "方向", "实发 B", "忙 / 排队步", "启动 / 完整包"]}>
        {result.directions.map(d => <tr key={d.phase + "/" + d.direction}><th scope="row">{phases[d.phase]}</th>
          <td>{d.direction}</td><td>{fmt(d.sent)}</td><td>{fmt(d.busy)} / {fmt(d.queued)}</td><td>{fmt(d.messages)} / {fmt(d.completed)}</td></tr>)}
      </Table>
    </details>}
  </section>;
}

function Matrix({matrix}: {matrix: number[][]}) {
  return <Table label="本层分发方向矩阵（行是归属，列是执行）" testId="rb-matrix" columns={["归属 / 执行", ...matrix.map((_, rank) => "R" + rank)]}>
    {matrix.map((row, rank) => <tr key={rank}><th scope="row">R{rank}</th>{row.map((n, to) => <td key={to}>{n}</td>)}</tr>)}
  </Table>;
}

function ObservedLayer({observation, target, choose, packetStage}: {
  observation: Observation; target: Coordinate | null;
  choose: (coordinate: Coordinate) => void;
  packetStage: (phase: ExpertPhase, trigger: HTMLElement) => void;
}) {
  const selected = observation.decisions.find(decision => sameCoordinate(decision.ticket, target));
  const ticket = selected?.ticket;
  const related = ticket === undefined ? [] : observation.messages.flatMap((message, index) =>
    message.tickets.some(i => sameCoordinate(observation.tickets[i], ticket)) ? [{message, index}] : []);
  return <div className="rb-stack">
    <p className="rb-status" data-testid="rb-observation">局部步 {fmt(observation.step)} · 轮 {observation.round ?? "—"} · 层 {observation.layer ?? "—"} · {observation.phase ? phases[observation.phase] : "空闲或已终结"}</p>
    {observation.decisions.length > 0 && <>
      {ticket && <div className="rb-callout rb-stack" data-testid="rb-choice-detail">
        <p>{coordinateLabel(ticket)} · E{ticket.expert} · 权重 {ticket.weight} · 归属 R{ticket.home} · 主份 R{selected.primary} · 胜者 R{ticket.owner}</p>
        <p>{ticket.owner === ticket.home ? "本地计算并归位" : "分发至 R" + ticket.owner + "，回送至 R" + ticket.home}</p>
        <Table label="所选条目的可达持有者和前缀" testId="rb-candidates" columns={["持有卡", "前缀 u", "预计计算", "排序键", "可达性 / 胜者"]}>
          {selected.candidates.map(c => <tr key={c.rank} data-selected={c.rank === ticket.owner}>
            <th scope="row">R{c.rank} · {c.primary ? "主份" : "额外"}</th><td>{c.prefix}</td><td>{fmt(c.projected)}</td><td>{c.key.join(" / ")}</td>
            <td>{c.missing.length ? c.missing.map(phase => "缺" + phases[phase]).join("、") : c.rank === ticket.owner ? "双向可达 · 胜出" : "双向可达"}</td>
          </tr>)}
        </Table>
        {ticket.owner !== ticket.home && <>
          <p>对应包：{related.map(({message, index}) =>
            "#" + (index + 1) + " " + phases[message.phase] + " R" + message.sender + "→R" + message.receiver
          ).join("、") || "该阶段尚未生成"}</p>
          <div className="rb-controls">
            <button type="button" data-testid="rb-trace-dispatch" onClick={e => packetStage("dispatch", e.currentTarget)}>定位分发</button>
            <button type="button" data-testid="rb-trace-combine" onClick={e => packetStage("combine", e.currentTarget)}>定位回送</button>
            <button type="button" data-testid="rb-trace-merge" onClick={e => packetStage("merge", e.currentTarget)}>定位归位</button>
          </div>
        </>}
      </div>}
      <details open><summary>本层实际选择</summary>
        <Table label="本层可见选择" testId="rb-decisions" columns={["请求/位置/层/选择", "专家 / 权重", "归属 / 主份 / 胜者", "可达持有数"]}>
          {observation.decisions.map(({ticket: item, primary, candidates}) => <tr key={coordinateLabel(item)} data-selected={sameCoordinate(item, target)}>
            <th scope="row"><button type="button" aria-pressed={sameCoordinate(item, target)} onClick={() => choose(coordinateOf(item))}>{coordinateLabel(item)}</button></th>
            <td>E{item.expert} / {item.weight}</td><td>R{item.home} / R{primary} / R{item.owner}</td>
            <td>{candidates.filter(c => c.missing.length === 0).length}</td>
          </tr>)}
        </Table>
      </details>
    </>}
    {observation.matrix.length > 0 && <details data-testid="rb-matrix-details"><summary>方向矩阵与逐包账单</summary>
      <Matrix matrix={observation.matrix}/>
      <Table label="本层分发与回送包" testId="rb-packets" columns={["包 / 阶段", "方向", "就绪 / 开始 / 结束", "实发 / 计划 B", "前驱与逻辑条目"]}>
        {observation.messages.map((m, i) => <tr key={i} data-selected={related.some(item => item.index === i)}>
          <th scope="row">#{i + 1} · {phases[m.phase]}</th><td>R{m.sender}→R{m.receiver}<br/>{m.direction}</td>
          <td>{fmt(m.ready)} / {stepText(m.start)} / {stepText(m.end)} · {m.start === null ? "待开始" : "等待 " + fmt(m.start - m.ready) + " 步"} · {m.complete ? "完整" : "未完整"}</td>
          <td>{fmt(m.sent)} / {fmt(m.bytes)}</td>
          <td>前驱 {m.previous === null ? "无" : "#" + (m.previous + 1)} · <span className="rb-tickets">
            {m.tickets.map(n => {
              const t = observation.tickets[n];
              return <button type="button" key={n} aria-pressed={sameCoordinate(t, target)} onClick={() => choose(coordinateOf(t))}>{coordinateLabel(t)}</button>;
            })}
          </span></td>
        </tr>)}
      </Table>
    </details>}
    <details><summary>事件、队列和归位</summary>
      <p>活动 {observation.active.map(a => a.request + "/" + a.token).join("、") || "无"}</p>
      <p>准入队列 {observation.entry.map(row => row.request + "（" + row.reason + "）").join("、") || "无"}</p>
      <p>已终结 {observation.terminals.map(row => row.request + "@" + fmt(row.step) + " · " +
        (row.status === "delivered" ? "交付" : row.status === "rejected" ? "拒绝" : "中断")).join("、") || "无"}</p>
      <p>各卡专家计算顺序 {observation.execution.map((indices, rank) =>
        "R" + rank + "：" + (indices.map(index => coordinateLabel(observation.tickets[index])).join("、") || "无")).join(" · ") || "无"}</p>
      <Table label="该步有序事件" columns={["顺序", "事件", "事实"]}>
        {observation.events.map(event => <tr key={event.order}><th scope="row">{event.order}</th><td>{event.type}</td><td>{event.detail}</td></tr>)}
      </Table>
    </details>
  </div>;
}

function StepField({name, id, step, apply, disabled}: {name: string; id: string; step: number | null; apply: (raw: string) => void; disabled?: boolean}) {
  const [draft, setDraft] = useState<string | null>(null);
  return <div className="rb-controls">
    <label>{name}<input type="text" inputMode="numeric" data-testid={"rb-" + id} value={draft ?? (step === null ? "" : String(step))}
      onChange={e => setDraft(e.target.value)} disabled={disabled} onKeyDown={e => {
        if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
        e.preventDefault();
        apply(e.currentTarget.value);
        setDraft(null);
      }}/></label>
    <button type="button" data-testid={"rb-jump-" + id} disabled={disabled} onClick={() => { apply(draft ?? String(step ?? 0)); setDraft(null); }}>跳转</button>
  </div>;
}

function LocateFields({batch, coordinate, update, apply}: {batch: RebalanceBatch; coordinate: Coordinate; update: (value: Coordinate) => void; apply: () => void}) {
  const {requests, layers} = batch.source.source.settings;
  const row = requests.find(item => item.id === coordinate.request);
  const choose = (selected: Partial<Coordinate>) => update({...coordinate, ...selected});
  return <div className="rb-controls">
    <label>请求<select data-testid="rb-request" value={coordinate.request} onChange={e => choose({request: e.target.value, token: 1})}>
      {!row && <option value={coordinate.request}>{coordinate.request}（该批无此请求）</option>}
      {requests.map(item => <option key={item.id}>{item.id}</option>)}
    </select></label>
    <label>输出位置<select data-testid="rb-token" value={coordinate.token} onChange={e => choose({token: Number(e.target.value)})}>
      {coordinate.token > (row?.outputTokens ?? 0) && <option value={coordinate.token}>{coordinate.token}（超出该批范围）</option>}
      {Array.from({length: row?.outputTokens ?? 0}, (_, i) => <option key={i}>{i + 1}</option>)}
    </select></label>
    <label>全局专家层<select data-testid="rb-layer" value={coordinate.layer} onChange={e => choose({layer: Number(e.target.value)})}>
      {layers.map(layer => <option key={layer}>{layer}</option>)}
    </select></label>
    <label>选择序号<select data-testid="rb-choice" value={coordinate.choice} onChange={e => choose({choice: Number(e.target.value)})}>
      {Array.from({length: requests[0]?.choices.length ?? 0}, (_, i) => <option key={i}>{i + 1}</option>)}
    </select></label>
    <button type="button" data-testid="rb-locate" onClick={apply}>定位选择</button>
  </div>;
}

function scrollSnapshot(root: HTMLElement | null): ReturnView["scroll"] {
  if (!root) return [];
  const elements = Array.from(root.querySelectorAll<HTMLElement>(".rb-scroll"));
  for (let node: HTMLElement | null = root; node; node = node.parentElement) elements.push(node);
  return elements.filter(element => element.scrollLeft || element.scrollTop)
    .map(element => ({element, x: element.scrollLeft, y: element.scrollTop}));
}

function traceLocation(batch: RebalanceBatch, coordinate: Coordinate, step: number | null) {
  const result = batch.run.result;
  if (step !== null) return {step, message: ""};
  const requested = coordinateLabel(coordinate);
  if (result.end === null) return {step: null, message: requested + " · 预检阻断 · " + result.plan.blockers.join("、")};
  const input = batch.source.source.settings.requests.find(item => item.id === coordinate.request);
  if (!input || coordinate.token > input.outputTokens) return {step: result.end, message: requested + " · 本批脚本无该业务坐标"};
  const row = result.rows.find(item => item.id === coordinate.request);
  const cutoff = Math.min(row?.end ?? result.end, result.landmarks.fault ?? result.end);
  if (row && row.arrival > cutoff) return {step: cutoff, message: requested + " · 当前截面未到达，观察至步 " + fmt(cutoff)};
  const status = row && row.end <= cutoff && row.status !== "delivered" ?
    (row.status === "rejected" ? "请求被拒绝" : "请求提前中断") + (row.reason ? " · " + row.reason : "") :
    result.landmarks.fault !== null && result.landmarks.fault <= cutoff ? "服务提前停止" : "此观察步尚未到达目标阶段";
  return {step: cutoff, message: requested + " · " + status + " · 观察至步 " + fmt(cutoff)};
}

const initialView: View = {column: "static", batch: null, step: null, target: null, phase: "compute"};

export function RebalanceResults({comparison, onPoint}: Props) {
  const {runs, source} = comparison;
  const [selection, setSelection] = useState<Selection>({source, view: initialView, observed: null});
  const [editedCoordinate, setCoordinate] = useState<Coordinate | null>(null);
  const [expert, setExpert] = useState(0);
  const [error, setError] = useState("");
  const [trail, setTrail] = useState<ReturnView[]>([]);
  const [activity, setActivity] = useState<{comparison: RebalanceComparison; pending: boolean} | null>(null);
  const work = useRef<ObservationJob | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const focusAfterChange = useRef<HTMLElement | true | null>(null);
  const restore = useRef<ReturnView | null>(null);
  const currentActivity = activity?.comparison === comparison ? activity : null;
  const sameSource = selection.source === source;
  const view = sameSource ? selection.view : initialView;
  const latest = Math.min(source.sequence.length, ...runs.map(run => run.batches.length));
  const run = runs.find(item => item.column === view.column);
  const batchNumber = Math.min(view.batch ?? latest, latest);
  const batch = run?.batches[batchNumber - 1];
  const previous = run?.batches[batchNumber - 2];
  const before = run?.batches.slice(0, batchNumber - 1) ?? [];
  const lastApproval = before.findLast(item => item.reason === "approved")?.index ?? null;
  const end = batch?.run.result.end ?? null;
  const step = end === null || view.step === null ? null : Math.min(end, view.step);
  const settled = batch !== undefined && (step === null || step === end);
  const settledThrough = settled ? batchNumber : Math.max(0, batchNumber - 1);
  const complete = settledThrough > 0 && settledThrough === source.sequence.length && rebalanceColumns.every(column => runs.some(item => item.column === column && item.batches.length === settledThrough));
  const offset = before.every(item => item.valid) ? sum(before.map(item => actualStep(item) ?? 0)) : null;
  const coordinate = (sameSource ? editedCoordinate : null) ?? (batch ? {request: batch.source.source.settings.requests[0].id, token: 1, layer: batch.source.source.settings.layers[0], choice: 1} : null);
  const expertIndex = Math.min(expert, Math.max(0, (batch?.heat.length ?? 1) - 1));

  const observation = sameSource && batch && selection.observed?.batch === batch ? selection.observed.value : null;

  useLayoutEffect(() => () => { work.current = null; }, [comparison]);
  useLayoutEffect(() => {
    if (selection.source === source) return;
    setSelection({source, view: initialView, observed: null});
    setCoordinate(null);
    setTrail([]);
    setError("");
  }, [selection.source, source]);

  useEffect(() => {
    const local = step ?? end;
    onPoint(batchNumber > 0 && local !== null ? {column: view.column, batch: batchNumber, step: local} : null);
  }, [batchNumber, end, onPoint, step, view.column]);

  useLayoutEffect(() => {
    const focusTarget = focusAfterChange.current;
    focusAfterChange.current = null;
    if (restore.current) {
      const saved = restore.current;
      restore.current = null;
      const trigger = saved.focus;
      const testId = trigger.dataset.testid;
      const found = trigger.isConnected ? trigger : testId ? root.current?.querySelector<HTMLElement>("[data-testid=\"" + testId + "\"]") : null;
      const focus = found ?? heading.current;
      if (focus) {
        for (let parent = focus.parentElement; parent; parent = parent.parentElement)
          if (parent instanceof HTMLDetailsElement) parent.open = true;
        focus.focus({preventScroll: true});
      }
      for (const savedPosition of saved.scroll) {
        const region = savedPosition.element.getAttribute("aria-label");
        const element = savedPosition.element.isConnected ? savedPosition.element :
          Array.from(root.current?.querySelectorAll<HTMLElement>(".rb-scroll") ?? []).find(node => node.getAttribute("aria-label") === region);
        element?.scrollTo(savedPosition.x, savedPosition.y);
      }
    } else if (focusTarget) {
      if (focusTarget !== true && focusTarget.isConnected) focusTarget.focus({preventScroll: true});
      else heading.current?.focus();
    }
  }, [view]);

  function stopObservation(cancelled = false) {
    const job = work.current;
    work.current = null;
    setActivity(cancelled ? {comparison, pending: false} : null);
    if (job && !focusAfterChange.current && !restore.current && document.activeElement === cancelButton.current) {
      (job.focus?.isConnected ? job.focus : heading.current)?.focus({preventScroll: true});
    }
  }

  async function navigate(next: View, navigation: Navigation = {}) {
    stopObservation();
    const nextBatch = runs.find(item => item.column === next.column)?.batches[Math.min(next.batch ?? latest, latest) - 1];
    if (!nextBatch) return;
    const {trigger, prior} = navigation;
    const origin = trigger ? {view, coordinate: editedCoordinate, focus: trigger, scroll: scrollSnapshot(root.current)} : null;

    const commit = (resolved: View, observation: Observation | null, message: string) => {
      if (prior) {
        restore.current = prior;
        setTrail(items => items.slice(0, -1));
        setCoordinate(prior.coordinate);
      } else if (origin) {
        setTrail(items => [...items, origin]);
        if (!(trigger instanceof HTMLSelectElement)) focusAfterChange.current = true;
      }
      if (navigation.coordinate) setCoordinate(navigation.coordinate);
      setError(message);
      setSelection({source, view: resolved, observed: observation ? {batch: nextBatch, value: observation} : null});
    };

    const replayEnd = nextBatch.run.result.end;
    const target = navigation.locate ? next.target : null;
    if (replayEnd === null || (next.step === null && !target)) {
      const message = target ? traceLocation(nextBatch, target, null).message : "";
      commit(target ? {...next, step: null} : next, null, message);
      return;
    }

    const focus = document.activeElement;
    const job = {focus: focus instanceof HTMLElement ? focus : null};
    work.current = job;
    setActivity({comparison, pending: true});
    const cancelled = () => work.current !== job;
    try {
      // Let the pending controls render before the first replay chunk.
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      if (cancelled()) return;
      let resolved = next;
      let message = "";
      if (target) {
        const at = await locateRebalanceAsync(nextBatch, target.request, target.token, target.layer, next.phase, cancelled);
        if (cancelled()) return;
        const located = traceLocation(nextBatch, target, at);
        resolved = {...next, step: located.step};
        message = located.message;
      }
      const observation = resolved.step === null ? null :
        await observeRebalanceAsync(nextBatch, Math.min(replayEnd, resolved.step), cancelled);
      if (cancelled() || (resolved.step !== null && !observation)) return;
      if (document.activeElement === cancelButton.current) focusAfterChange.current = job.focus ?? true;
      commit(resolved, observation, message);
    } catch (failure) {
      if (!cancelled()) {
        setError("无法完成观察。" + (failure instanceof Error ? " " + failure.message : ""));
      }
    } finally {
      if (!cancelled()) stopObservation();
    }
  }

  function back() {
    const prior = trail.at(-1);
    if (prior) void navigate({...prior.view}, {prior});
  }

  function changeBatch(index: number, trigger?: HTMLElement, atStart = false) {
    if (!run || index < 1 || index > latest) return;
    void navigate({...view, batch: index === latest && !atStart ? null : index, step: atStart ? 0 : null, target: null}, {trigger});
  }

  function chooseColumn(column: RebalanceColumn, trigger?: HTMLElement) {
    if (column === view.column) {
      stopObservation();
      return;
    }
    void navigate({...view, column}, {locate: view.target !== null, trigger: view.target ? trigger : undefined});
  }

  function locate(coordinate: Coordinate, phase: ExpertPhase, trigger?: HTMLElement) {
    if (!batch) return;
    void navigate({...view, batch: batchNumber, target: coordinate, phase}, {locate: true, trigger, coordinate});
  }

  function alignBatch(index: number, trigger: HTMLElement) {
    if (!view.target || index < 1 || index > latest) return;
    void navigate({...view, batch: index}, {locate: true, trigger});
  }

  function jumpLocal(raw: string, trigger?: HTMLElement) {
    const next = unsigned(raw.trim());
    if (next === null || end === null || next > end) {
      stopObservation();
      setError("请输入本批已可观察范围内的非负整数步。");
      return;
    }
    void navigate({...view, batch: batchNumber, step: next, target: null}, {trigger});
  }

  function jumpAbsolute(raw: string) {
    const at = unsigned(raw.trim());
    if (!run || at === null) {
      stopObservation();
      setError("请输入已发生前缀内的全程整数步。");
      return;
    }
    let elapsed = 0;
    for (const candidate of run.batches.slice(0, latest)) {
      const end = candidate.run.result.end;
      if (end === null) break;
      if (at <= elapsed + end) {
        void navigate({...view, batch: candidate.index, step: at - elapsed, target: null});
        return;
      }
      if (!candidate.valid) break;
      elapsed += end;
    }
    stopObservation();
    setError("该全程步尚无可比较的已执行位置。");
  }

  if (!run || !batch || !coordinate) return <p data-testid="rb-results">暂无已结算批次。</p>;
  const prefixWindow = run.batches[settledThrough - 1];
  const current = step ?? end;
  const latestSwitch = settledThrough > 0 ? run.batches.slice(0, settledThrough).findLast(item => item.reason === "approved") : undefined;
  const resume = () => void navigate({...view, batch: batchNumber === latest ? null : batchNumber, step: null, target: null});

  return <div className="rb-results" data-testid="rb-results" ref={root} onKeyDown={event => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    if (currentActivity?.pending || (!(event.target instanceof HTMLSelectElement) && trail.length > 0)) {
      event.preventDefault();
      event.stopPropagation();
      if (currentActivity?.pending) stopObservation(true);
      else back();
    }
  }}>
    <Overview runs={runs} batch={batchNumber} settledThrough={settledThrough} complete={complete} column={view.column} choose={chooseColumn}/>
    {complete && <Adaptation comparison={comparison}/>}
    <section className="rb-box rb-stack" aria-label="批次与局部步">
      <h3 ref={heading} tabIndex={-1} data-testid="rb-batch-heading">第 {batchNumber} 批 · {batch.template} · {labels[view.column]}</h3>
      <div className="rb-controls">
        <label>策略列<select data-testid="rb-column" value={view.column} onChange={e => chooseColumn(e.target.value as RebalanceColumn, e.currentTarget)}>
          {rebalanceColumns.map(column => <option key={column} value={column}>{labels[column]}</option>)}
        </select></label>
        <label>已执行批次<select data-testid="rb-batch" value={batchNumber} onChange={e => changeBatch(Number(e.target.value))}>
          {run.batches.slice(0, latest).map(item => <option key={item.index} value={item.index}>第 {item.index} 批 · {item.template}</option>)}
        </select></label>
        <button type="button" data-testid="rb-first-batch" onClick={() => changeBatch(1)}>首批</button>
        <button type="button" data-testid="rb-prev-batch" disabled={batchNumber <= 1} onClick={() => changeBatch(batchNumber - 1)}>上一批</button>
        <button type="button" data-testid="rb-next-batch" disabled={batchNumber >= latest} onClick={() => changeBatch(batchNumber + 1)}>下一批</button>
        <button type="button" data-testid="rb-last-batch" onClick={() => changeBatch(latest)}>最新批</button>
        <button type="button" data-testid="rb-last-switch" disabled={!latestSwitch} onClick={e => latestSwitch && changeBatch(latestSwitch.index, e.currentTarget)}>最近一次批准</button>
        {trail.length > 0 && <button type="button" data-testid="rb-trace-back" onClick={back}>返回追踪起点</button>}
      </div>
      <p data-testid="rb-view-time" className="rb-status">{settled ? "本批结算" : step === 0 ? "本批开始" : "执行中"} · {current === null ? "无局部时钟" : "局部步 " + fmt(current)} · {offset === null ? "前缀有不完整批，全程时钟不可比" : current === null ? "已完成前缀 " + fmt(offset) + " 步" : "全程步 " + fmt(offset + current)}</p>
      <div className="rb-controls">
        <button type="button" data-testid="rb-start" disabled={end === null} onClick={() => jumpLocal("0")}>本批开始</button>
        <button type="button" data-testid="rb-settled" onClick={resume}>本批结算</button>
        <button type="button" data-testid="rb-previous-event" disabled={observation?.previous == null} onClick={() => jumpLocal(String(observation?.previous))}>上一事件</button>
        <button type="button" data-testid="rb-next-event" disabled={observation?.next == null} onClick={() => jumpLocal(String(observation?.next))}>下一事件</button>
      </div>
      <div className="rb-controls rb-clock">
        <StepField key={"local-" + batchNumber} name="局部步" id="local-step" step={current} apply={jumpLocal} disabled={end === null}/>
        <StepField key={"global-" + batchNumber} name="全程步" id="global-step" step={offset === null ? null : offset + (current ?? 0)} apply={jumpAbsolute}/>
      </div>
      <LocateFields batch={batch} coordinate={coordinate} update={coordinate => { stopObservation(); setCoordinate(coordinate); }}
        apply={() => locate(coordinate, "compute")}/>
      {view.target && <div className="rb-controls">
        <button type="button" data-testid="rb-align-previous" disabled={batchNumber <= 1} onClick={e => alignBatch(batchNumber - 1, e.currentTarget)}>上一批同坐标</button>
        <button type="button" data-testid="rb-align-next" disabled={batchNumber >= latest} onClick={e => alignBatch(batchNumber + 1, e.currentTarget)}>下一批同坐标</button>
      </div>}
      <div className="rb-controls rb-observation-task">
        <p role="status" data-testid="rb-observation-status">{currentActivity?.pending ? "正在观察…" : currentActivity ? "观察已取消。" : ""}</p>
        {currentActivity?.pending && <button ref={cancelButton} type="button" data-testid="rb-cancel-observation"
          onClick={() => stopObservation(true)}>取消观察</button>}
      </div>
      {error && <p role="status" data-testid="rb-observation-error">{error}</p>}
      {settled && !observation && <div className="rb-controls">
        {batch.run.result.landmarks.fault !== null && <button type="button" data-testid="rb-fault" onClick={e => jumpLocal(String(batch.run.result.landmarks.fault), e.currentTarget)}>观察故障步</button>}
        {(batch.difference || batch.run.firstMultiple) && <button type="button" data-testid="rb-first-choice" onClick={e => {
          const point = batch.difference ?? batch.run.firstMultiple;
          if (point) locate(coordinateOf(point), "compute", e.currentTarget);
        }}>{batch.difference ? "首个与静态落点不同的选择" : "首个多候选选择"}</button>}
      </div>}
      {observation && <ObservedLayer observation={observation} target={view.target} choose={target => {
        stopObservation();
        setCoordinate(target);
        setSelection({...selection, view: {...view, target, phase: observation.phase ?? view.phase}});
      }} packetStage={(phase, trigger) => view.target && locate(view.target, phase, trigger)}/>}
    </section>
    <Layout batch={batch} previous={previous} tracePeak={settled && end !== null ? (at, trigger) => jumpLocal(String(at), trigger) : null}/>
    {settled && <Decision batch={batch} previous={previous} column={view.column} policy={source.policy}
      lastApproval={lastApproval} canNext={batch.index < latest} goto={changeBatch} goApplied={(index, trigger) => {
        if (view.target) alignBatch(index, trigger);
        else changeBatch(index, trigger, true);
      }}/>}
    <BatchFacts batch={batch} policy={source.policy} complete={settled} expert={expertIndex} setExpert={setExpert}
      shares={settled ? batch.run.shares : observation?.shares ?? null}/>
    {settled ? <WindowDetails batch={batch} previous={previous} run={run} policy={source.policy} expert={expertIndex} setExpert={setExpert}
      go={changeBatch} trace={(target, trigger) => locate(target, "compute", trigger)}/> :
      <section className="rb-box" aria-label="滚动窗口"><h3>滚动窗口</h3><p data-testid="rb-window-pending">本批结算时更新 · {prefixWindow ?
        "上次结算至第 " + prefixWindow.index + " 批，有效样本 " + prefixWindow.validSamples + "，合计 " + fmt(sum(prefixWindow.counts)) :
        "此前窗口为空"}</p></section>}
  </div>;
}
