import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  migrationColumns,
  type MigrationBatch,
  type MigrationColumn,
  type MigrationComparison,
  type MigrationPoint,
  type MigrationRun,
  type MigrationStatus,
} from "../src/expert-migration-types.ts";
import { replicaWeight, type ExpertCopy } from "../src/expert-replication.ts";
import type { DecisionReason } from "../src/expert-rebalance-types.ts";
import { migrationProgress } from "../src/expert-migration-wire.ts";
import { Exact, Facts, Table, fmt, signed } from "./migration-result-format.tsx";
import { MigrationWire } from "./migration-result-wire.tsx";
import { MigrationService, type ServiceTarget } from "./migration-result-service.tsx";
import "./migration-results.css";

const labels: Record<MigrationColumn, string> = {
  static: "静态", ideal: "理想", "build-first": "先建后删", "drop-first": "先删后建",
};
const decisions: Record<DecisionReason, string> = {
  end: "序列结束", static: "静态列保持初始表", invalid: "本批无有效样本",
  period: "未到检查周期", low: "未达失衡阈值", streak: "连续超限不足",
  cooldown: "冷却中", same: "候选表相同", incomplete: "回测未完整交付",
  gain: "策略收益不足", approved: "策略批准",
};
const statuses: Record<MigrationStatus, string> = {
  held: "保持", ideal: "理想换表", capacity: "显存预检拒绝", "no-source": "缺少前向来源",
  "no-recovery": "缺少恢复来源", cost: "成本门槛拒绝", committed: "原子提交",
  "rolled-back": "回滚成功", failed: "恢复失败，列终止",
};
const views = { decision: "边界与收益", memory: "布局与显存", wire: "来源与队列", service: "服务与路由" };
type View = keyof typeof views;
type Filter = "all" | "committed" | "blocked" | "rollback";
type Prefix = { kind: "wire" | "service"; step: bigint };
type Props = { comparison: MigrationComparison; point: MigrationPoint; onPoint: (point: MigrationPoint) => void };

const emptyPosition = { phase: "forward", transfer: 1, packet: "1" } as const;
const copyKey = ({expert, rank}: ExpertCopy) => `${expert}/${rank}`;
const copyName = ({expert, rank}: ExpertCopy) => `E${expert}@R${rank}`;
const copyList = (copies: readonly ExpertCopy[]) => copies.map(copyName).join("、") || "无";
const isAttempt = (status: MigrationStatus) => status === "committed" || status === "rolled-back" || status === "failed";
const isBlocked = (status: MigrationStatus) => status === "capacity" || status === "no-source" || status === "no-recovery" || status === "cost";
const batchStatus = (batch: MigrationBatch) => batch.action.status === "held" ? decisions[batch.reason] : statuses[batch.action.status];
const total = (batches: readonly MigrationBatch[], get: (batch: MigrationBatch) => bigint) =>
  batches.reduce((sum, batch) => sum + get(batch), 0n);

