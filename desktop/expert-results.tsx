import { useEffect, useMemo, useState, type ReactNode } from "react";
import { weightedExpertMerge } from "../src/expert-exchange.ts";
import { expertParameters, GiB } from "../src/domain.ts";
import type { ExpertPoint } from "../src/expert-record.ts";
import { locateExpert, observeExpert } from "../src/expert-scheduling.ts";
import {
  expertColumns, type ExpertColumn, type ExpertComparison, type ExpertObservation,
  type ExpertPhase, type ExpertRun, type ExpertTicket,
} from "../src/expert-types.ts";
import "./expert-results.css";

const columns = {replica:"全副本本地", linear:"连续放置", "round-robin":"轮转放置", manual:"手动放置"};
const phases = {common:"共享计算", dispatch:"分发", compute:"专家计算", combine:"回送", merge:"加权合并", idle:"空闲"};
const statuses = {delivered:"已完成", failed:"已中断", rejected:"已拒绝"};
const landmarks = {layer:"首层", packet:"首包", contention:"首次排队", skew:"首次最大倾斜", delivery:"最后位置交付", fault:"离线"};
const numberFormat = new Intl.NumberFormat("zh-CN");
const n = (value: number | bigint | null | undefined) => value == null ? "—" : numberFormat.format(value);
const bytes = (value: number | bigint | null | undefined) => value == null ? "未知" : n(value) + " B";
const steps = (value: number | null | undefined) => value == null ? "—" : n(value) + " 步";
const names = (ticket: ExpertTicket) => ticket.request + " · 位置 " + ticket.token + " · 第 " + ticket.layer + " 层 · 选择 " + ticket.choice;

function directionName(key: string) {
  try {
    const [from, fromGpu, to, toGpu] = JSON.parse(key);
    return (fromGpu == null ? from : from + "/" + fromGpu) + " → " + (toGpu == null ? to : to + "/" + toGpu);
  } catch {
    return key;
  }
}

function integer(raw: string, min: number, max: number) {
  const value = Number(raw);
  return /^[0-9]+$/.test(raw) && Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
}

function ties<T>(items: T[], score: (item: T) => number) {
  const best = Math.max(0, ...items.map(score));
  return best > 0 ? items.filter(item => score(item) === best) : [];
}

function Table({ label, headers, children, testId }: {
  label: string; headers: string[]; children: ReactNode; testId?: string;
}) {
  return <div className="ep-table" role="region" aria-label={label} tabIndex={0} data-testid={testId}>
    <table aria-label={label}>
      <thead><tr>{headers.map(header => <th scope="col" key={header}>{header}</th>)}</tr></thead>
      <tbody>{children}</tbody>
    </table>
  </div>;
}

function Facts({ items }: {items:[string, ReactNode][]}) {
  return <dl className="ep-facts">{items.map(([label, value]) =>
    <div key={label}><dt>{label}</dt><dd>{value}</dd></div>,
  )}</dl>;
}

