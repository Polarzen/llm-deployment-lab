import { type FormEvent, type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { TripleColumn, TripleComparison, TripleEvent, TriplePacket, TripleRun } from "../src/triple-types.ts";
import "./triple-results.css";

const columnNames = { serial: "独立串行", pipeline: "独立流水", shared: "共享流水" };
const hostNames = { serial: "4 主机 · 逐行串行", pipeline: "4 主机 · 两段并行", shared: "2 主机 · 两段共享链路" };
const statusNames = { completed: "已完成", blocked: "预检阻断", interrupted: "故障截断" };
const phases: Record<TripleEvent["phase"], string> = {
  common: "公共计算",
  "shared-ring": "公共 TP 环",
  dispatch: "EP 派发",
  compute: "专家计算",
  "expert-ring": "专家 TP 环",
  combine: "EP 归位",
  merge: "残差合并",
  handoff: "PP 交接",
};
const format = new Intl.NumberFormat("zh-CN");
const number = (value: number) => format.format(value);
const bytes = (value: number) => `${number(value)} B`;
const signed = (value: number) => (value > 0 ? "+" : "") + number(value);

type IndexedEvent = { event: TripleEvent; index: number };
type Point = { column: TripleColumn; step: number; event: number | null; packet: number | null; row: string | null; token: number | null; page: number };
type Location = { point: Point; focus: string; scroll: { element: Element; top: number; left: number }[] };
type Evidence = { event: number; packet: number | null };

function after<T>(items: readonly T[], step: number, read: (item: T) => number) {
  let min = 0;
  let max = items.length;
  while (min < max) {
    const middle = Math.floor((min + max) / 2);
    if (read(items[middle]) <= step) min = middle + 1;
    else max = middle;
  }
  return min;
}

function conflict(run: TripleRun, owners: readonly number[]): Evidence | null {
  const packet = run.packets.findIndex((item, index) => {
    if (item.previous === null) return false;
    const preceding = run.packets[item.previous];
    return preceding?.direction === item.direction && item.start > item.ready &&
      run.events[owners[index]].stage !== run.events[owners[item.previous]].stage;
  });
  return packet < 0 ? null : { event: owners[packet], packet };
}

function packetOwners(run: TripleRun) {
  const owners: number[] = [];
  run.events.forEach((event, index) => {
    event.packets.forEach(packet => { owners[packet] = index; });
  });
  return owners;
}

function indexRun(run: TripleRun) {
  const stages: IndexedEvent[][] = [[], []];
  const owners = packetOwners(run);
  const end = run.end ?? 0;
  const boundaries = new Set([0, end]);
  let handoff: Evidence | null = null;
  let last: Evidence | null = null;
  run.events.forEach((event, index) => {
    if (event.start > end) return;
    stages[event.stage].push({ event, index });
    boundaries.add(event.start);
    boundaries.add(Math.min(event.end, end));
    if (event.phase === "handoff" && (handoff === null || event.start < run.events[handoff.event].start)) {
      handoff = { event: index, packet: event.packets[0] ?? null };
    }
    if (last === null || Math.min(event.end, end) >= Math.min(run.events[last.event].end, end)) {
      last = { event: index, packet: null };
    }
  });
  for (const packet of run.packets) {
    for (const step of [packet.ready, packet.start, packet.end]) {
      if (step <= end) boundaries.add(step);
    }
  }
  for (const delivery of run.deliveries) boundaries.add(delivery.step);
  for (const stage of stages) stage.sort((a, b) => a.event.start - b.event.start || a.index - b.index);
  return { stages, owners, handoff, last, conflict: conflict(run, owners), boundaries: [...boundaries].sort((a, b) => a - b) };
}

function initial(column: TripleColumn): Point {
  return { column, step: 0, event: null, packet: null, row: null, token: null, page: 0 };
}

function scrollState(element: HTMLElement) {
  const scroll = [];
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(parent);
    if (/(auto|scroll)/.test(overflowX + " " + overflowY)) {
      scroll.push({ element: parent, top: parent.scrollTop, left: parent.scrollLeft });
    }
  }
  const documentScroll = element.ownerDocument.scrollingElement;
  if (documentScroll) scroll.push({ element: documentScroll, top: documentScroll.scrollTop, left: documentScroll.scrollLeft });
  return scroll;
}