function Overview({comparison, point, prefix, select, trace}: {
  comparison: MigrationComparison; point: MigrationPoint; prefix: Prefix | null;
  select: (column: MigrationColumn) => void; trace: (column: MigrationColumn, batch: number) => void;
}) {
  const { source } = comparison;
  const planned = source.flow.sequence.reduce((count, id) => count + (source.flow.templates.find(t => t.id === id)?.requests.reduce((sum, row) => sum + row.outputTokens, 0) ?? 0), 0);
  const complete = comparison.runs.filter(run => run.comparable && run.batches.length === source.flow.sequence.length);
  const fastest = complete.reduce<bigint | null>((best, run) => best === null || run.total < best ? run.total : best, null);
  const baseline = complete.find(run => run.column === "static");
  const ideal = complete.find(run => run.column === "ideal");
  return <section className="wm-box" aria-label="四列总览">
    <div className="wm-heading"><h3>四列总览</h3><p className="wm-muted">{prefix ? `截至第 ${point.batch - 1} 批已结算前缀` : "按相同需求的完整交付比较 · 理想列忽略迁移费用"}</p></div>
    <p className="wm-muted">步为模拟时间单位，B 为字节。局部步从本批服务或所选传输阶段起算，全程步从首批起算。100 基点等于 1%。</p>
    <div className="wm-overview" data-testid="wm-overview">
      {migrationColumns.map(column => {
        const run = comparison.runs.find(item => item.column === column);
        if (!run) return null;
        const batches = prefix ? run.batches.slice(0, point.batch - 1) : run.batches;
        const service = prefix ? total(batches, batch => batch.service) : run.service;
        const downtime = prefix ? total(batches, batch => batch.action.downtime) : run.downtime;
        const elapsed = prefix ? service + downtime : run.total;
        const delivered = batches.reduce((count, batch) => count + batch.run.result.rows.reduce((sum, row) => sum + row.outputs.length, 0), 0);
        const comparable = !prefix && complete.includes(run);
        const saving = comparable && baseline ? baseline.total - run.total : null;
        const attempts = batches.filter(batch => isAttempt(batch.action.status));
        const approvals = batches.filter(batch => batch.reason === "approved");
        const interrupted = attempts.filter(batch => batch.action.status === "rolled-back" || batch.action.status === "failed");
        const major = attempts.reduce<MigrationBatch | null>((selected, batch) => selected === null || batch.action.downtime > selected.action.downtime ? batch : selected, null);
        let peak: { rank: number; bytes: bigint } | null = null;
        for (const batch of batches) {
          const measured = [...batch.action.memory.map(row => ({rank: row.rank, bytes: row.actual})),
            ...batch.run.result.ranks.map(row => ({rank: row.rank, bytes: BigInt(row.peak)}))];
          for (const row of measured) if (!peak || row.bytes > peak.bytes || (row.bytes === peak.bytes && row.rank < peak.rank)) peak = row;
        }
        return <article className="wm-column" key={column} data-active={point.column === column}>
          <button type="button" data-testid={`wm-column-${column}`} aria-pressed={point.column === column}
            onClick={() => select(column)}>{labels[column]}</button>
          <p className="wm-total" data-testid={`wm-total-${column}`}><Exact value={elapsed} /> 步</p>
          <p className="wm-muted">{prefix ? "已结算步" : comparable ? (run.total === fastest ? "最短（含并列）" : "完整交付，可比") : "未完整交付，不参与排名"}</p>
          <Facts items={[
            ["交付 / 计划位置", `${fmt(delivered)} / ${fmt(planned)}`],
            ["服务 / 停机步", <><Exact value={service}/>{" / "}<Exact value={downtime}/></>],
            ["相对静态节省", saving === null ? "待两列完整交付" : <Exact value={saving} sign/>],
            ["批准 / 尝试 / 换表", `${approvals.length} / ${attempts.length} / ${batches.filter(b => b.action.status === "committed" || b.action.status === "ideal").length}`],
            ["中断 / 恢复失败", `${interrupted.length} / ${batches.filter(b => b.action.status === "failed").length}`],
            ["激活 B", <Exact value={total(batches, b => BigInt(b.run.result.sent))}/>],
            ["前向 / 恢复实发 B", <><Exact value={total(batches, b => b.action.forward.sent)}/>{" / "}<Exact value={total(batches, b => b.action.recovery.sent)}/></>],
            ["最高显存 B", peak ? <>R{peak.rank} · <Exact value={peak.bytes}/></> : "—"],
          ]}/>
          {major && <button type="button" data-testid={`wm-downtime-${column}`} onClick={() => trace(column, major.index)}>
            边界 {major.index} · 停机 {fmt(major.action.downtime)} 步
          </button>}
          {saving !== null && baseline && ideal && (column === "build-first" || column === "drop-first") &&
            <details data-testid={`wm-net-${column}`}><summary>全程收益分解</summary>
              <Facts items={[
                ["理想相对静态节省", <Exact value={baseline.total - ideal.total} sign/>],
                ["额外服务开销", <Exact value={run.service - ideal.service} sign/>],
                ["扣除迁移停机", <Exact value={-run.downtime} sign/>],
                ["净节省", <Exact value={saving} sign/>],
              ]}/>
            </details>}
        </article>;
      })}
    </div>
  </section>;
}

