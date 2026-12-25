import { useEffect, useMemo, useState, type ReactNode } from "react";
import { locateHybrid, observeHybrid } from "../src/hybrid-scheduling.ts";
import { hybridDirection } from "../src/hybrid-source.ts";
import { hybridContributors } from "../src/hybrid-trace.ts";
import type {
  HybridCard,
  HybridColumn,
  HybridComparison,
  HybridEvent,
  HybridKind,
  HybridMessage,
  HybridObservation,
  HybridRow,
  HybridRun,
} from "../src/hybrid-types.ts";
import "./hybrid-results.css";

const columns = {
  "hybrid-serial": "混合 · 窗口 1",
  "hybrid-pipeline": "混合 · 流水线",
  "tp-only": "纯 TP",
  "pp-only": "纯 PP",
} satisfies Record<HybridColumn, string>;
const kinds = { ring: "段内集合", forward: "段间前向", feedback: "位置反馈" };
const parts = { attention: "注意力 · Wo", ffn: "前馈 · Wdown" };
const phases = { "reduce-scatter": "Reduce-Scatter", "all-gather": "All-Gather" };
const statuses = { delivered: "已交付", failed: "已失败", rejected: "已拒绝" };
const reasons: Record<string, string> = { "hybrid-offline": "必需成员离线", context: "超出部署上下文", "alone-memory": "单条请求显存不足" };
const numberFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 });
const n = (value: number | null | undefined) => (value == null ? "—" : numberFormat.format(value));
const bytes = (value: number | null | undefined) => (value == null ? "未知" : `${n(value)} B`);
const fraction = (numerator: number, denominator: number) =>
  denominator > 0 ? `${n(numerator)} / ${n(denominator)} · ${((100 * numerator) / denominator).toFixed(1)}%` : "不适用";