function Overview({ comparison, column, choose }: {
  comparison: ExpertComparison; column: ExpertColumn; choose: (column: ExpertColumn) => void;
}) {
  const { requests } = comparison.source.settings;
  const first = Math.min(...requests.map(request => request.arrivalStep));
  const runFor = (key: ExpertColumn) => comparison.runs.find(item => item.plan.column === key);
  const completion = (run: ExpertRun | undefined) => run && run.rows.length === requests.length &&
    run.rows.every(row => row.status === "delivered") ? run.lastDelivery : null;
  const completed = comparison.runs.map(completion).filter((item): item is number => item !== null);
  const best = completed.length > 0 ? Math.min(...completed) : null;
  const winnerCount = completed.filter(item => item === best).length;
  return <section aria-label="专家并行四列对照" data-testid="expert-comparison">
    <h3>同源四列对照</h3>
    <p className="ep-muted">Simulation · 离线解码 · 同一批请求 · 逻辑步</p>
    <div className="ep-comparison">
      {expertColumns.map((candidate, index) => {
        const run = runFor(candidate);
        const done = completion(run);
        const delivered = run?.rows.filter(row => row.status === "delivered").length ?? 0;
        const rejected = run?.rows.filter(row => row.status === "rejected").length ?? 0;
        const outgoing = (phase: "dispatch" | "combine") =>
          run?.directions.filter(item => item.phase === phase).reduce((sum, item) => sum + item.sent, 0);
        const busyRanks = (field: "choices" | "busy") => run ?
          ties(run.ranks, rank => rank[field]).map(rank => "R" + rank.rank).join("、") || "—" : "—";
        const equivalent = run && expertColumns.slice(0,index).find(key => {
          const cards = runFor(key)?.plan.cards;
          return cards?.length === run.plan.cards.length &&
            cards.every((card, offset) => card.experts.join() === run.plan.cards[offset].experts.join());
        });
        return <article key={candidate} data-active={candidate === column} data-testid={"expert-column-" + candidate}>
          <h4>{columns[candidate]}</h4>
          {equivalent && <span className="ep-muted">放置等同于{columns[equivalent]}</span>}
          {run && run.plan.blockers.length === 0 ? <>
            <strong className="ep-total" data-testid={"expert-last-" + candidate} data-step={done ?? undefined}>{steps(done)}</strong>
            <span className="ep-muted">整批完成{done !== null && done === best && completed.length > 1 &&
              (winnerCount > 1 ? " · 并列最快" : " · 最快")}</span>
            <Facts items={[
              ["完成 / 中断 / 拒绝", delivered + " / " + (run.rows.length - delivered - rejected) + " / " + rejected],
              ["交付位置", n(run.rows.reduce((sum, row) => sum + row.outputs.length, 0))],
              ["首位置 / 首条完整", n(run.firstToken) + " / " + n(run.firstDelivery)],
              ["整批跨度 / 最后终态", (done === null ? "—" : n(done - first)) + " / " + n(run.end)],
              ["最忙卡 / 耗时最长卡", busyRanks("choices") + " / " + busyRanks("busy")],
              ["最忙方向", ties(run.directions, item => item.busy).map(item =>
                directionName(item.direction) + " · " + phases[item.phase]).join("、") || "—"],
              ["分发 / 回送实发", bytes(outgoing("dispatch")) + " / " + bytes(outgoing("combine"))],
              ["跨机 / 本地率", bytes(run.remote) + " / " + (run.choices > 0 ? (100 * run.local / run.choices).toFixed(1) + "%" : "不适用")],
              ["逐卡峰值", run.ranks.map(rank => "R" + rank.rank + " " + bytes(rank.peak)).join(" · ") || "—"],
            ]}/>
          </> : <p className="ep-error">{run ? "受阻 · " + run.plan.blockers.length + " 项" : "无此列结果"}</p>}
          <button type="button" disabled={!run} aria-pressed={column === candidate} onClick={() => choose(candidate)}
            data-testid={"expert-select-" + candidate}>查看{columns[candidate]}</button>
        </article>;
      })}
    </div>
  </section>;
}