function Memory({batch, point, rank, setRank, prefix, trace, peak}: {
  batch: MigrationBatch; point: MigrationPoint; rank: number; setRank: (rank: number) => void;
  prefix: Prefix | null; trace: (phase: MigrationPoint["phase"], transfer: number) => void;
  peak: (step: number) => void;
}) {
  const { action } = batch;
  const serviceOnly = prefix?.kind === "service";
  const closed = !prefix;
  const memory = action.memory.find(card => card.rank === rank);
  const card = batch.run.result.plan.cards.find(card => card.rank === rank);
  const service = closed ? batch.run.result.ranks.find(item => item.rank === rank) : undefined;
  const weight = replicaWeight(batch.source.source);
  const shownCopies = (items: ExpertCopy[]) => copyList(items.filter(item => item.rank === rank));
  const additions = batch.added.filter(item => item.rank === rank);
  const removals = batch.removed.filter(item => item.rank === rank);
  const entering = !serviceOnly && isAttempt(action.status);
  return <div className="wm-stack" data-testid="wm-memory">
    <div className="wm-heading"><h3>各卡显存（B）</h3><label>查看卡<select data-testid="wm-rank-select" value={rank} onChange={e => setRank(Number(e.target.value))}>
      {action.memory.map(item => <option key={item.rank} value={item.rank}>R{item.rank}</option>)}
    </select></label></div>
    <Table label="各卡容量和峰值" testId="wm-memory-table" columns={[
      "Rank / 物理卡", "净可用", "当前驻留", ...(!serviceOnly ? ["候选驻留", "计划峰值", "缺口"] : []), ...(closed ? ["实际边界峰值", "请求服务峰值"] : []),
    ]}>
      {action.memory.map(item => {
        const member = batch.source.source.settings.members[item.rank];
        const requestPeak = closed ? batch.run.result.ranks.find(r => r.rank === item.rank) : undefined;
        const gap = item.planned - item.available;
        return <tr key={item.rank} data-active={item.rank === rank}>
          <th scope="row"><button type="button" aria-pressed={item.rank === rank} data-testid={`wm-rank-${item.rank}`} onClick={() => setRank(item.rank)}>R{item.rank} · {member.node}/{member.gpu}</button></th>
          <td><Exact value={item.available}/></td><td><Exact value={item.before}/></td>
          {!serviceOnly && <><td><Exact value={item.after}/></td><td><Exact value={item.planned}/></td>
            <td data-testid={`wm-gap-${item.rank}`}>{gap > 0n ? <span className="wm-warning">缺 <Exact value={gap}/> B</span> : gap === 0n ? "恰好可放" : <>余 <Exact value={-gap}/> B</>}</td></>}
          {closed && <><td><Exact value={item.actual}/></td><td>{requestPeak ? <Exact value={requestPeak.peak}/> : "—"}</td></>}
        </tr>;
      })}
    </Table>
    {memory && <section className="wm-inset" aria-label={`R${rank} 逐卡账目`}>
      <h4>R{rank} 逐卡账目</h4>
      <Facts items={[
        ["固定主份", batch.run.layout.primary.flatMap((owner, expert) => owner === rank ? [`E${expert}`] : []).join("、") || "无"],
        ["期初额外份", shownCopies(batch.run.layout.copies)],
        ["驻留权重 + 交换区 B", card ? <><Exact value={card.weight}/> + <Exact value={card.buffer}/></> : <Exact value={memory.before}/>],
        ...(!serviceOnly ? [
          ["保留额外份", shownCopies(batch.run.layout.copies.filter(item => !batch.removed.some(other => copyKey(other) === copyKey(item))))] as const,
          ["新增 / 移除", `${copyList(additions)} / ${copyList(removals)}`] as const,
          ["单份 B", <Exact value={weight}/>] as const,
          ["计划预留 / 释放 B", <><Exact value={weight * BigInt(additions.length)}/>{" / "}<Exact value={weight * BigInt(removals.length)}/></>] as const,
        ] : []),
        ...(closed ? [
          ["实际前向预留 B", <Exact value={entering ? weight * BigInt(additions.length) : 0n}/>] as const,
          ["实际释放旧份 B", <Exact value={(entering && (point.column === "drop-first" || action.status === "committed")) ? weight * BigInt(removals.length) : 0n}/>] as const,
          ["前向写入后作废 B", <Exact value={action.forward.interrupted ? action.forward.transfers.filter(t => t.rank === rank).reduce((bytes, t) => bytes + migrationProgress(t, action.forward.elapsed).sent, 0n) : 0n}/>] as const,
          ["恢复预留 B", <Exact value={action.forward.interrupted && point.column === "drop-first" ? weight * BigInt(removals.length) : 0n}/>] as const,
          ["边界后驻留 B", <Exact value={action.status === "committed" || action.status === "ideal" ? memory.after : action.status === "failed" ? memory.before - weight * BigInt(removals.length) : memory.before}/>] as const,
        ] : []),
      ]}/>
      {closed && entering && <p className="wm-muted">{point.column === "drop-first" ? <>全程步 <Exact value={batch.start + batch.service}/> 先释放旧份，再完整预留新增。</> : <>全程步 <Exact value={batch.start + batch.service}/> 保留旧份并完整预留新增，成功发布时释放旧份。</>}</p>}
      {service && <p>请求首峰 <Exact value={service.peak}/> B · 活跃请求 {service.peakRequests.join("、") || "无"} · <button type="button" data-testid="wm-request-peak" onClick={() => peak(service.peakStep)}>观察局部步 {fmt(service.peakStep)}</button></p>}
      {!serviceOnly && <div className="wm-controls">
        {(closed || point.phase === "forward") && action.forward.transfers.map((item, index) => item.rank === rank && <button type="button" key={index} onClick={() => trace("forward", index + 1)}>前向 {copyName(item)}</button>)}
        {(closed || point.phase === "recovery") && action.recovery.transfers.map((item, index) => item.rank === rank && <button type="button" key={index} onClick={() => trace("recovery", index + 1)}>恢复 {copyName(item)}</button>)}
      </div>}
    </section>}
  </div>;
}