function Facts({ items }: { items: [string, ReactNode][] }) {
  return <dl className="tr-facts">{items.map(([title, value]) => (
    <div key={title}><dt>{title}</dt><dd>{value}</dd></div>
  ))}</dl>;
}

function Overview({ runs, selected, onSelect }: { runs: TripleRun[]; selected: TripleColumn; onSelect: (column: TripleColumn) => void }) {
  const timing = useMemo(() => new Map(runs.map(run => {
    const firstHandoff = run.events.find(event => event.phase === "handoff");
    const owners = packetOwners(run);
    const crossStageWait = run.packets.reduce((total, packet, index) => {
      if (packet.previous === null || run.events[owners[index]].stage === run.events[owners[packet.previous]].stage) return total;
      return total + Math.max(0, Math.min(run.end ?? 0, packet.start) - packet.ready);
    }, 0);
    const handoff = firstHandoff && firstHandoff.committed ? firstHandoff.end - firstHandoff.start : null;
    return [run.column, { handoff, crossStageWait }];
  })), [runs]);
  const serial = runs.find(run => run.column === "serial");
  return <div className="tr-columns">{runs.map(run => {
    const end = run.end;
    const delta = serial?.end != null && end !== null && serial.status === "completed" && run.status === "completed" ? end - serial.end : null;
    const busy = [run.busy[0] ?? 0, run.busy[1] ?? 0];
    const clocks = timing.get(run.column);
    return <article key={run.column} className="tr-column" data-selected={run.column === selected}>
      <button type="button" data-testid={`tr-column-${run.column}`} aria-pressed={run.column === selected} onClick={() => onSelect(run.column)}>
        <strong>{columnNames[run.column]}</strong><span>{hostNames[run.column]}</span>
      </button>
      <div className="tr-total">
        <strong><data data-testid={`tr-total-${run.column}`} value={end ?? ""}>{end === null ? "—" : number(end)}</data> 步</strong>
        <span data-status={run.status}>{statusNames[run.status]}</span>
      </div>
      <Facts items={[
        ["首 / 末交付步", run.deliveries.length ? `${number(run.deliveries[0].step)} / ${number(run.deliveries.at(-1)!.step)}` : "—"],
        ["已交付位置", number(run.deliveries.length)],
        ["TP / EP / PP 实发", `${bytes(run.tpBytes)} / ${bytes(run.epBytes)} / ${bytes(run.ppBytes)}`],
        ["方向排队", `${number(run.queued)} 步`],
        ["首个 PP 交接", clocks?.handoff == null ? "—" : `${number(clocks.handoff)} 步`],
        ["跨段同向排队", `${number(clocks?.crossStageWait ?? 0)} 步`],
        ["S0 / S1 忙步", busy.map(number).join(" / ")],
        ["S0 / S1 气泡", end === null ? "—" : busy.map(value => number(end - value)).join(" / ")],
        ["相对独立串行墙钟", delta === null ? "—" : `${signed(delta)} 步`],
      ]} />
    </article>;
  })}</div>;
}

function packetName(packet: TriplePacket, sequence: number, phase: TripleEvent["phase"]) {
  const lane = phase === "handoff" ? ` · PP L${packet.from % 2}` : "";
  return `#${number(sequence)}${lane} · R${packet.from} → R${packet.to}`;
}