function ResourceLedger({ comparison, run, go }: {
  comparison: ExpertComparison; run: ExpertRun; go: (step: number) => void;
}) {
  const [rank, setRank] = useState(0);
  const { cards, pools, requests, vector, blockers } = run.plan;
  const card = cards.find(item => item.rank === rank) ?? cards[0];
  const model = expertParameters(comparison.source.model.definition);
  const work = (BigInt(model?.activeExperts ?? 0) + 1n) * BigInt(vector);
  const source = comparison.source.nodes.find(item => item.node === card?.node);
  const gpu = source?.pools.find(pool => pool.kind === "gpu" && pool.id === card?.gpu);
  const pressure = source?.faults.reduce((sum, fault) =>
    fault.kind === "vram-pressure" && fault.target === card?.gpu ? sum + BigInt(fault.bytes) : sum, 0n);
  return <details className="ep-box" data-testid="expert-resources">
    <summary>显存账单与试放</summary>
    {model && <p className="ep-muted">共享 {n(model.common)} 参数 · 全部专家 {n(model.totalRouted)} 参数 · 每位置理论激活 {n(model.active)} 参数</p>}
    <Table label="逐卡常驻与峰值" headers={["物理卡", "常驻专家", "权重 W", "交换区 B", "净可用", "常驻后余量", "首峰"]}>
      {cards.map(item => {
        const peak = run.ranks.find(result => result.rank === item.rank);
        const remaining = BigInt(item.available) - BigInt(item.weight) - BigInt(item.buffer);
        return <tr key={item.rank} data-focused={card?.rank === item.rank}>
          <th scope="row"><button type="button" aria-pressed={card?.rank === item.rank}
            data-testid={"expert-card-" + item.rank} onClick={() => setRank(item.rank)}>R{item.rank} · {item.node}/{item.gpu}</button></th>
          <td>{n(item.experts.length)} 位</td><td>{bytes(item.weight)}</td><td>{bytes(item.buffer)}</td>
          <td>{bytes(item.available)}</td><td className={remaining < 0n ? "ep-error" : undefined}>{bytes(remaining)}</td>
          <td>{blockers.length === 0 && peak ? <><button type="button" onClick={() => go(peak.peakStep)}>{steps(peak.peakStep)}</button>
            <div>{bytes(peak.peak)} · 动作 {n(peak.peakOrder)}</div><div>活动 {peak.peakRequests.join("、") || "无"}</div>
            <div>余 {bytes(item.available - peak.peak)}</div></> : "—"}</td>
        </tr>;
      })}
    </Table>
    {card && <div className="ep-callout">
      <strong>R{card.rank} · {card.node}/{card.gpu}</strong>
      <span>每层常驻专家 {card.experts.join("、") || "无"} · 耗时倍率 ×{card.multiplier}</span>
      <span>权重 {bytes(card.weight)} · {(card.weight / GiB).toFixed(3)} GiB · 每 KV 槽 {bytes(card.kvPerSlot)}</span>
      {gpu && <span>容量 {bytes(gpu.capacity)} · 系统预留 {bytes(gpu.reserved)} · 显存压力 {bytes(pressure)}
        {gpu.owners.length === 0 ? " · 无旧占用" : " · 旧占用 " + gpu.owners.map(owner => owner.ownerId + " / " + owner.id + " " + bytes(owner.bytes)).join("、")}</span>}
    </div>}
    {card && <Table label="归属卡请求试放" headers={["请求", "逻辑上下文", "实际槽位", "KV", "归属工作区", "请求增量 J", "空闲试放余量"]}>
      {requests.filter(request => request.home === card.rank).map(request => {
        const input = comparison.source.settings.requests.find(item => item.id === request.id);
        const remaining = BigInt(card.available) - BigInt(card.weight) - BigInt(card.buffer) - BigInt(request.bytes);
        return <tr key={request.id}>
          <th scope="row">{request.id}</th><td>{input ? n(input.inputTokens + input.outputTokens) : "—"}</td>
          <td>{n(request.slots)}</td><td>{bytes(BigInt(request.bytes) - work)}</td><td>{bytes(work)}</td>
          <td>{bytes(request.bytes)}</td><td className={remaining < 0n ? "ep-error" : undefined}>{bytes(remaining)}</td>
        </tr>;
      })}
    </Table>}
    {pools.length > 0 && <Table label="每节点模型文件与内存" headers={["节点 / 资源", "可用", "需求"]}>
      {pools.map(pool => <tr key={pool.node + "/" + pool.id}><th scope="row">{pool.node} / {pool.id}</th>
        <td>{bytes(pool.available)}</td><td>{bytes(pool.required)}</td></tr>)}
    </Table>}
  </details>;
}