type ReturnPoint = { point: MigrationPoint; view: View; prefix: Prefix | null; rank: number; target: ServiceTarget | null; trigger: HTMLElement | null };

function samePoint(a: MigrationPoint, b: MigrationPoint) {
  return a.column === b.column && a.batch === b.batch && a.phase === b.phase && a.transfer === b.transfer && a.packet === b.packet;
}

export function MigrationResults({comparison, point, onPoint}: Props) {
  const [view, setView] = useState<View>("decision");
  const [filter, setFilter] = useState<Filter>("all");
  const [rank, setRank] = useState(0);
  const [prefix, setPrefix] = useState<Prefix | null>(null);
  const [target, setTarget] = useState<ServiceTarget | null>(null);
  const [autoLocate, setAutoLocate] = useState(false);
  const [returns, setReturns] = useState<ReturnPoint[]>([]);
  const root = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const focus = useRef<(() => void) | null>(null);
  const run = comparison.runs.find(item => item.column === point.column);
  const batch = run?.batches[point.batch - 1];
  const phase = batch?.action[point.phase];
  const transferNo = phase?.transfers[point.transfer - 1] ? point.transfer : 1;
  const transfer = phase?.transfers[transferNo - 1];
  const rawPacket = /^\d{1,40}$/.test(point.packet) ? BigInt(point.packet) : 0n;
  const packetNo = transfer && rawPacket > 0n && rawPacket <= transfer.packets ? rawPacket.toString() : "1";
  const selected = { ...point, transfer: transferNo, packet: packetNo };
  useEffect(() => {
    if (!samePoint(point, selected)) onPoint(selected);
  }, [point, transferNo, packetNo, onPoint]);
  useLayoutEffect(() => {
    focus.current?.();
    focus.current = null;
  });
  const choose = (next: MigrationPoint) => {
    setPrefix(null);
    setAutoLocate(false);
    onPoint(next);
  };
  const selectBatch = (index: number) => choose({ ...selected, ...emptyPosition, batch: index });
  const jump = (nextView: View, nextPoint: MigrationPoint, nextTarget?: ServiceTarget, step?: number) => {
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setReturns(stack => [...stack, { point: selected, view, prefix, rank, target, trigger }]);
    if (nextPoint.column !== selected.column || nextPoint.batch !== selected.batch) choose(nextPoint);
    else onPoint(nextPoint);
    setView(nextView);
    if (nextTarget) setTarget(nextTarget);
    setAutoLocate(nextView === "service" && !!nextTarget && step === undefined);
    if (step !== undefined) setPrefix({ kind: "service", step: BigInt(step) });
    focus.current = () => heading.current?.focus();
  };
  const back = () => {
    const entry = returns.at(-1);
    if (!entry) return;
    setReturns(returns.slice(0, -1));
    onPoint(entry.point);
    setView(entry.view);
    setPrefix(entry.prefix);
    setRank(entry.rank);
    setTarget(entry.target);
    setAutoLocate(false);
    focus.current = () => {
      if (entry.trigger?.isConnected) entry.trigger.focus();
      else {
        const id = entry.trigger?.dataset.testid;
        const replacement = Array.from(root.current?.querySelectorAll<HTMLElement>("[data-testid]") ?? []).find(element => element.dataset.testid === id);
        (replacement ?? heading.current)?.focus();
      }
    };
  };
  const traceWire = (side: MigrationPoint["phase"], number = 1) => {
    if (prefix?.kind !== "wire" || side === selected.phase) jump("wire", { ...selected, phase: side, transfer: number, packet: "1" });
  };
  const next = run?.batches[point.batch];
  const nextService = () => {
    if (!next) return;
    const ticket = next.difference ?? next.run.firstMultiple;
    jump(batch?.action.status === "rolled-back" ? "decision" : "service", { ...selected, ...emptyPosition, batch: next.index }, ticket ? {
      request: ticket.request, token: ticket.token, layer: ticket.layer, choice: ticket.choice,
    } : undefined, ticket && batch?.action.status !== "rolled-back" ? ticket.step : undefined);
  };
  const traceBatch = (column: MigrationColumn, index: number) => jump("decision", { column, batch: index, ...emptyPosition });
  const visibleBatches = (run?.batches ?? []).filter(item => {
    if (prefix && item.index >= point.batch) return false;
    switch (filter) {
      case "committed": return item.action.status === "committed" || item.action.status === "ideal";
      case "blocked": return isBlocked(item.action.status);
      case "rollback": return item.action.status === "rolled-back" || item.action.status === "failed";
      default: return true;
    }
  });
  return <div className="wm-results" data-testid="wm-results" ref={root}>
    <Overview comparison={comparison} point={selected} prefix={prefix} select={column => choose({ ...selected, ...emptyPosition, column })} trace={traceBatch}/>
    <details className="wm-box" data-testid="wm-timeline"><summary>批次与边界 · {labels[selected.column]}</summary>
      <label>筛选边界<select data-testid="wm-boundary-filter" value={filter} onChange={e => setFilter(e.target.value as Filter)}>
        <option value="all">全部</option><option value="committed">提交 / 理想换表</option><option value="blocked">预检 / 门槛阻断</option><option value="rollback">回滚 / 恢复失败</option>
      </select></label>
      <Table label="批次全程时钟与状态" testId="wm-batch-list" columns={["批号 / 模板", "开始 / 服务末 / 边界末（步）", "本批状态", "前向 / 恢复 B"]}>
        {visibleBatches.map(item => <tr key={item.index} data-active={point.batch === item.index}>
          <th scope="row"><button type="button" aria-pressed={point.batch === item.index} data-testid={`wm-batch-${item.index}`} onClick={() => selectBatch(item.index)}>{item.index} · {item.template}</button></th>
          <td><Exact value={item.start}/>{" / "}<Exact value={item.start + item.service}/>{" / "}<Exact value={item.end}/></td>
          <td>{batchStatus(item)}</td><td><Exact value={item.action.forward.sent}/>{" / "}<Exact value={item.action.recovery.sent}/></td>
        </tr>)}
      </Table>
      {!visibleBatches.length && <p>当前筛选没有已结算边界。</p>}
    </details>
    <section className="wm-box wm-stack" aria-label="批次详情">
      <div className="wm-heading">
        <h3 ref={heading} tabIndex={-1} data-testid="wm-selection">{labels[point.column]} · 第 {point.batch} 批{batch ? ` · ${batch.template}` : ""}</h3>
        {returns.length > 0 && <button type="button" data-testid="wm-back" onClick={back}>返回原观察点</button>}
      </div>
      <div className="wm-controls">
        <button type="button" data-testid="wm-previous-batch" disabled={point.batch <= 1} onClick={() => selectBatch(point.batch - 1)}>上一批</button>
        <label>批号<select data-testid="wm-batch-select" value={point.batch} onChange={e => selectBatch(Number(e.target.value))}>
          {comparison.source.flow.sequence.map((template, index) => <option key={index} value={index + 1}>第 {index + 1} 批 · {template}</option>)}
        </select></label>
        <button type="button" data-testid="wm-next-batch" disabled={point.batch >= comparison.source.flow.sequence.length} onClick={() => selectBatch(point.batch + 1)}>下一批</button>
        {prefix && <button type="button" data-testid="wm-settled" onClick={() => setPrefix(null)}>返回结算视图</button>}
      </div>
      {prefix && <p className="wm-emphasis" role="status" data-testid="wm-prefix">观察前缀 · {prefix.kind === "service" ? "服务" : point.phase === "recovery" ? "恢复" : "前向"}局部步 <Exact value={prefix.step}/></p>}
      {batch && run ? <>
        <div className="wm-controls" role="group" aria-label="批次视图">
          {(Object.keys(views) as View[]).map(key => <button key={key} type="button" data-testid={`wm-view-${key}`} aria-pressed={view === key} onClick={() => setView(key)}>{views[key]}</button>)}
        </div>
        {view === "decision" && <Boundary batch={batch} next={next} run={run} source={comparison.source} point={selected} prefix={prefix} wire={traceWire} nextService={nextService} copiesView={() => jump("memory", selected)}/>}
        {view === "memory" && <Memory batch={batch} point={selected} rank={rank} setRank={setRank} prefix={prefix} trace={traceWire} peak={step => jump("service", selected, undefined, step)}/>}
        {view === "wire" && (prefix?.kind === "service" ? <p>服务结算后进入边界迁移。</p> : <MigrationWire batch={batch} point={selected} step={prefix?.step ?? null}
          onPoint={onPoint} observe={step => setPrefix({ kind: "wire", step })} capacity={nextRank => { setRank(nextRank); jump("memory", selected); }} nextRoute={!prefix && next && batch.action.status === "committed" ? nextService : undefined}/>)}
        {view === "service" && <MigrationService key={`${point.column}/${point.batch}`} batch={batch} target={target} setTarget={setTarget} initialStep={prefix?.kind === "service" ? Number(prefix.step) : null} autoLocate={autoLocate}
          settled={prefix?.kind !== "service"} observe={step => setPrefix({ kind: "service", step: BigInt(step) })}
          align={(index, coordinate) => {
            const aligned = run.batches[index - 1];
            if (aligned) jump("service", { ...selected, ...emptyPosition, batch: index }, coordinate);
          }} canPrevious={point.batch > 1} canNext={!!next && !prefix}/>}
      </> : <p role="status">{run?.batches.at(-1)?.action.status === "failed" ? `本列在边界 ${run.batches.at(-1)?.index} 恢复失败后终止，没有此批。` : "该批尚无结果。"}</p>}
    </section>
  </div>;
}