function EventDetail({ entry, packetIndex, run, source, step, showPacket, showPrevious }: {
  entry: IndexedEvent; packetIndex: number | null; run: TripleRun; source: TripleComparison["source"]; step: number;
  showPacket: (packet: number, focus: HTMLButtonElement) => void;
  showPrevious: (packet: number, focus: HTMLButtonElement) => void;
}) {
  const { event } = entry;
  const packet = packetIndex === null ? undefined : run.packets[packetIndex];
  const row = source.rows.find(item => item.id === event.row);
  const committed = event.committed && event.end <= step;
  const isPP = event.phase === "handoff";
  return <>
    <h4>{phases[event.phase]} · S{event.stage} / 层 {event.layer} · {event.row} / 位置 {event.token}</h4>
    <Facts items={[
      ["计划起止步", <><data value={event.start}>{number(event.start)}</data> → <data value={event.end}>{number(event.end)}</data></>],
      ["观察步 / 提交", `${number(step)} · ${committed ? "已提交" : "未提交"}`],
      ...(row ? [["EP 归属 / 选择权重", `G${row.home} · E${row.first} ${row.weight / 100}% / E${row.second} ${(10000 - row.weight) / 100}%`] as [string, ReactNode]] : []),
    ]} />
    {event.packets.length > 0 && <div className="tr-controls" aria-label={isPP ? "PP 双通道" : "阶段数据包"}>
      {event.packets.map(index => <button key={index} type="button" aria-pressed={packetIndex === index} onClick={e => showPacket(index, e.currentTarget)}>
        {packetName(run.packets[index], index, event.phase)} · {bytes(run.packets[index].bytes)}
      </button>)}
    </div>}
    {packet && packetIndex !== null && (() => {
      const latency = isPP ? source.ppLatency : source.latency;
      const bandwidth = isPP ? source.ppBandwidth : source.bandwidth;
      const sent = Math.min(packet.sent, Math.max(0, step - packet.start - latency) * bandwidth);
      return <div className="tr-packet" data-testid="tr-packet" data-packet={packetIndex}
        data-ready={packet.ready} data-start={packet.start} data-end={packet.end} data-bytes={packet.bytes} data-sent={sent} data-final-sent={packet.sent}
        data-direction={packet.direction} data-from={packet.from} data-to={packet.to} data-previous={packet.previous ?? undefined}>
        <strong>{packetName(packet, packetIndex, event.phase)} · {packet.direction}</strong>
        <Facts items={[
          ["就绪 / 开始 / 计划结束步", <><data value={packet.ready}>{number(packet.ready)}</data> / <data value={packet.start}>{number(packet.start)}</data> / <data value={packet.end}>{number(packet.end)}</data></>],
          ["排队步", number(packet.start - packet.ready)],
          ["计划 / 观察时已发送 / 结算实发", <><data value={packet.bytes}>{bytes(packet.bytes)}</data> / <data value={sent}>{bytes(sent)}</data> / <data value={packet.sent}>{bytes(packet.sent)}</data></>],
          ["观察时整包到达", step >= packet.end && packet.sent === packet.bytes ? "已到达" : "未到达"],
          ...(packet.block === null ? [] : [["TP 操作 / 分块 / 来源通道", `${packet.sources.length === 1 ? "规约散发" : "全量汇集"} / #${packet.block} / ${packet.sources.map(lane => `J${lane}`).join("、")}`] as [string, ReactNode]]),
          ...(packet.tickets.length ? [["EP 票据", packet.tickets.map(ticket => `#${ticket}`).join("、")] as [string, ReactNode]] : []),
        ]} />
        <button type="button" data-testid="tr-previous-packet" data-tr-focus="packet-predecessor" disabled={packet.previous === null} onClick={e => {
          if (packet.previous !== null) showPrevious(packet.previous, e.currentTarget);
        }}>{packet.previous === null ? "同向链路无前驱" : `查看同向前驱包 #${packet.previous}`}</button>
      </div>;
    })()}
  </>;
}