function RunReport({ run, go }: {run:ExpertRun; go:(step:number)=>void}) {
  const mean = (values: number[]) => values.length === 0 ? "不适用" :
    (values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(2) + " 步 · " + values.length + " 条";
  const wall = (Object.keys(phases) as (keyof typeof phases)[]).map(phase => ({phase, value:run.times[phase]}));
  const total = wall.reduce((sum, item) => sum + item.value, 0);
  const hottest = ties(run.hits.map((hits, expert) => ({hits, expert})), item => item.hits);
  return <details className="ep-box" data-testid="expert-run-report">
    <summary>整批指标、终态与阶段耗时</summary>
    <div className="ep-callout">
      <span>首位置平均 {mean(run.rows.filter(row => row.outputs.length > 0).map(row => row.outputs[0] - row.arrival))}</span>
      <span>整条平均 {mean(run.rows.filter(row => row.status === "delivered").map(row => row.end - row.arrival))}</span>
      <span>最热专家 {hottest.map(item => "E" + item.expert + "（" + n(item.hits) + " 次）").join("、") || "—"}</span>
    </div>
    {total > 0 && <div className="ep-stage-bar" aria-hidden="true">{wall.map(item => item.value > 0 &&
      <span key={item.phase} data-phase={item.phase} style={{flexGrow:item.value}}/>)}</div>}
    <Table label="阶段墙钟分解" headers={wall.map(item => phases[item.phase]).concat("合计")}>
      <tr>{wall.map(item => <td key={item.phase}>{steps(item.value)}</td>)}<td>{steps(total)}</td></tr>
    </Table>
    <Table label="请求终态与交付位置" headers={["请求", "到达", "准入", "入口等待", "终态", "交付步骤"]}>
      {run.rows.map(row => <tr key={row.id}>
        <th scope="row">{row.id}</th><td>{n(row.arrival)}</td><td>{n(row.start)}</td>
        <td>{row.start === null ? "—" : steps(row.start - row.arrival)}</td>
        <td>{statuses[row.status]} · {steps(row.end)}{row.reason && <div>{row.reason}</div>}</td>
        <td><div className="ep-wrap">{row.outputs.map((step, index) =>
          <button type="button" key={index} onClick={() => go(step)}>{index + 1} · {n(step)}</button>,
        )}{row.outputs.length === 0 && "—"}</div></td>
      </tr>)}
    </Table>
    <Table label="各卡整批专家负载" headers={["卡", "选择数", "服务步", "屏障等待"]}>
      {run.ranks.map(rank => <tr key={rank.rank}><th scope="row">R{rank.rank}</th>
        <td>{n(rank.choices)}</td><td>{steps(rank.busy)}</td><td>{steps(rank.wait)}</td></tr>)}
    </Table>
    {run.directions.length > 0 && <Table label="物理方向整批负载" headers={["物理方向", "阶段", "实发", "占用", "排队合计", "完成 / 总包"]}>
      {run.directions.map(direction => <tr key={direction.direction + direction.phase}>
        <th scope="row">{directionName(direction.direction)}</th>
        <td>{phases[direction.phase]} · {direction.remote ? "跨机" : "同机"}</td>
        <td>{bytes(direction.sent)}</td><td>{steps(direction.busy)}</td><td>{steps(direction.queued)}</td>
        <td>{n(direction.completed)} / {n(direction.messages)}</td>
      </tr>)}
    </Table>}
  </details>;
}

function StateTimeline({ observation }: {observation:ExpertObservation}) {
  const { round, layer, phase, since, active, entry, terminals, events } = observation;
  return <section className="ep-box ep-stack" aria-label="该步轮次与动作" data-testid="expert-timeline">
    <h4>该步的轮次与顺序</h4>
    <p className="ep-callout">轮次 {n(round)} · 全局层 {n(layer)} · {phase === null ? "无活动阶段" : phases[phase]}
      {since !== null && " · 起点 " + steps(since)}</p>
    <p>活动 {active.map(item => item.request + " 第 " + item.token + " 个位置").join("、") || "无"}</p>
    <p>入口 {entry.map(item => item.request + "（" + item.reason + "）").join("、") || "无"}</p>
    <p>截至该步终态 {terminals.map(item => item.request + " " + statuses[item.status] + " · " + n(item.step)).join("、") || "无"}</p>
    {events.length > 0 && <Table label="本步动作顺序" headers={["顺序", "动作", "细节"]}>
      {events.map(event => <tr key={event.order}><th scope="row">{n(event.order)}</th><td>{event.type}</td><td>{event.detail}</td></tr>)}
    </Table>}
  </section>;
}

function LayerLoad({ observation, run, cost, inspect }: {
  observation: ExpertObservation; run: ExpertRun; cost: number; inspect: (index: number) => void;
}) {
  const { tickets, execution } = observation;
  if (tickets.length === 0) return null;
  const loads = run.plan.cards.map(card => {
    const count = tickets.filter(ticket => ticket.owner === card.rank).length;
    return {rank:card.rank, count, service:count * card.multiplier * cost};
  });
  const maximum = Math.max(0, ...loads.map(item => item.service));
  const hits = new Map<number, number>();
  for (const ticket of tickets) hits.set(ticket.expert, (hits.get(ticket.expert) ?? 0) + 1);
  const hottest = ties([...hits], entry => entry[1]);
  const local = tickets.filter(ticket => ticket.home === ticket.owner).length;
  return <details className="ep-box" data-testid="expert-load-summary">
    <summary>本层专家负载与执行顺序</summary>
    <p className="ep-callout">本地 {n(local)} / {n(tickets.length)} · 最热 {hottest.map(([id, count]) =>
      "E" + id + "（" + n(count) + " 次）").join("、")} · 最忙 {ties(loads, item => item.count).map(item => "R" + item.rank).join("、")} ·
      最慢 {ties(loads, item => item.service).map(item => "R" + item.rank).join("、")} ·
      倾斜比 {(Math.max(0, ...loads.map(item => item.count)) * loads.length / tickets.length).toFixed(2)}</p>
    <Table label="本层各卡专家条目与执行次序" headers={["物理卡", "条目", "计划服务", "计划等待", "执行序列"]}>
      {loads.map(item => <tr key={item.rank}>
        <th scope="row">R{item.rank}</th><td>{n(item.count)}</td><td>{steps(item.service)}</td><td>{steps(maximum - item.service)}</td>
        <td><div className="ep-wrap">{(execution[item.rank] ?? []).map(index => {
          const ticket = tickets[index];
          return ticket && <button type="button" key={index} onClick={() => inspect(index)}>{names(ticket)} · E{ticket.expert}</button>;
        })}</div></td>
      </tr>)}
    </Table>
  </details>;
}

function Exchange({ observation, run, phase, setPhase, focusedTicket, inspect }: {
  observation: ExpertObservation; run: ExpertRun; phase: "dispatch" | "combine";
  setPhase: (phase: "dispatch" | "combine") => void; focusedTicket: number | null; inspect: (index: number) => void;
}) {
  const { matrix, messages, tickets, step } = observation;
  const [cell, setCell] = useState<{from:number;to:number} | null>(null);
  const [direction, setDirection] = useState("");
  const [opened, setOpened] = useState<number | null>(null);
  const cards = run.plan.cards;
  const count = (from: number, to: number) =>
    (phase === "dispatch" ? matrix[from]?.[to] : matrix[to]?.[from]) ?? 0;
  const byPhase = messages.map((message, index) => ({message, index})).filter(item => item.message.phase === phase);
  const directions = [...new Set(byPhase.map(item => item.message.direction))];
  const filtered = byPhase.filter(({message}) =>
    (!cell || message.sender === cell.from && message.receiver === cell.to) && (!direction || message.direction === direction));

  function clearFilters() {
    setCell(null);
    setDirection("");
    setOpened(null);
  }

  return <section className="ep-box ep-stack" aria-label="链路与通信矩阵" data-testid="expert-exchange">
    <h4>链路与通信矩阵</h4>
    <div className="ep-wrap">
      {(["dispatch", "combine"] as const).map(item =>
        <button type="button" key={item} aria-pressed={phase === item} data-testid={"expert-phase-" + item}
          onClick={() => {setPhase(item); clearFilters();}}>{phases[item]}</button>,
      )}
    </div>
    <p className="ep-muted">行是发送卡，列是接收卡。矩阵计条目数，包表显示该步可观察的实发进度。</p>
    {tickets.length > 0 ? <Table label={phases[phase] + "条目矩阵"} testId="expert-matrix"
      headers={["发送 ↓ / 接收 →", ...cards.map(card => "R" + card.rank), "合计"]}>
      {cards.map(({rank: from}) => <tr key={from}>
        <th scope="row">R{from}</th>
        {cards.map(({rank: to}) => {
          const amount = count(from, to);
          return <td key={to}>
            {amount === 0 ? "0" : <button type="button" data-testid={"expert-cell-" + from + "-" + to}
              aria-label={"R" + from + " 到 R" + to + "，" + amount + " 份" + (from === to ? "，本地" : "")}
              aria-pressed={cell?.from === from && cell.to === to}
              onClick={() => {setCell({from,to}); setDirection(""); setOpened(null);}}>
              {n(amount)}{from === to && " · 本地"}
            </button>}
          </td>;
        })}
        <td>{n(cards.reduce((sum, card) => sum + count(from, card.rank), 0))}</td>
      </tr>)}
      <tr><th scope="row">合计</th>{cards.map(({rank: to}) =>
        <td key={to}>{n(cards.reduce((sum, card) => sum + count(card.rank, to), 0))}</td>,
      )}<td>{n(tickets.length)}</td></tr>
    </Table> : <p>该步没有可观察的矩阵。</p>}
    <div className="ep-controls">
      <label>物理方向
        <select value={direction} data-testid="expert-direction" onChange={event => {
          setDirection(event.target.value); setCell(null); setOpened(null);
        }}>
          <option value="">全部方向</option>
          {directions.map(item => <option value={item} key={item}>{directionName(item)}</option>)}
        </select>
      </label>
      {(cell || direction) && <button type="button" onClick={clearFilters}>清除筛选</button>}
    </div>
    {cell && cell.from === cell.to ? <div className="ep-callout">
      <strong>R{cell.from} 本地 · {n(count(cell.from, cell.to))} 份 · 无网络包</strong>
      <div className="ep-wrap">{tickets.map((ticket, index) => ticket.home === cell.from && ticket.owner === cell.to &&
        <button type="button" key={index} onClick={() => inspect(index)}>{names(ticket)} · E{ticket.expert}</button>,
      )}</div>
    </div> : filtered.length > 0 ? <Table label={phases[phase] + "包与物理方向"} testId="expert-messages"
      headers={["包 / 物理方向", "就绪 / 启动 / 到齐", "排队 / 前驱", "实发 / 载荷", "状态"]}>
      {filtered.map(({message, index}) => {
        const previous = message.previous === null ? null : messages[message.previous];
        return <tr key={index} data-focused={opened === index || (focusedTicket !== null && message.tickets.includes(focusedTicket))}>
          <th scope="row">
            <button type="button" data-testid={"expert-message-" + index} aria-expanded={opened === index}
              onClick={() => setOpened(opened === index ? null : index)}>#{index + 1} · R{message.sender} → R{message.receiver}</button>
            <div>{directionName(message.direction)}</div>
            {opened === index && <div className="ep-stack">{message.tickets.map(ticketIndex => {
              const ticket = tickets[ticketIndex];
              return ticket && <button type="button" key={ticketIndex} onClick={() => inspect(ticketIndex)}>
                {names(ticket)} · E{ticket.expert} · {n(ticket.weight)} / 10,000
              </button>;
            })}</div>}
          </th>
          <td>{n(message.ready)} / {n(message.start)} / {message.complete ? n(message.end) : "—"}</td>
          <td>{steps(Math.max(0, (message.start ?? step) - message.ready))}{message.previous !== null && previous && <div>
            <button type="button" onClick={() => {setCell(null); setDirection(""); setOpened(message.previous);}}>
              前驱 #{message.previous + 1} · R{previous.sender} → R{previous.receiver}
            </button>
          </div>}</td>
          <td data-sent={message.sent} data-bytes={message.bytes}>{bytes(message.sent)} / {bytes(message.bytes)}</td>
          <td>{message.complete ? "已到齐" : message.start === null ? "未启动" : message.sent > 0 ? "部分到达" : "已启动，尚未传字节"}</td>
        </tr>;
      })}
    </Table> : <p>{tickets.length > 0 ? "该步在此筛选下没有已观察的包。" : "该步没有已观察的包。"}</p>}
  </section>;
}

function Inverse({ observation, target, run }: {observation:ExpertObservation; target:ExpertTicket; run:ExpertRun}) {
  const { execution, tickets, messages, phase } = observation;
  const parts = tickets.map((ticket,index) => ({ticket,index}))
    .filter(({ticket}) => ticket.request === target.request && ticket.token === target.token && ticket.layer === target.layer)
    .sort((a,b) => a.ticket.choice - b.ticket.choice);
  // A teaching scalar follows the same inverse permutation as a real ticket.
  const positions = parts.map(({ticket}) => ticket);
  const example = execution.flat().filter(index => positions.includes(tickets[index]))
    .map(index => ({ticket: tickets[index], value: 10 * (tickets[index].expert + 1)}));
  const delivered = run.rows.find(row => row.id === target.request)?.outputs[target.token - 1];
  return <section className="ep-box ep-stack" aria-label="选择与逆置换" data-testid="expert-inverse">
    <h4>{target.request} · 位置 {target.token} · 第 {target.layer} 层 · 原选择序与逆置换</h4>
    <p className="ep-muted">结果按选择序号返回归属卡，再按 Σ(权重 × 归位结果) / 10,000 合并。</p>
    <Table label="原选择、专家执行与归位" headers={["原选择序", "专家 / 权重", "归属 → 执行", "执行次序", "分发包", "回送包", "合并槽"]}>
      {parts.map(({ticket, index}) => {
        const local = ticket.owner === ticket.home;
        const order = (execution[ticket.owner] ?? []).indexOf(index);
        const dispatch = messages.findIndex(message => message.phase === "dispatch" && message.tickets.includes(index));
        const combine = messages.findIndex(message => message.phase === "combine" && message.tickets.includes(index));
        const describe = (message: number) => message === -1 ? "未观察" :
          "#" + (message + 1) + " · " + (messages[message].complete ? "已到齐" : bytes(messages[message].sent));
        const ready = (local && (phase === "combine" || phase === "merge")) || (combine !== -1 && messages[combine].complete);
        return <tr key={index} data-focused={ticket.choice === target.choice}>
          <th scope="row">{ticket.choice}</th><td>E{ticket.expert} · {n(ticket.weight)} / 10,000</td>
          <td>R{ticket.home} → R{ticket.owner} · {local ? "本地" : run.plan.cards[ticket.home]?.node === run.plan.cards[ticket.owner]?.node ? "同机" : "跨机"}</td>
          <td>{order < 0 ? "—" : "R" + ticket.owner + " · 第 " + (order + 1) + " 份"}</td>
          <td>{local ? "本地" : describe(dispatch)}</td><td>{local ? "本地" : describe(combine)}</td>
          <td>槽 {ticket.choice} · {delivered != null && delivered <= observation.step ? "已合并" : ready ? "已归位" : "尚未观察到归位"}</td>
        </tr>;
      })}
    </Table>
    {phase === "merge" && example.length === positions.length && <p data-testid="expert-toy-merge" className="ep-muted">
      教学标量演算（非模型输出） · 假设专家 e 返回 10 × (e + 1)，按原选择归位后，
      ({positions.map(({expert,weight}) => (10 * (expert + 1)) + " × " + weight).join(" + ")}) / 10000 = {weightedExpertMerge(positions, example)}
    </p>}
  </section>;
}

type Props = { comparison:ExpertComparison; point:ExpertPoint | null; onPoint:(point:ExpertPoint)=>void };
type Coordinate = { request:string; token:string; layer:string; phase:ExpertPhase };

export function ExpertResults({ comparison, point, onPoint }: Props) {
  const run = comparison.runs.find(item => item.plan.column === point?.column) ?? comparison.runs[0];
  const column = run?.plan.column ?? "replica";
  const max = run?.end ?? 0;
  const step = Math.min(point?.step ?? 0, max);
  const settings = comparison.source.settings;
  const [raw, setRaw] = useState(String(step));
  const [coordinate, setCoordinate] = useState<Coordinate>({
    request:settings.requests[0]?.id ?? "", token:"1", layer:String(settings.layers[0] ?? 1), phase:"dispatch",
  });
  const [alignment, setAlignment] = useState("step");
  const [error, setError] = useState("");
  const [playing, setPlaying] = useState(false);
  const [exchangePhase, setExchangePhase] = useState<"dispatch" | "combine">("dispatch");
  const [ticketIndex, setTicketIndex] = useState<number | null>(null);
  const observation = useMemo(() => run && run.plan.blockers.length === 0 ? observeExpert(comparison, column, step) : null,
    [comparison, column, step, run]);
  const changes = (part: Partial<Coordinate>) => {setCoordinate({...coordinate,...part}); setError("");};
  const request = settings.requests.find(item => item.id === coordinate.request);
  const token = integer(coordinate.token, 1, request?.outputTokens ?? 0);
  const layer = integer(coordinate.layer, 1, comparison.source.model.definition.layers);
  const matchingTicket = observation?.tickets.find(ticket =>
    ticket.request === coordinate.request && ticket.token === token && ticket.layer === layer);
  const focused = ticketIndex === null ? matchingTicket : observation?.tickets[ticketIndex];
  const next = observation?.next;
  const previous = observation?.previous;
  const blocked = Boolean(run?.plan.blockers.length);

  useEffect(() => {
    if (!playing || next == null || next <= step || next > max) return;
    const timer = setTimeout(() => onPoint({column,step:next}), 400);
    return () => clearTimeout(timer);
  }, [playing, next, step, max, column, onPoint]);

  useEffect(() => {
    setRaw(String(step));
    setTicketIndex(null);
  }, [column, step]);

  function go(target: number, nextColumn = column) {
    setPlaying(false);
    setError("");
    setRaw(String(target));
    setTicketIndex(null);
    onPoint({column:nextColumn, step:target});
  }

  function absolute() {
    const target = integer(raw, 0, max);
    if (target === null) setError("请输入 0 到 " + n(max) + " 之间的整数步。");
    else go(target);
  }

  function locate(candidate: ExpertColumn) {
    if (token === null || layer === null || request === undefined) {
      setError("请选择请求，并输入该请求的合法位置和全局层。");
      return;
    }
    const target = locateExpert(comparison, candidate, coordinate.request, token, layer, coordinate.phase);
    if (target === null) {
      if (candidate !== column) go(0, candidate);
      setError(columns[candidate] + "没有此请求位置与阶段的已执行观测。");
      return;
    }
    if (coordinate.phase === "dispatch" || coordinate.phase === "combine") setExchangePhase(coordinate.phase);
    go(target, candidate);
  }

  function choose(candidate: ExpertColumn) {
    if (alignment === "coordinate") {
      locate(candidate);
      return;
    }
    const target = comparison.runs.find(item => item.plan.column === candidate);
    go(Math.min(step, target?.end ?? 0), candidate);
    if (target?.end != null && step > target.end) setError(columns[candidate] + "已在 " + steps(target.end) + " 结束，显示最后一步。");
  }

  if (!run) return null;
  const override = settings.overrides.find(item => item.request === coordinate.request && item.token === token && item.layer === layer);
  return <section className="expert-results" aria-label="专家并行结果" data-testid="expert-results">
    <Overview comparison={comparison} column={column} choose={choose}/>
    <section className="ep-stack" aria-label="当前列详细结果">
      <h3>当前列 · {columns[column]}</h3>
      {blocked && <div className="ep-box ep-error" data-testid="expert-blockers">
        <strong>此列预检受阻</strong><p>预检检查全部计划选择所需的去程和返回方向。</p>
        <ul>{run.plan.blockers.map((reason, index) => <li key={index}>{reason}</li>)}</ul>
      </div>}
      <ResourceLedger comparison={comparison} run={run} go={go}/>
      {!blocked && <RunReport run={run} go={go}/>}
      <section className="ep-box ep-stack" aria-label="时间与请求定位">
        <h4>时间与请求定位</h4>
        <div className="ep-controls">
          <label>跨列对齐<select value={alignment} onChange={event => setAlignment(event.target.value)} data-testid="expert-alignment">
            <option value="step">同一绝对步</option><option value="coordinate">同一请求、位置与层</option>
          </select></label>
          <label>绝对步<input value={raw} onChange={event => setRaw(event.target.value)} inputMode="numeric" className="ep-step"
            data-testid="expert-step" disabled={blocked}
            onKeyDown={event => {if (event.key === "Enter" && !event.nativeEvent.isComposing) absolute();}}/></label>
          <button type="button" data-testid="expert-jump" onClick={absolute} disabled={blocked}>跳到绝对步</button>
          <strong className="ep-current" data-testid="expert-current-step" data-step={blocked ? undefined : step}>
            {blocked ? "无运行时钟" : n(step) + " / " + steps(max)}
          </strong>
        </div>
        <div className="ep-wrap">
          <button type="button" disabled={previous == null} onClick={() => previous != null && go(previous)}>上一边界</button>
          <button type="button" disabled={next == null} onClick={() => next != null && go(next)}>下一边界</button>
          <button type="button" disabled={next == null} onClick={() => setPlaying(!playing)}>{playing && next != null ? "暂停" : "播放"}</button>
          {(Object.keys(landmarks) as (keyof typeof landmarks)[]).map(key => {
            const target = run.landmarks[key];
            return <button type="button" key={key} disabled={blocked || target == null} data-testid={"expert-landmark-" + key}
              onClick={() => target != null && go(target)}>{landmarks[key]}</button>;
          })}
        </div>
        <div className="ep-controls">
          <label>请求<select value={coordinate.request} data-testid="expert-request" onChange={event => changes({request:event.target.value,token:"1"})}>
            {settings.requests.map(item => <option key={item.id}>{item.id}</option>)}
          </select></label>
          <label>输出位置<input value={coordinate.token} inputMode="numeric" data-testid="expert-token" onChange={event => changes({token:event.target.value})}/></label>
          <label>全局层<input value={coordinate.layer} inputMode="numeric" data-testid="expert-layer" onChange={event => changes({layer:event.target.value})}/></label>
          <label>阶段<select value={coordinate.phase} data-testid="expert-locate-phase" onChange={event => changes({phase:event.target.value as ExpertPhase})}>
            {(["common","dispatch","compute","combine","merge"] as const).map(item => <option value={item} key={item}>{phases[item]}</option>)}
          </select></label>
          <button type="button" data-testid="expert-locate" disabled={blocked} onClick={() => locate(column)}>定位请求位置</button>
        </div>
        {error && <p role="status" className="ep-error">{error}</p>}
        {request && layer !== null && token !== null && <details>
          <summary>脚本预览 · {coordinate.request} 位置 {token} · 第 {layer} 层</summary>
          {settings.layers.includes(layer) ? <p>{override ? "该位置的覆盖" : "请求模板"} · {(override?.choices ?? request.choices)
            .map((item, index) => "选择 " + (index + 1) + " E" + item.expert + "（" + (item.weight / 100).toFixed(2) + "%）").join(" · ")}</p>
            : <p>普通层，仅有共享计算。</p>}
        </details>}
      </section>
      {observation && <>
        <StateTimeline observation={observation}/>
        <LayerLoad observation={observation} run={run} cost={settings.compute} inspect={setTicketIndex}/>
        <Exchange key={column + "/" + observation.round + "/" + observation.layer} observation={observation} run={run}
          phase={exchangePhase} setPhase={setExchangePhase} focusedTicket={focused ? observation.tickets.indexOf(focused) : null} inspect={setTicketIndex}/>
        {focused && <Inverse observation={observation} target={focused} run={run}/>}
      </>}
    </section>
  </section>;
}