function Boundary({batch, next, run, source, point, prefix, wire, nextService, copiesView}: {
  batch: MigrationBatch; next: MigrationBatch | undefined; run: MigrationRun;
  source: MigrationComparison["source"]; point: MigrationPoint; prefix: Prefix | null;
  wire: (phase: MigrationPoint["phase"], transfer?: number) => void;
  nextService: () => void; copiesView: () => void;
}) {
  if (prefix?.kind === "service") return <p>本批结算后显示窗口、布局候选和边界决定。</p>;
  const { action } = batch;
  const closing = !prefix;
  const current = batch.run.layout.copies;
  const removedKeys = new Set(batch.removed.map(copyKey));
  const retained = current.filter(item => !removedKeys.has(copyKey(item)));
  const nextTable = action.status === "failed" ? retained : action.status === "committed" || action.status === "ideal" ? batch.candidate?.copies ?? current : current;
  const work = batch.work.reduce((sum, count) => sum + count, 0);
  const max = Math.max(0, ...batch.work);
  const saving = batch.saving === null ? null : BigInt(batch.saving);
  const horizon = source.horizon;
  const knownCost = isAttempt(action.status) || action.status === "cost";
  const check = knownCost && saving !== null;
  const prior = run.batches[batch.index - 2];
  const reset = source.driver === "guarded" && (prior?.action.status === "ideal" || prior?.action.status === "committed");
  const expired = run.batches[batch.index - source.flow.policy.window - 1];
  const script = source.faults.find(fault => fault.boundary === batch.index);
  return <div className="wm-stack" data-testid="wm-boundary">
    <p className="wm-emphasis">{decisions[batch.reason]}{closing && action.status !== "held" ? ` · ${statuses[action.status]}` : ""}</p>
    <Facts items={[
      ["本批 / 边界起点（全程步）", <><Exact value={batch.start}/>{" / "}<Exact value={batch.start + batch.service}/></>],
      ["本批服务步", <Exact value={batch.service}/>],
      ["I · θ", batch.valid && work ? <>{batch.work.length} × {fmt(max)} / {fmt(work)} · {fmt(source.flow.policy.threshold)} 基点 · {batch.high ? "命中" : "未命中"}</> : "无有效失衡样本"],
      ["连续计数 / 冷却余位", `${reset ? 0 : prior?.streak ?? 0} → ${batch.streak} / ${batch.remaining}`],
      ["当前表", copyList(current)],
      ["候选表", batch.candidate ? copyList(batch.candidate.copies) : "未生成"],
      ["保留 / 新增 / 移除", `${copyList(retained)} / ${copyList(batch.added)} / ${copyList(batch.removed)}`],
      ...(closing ? [[action.status === "failed" ? "终止时残存表" : "边界后额外表", copyList(nextTable)] as const,
        ["实际停机 / 边界结束（全程步）", <><Exact value={action.downtime}/>{" / "}<Exact value={batch.end}/></>] as const] : []),
      ...(closing && action.status === "committed" ? [["传完 / 提交等待", <>全程 <Exact value={batch.start + batch.service + action.forward.elapsed}/> 步 / {source.commit} 步</>] as const] : []),
    ]}/>
    <div className="wm-controls">
      <button type="button" onClick={copiesView}>核对各卡布局与显存</button>
      {(closing || point.phase === "forward") && (action.forward.transfers.length > 0 || action.forward.missing.length > 0) && <button type="button" data-testid="wm-trace-forward" onClick={() => wire("forward")}>追踪前向队列</button>}
      {(closing || point.phase === "recovery") && (action.recovery.transfers.length > 0 || action.recovery.missing.length > 0) && <button type="button" data-testid="wm-trace-recovery" onClick={() => wire("recovery")}>追踪恢复来源</button>}
    </div>
    <section className="wm-inset" aria-label="成本门槛" data-testid="wm-roi">
      <h4>成本门槛</h4>
      <Facts items={[
        ["原表 / 候选回测步", `${batch.valid ? fmt(batch.service) : "不可比"} / ${batch.trial?.result.lastDelivery == null || saving === null ? "—" : fmt(batch.trial.result.lastDelivery)}`],
        ["回测节省 S / 预计批数 h", `${saving === null ? "—" : signed(saving)} / ${horizon}`],
        ...(check ? [
          ["h × S / 计划停机步", <><Exact value={BigInt(horizon) * saving}/>{" / "}<Exact value={action.planned}/></>] as const,
          ["预计净收益步", <Exact value={BigInt(horizon) * saving - action.planned} sign/>] as const,
          ["回本 / 严格获益所需批数", saving > 0n ? <><Exact value={(action.planned + saving - 1n) / saving}/>{" / "}<Exact value={action.planned / saving + 1n}/></> : "按当前样本无法获得正收益"] as const,
        ] : []),
      ]}/>
      <p className="wm-muted">{run.column === "ideal" ? "理想参照在批准当步换表。" : horizon === 0 ? "h 为 0，成本门槛关闭。" : "S 必须为正，且 h × S 必须严格大于计划停机。"}
        {action.status === "cost" && " 本次收益未达到门槛。"}</p>
      {closing && (action.status === "committed" || action.status === "ideal") && <div className="wm-stack" data-testid="wm-retrospective">
        {next ? <>
          <p>第 {next.index} 批结算后回放旧表 · {next.realized === null ? "交付不完整，事后收益不可比" : <>沿用旧表减实际 <Exact value={next.realized} sign/> 步 · 扣本次停机后 <Exact value={BigInt(next.realized) - action.downtime} sign/> 步</>}</p>
          <button type="button" data-testid="wm-next-route" onClick={nextService}>追踪第 {next.index} 批路由</button>
        </> : <p>下一批结算后可核对事后收益。</p>}
      </div>}
    </section>
    {closing && script && run.column !== "static" && run.column !== "ideal" && <section className="wm-inset" aria-label="中断及恢复" data-testid="wm-fault-summary">
      <h4>中断及恢复</h4>
      <p>前向脚本 {fmt(BigInt(script.forward))} 步 · {action.forward.interrupted ? "命中，全部新增作废" : isAttempt(action.status) ? "未命中，阶段已完成或无前向数据" : "未命中，边界未尝试迁移"}</p>
      {script.recovery !== undefined && <p>恢复脚本 {fmt(BigInt(script.recovery))} 步 · {action.recovery.interrupted ? "命中，恢复预留作废" : action.recovery.wire > 0n && action.status === "rolled-back" ? "未命中，恢复已完成" : "未命中，无实际恢复阶段"}</p>}
      {action.status === "failed" && <p className="wm-warning">终止于全程 <Exact value={batch.end}/> 步 · 缺失 {copyList(batch.removed)}</p>}
      {(action.status === "rolled-back" || action.status === "failed") && <p>前向 <Exact value={action.forward.elapsed}/> 步 + 恢复 <Exact value={action.recovery.elapsed}/> 步 + 收尾 {action.status === "rolled-back" ? source.rollback : 0} 步</p>}
      {action.status === "rolled-back" && next && <button type="button" data-testid="wm-retry-boundary" onClick={nextService}>追踪下一批与边界 {next.index}</button>}
    </section>}
    <details data-testid="wm-heat"><summary>滚动热度 Q · {batch.validSamples} 个有效样本</summary>
      <Table label="专家热度" columns={["专家", "本批贡献", "出窗贡献", "窗口 Q", "候选新增评分"]}>
        {batch.counts.map((count, expert) => <tr key={expert}><th scope="row">E{expert}</th>
          <td>{fmt(batch.heat[expert] ?? 0)}</td><td>{fmt(expired?.heat[expert] ?? 0)}</td><td>{fmt(count)}</td>
          <td>{batch.candidate?.decisions.filter(entry => entry.expert === expert).map(entry => `${copyName(entry)} · ${entry.numerator}/${entry.denominator}`).join("、") || "—"}</td>
        </tr>)}
      </Table>
      {batch.candidate?.reasons.length ? <p>规划诊断 · {batch.candidate.reasons.join("、")}</p> : null}
    </details>
  </div>;
}