function integer(value: string, minimum: number, maximum: number) {
  if (!/^[0-9]+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : null;
}

function directionName(key: string) {
  try {
    const [from, fromGpu, to, toGpu] = JSON.parse(key) as [string, string | null, string, string | null];
    return `${fromGpu === null ? from : `${from}/${fromGpu}`} → ${toGpu === null ? to : `${to}/${toGpu}`}`;
  } catch {
    return key;
  }
}

function diagnostic(message: string) {
  const rawDirection = message.match(/\[.*\]/)?.[0];
  const description = rawDirection ? message.replace(rawDirection, directionName(rawDirection)) : message;
  return description
    .replace("Reference requires exactly 4 physical cards", "纯并行参照要求恰好 4 张物理卡")
    .replace("PP reference requires at least 4 model layers", "纯 PP 参照要求模型至少有 4 层")
    .replace("Missing enabled direction", "缺少启用方向")
    .replace(/stage (\d+)/g, "阶段 $1")
    .replace("unavailable GPU", "GPU 已禁用或离线")
    .replace("weight shortage", "权重缺口");
}

function physical(card: HybridCard | undefined) {
  return card ? `${card.node}/${card.gpu}` : "—";
}

function Facts({ items }: { items: [string, ReactNode][] }) {
  return <dl className="hp-facts">{items.map(([label, value]) =>
    <div key={label}><dt>{label}</dt><dd>{value}</dd></div>,
  )}</dl>;
}

function Table({ label, headers, children }: { label: string; headers: string[]; children: ReactNode }) {
  return <div className="hp-table" tabIndex={0} role="region" aria-label={label}>
    <table aria-label={label}><thead><tr>{headers.map(header => <th key={header} scope="col">{header}</th>)}</tr></thead>
      <tbody>{children}</tbody>
    </table>
  </div>;
}

function Overview({ comparison, selected, choose }: {
  comparison: HybridComparison; selected: HybridColumn; choose: (column: HybridColumn) => void;
}) {
  const { runs, source, speedup } = comparison;
  const serial = runs.find(run => run.plan.column === "hybrid-serial");
  const pipeline = runs.find(run => run.plan.column === "hybrid-pipeline");
  const firstArrival = Math.min(...source.settings.requests.map(request => request.arrivalStep));
  const comparable = speedup !== null && serial?.lastDelivery != null && pipeline?.lastDelivery != null;
  return <section aria-label="混合并行结果对照" data-testid="hybrid-comparison">
    <header className="hp-section-head">
      <h3>同源结果对照</h3>
      <span>Simulation · 离线解码 · 逻辑步</span>
    </header>
    <div className="hp-window-gain">
      <strong>混合窗口收益 {comparable ? `${speedup.toFixed(3)} 倍` : "不适用"}</strong>
      {comparable ? <span>
        ({n(serial.lastDelivery)} − {n(firstArrival)}) / ({n(pipeline.lastDelivery)} − {n(firstArrival)}) · 整批节省 {n(serial.lastDelivery - pipeline.lastDelivery)} 步
      </span> : <span>比较要求两列全部交付、有效输出一致且流水线历时大于零。</span>}
      <span>两列混合沿用同一段表、卡序与通信路径，只改变在途窗口。</span>
    </div>
    <div className="hp-comparison">
      {(Object.keys(columns) as HybridColumn[]).map(column => {
        const run = runs.find(candidate => candidate.plan.column === column);
        const stages = run?.plan.layers.length ?? 0;
        const busy = run?.stages.reduce((sum, stage) => sum + stage.busy, 0) ?? 0;
        const collective = run?.stages.reduce((sum, stage) => sum + stage.collective, 0) ?? 0;
        const capacity = stages * (run?.exposure ?? 0);
        return <article key={column} data-active={selected === column} data-testid={`hybrid-column-${column}`}>
          <h4>{columns[column]}</h4>
          {run && run.plan.layers.length > 0 && <p className="hp-muted">
            PP {stages} × TP {run.plan.degree} · 窗口 {run.plan.window}<br />
            {n(stages * run.plan.degree)} 卡 · 层表 {run.plan.layers.join(" / ")}
          </p>}
          {run?.end != null ? <>
            <span className="hp-delivery" data-testid={`hybrid-last-${column}`}>{n(run.lastDelivery)} <small>末次交付</small></span>
            <Facts items={[
              ["首个位置 / 首条交付", `${n(run.firstToken)} / ${n(run.firstDelivery)}`],
              ["最晚终态", n(run.end)],
              ["有效 / 丢弃位置", `${n(run.deliveredTokens)} / ${n(run.discardedTokens)}`],
              ["计算窗口 E / 气泡", `${n(run.exposure)} 步 · ${fraction(capacity - busy, capacity)}`],
              ["集合 / 阶段总占用", fraction(collective, busy)],
              ["总实发 / 跨机占比", `${bytes(run.sent)} · ${fraction(run.remote, run.sent)}`],
              ["集合 / 前向 / 反馈 · B", `${n(run.ring)} / ${n(run.forward)} / ${n(run.feedback)}`],
            ]} />
          </> : <p className="hp-warning">
            {source.settings.members.length !== 4 && (column === "pp-only" || column === "tp-only")
              ? "仅四卡可运行纯并行参照。"
              : diagnostic(run?.plan.blockers[0] ?? "此列没有可观察时钟。")}
          </p>}
          <button type="button" aria-pressed={selected === column} onClick={() => choose(column)}>查看{columns[column]}</button>
        </article>;
      })}
    </div>
  </section>;
}

function RequestAcrossColumns({ runs, request }: { runs: HybridRun[]; request: string }) {
  return <details className="hp-box">
    <summary>{request} · 跨列请求历时</summary>
    <Table label="同一请求的跨列历时" headers={["比较列", "准入", "入口等待", "阶段就绪等待", "显存释放", "终态"]}>
      {runs.map(run => {
        const row = run.rows.find(item => item.id === request);
        return <tr key={run.plan.column}>
          <th scope="row">{columns[run.plan.column]}</th>
          <td>{n(row?.start)}</td><td>{n(row?.entrance)}</td><td>{n(row?.ready)}</td><td>{n(row?.release)}</td>
          <td>{row ? `${statuses[row.status]} · ${n(row.end)} 步` : "无可运行结果"}</td>
        </tr>;
      })}
    </Table>
  </details>;
}

function RequestDetails({ run, request, step, choose, jump }: {
  run: HybridRun; request: string; step: number; choose: (request: string) => void; jump: (step: number) => void;
}) {
  const failed = run.rows.filter(row => row.status === "failed").length;
  const rejected = run.rows.filter(row => row.status === "rejected").length;
  return <details className="hp-box" open>
    <summary>请求路径 · {n(run.rows.length - failed - rejected)} 交付 / {n(failed)} 失败 / {n(rejected)} 拒绝</summary>
    <Table label="请求历时分解" headers={["请求与终态", "到达 → 准入 → 释放 → 终态", "入口 / 段就绪", "组计算 / 集合", "前向 / 反馈", "槽 / 输出"]}>
      {run.rows.map(row => <tr key={row.id} data-focused={request === row.id}>
        <th scope="row"><button type="button" aria-pressed={request === row.id} onClick={() => choose(row.id)}>{row.id}</button>
          <small className="hp-detail">{statuses[row.status]}{row.reason ? ` · ${reasons[row.reason] ?? row.reason}` : ""}</small>
        </th>
        <td><div className="hp-inline">
          {([
            ["到达", row.arrival], ["准入", row.start], ["释放", row.release], [statuses[row.status], row.end],
          ] as const).map(([label, time]) => time === null ? <span key={label}>—</span> : <button
            key={label} type="button" title={`${row.id} ${label}`} aria-pressed={time === step}
            onClick={() => { choose(row.id); jump(time); }}>{n(time)}</button>)}
        </div></td>
        <td>{n(row.entrance)} / {n(row.ready)} 步</td>
        <td>{n(row.compute)} / {n(row.collective)} 步</td>
        <td>{n(row.forward)} / {n(row.feedback)} 步</td>
        <td>{n(row.slots)} / {n(row.outputs)}</td>
      </tr>)}
    </Table>
  </details>;
}

type Interval = { label: string; from: number; to: number; tone: string };

function Track({ ranges, start, end, step }: {
  ranges: Interval[]; start: number; end: number; step: number;
}) {
  const position = (point: number) => 100 * (point - start) / Math.max(1, end - start);
  return <div className="hp-track" aria-hidden="true">
    {ranges.filter(range => range.to > range.from).map(range => <span
      key={range.label} data-tone={range.tone} title={`${range.label} [${range.from}, ${range.to})`}
      style={{ left: `${position(range.from)}%`, width: `${position(range.to) - position(range.from)}%` }}
    />)}
    {step >= start && step <= end && <i style={{ left: `${position(step)}%` }} />}
  </div>;
}

function RequestTimeline({ run, step, request }: { run: HybridRun; step: number; request: string }) {
  const start = Math.min(...run.rows.map(row => row.arrival));
  const end = run.end ?? start;
  const shown = run.rows.length > 8 && request ? run.rows.filter(row => row.id === request) : run.rows;
  return <div className="hp-timelines" aria-label="请求生命周期时间图">
    <div className="hp-axis"><span>{n(start)}</span><span>{n(end)} 步</span></div>
    {shown.map(row => <div className="hp-lane" key={row.id} title={`${row.id} · ${statuses[row.status]}`}>
      <span>{row.id}</span>
      <Track start={start} end={end} step={step} ranges={[
        { label: "入口等待", from: row.arrival, to: row.start ?? row.end, tone: "queue" },
        { label: "持有显存", from: row.start ?? row.end, to: row.release ?? row.end, tone: "compute" },
        { label: "释放后等最终反馈", from: row.release ?? row.end, to: row.end, tone: "feedback" },
      ]} />
    </div>)}
    <p className="hp-legend"><span data-tone="queue">入口等待</span><span data-tone="compute">持有显存</span>
      <span data-tone="feedback">释放后等最终反馈</span><span>竖线是当前观察步</span></p>
  </div>;
}

function StageDetails({ comparison, run, observation }: {
  comparison: HybridComparison; run: HybridRun; observation: HybridObservation;
}) {
  const { plan } = run;
  const { settings } = comparison.source;
  return <section className="hp-box" aria-label="当前段内服务">
    <h4>阶段服务</h4>
    <Table label="各段占用和当前服务" headers={["阶段 / 全局层", "当前工作", "就绪队列", "逐 Rank 本地计算", "组计算 / 集合 / 空闲 · 步", "占用 / E"]}>
      {plan.layers.map((length, stage) => {
        const first = 1 + plan.layers.slice(0, stage).reduce((sum, size) => sum + size, 0);
        const stats = run.stages.find(candidate => candidate.stage === stage);
        const active = observation.active.find(candidate => candidate.stage === stage);
        const cards = plan.cards.filter(card => card.stage === stage);
        const base = active?.part === "attention" ? settings.attention : settings.feedForward;
        const local = cards.map(card => Math.ceil(base / plan.degree) * card.multiplier);
        const group = Math.max(0, ...local);
        const queue = observation.ready?.filter(ready => ready.stage === stage) ?? [];
        return <tr key={stage}>
          <th scope="row">段 {stage}<small className="hp-detail">第 {first}–{first + length - 1} 层</small></th>
          <td>{active ? <>
            {active.request} · 位置 {active.token} · 第 {active.layer} 层<br />
            {parts[active.part]} · {active.phase ? `${phases[active.phase]} · 轮 ${active.round}` : `组计算 [${n(active.start)}, ${n(active.start + group)})`}
          </> : "当前空闲"}</td>
          <td>{queue.length ? queue.map(entry => <span className="hp-detail" key={entry.request}>
            {entry.request} · 位置 {entry.token} · 等待 {n(observation.step - entry.since)} 步{entry.feedback ? " · 反馈就绪" : ""}
          </span>) : "无"}</td>
          <td>{active?.phase === null ? cards.map((card, index) => {
            const ends = active.start + local[index];
            return <span className="hp-detail" key={card.rank}>Rank {card.rank} · {n(local[index])} 步 · {observation.step >= ends ? "局部完成，等最慢成员" : "计算中"}{local[index] === group ? " · 最慢路径" : ""}</span>;
          }) : "—"}</td>
          <td>{n(stats?.compute)} / {n(stats?.collective)} / {n(stats ? run.exposure - stats.busy : null)}</td>
          <td>{stats ? fraction(stats.busy, run.exposure) : "不适用"}</td>
        </tr>;
      })}
    </Table>
    <p className="hp-muted">组计算取最慢 Rank 的完成步。提前完成的成员在同一计算区间内等待。集合占用包含方向排队。</p>
  </section>;
}

function Admission({ observation, run }: { observation: HybridObservation; run: HybridRun }) {
  return <>
    <div className="hp-callout" aria-label="当前请求资源状态">
      <strong>第 {n(observation.step)} 步结算后</strong>
      <span>窗口 {observation.admitted.length}/{run.plan.window} · {observation.admitted.join("、") || "无请求"}</span>
      <span>显存预留 {observation.reserved.join("、") || "空闲"}</span>
      {observation.admitted.some(id => !observation.reserved.includes(id)) && <span>最终 ID 已移交，等待反馈交付。</span>}
    </div>
    {Boolean(observation.entry?.length) && <section className="hp-box" aria-label="当前入口等待">
      <h4>入口 FIFO 等待</h4>
      <Table label="当前入口试放" headers={["请求", "到达 / 已等待", "当前窗口", "逐卡试放缺口"]}>
        {observation.entry?.map(entry => <tr key={entry.request}>
          <th scope="row">{entry.request}{entry.behind && <small className="hp-detail">排在 {entry.behind} 后</small>}</th>
          <td>{n(entry.since)} / {n(observation.step - entry.since)} 步</td><td>{entry.window ? "已满" : "有空位"}</td>
          <td>{entry.shortages.some(Boolean) ? entry.shortages.map((shortage, global) => shortage > 0
            ? <span className="hp-detail" key={global}>{physical(run.plan.cards[global])} · 缺 {bytes(shortage)}</span> : null)
            : "全部卡可放下"}</td>
        </tr>)}
      </Table>
    </section>}
  </>;
}

function CardDetails({ comparison, run, row, observation, jump }: {
  comparison: HybridComparison; run: HybridRun; row: HybridRow | undefined;
  observation: HybridObservation; jump: (step: number) => void;
}) {
  const { plan } = run;
  const totalWeight = plan.cards.reduce((sum, card) => sum + card.weight, 0);
  const activeRows = run.rows.filter(candidate => observation.reserved.includes(candidate.id));
  const faulted = run.landmarks.fault !== null && observation.step >= run.landmarks.fault;
  const weightsLoaded = !faulted && run.end !== observation.step;
  return <details className="hp-box">
    <summary>逐卡资源与首峰 · 权重合计 {bytes(totalWeight)}</summary>
    <p className="hp-muted">权重 = 2 × (段内可切分参数 / TP 度 + 段内复制参数)。每条增量 = 槽数 × 每槽 KV + 激活 V + 集合块 C。</p>
    <Table label="逐卡原始字节" headers={["物理卡", "段内 Sᵢ / Rᵢ · 参数", "权重 / 有效 · B", "每槽 KV / V / C · B", row ? `${row.id} 增量 / 缺口 · B` : "缺口 · B", "当前占用 · B", "首峰 · B"]}>
      {plan.cards.map(card => {
        const peak = run.ranks.find(rank => rank.global === card.global);
        const addition = (slots: number) => slots * card.kvPerSlot + card.activation + card.scratch;
        const occupied = (weightsLoaded ? card.weight : 0) + activeRows.reduce((sum, active) => sum + addition(active.slots), 0);
        return <tr key={card.global}>
          <th scope="row">{physical(card)}<small className="hp-detail">段 {card.stage} / Rank {card.rank} / 全局 {card.global}</small></th>
          <td>{n(card.split)} / {n(card.replicated)}</td>
          <td>{n(card.weight)} / {n(card.available)}</td>
          <td>{n(card.kvPerSlot)} / {n(card.activation)} / {n(card.scratch)}</td>
          <td>{row ? `${n(addition(row.slots))} / ${n(row.shortages[card.global])}` : "—"}</td>
          <td>{n(occupied)}</td>
          <td>{peak ? <><button type="button" onClick={() => jump(peak.peakStep)}>{n(peak.peak)}</button>
            <small className="hp-detail">{n(peak.peakStep)} 步 · 顺序 {peak.peakOrder} · {peak.peakRequests.join("、") || "仅权重"}</small></> : "—"}</td>
        </tr>;
      })}
    </Table>
    <Table label="逐 Rank 工作历时" headers={["Rank", "计算 / 等慢成员 / 轮末屏障 · 步", "发送 / 接收 · B"]}>
      {run.ranks.map(rank => <tr key={rank.global}>
        <th scope="row">{physical(plan.cards[rank.global])}</th>
        <td>{n(rank.busy)} / {n(rank.wait)} / {n(rank.syncWait)}</td>
        <td>{n(rank.sent)} / {n(rank.received)}</td>
      </tr>)}
    </Table>
    <p className="hp-muted">1 GB = 1,000,000,000 B · 1 GiB = 1,073,741,824 B · 请求上下文上限 {n(comparison.source.settings.context)}。</p>
  </details>;
}

function DirectionDetails({ comparison, run, direction, choose }: {
  comparison: HybridComparison; run: HybridRun; direction: string; choose: (direction: string) => void;
}) {
  const { degree, layers } = run.plan;
  const members = layers.length ? comparison.source.settings.members : [];
  const edges = new Map<string, string[]>();
  function add(kind: HybridKind, from: number, to: number) {
    const key = hybridDirection(members[from], members[to]);
    const group = edges.get(key) ?? [];
    group.push(`${kinds[kind]} · ${Math.floor(from / degree)}/${from % degree} → ${Math.floor(to / degree)}/${to % degree}`);
    edges.set(key, group);
  }
  for (const [global] of members.entries()) {
    const stage = Math.floor(global / degree);
    const rank = global % degree;
    if (degree > 1) add("ring", global, stage * degree + (rank + 1) % degree);
    if (stage < layers.length - 1) add("forward", global, global + degree);
    if (layers.length > 1 && stage === layers.length - 1 && rank === 0) add("feedback", global, 0);
  }
  const links = new Map(comparison.source.settings.links.map(link =>
    [JSON.stringify([link.from, link.fromGpu, link.to, link.toGpu]), link],
  ));
  if (!edges.size) return null;
  return <details className="hp-box">
    <summary>物理方向账单 · {n(edges.size)} 个方向{run.end === null ? "" : ` · 实发 ${bytes(run.sent)}`}</summary>
    <Table label="物理方向及共享逻辑边" headers={["方向", "带宽 / 延迟", "共享逻辑边（阶段 / Rank）", "占用 / 累计排队 · 步", "集合 / 前向 / 反馈 · B"]}>
      {[...edges].map(([key, group]) => {
        const link = links.get(key);
        const stats = run.directions.find(item => item.direction === key);
        return <tr key={key}>
          <th scope="row">{run.end === null ? directionName(key) : <button type="button" aria-pressed={key === direction} onClick={() => choose(key)}>{directionName(key)}</button>}</th>
          <td>{link?.enabled ? `${n(link.bandwidth)} B/步 · ${n(link.latency)} 步` : "缺少启用方向"}</td>
          <td>{group.map(edge => <span className="hp-detail" key={edge}>{edge}</span>)}</td>
          <td>{n(stats?.busy)} / {n(stats?.queued)}</td>
          <td>{n(stats?.ring)} / {n(stats?.forward)} / {n(stats?.feedback)}</td>
        </tr>;
      })}
    </Table>
  </details>;
}

function messageState(message: HybridMessage, step: number, latency: number) {
  if (message.complete) return "已收齐";
  if (message.end !== null) return message.start === null ? "排队后取消" : "传输截断";
  if (message.start === null) return "排队中";
  return step < message.start + latency ? "固定延迟" : "在传";
}

function groupKey(message: HybridMessage) {
  return JSON.stringify([message.kind, message.request, message.token, message.stage, message.layer, message.part, message.phase, message.round]);
}

function clockMessageKey(message: HybridMessage) {
  return `${groupKey(message)}:${message.sender}`;
}

function DirectionTimeline({ messages, step, latency }: { messages: HybridMessage[]; step: number; latency: number }) {
  const first = Math.min(step, ...messages.map(message => message.ready));
  if (first === step) return null;
  return <div className="hp-timelines" aria-label="方向队列和发送时间图">
    <div className="hp-axis"><span>{n(first)}</span><span>{n(step)} 步</span></div>
    {messages.map(message => {
      const end = message.end ?? step;
      const start = message.start ?? end;
      const dataStart = Math.min(end, start + latency);
      return <div className="hp-lane" key={clockMessageKey(message)}>
        <span>{message.request} · 段 {message.stage} · Rank {message.sender}</span>
        <Track start={first} end={step} step={step} ranges={[
          { label: "排队", from: message.ready, to: start, tone: "queue" },
          { label: "固定延迟", from: start, to: dataStart, tone: "latency" },
          { label: "发送载荷", from: dataStart, to: end, tone: "sending" },
        ]} />
      </div>;
    })}
    <p className="hp-legend"><span data-tone="queue">排队</span><span data-tone="latency">固定延迟</span>
      <span data-tone="sending">发送载荷</span><span>截至当前观察步</span></p>
  </div>;
}

function MessageInspector({ comparison, run, observation, direction, request, kind, chooseDirection, select, jump }: {
  comparison: HybridComparison; run: HybridRun; observation: HybridObservation;
  direction: string; request: string; kind: "" | HybridKind; chooseDirection: (direction: string) => void;
  select: (message: HybridMessage) => void; jump: (step: number) => void;
}) {
  const { step, messages } = observation;
  const { cards, degree, geometry } = run.plan;
  const links = new Map(comparison.source.settings.links.map(link =>
    [JSON.stringify([link.from, link.fromGpu, link.to, link.toGpu]), link],
  ));
  const shown = messages.filter(message =>
    direction ? message.direction === direction : (!kind || message.kind === kind) && (!request || message.request === request),
  );
  const groups = new Map<string, HybridMessage[]>();
  for (const message of messages) {
    const key = groupKey(message);
    const group = groups.get(key) ?? [];
    group.push(message);
    groups.set(key, group);
  }
  const related = new Set(shown.map(groupKey));
  const busiest = direction ? shown.find(message => message.start !== null && message.end === null) : undefined;
  const previous = direction ? shown.filter(message => message.end === step && message.start !== null && message.complete) : [];
  const queued = direction ? shown.filter(message => message.start === null && message.end === null) : [];
  function description(message: HybridMessage) {
    return `${message.request} · 位置 ${message.token} · 段 ${message.stage} · ${kinds[message.kind]}`;
  }
  return <section className="hp-box" aria-label="传输与依赖" data-testid="hybrid-messages">
    <header className="hp-section-head">
      <h4>{direction ? directionName(direction) : "传输与依赖"}</h4>
      {direction && <button type="button" onClick={() => chooseDirection("")}>清除方向筛选</button>}
    </header>
    {direction && <p className="hp-callout">
      当前占用 {busiest ? description(busiest) : "空闲"} · 等待 {queued.length ? queued.map(description).join("、") : "无"}
      {previous.length > 0 && <> · 当步释放方向 {previous.map(description).join("、")}</>}
    </p>}
    {direction && <p className="hp-muted">方向内不抢占。先比较就绪步，同一步按发送阶段、原始请求行、位置、消息类型及集合坐标仲裁。反向独立。</p>}
    {direction && shown.length > 0 && <DirectionTimeline messages={shown} step={step} latency={links.get(direction)?.latency ?? 0} />}
    {!shown.length ? <p className="hp-muted">当前观察步没有符合条件的消息。可按绝对步、事件或逻辑坐标定位。</p> :
      <Table label="当前消息与方向占用" headers={["消息", "发 → 收", "物理方向", "就绪 / 开始 / 结束", "排队 / 实发", "状态"]}>
        {shown.map(message => {
          const { ready, start, end, stage, sender, receiver } = message;
          const to = message.kind === "forward" ? stage + 1 : message.kind === "feedback" ? 0 : stage;
          const link = links.get(message.direction);
          const latency = link?.latency ?? 0;
          const spanStart = start ?? ready;
          const until = end ?? step;
          const localWait = spanStart - ready + (start === null ? until - ready : 0);
          const chunk = geometry.vector / (2 * degree);
          const contributors = hybridContributors(message, degree);
          return <tr key={clockMessageKey(message)}>
            <th scope="row"><button type="button" onClick={() => select(message)}>{description(message)}</button>
              {message.layer !== null && message.part !== null && message.phase !== null && <small className="hp-detail">
                第 {message.layer} 层 · {parts[message.part]} · {phases[message.phase]} · 轮 {message.round}
              </small>}
              {message.block !== null && <small className="hp-detail">
                块 {message.block} · 元素 [{message.block * chunk}, {(message.block + 1) * chunk}) · 贡献 Rank {contributors.join("、")}
              </small>}
            </th>
            <td>段 {stage} / Rank {sender} <small className="hp-detail">{physical(cards[stage * degree + sender])}</small>
              段 {to} / Rank {receiver} <small className="hp-detail">{physical(cards[to * degree + receiver])}</small>
            </td>
            <td><button type="button" onClick={() => chooseDirection(message.direction)}>{directionName(message.direction)}</button>
              {link && <small className="hp-detail">{n(link.bandwidth)} B/步 · 延迟 {n(latency)} 步</small>}</td>
            <td><div className="hp-inline">{([["就绪", ready], ["开始", start], ["结束", end]] as const).map(([label, time]) =>
              time === null ? <span key={label}>—</span> : <button type="button" key={label} title={label} onClick={() => jump(time)}>{n(time)}</button>,
            )}</div></td>
            <td>{n(localWait)} 步<br />{n(message.sent)} / {bytes(message.bytes)}
              {start !== null && start > ready && <button type="button" className="hp-detail"
                onClick={() => { chooseDirection(message.direction); jump(ready); }}>查看就绪时的占用</button>}
            </td>
            <td>{messageState(message, step, latency)}</td>
          </tr>;
        })}
      </Table>}
    <div className="hp-dependencies">
      {[...groups].filter(([key]) => related.has(key)).map(([key, group]) => {
        const message = group[0];
        if (message.kind === "feedback") return null;
        const done = group.filter(edge => edge.complete).length;
        const sent = group.reduce((sum, edge) => sum + edge.sent, 0);
        const receiving = Array.from({ length: degree }, (_, rank) => group.find(edge => edge.receiver === rank));
        const all = done === degree;
        const last = all ? Math.max(...group.map(edge => edge.end ?? 0)) : null;
        const critical = all ? group.filter(edge => edge.end === last).map(edge => edge.sender).sort((left, right) => left - right) : [];
        return <div className="hp-callout" key={key} data-testid={message.kind === "forward" ? "hybrid-forward-bitmap" : "hybrid-round-bitmap"}>
          <strong>{description(message)} · {done}/{degree} 到齐</strong>
          {message.kind === "forward" ? <span>逻辑载荷 {bytes(geometry.vector)} · 计划发送 {bytes(degree * geometry.vector)} · 已发 {bytes(sent)}</span>
            : <span>第 {message.layer} 层 · {message.phase && phases[message.phase]} · 轮 {message.round} · 已发 {bytes(sent)} · {all ? "整轮已提交" : "整轮未提交"}</span>}
          <span>{receiving.map((edge, rank) => `Rank ${rank} ${edge?.complete ? "已收齐" : "未收齐"}`).join(" · ")}</span>
          {last === null ? <span>{message.kind === "forward" ? "下游须等所有副本到齐。" : "下一轮须等所有分块到齐。"}</span>
            : <span>最后到齐 {n(last)} 步 · 关键发送 Rank {critical.join("、")}</span>}
          {message.kind === "ring" && <span>{group.map(edge => {
            const incoming = receiving[edge.sender];
            const wait = incoming?.complete && edge.complete
              ? Math.max(0, (last ?? step) - Math.max(incoming.end ?? step, edge.end ?? step)) : null;
            return `Rank ${edge.sender} 屏障 ${wait === null ? "尚未完成收发" : `${n(wait)} 步`}`;
          }).join(" · ")}</span>}
        </div>;
      })}
    </div>
  </section>;
}

const eventWords: Record<string, string> = {
  resident: "权重驻留", unload: "卸载权重", arrival: "请求到达", admitted: "准入并预留显存", release: "释放请求显存",
  delivered: "交付并归还窗口", failed: "中断并清理请求", rejected: "拒绝请求", handoff: "最终 ID 移交",
  offline: "成员计算离线", "entrance-wait": "入口队首等待", "stage-ready": "阶段工作就绪", "stage-start": "阶段接手",
  "compute-start": "开始局部计算", "rank-complete": "Rank 局部计算完成", "compute-complete": "组计算完成",
  "round-complete": "提交整轮", "collective-complete": "完成集合", "layer-complete": "完成全局层", "stage-complete": "完成阶段",
  "forward-arrived": "所有前向副本到齐", "token-returned": "输出位置返回",
};

function eventName(event: HybridEvent) {
  if (eventWords[event.type]) return eventWords[event.type];
  const [kind, action] = event.type.split("-") as [HybridKind, string];
  const actions: Record<string, string> = { ready: "就绪", start: "开始发送", complete: "完成传输", cancel: "截断或撤销" };
  return kinds[kind] && actions[action] ? `${kinds[kind]} · ${actions[action]}` : event.type;
}

function eventDetail(event: HybridEvent) {
  if (event.type === "entrance-wait") return event.detail.split(", ").map(item => {
    if (item === "window") return "窗口已满";
    const [rank, shortage] = item.split(":");
    return shortage ? `全局卡 ${rank} 缺 ${shortage}` : item;
  }).join(" · ");
  if (event.type === "compute-start") {
    const [layer, part] = event.detail.split(" ") as [string, keyof typeof parts];
    return `第 ${layer} 层 · ${parts[part] ?? part}`;
  }
  if (event.type === "rank-complete") return `Rank ${event.detail}`;
  if (event.type === "layer-complete") return `第 ${event.detail} 层`;
  const rawDirection = event.detail.match(/\[.*\]/)?.[0];
  if (rawDirection) return event.detail.replace(rawDirection, directionName(rawDirection));
  return reasons[event.detail] ?? (event.detail || "—");
}

function Events({ observation, order, setOrder, jump }: {
  observation: HybridObservation; order: number | null; setOrder: (order: number) => void; jump: (step: number) => void;
}) {
  const { events, step } = observation;
  const selected = events.find(event => event.order === order);
  return <details className="hp-box" open>
    <summary>同一步事件顺序 · {events.length} 项</summary>
    {events.some(event => event.type === "offline") && step > 0 && <button type="button" onClick={() => jump(step - 1)}>查看离线前一逻辑步</button>}
    {selected && <p className="hp-callout">第 {n(step)} 步 · 顺序 {selected.order} · {eventName(selected)} · {eventDetail(selected)}</p>}
    {events.length === 0 ? <p className="hp-muted">此处位于事件之间。消息字节与计算状态按当前逻辑步结算。</p> :
      <Table label="同一步可观察顺序" headers={["顺序", "事件", "请求", "发送或处理阶段", "详情"]}>
        {events.map(event => <tr key={event.order} data-focused={order === event.order}>
          <th scope="row"><button type="button" aria-pressed={order === event.order} onClick={() => setOrder(event.order)}>{event.order}</button></th>
          <td>{eventName(event)}</td><td>{event.request ?? "—"}</td><td>{n(event.stage)}</td><td>{eventDetail(event)}</td>
        </tr>)}
      </Table>}
  </details>;
}

type Coordinate = {
  request: string; token: string; kind: HybridKind; stage: string; layer: string;
  part: NonNullable<HybridMessage["part"]>; phase: NonNullable<HybridMessage["phase"]>;
  round: string; sender: string;
};
type ClockPoints = Partial<Record<HybridColumn, number | null>>;
type ResultSelection = { column: HybridColumn; step: number };
type HybridResultsProps = {
  comparison: HybridComparison;
  onSelect: (point: ResultSelection | null) => void;
};

const landmarks = {
  ring: "首个集合轮", forward: "首个前向交接", contention: "首次方向争用", fault: "计算离线", delivery: "末次交付",
} satisfies Record<keyof HybridRun["landmarks"], string>;

function AlignedObservation({ comparison, onSelect }: HybridResultsProps) {
  const { runs, source } = comparison;
  const [column, setColumn] = useState<HybridColumn>("hybrid-pipeline");
  const [absolute, setAbsolute] = useState(0);
  const [raw, setRaw] = useState("0");
  const [points, setPoints] = useState<ClockPoints | null>(null);
  const [clockError, setClockError] = useState("");
  const [locateError, setLocateError] = useState("");
  const [playing, setPlaying] = useState(false);
  const [order, setOrder] = useState<number | null>(null);
  const [direction, setDirection] = useState("");
  const [kind, setKind] = useState<"" | HybridKind>("");
  const [requestFilter, setRequestFilter] = useState("");
  const [coordinate, setCoordinate] = useState<Coordinate>({
    request: source.settings.requests[0]?.id ?? "", token: "1", kind: "ring",
    stage: "0", layer: "1", part: "attention", phase: "reduce-scatter", round: "0", sender: "0",
  });
  const run = runs.find(candidate => candidate.plan.column === column);
  const end = run?.end ?? null;
  const point = points ? points[column] ?? null : absolute;
  const step = end === null || point === null ? null : Math.min(point, end);
  const observation = useMemo(() => step === null ? null : observeHybrid(comparison, column, step), [comparison, column, step]);
  const selectedRequest = source.settings.requests.find(request => request.id === coordinate.request);

  function resetClockInput(value: number) {
    setRaw(String(value));
    setClockError("");
    setOrder(null);
  }

  function move(value: number, stop: boolean) {
    setAbsolute(value);
    setPoints(null);
    resetClockInput(value);
    if (stop) setPlaying(false);
    onSelect({ column, step: value });
  }

  useEffect(() => {
    if (!playing || observation?.next == null) return;
    const next = observation.next;
    const timer = setTimeout(() => move(next, next === end), 420);
    return () => clearTimeout(timer);
  }, [playing, observation]);

  function chooseColumn(next: HybridColumn) {
    setColumn(next);
    setPlaying(false);
    setDirection("");
    const actualEnd = runs.find(candidate => candidate.plan.column === next)?.end ?? null;
    const target = points ? points[next] ?? null : absolute;
    const landing = actualEnd === null || target === null ? null : Math.min(actualEnd, target);
    resetClockInput(landing ?? absolute);
    onSelect(landing === null ? null : { column: next, step: landing });
  }

  function jumpAbsolute() {
    const value = end === null ? null : integer(raw, 0, end);
    if (value === null) {
      setClockError(end === null ? "当前列没有可观察时钟。" : `请输入 0 至 ${n(end)} 的整数逻辑步。`);
      return;
    }
    move(value, true);
  }

  function chooseRequest(request: string) {
    setRequestFilter(request);
    if (request) setCoordinate(previous => ({ ...previous, request, token: "1" }));
  }

  function selectMessage(message: HybridMessage) {
    setCoordinate(previous => ({
      request: message.request,
      token: String(message.token),
      kind: message.kind,
      stage: String(message.stage),
      layer: message.layer === null ? previous.layer : String(message.layer),
      part: message.part ?? previous.part,
      phase: message.phase ?? previous.phase,
      round: message.round === null ? previous.round : String(message.round),
      sender: String(message.sender),
    }));
    setRequestFilter(message.request);
    setLocateError("");
  }

  function locate() {
    if (!run) return;
    const { kind, part, phase, request } = coordinate;
    const token = integer(coordinate.token, 1, selectedRequest?.outputTokens ?? 0);
    const layer = kind === "ring" ? integer(coordinate.layer, 1, source.model.definition.layers) : null;
    const round = kind === "ring" ? integer(coordinate.round, 0, run.plan.degree - 2) : null;
    const sender = kind === "feedback" ? 0 : integer(coordinate.sender, 0, run.plan.degree - 1);
    const stage = kind === "forward" ? integer(coordinate.stage, 0, run.plan.layers.length - 2) : null;
    if (token === null || sender === null || kind === "ring" && (layer === null || round === null) || kind === "forward" && stage === null) {
      setLocateError("请核对位置、全局层、阶段、轮次和发送 Rank 的范围。");
      return;
    }
    const boundary = stage === null ? null : run.plan.layers.slice(0, stage + 1).reduce((sum, size) => sum + size, 0);
    const match = (candidate: HybridRun) => {
      if (candidate.end === null || sender >= candidate.plan.degree) return null;
      if (round !== null && round >= candidate.plan.degree - 1) return null;
      if (kind === "feedback" && candidate.plan.layers.length <= 1) return null;
      const query: Partial<HybridMessage> = { kind, request, token, sender };
      if (kind === "ring") Object.assign(query, { layer, part, phase, round });
      if (boundary !== null) {
        let cumulative = 0;
        const corresponding = candidate.plan.layers.slice(0, -1).findIndex(size => (cumulative += size) === boundary);
        if (corresponding < 0) return null;
        query.stage = corresponding;
      }
      return locateHybrid(comparison, candidate.plan.column, query);
    };
    const located = match(run);
    if (located === null) {
      setLocateError("当前列没有这条消息。检查所选路径、轮次及请求是否在消息生成前终止。");
      return;
    }
    setPoints(Object.fromEntries(runs.map(candidate => [candidate.plan.column, candidate === run ? located : match(candidate)])));
    setAbsolute(located);
    setPlaying(false);
    setDirection("");
    setRequestFilter(request);
    setKind(kind);
    setLocateError("");
    resetClockInput(located);
    onSelect({ column, step: located });
  }

  function field<Key extends keyof Coordinate>(key: Key, value: Coordinate[Key]) {
    setCoordinate(previous => ({ ...previous, [key]: value }));
    setLocateError("");
  }

  return <section className="hybrid-results" data-testid="hybrid-results"
    onKeyDown={event => {
      if (event.key === "Escape" && !event.nativeEvent.isComposing && playing) {
        event.stopPropagation();
        setPlaying(false);
      }
    }}>
    <Overview comparison={comparison} selected={column} choose={chooseColumn} />
    <section className="hp-inspector" aria-label={`${columns[column]}单列详情`}>
      <header className="hp-section-head">
        <h3>{columns[column]} · 统一时间图</h3>
        {run?.plan.bound !== null && run?.plan.bound !== undefined && <span>保守上界 {n(run.plan.bound)} 步</span>}
      </header>
      {end === null && <p className="hp-warning">本列没有可观察时钟。</p>}
      {run && run.plan.blockers.length > 0 && <ul className="hp-warning">
        {run.plan.blockers.map((blocker, index) => <li key={index}>{diagnostic(blocker)}</li>)}
      </ul>}
      {run && end === null && <DirectionDetails comparison={comparison} run={run} direction={direction} choose={setDirection} />}
      {run && end !== null && <>
        <section className="hp-box hp-clock" aria-label="绝对时钟控制">
          <div className="hp-controls">
            <button type="button" aria-pressed={playing} disabled={observation?.next == null}
              onClick={() => setPlaying(previous => !previous)}>{playing ? "暂停观察" : "播放事件"}</button>
            <button type="button" disabled={observation?.previous == null}
              onClick={() => { if (observation?.previous != null) move(observation.previous, true); }}>上一事件</button>
            <button type="button" disabled={observation?.next == null}
              onClick={() => { if (observation?.next != null) move(observation.next, true); }}>下一事件</button>
            <label>绝对逻辑步
              <input data-testid="hybrid-step" value={raw} inputMode="numeric" aria-invalid={Boolean(clockError)}
                aria-describedby={clockError ? "hybrid-step-error" : undefined}
                onChange={event => { setRaw(event.target.value); setClockError(""); setPlaying(false); }}
                onKeyDown={event => {
                  if (event.key !== "Enter" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                  event.preventDefault();
                  jumpAbsolute();
                }} />
            </label>
            <button type="button" data-testid="hybrid-jump" onClick={jumpAbsolute}>跳到绝对步</button>
            <span className="hp-current" data-testid="hybrid-current-step">{step === null ? "无相同位置" : `${n(step)} / ${n(end)} 步`}</span>
          </div>
          {clockError && <p className="hp-warning" role="alert" id="hybrid-step-error">{clockError}</p>}
          <div className="hp-inline" aria-label="当前列关键事件">
            {(Object.keys(landmarks) as (keyof typeof landmarks)[]).map(key => {
              const value = run.landmarks[key];
              return <button type="button" key={key} disabled={value === null} onClick={() => { if (value !== null) move(value, true); }}>
                {landmarks[key]} {n(value)}
              </button>;
            })}
            <button type="button" onClick={() => move(end, true)}>列终态 {n(end)}</button>
          </div>
          {step !== null && <RequestTimeline run={run} step={step} request={requestFilter} />}
        </section>
        <details className="hp-box" open>
          <summary>按逻辑坐标定位</summary>
          <div className="hp-controls">
            <label>定位请求<select value={coordinate.request} onChange={event => chooseRequest(event.target.value)}>
              {source.settings.requests.map(request => <option key={request.id}>{request.id}</option>)}
            </select></label>
            <label>输出位置<input inputMode="numeric" value={coordinate.token} onChange={event => field("token", event.target.value)} /></label>
            <label>消息类型<select value={coordinate.kind} onChange={event => field("kind", event.target.value as HybridKind)}>
              {Object.entries(kinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select></label>
            {coordinate.kind === "forward" && <label>发送阶段<input inputMode="numeric" value={coordinate.stage} onChange={event => field("stage", event.target.value)} /></label>}
            {coordinate.kind === "ring" && <>
              <label>全局层<input inputMode="numeric" value={coordinate.layer} onChange={event => field("layer", event.target.value)} /></label>
              <label>子层<select value={coordinate.part} onChange={event => field("part", event.target.value as Coordinate["part"])}>
                <option value="attention">{parts.attention}</option><option value="ffn">{parts.ffn}</option>
              </select></label>
              <label>集合阶段<select value={coordinate.phase} onChange={event => field("phase", event.target.value as Coordinate["phase"])}>
                <option value="reduce-scatter">{phases["reduce-scatter"]}</option><option value="all-gather">{phases["all-gather"]}</option>
              </select></label>
              <label>轮号<input inputMode="numeric" value={coordinate.round} onChange={event => field("round", event.target.value)} /></label>
            </>}
            {coordinate.kind !== "feedback" && <label>发送 Rank<input inputMode="numeric" value={coordinate.sender} onChange={event => field("sender", event.target.value)} /></label>}
            <button type="button" data-testid="hybrid-locate" onClick={locate}>定位消息就绪</button>
          </div>
          {locateError && <p role="alert" className="hp-warning">{locateError}</p>}
        </details>
      </>}
      <div className="hp-alignment" aria-label="跨列观察位置">
        {runs.map(candidate => {
          const col = candidate.plan.column;
          const target = points ? points[col] : absolute;
          const actualEnd = candidate.end;
          const location = actualEnd === null ? "无时钟"
            : target == null ? "无相同坐标"
              : target > actualEnd ? `终态 ${n(actualEnd)} 步` : `${n(target)} 步`;
          return <button type="button" key={col} aria-pressed={col === column} onClick={() => chooseColumn(col)}>
            {columns[col]} · {location}
          </button>;
        })}
      </div>
      {run && observation && <>
        <Admission observation={observation} run={run} />
        <StageDetails comparison={comparison} run={run} observation={observation} />
        <div className="hp-controls" aria-label="消息筛选">
          <label>观察请求<select value={requestFilter} onChange={event => chooseRequest(event.target.value)}>
            <option value="">全部请求</option>
            {run.rows.map(row => <option key={row.id}>{row.id}</option>)}
          </select></label>
          <label>观察消息<select value={kind} onChange={event => { setKind(event.target.value as "" | HybridKind); setDirection(""); }}>
            <option value="">全部消息</option>
            {Object.entries(kinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <label>观察物理方向<select value={direction} onChange={event => setDirection(event.target.value)}>
            <option value="">全部方向</option>
            {run.directions.map(lane => <option key={lane.direction} value={lane.direction}>{directionName(lane.direction)}</option>)}
          </select></label>
        </div>
        <MessageInspector comparison={comparison} run={run} observation={observation} direction={direction}
          request={requestFilter} kind={kind} chooseDirection={setDirection} select={selectMessage} jump={value => move(value, true)} />
        <Events observation={observation} order={order} setOrder={setOrder} jump={value => move(value, true)} />
        <RequestDetails run={run} request={requestFilter} step={observation.step} choose={chooseRequest} jump={value => move(value, true)} />
        {requestFilter && <RequestAcrossColumns runs={runs} request={requestFilter} />}
        <DirectionDetails comparison={comparison} run={run} direction={direction} choose={setDirection} />
        <CardDetails comparison={comparison} run={run} row={run.rows.find(row => row.id === requestFilter)}
          observation={observation} jump={value => move(value, true)} />
      </>}
    </section>
  </section>;
}

export function HybridResults(props: HybridResultsProps) {
  const [mounted, setMounted] = useState({ comparison: props.comparison, revision: 0 });
  if (mounted.comparison !== props.comparison) {
    setMounted({ comparison: props.comparison, revision: mounted.revision + 1 });
  }
  return <AlignedObservation key={mounted.revision} {...props} />;
}