function Cards({ run, source }: { run: TripleRun; source: TripleComparison["source"] }) {
  return <section className="tr-box" data-testid="tr-cards" aria-label="卡容量账">
    <h4>卡容量与屏障释放</h4>
    <p>每段 2 个专家组，每组 2 张 TP 卡和 2 个专家。卡号 R = 4S + 2G + J。</p>
    <p>分段常驻为 704 × 段内层数 + 112 B。每行在本组各卡预留 8 ×（输入 + 输出）× 段内层数 + 48 B，整批越过屏障后释放。</p>
    <div className="tr-table" tabIndex={0} role="region" aria-label="各卡容量，单位 B">
      <table>
        <thead><tr>{["卡 / 放置", "组 / 通道", "容量", "常驻", "剩余", "所需峰值", "缺口", "已用峰值", "释放峰值"].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
        <tbody>{run.cards.map(card => {
          const layers = card.stage === 0 ? source.cut : source.layers - source.cut;
          const cohorts: number[] = [];
          source.rows.forEach((row, index) => {
            if (row.home !== card.group) return;
            const cohort = Math.floor(index / source.window);
            cohorts[cohort] = (cohorts[cohort] ?? 0) + 8 * (row.input + row.output) * layers + 48;
          });
          const required = card.resident + cohorts.reduce((peak, usage) => Math.max(peak, usage), 0);
          const gap = Math.max(0, required - card.available);
          return <tr key={card.rank} data-rank={card.rank}>
            <th scope="row">R{card.rank} · S{card.stage}<small>{card.node} / {card.gpu}</small></th>
            <td>G{card.group} / J{card.lane}</td><td>{bytes(card.available)}</td><td>{bytes(card.resident)}</td>
            <td>{bytes(Math.max(0, card.available - card.resident))}</td><td>{bytes(required)}</td>
            <td data-gap={gap}>{bytes(gap)}</td><td>{bytes(card.peak)}</td><td>{bytes(card.released)}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
    {run.blockers.length > 0 && <ul aria-label="阻断原因">{run.blockers.map((message, index) => (
      <li key={index}>{message === "Missing handoff" ? "缺少 PP 交接" : message}</li>
    ))}</ul>}
  </section>;
}

function Deliveries({ run, point, setPage, show }: {
  run: TripleRun; point: Point; setPage: (page: number) => void;
  show: (delivery: TripleRun["deliveries"][number], focus: HTMLButtonElement) => void;
}) {
  const deliveries = useMemo(() => run.deliveries.filter(item =>
    (point.row === null || item.row === point.row) && (point.token === null || item.token === point.token)), [run, point.row, point.token]);
  const size = 10;
  const visible = deliveries.slice(point.page * size, (point.page + 1) * size);
  const arrived = after(deliveries, point.step, item => item.step);
  return <section className="tr-box" data-testid="tr-deliveries" aria-label="结果交付">
    <h4>交付账</h4>
    <p>观察步已交付 {number(arrived)} / {number(deliveries.length)} 个{point.row === null ? "" : "匹配"}位置</p>
    {visible.length > 0 && <div className="tr-controls">
      {visible.map(item => <button type="button" key={`${item.row}-${item.token}`} data-tr-focus={`delivery-${item.row}-${item.token}`} onClick={e => show(item, e.currentTarget)}>
        {item.row} · 位置 {item.token} · 第 {number(item.step)} 步{item.step > point.step ? " · 待交付" : ""}
      </button>)}
    </div>}
    {deliveries.length > size && <div className="tr-controls">
      <button type="button" disabled={point.page === 0} onClick={() => setPage(point.page - 1)}>上一页交付</button>
      <small>第 {point.page + 1} / {Math.ceil(deliveries.length / size)} 页</small>
      <button type="button" disabled={(point.page + 1) * size >= deliveries.length} onClick={() => setPage(point.page + 1)}>下一页交付</button>
    </div>}
  </section>;
}

export function TripleResults({ comparison }: { comparison: TripleComparison }) {
  const { runs, source } = comparison;
  const [point, setPoint] = useState<Point>(() => initial(runs[0]?.column ?? "serial"));
  const [stepInput, setStepInput] = useState("0");
  const [history, setHistory] = useState<Location[]>([]);
  const root = useRef<HTMLElement>(null);
  const detail = useRef<HTMLElement>(null);
  const action = useRef<"detail" | Location | null>(null);
  const run = runs.find(candidate => candidate.column === point.column) ?? runs[0];
  const shared = runs.find(candidate => candidate.column === "shared");
  const data = useMemo(() => run && indexRun(run), [run]);
  const sharedConflict = useMemo(() => shared ? conflict(shared, packetOwners(shared)) : null, [shared]);
  const tokens = useMemo(() => {
    if (!run || point.row === null) return [];
    return [...new Set(run.events.filter(event => event.row === point.row).map(event => event.token))].sort((a, b) => a - b);
  }, [run, point.row]);
  const stageEvents = useMemo(() => data?.stages.map(entries => entries.filter(({ event }) =>
    (point.row === null || point.row === event.row) && (point.token === null || point.token === event.token))), [data, point.row, point.token]);

  useLayoutEffect(() => {
    const target = action.current;
    action.current = null;
    if (target === "detail") {
      detail.current?.focus({ preventScroll: true });
      detail.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    } else if (target) {
      root.current?.querySelector<HTMLElement>(`[data-tr-focus="${target.focus}"]`)?.focus({ preventScroll: true });
      target.scroll.forEach(({ element, top, left }) => element.scrollTo({ top, left, behavior: "instant" }));
    }
  }, [point]);

  if (!run || !data || !stageEvents) return null;

  const end = run.end ?? 0;
  const next = after(data.boundaries, point.step, value => value);
  const previous = data.boundaries[next - 1] === point.step ? data.boundaries[next - 2] : data.boundaries[next - 1];
  const selected = point.event === null ? null : run.events[point.event];
  const automatic = stageEvents.map(entries => entries[after(entries, point.step, item => item.event.start) - 1])
    .filter(entry => entry !== undefined).sort((a, b) => b.event.start - a.event.start || b.index - a.index)[0];
  const entry = selected && point.event !== null ? { event: selected, index: point.event } : automatic;
  const packet = point.packet ?? entry?.event.packets[0] ?? null;

  function update(value: Point) {
    setPoint(value);
    setStepInput(String(value.step));
  }

  function jump(step: number) {
    const stays = selected && selected.start <= step && step <= selected.end;
    update({ ...point, step, event: stays ? point.event : null, packet: stays ? point.packet : null });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const step = Number(stepInput);
    if (stepInput.trim() && Number.isInteger(step)) jump(Math.max(0, Math.min(end, step)));
  }

  function open(value: Point, focus: HTMLElement) {
    const location = { point, focus: focus.dataset.trFocus ?? "", scroll: scrollState(focus) };
    setHistory(old => [...old, location]);
    action.current = "detail";
    update(value);
  }

  function showEvidence(target: TripleRun, evidence: Evidence, focus: HTMLElement) {
    const event = target.events[evidence.event];
    if (!event) return;
    const end = evidence.packet === null ? event.end : target.packets[evidence.packet].end;
    open({ ...initial(target.column), step: Math.min(end, target.end ?? 0), ...evidence }, focus);
  }

  function goBack() {
    const saved = history.at(-1);
    if (!saved) return;
    action.current = saved;
    setHistory(history.slice(0, -1));
    update(saved.point);
  }

  return <section ref={root} className="tr-results" aria-label="TP+PP+EP 并行比较" data-testid="tr-overview">
    <h3>三种布置对照</h3>
    <Overview runs={runs} selected={run.column} onSelect={column => {
      if (column !== point.column) { setHistory([]); update(initial(column)); }
    }} />
    <section className="tr-box" aria-label="阶段时间线">
      <h4>{columnNames[run.column]} · 阶段与数据包</h4>
      <p>S0 层 1–{source.cut} · S1 层 {source.cut + 1}–{source.layers}。每个微批一行，同步轮内按 FIFO 推进。</p>
      <p>故障截止步 <strong>{source.fault === null ? "未设置" : number(source.fault)}</strong> · PP {source.handoff ? "双同号通道" : "交接关闭"} · 结算终点 {run.end === null ? "—" : number(run.end)}</p>
      <div className="tr-controls">
        <button type="button" data-testid="tr-show-handoff" data-tr-focus="handoff" disabled={!data.handoff} onClick={e => {
          if (data.handoff) showEvidence(run, data.handoff, e.currentTarget);
        }}>定位首次 PP 交接</button>
        <button type="button" data-testid="tr-show-conflict" data-tr-focus="conflict" disabled={!data.conflict && !sharedConflict} onClick={e => {
          if (data.conflict) showEvidence(run, data.conflict, e.currentTarget);
          else if (shared && sharedConflict) showEvidence(shared, sharedConflict, e.currentTarget);
        }}>定位首次跨段同向排队</button>
        <button type="button" data-testid="tr-show-last" data-tr-focus="last" disabled={!data.last} onClick={e => {
          if (data.last) showEvidence(run, data.last, e.currentTarget);
        }}>定位末个事件</button>
      </div>
      <div className="tr-controls">
        <form className="tr-controls" onSubmit={submit}>
          <label>观察步 <input type="number" min={0} max={end} step={1} value={stepInput} onChange={e => setStepInput(e.target.value)} /></label>
          <button type="submit" disabled={run.end === null}>跳转</button>
        </form>
        <button type="button" disabled={previous === undefined} onClick={() => jump(previous)}>上个边界</button>
        <button type="button" disabled={next === data.boundaries.length} onClick={() => jump(data.boundaries[next])}>下个边界</button>
        <output aria-label="当前观察步" data-testid="tr-step">第 {number(point.step)} 步</output>
      </div>
      <div className="tr-controls">
        <label>追踪行 <select value={point.row ?? ""} onChange={e => update({
          ...point, row: e.target.value || null, token: null, event: null, packet: null, page: 0,
        })}>
          <option value="">全部行</option>
          {source.rows.map(row => <option key={row.id} value={row.id}>{row.id}</option>)}
        </select></label>
        <label>位置 <select value={point.token ?? ""} disabled={point.row === null} onChange={e => {
          const token = e.target.value === "" ? null : Number(e.target.value);
          const first = token === null ? undefined : run.events.find(event => event.row === point.row && event.token === token);
          update({ ...point, token, step: first?.start ?? point.step, event: null, packet: null, page: 0 });
        }}>
          <option value="">全部位置</option>
          {tokens.map(token => <option key={token} value={token}>{token}</option>)}
        </select></label>
      </div>
      <div className="tr-stages">{stageEvents.map((entries, stage) => {
        const position = after(entries, point.step, item => item.event.start);
        const from = Math.max(0, Math.min(position - 3, entries.length - 6));
        return <div className="tr-stage" key={stage}>
          <strong>S{stage} · {number(entries.length)} 个事件</strong>
          {entries.length === 0 && <small>无匹配事件</small>}
          {entries.slice(from, from + 6).map(({ event, index }) => (
            <button key={index} type="button" data-tr-focus={`event-${index}`} aria-pressed={entry?.index === index} data-active={event.start <= point.step && point.step < event.end}
              onClick={e => open({ ...point, step: Math.min(end, event.start), event: index, packet: event.packets[0] ?? null }, e.currentTarget)}>
              <span>{number(event.start)}–{number(event.end)} 步</span> {event.row}/{event.token} · 层 {event.layer} · {phases[event.phase]}
            </button>
          ))}
        </div>;
      })}</div>
      <section ref={detail} className="tr-detail" aria-label="观察详情" data-testid="tr-detail" tabIndex={-1}
        data-event={entry?.index} data-phase={entry?.event.phase} data-stage={entry?.event.stage} data-row={entry?.event.row} data-token={entry?.event.token}
        data-start={entry?.event.start} data-end={entry?.event.end} data-committed={entry ? entry.event.committed && entry.event.end <= point.step : undefined}>
        <div className="tr-controls"><button type="button" data-testid="tr-return" disabled={!history.length} onClick={goBack}>返回上个观察点</button></div>
        {entry ? <EventDetail entry={entry} packetIndex={packet} run={run} source={source} step={point.step}
          showPacket={(index) => update({ ...point, event: entry.index, packet: index })}
          showPrevious={(index, focus) => showEvidence(run, { event: data.owners[index], packet: index }, focus)} /> : <p>该观察步暂无匹配事件。</p>}
      </section>
    </section>
    <Deliveries run={run} point={point} setPage={page => update({ ...point, page })} show={(item, focus) => {
      const event = run.events.findLastIndex(event => event.stage === 1 && event.row === item.row && event.token === item.token && event.end === item.step);
      open({ ...point, step: item.step, row: item.row, token: item.token, page: 0, event: event < 0 ? null : event, packet: null }, focus);
    }} />
    <Cards run={run} source={source} />
  </section>;
}
