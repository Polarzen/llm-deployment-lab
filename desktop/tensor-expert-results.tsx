import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ExpertTicket } from "../src/expert-types.ts";
import { observeTensorExpert, tensorExpertSent } from "../src/tensor-expert-scheduling.ts";
import type { TEComparison, TELayer, TEMessage, TEPhase, TERun, TEStage } from "../src/tensor-expert-types.ts";
import { tensorDemo } from "../src/tensor-ring.ts";
import { Memory, Overview, Requests, TimingSummary } from "./tensor-expert-view-ledgers.tsx";
import {
  bytes, cardLabel, directionName, Facts, integer, Ledger, n, NumberData, ringTitles, Routing,
  sameTicket, stageLabel, steps, ticketLabel, ties, titles, type TECell, type TETicketKey,
} from "./tensor-expert-view-shared.tsx";
import "./tensor-expert-results.css";

const views = [
  ["memory", "布局与显存"], ["routing", "路由与归位"], ["ring", "TP 环与来源"],
  ["wire", "方向与时间"], ["requests", "请求与故障"],
] as const;
type View = (typeof views)[number][0];

type Point = {
  degree: number;
  step: number;
  round: number;
  layer: number;
  stage: number | null;
  message: number;
  direction: string;
  ticket: TETicketKey | null;
  cell: TECell | null;
  rank: number;
  view: View;
};

type ScrollOffset = { left: number; top: number };
type ReturnPoint = { point: Point; control: string; scroll: ScrollOffset[] };
type Jump = (step: number) => void;

function location(run: TERun, step: number) {
  const round = run.rounds.findLast(item => item.start <= step) ?? run.rounds[0];
  return { round: round?.round ?? 0, layer: round ? Math.max(1, round.layers.findLastIndex(time => time <= step) + 1) : 0 };
}

function observation(source: TEComparison["source"], run: TERun, round: number, layer: number) {
  return run.rounds[round - 1]?.layers[layer - 1] === undefined ? null : observeTensorExpert(source, run, round, layer);
}

function stageAt(layer: TELayer, step: number) {
  const ongoing = layer.stages.findIndex(stage => stage.start <= step && step < stage.end);
  return ongoing >= 0 ? ongoing : Math.max(0, layer.stages.findLastIndex(stage => stage.start <= step));
}

function cutoff(run: TERun, step: number) {
  return Math.min(step, run.fault ?? step);
}

function resetStage(point: Point): Point {
  return { ...point, stage: null, message: 0, direction: "" };
}

function phaseMatches(view: View, stage: TEStage | undefined) {
  if (!stage) return false;
  if (view === "ring") return stage.ring !== null;
  if (view === "wire") return stage.phase === "dispatch" || stage.phase === "combine" || stage.ring !== null;
  return true;
}

function pointAt(point: Point, run: TERun, step: number) {
  const position = location(run, step);
  const reset = resetStage({ ...point, ...position, step });
  return point.round === position.round && point.layer === position.layer ? reset :
    { ...reset, ticket: null, cell: null };
}

function scrollContainers(element: HTMLElement) {
  const ancestors: HTMLElement[] = [];
  let current = element.parentElement;
  while (current) {
    const { overflowX, overflowY } = getComputedStyle(current);
    if (/(auto|scroll)/.test(overflowX + " " + overflowY)) ancestors.push(current);
    current = current.parentElement;
  }
  return ancestors;
}

function timelineSteps(layer: TELayer | null, run: TERun, step: number) {
  const before = run.rounds.findLast(round => round.start < step)?.end ?? 0;
  const after = run.rounds.find(round => round.start > step)?.start ?? run.end ?? step;
  const boundaries = [
    0, Math.min(before, step), after, run.fault, run.end, ...(layer?.stages.flatMap(stage => [stage.start, stage.end]) ?? []),
  ].filter((value): value is number => value !== null && value <= (run.end ?? 0) &&
    (run.fault === null || value <= run.fault || value === run.end));
  return {
    previous: Math.max(0, ...boundaries.filter(time => time < step)),
    next: Math.min(run.end ?? step, ...boundaries.filter(time => time > step)),
  };
}

function StageLedger({ layer, run, step, selected, choose }: {
  layer: TELayer; run: TERun; step: number; selected: number; choose: (stage: number) => void;
}) {
  const stage = layer.stages[selected];
  const until = cutoff(run, step);
  function state(item: TEStage) {
    if (run.fault !== null && item.start >= run.fault) return "离线后未执行";
    if (until < item.start) return "未开始";
    if (until >= item.end) return "已提交";
    return run.fault !== null && until === run.fault ? "中断 · 未提交" : "进行中";
  }
  return <details className="te-run-breakdown">
    <summary>本层阶段与卡等待</summary>
    <Ledger label="全列屏障 · 先结算再进入下一段" headers={["阶段", "起止", "计划步", "观察状态"]}>
      {layer.stages.map((item, index) => <tr key={index} data-selected={index === selected}>
        <th scope="row"><button type="button" data-testid={"te-stage-row-" + (index + 1)} onClick={() => choose(index)}>
          {stageLabel(item)}</button></th>
        <td>[{n(item.start)}, {n(item.end)})</td><td>{steps(item.end - item.start)}</td><td>{state(item)}</td>
      </tr>)}
    </Ledger>
    {stage && stage.work.some(work => work > 0) && <Ledger label={titles[stage.phase] + " · 按卡服务"}
      headers={["物理卡", "倍率", "计划计算", "实际计算", "等待屏障"]}>
      {run.plan.cards.map(card => {
        const elapsed = Math.max(0, Math.min(stage.end, until) - stage.start);
        const actual = Math.min(stage.work[card.rank], elapsed);
        return <tr key={card.rank}><th scope="row">{cardLabel(card)}</th><td>×{card.multiplier}</td>
          <td>{steps(stage.work[card.rank])}</td><td>{steps(actual)}</td><td>{steps(elapsed - actual)}</td></tr>;
      })}
    </Ledger>}
  </details>;
}

function RingDemo({ degree }: { degree: number }) {
  if (degree === 1) return null;
  const inputs = [1, 9].map(first => Array.from({ length: degree }, (_, lane) =>
    Array.from({ length: 4 }, (_, index) => first + (lane * 4 + index) % 8)));
  return <details className="te-run-breakdown">
    <summary>两条独立向量的求和演示</summary>
    <Ledger label="相同块号按条目相加" headers={["条目", "输入", "归约散射后每卡自有块", "全收集后每卡"]}>
      {inputs.map((item, index) => {
        const trace = tensorDemo("all-reduce", item);
        const scattered = trace.rounds[degree - 2].after.map((row, lane) =>
          row.slice(lane * (4 / degree), (lane + 1) * (4 / degree)));
        const show = (vectors: number[][]) => vectors.map((row, lane) => "j" + lane + " [" + row.join(", ") + "]").join(" · ");
        return <tr key={index}><th scope="row">{index + 1}</th><td>{show(item)}</td><td>{show(scattered)}</td>
          <td>{show(trace.output)}</td></tr>;
      })}
    </Ledger>
  </details>;
}

function wireStatus(message: TEMessage, until: number, stage: TEStage, fault: number | null) {
  if (fault !== null && stage.start >= fault) return "未执行";
  if (message.end <= until) return stage.end <= until ? "已接收并提交" : "已接收 · 屏障未提交";
  if (fault !== null && until === fault) return message.start >= until ? "未启动 · 已取消" : "已截断 · 未提交";
  if (until < message.ready) return "未就绪";
  if (until < message.start) return "同向排队";
  return until < message.start + message.latency ? "固定延迟" : "在途 · 未提交";
}

function Wire({ layer, stageIndex, point, run, jump, choose, filter, openTicket, openMerge }: {
  layer: TELayer; stageIndex: number; point: Point; run: TERun;
  jump: Jump; choose: (message: number, step?: number) => void; filter: (direction: string) => void;
  openTicket: (ticket: ExpertTicket, trigger: HTMLElement) => void; openMerge: (trigger: HTMLElement) => void;
}) {
  const ring = point.view === "ring";
  const stage = layer.stages[stageIndex];
  const { cards, degree, vector } = run.plan;
  const until = cutoff(run, point.step);
  if (!stage || !phaseMatches(point.view, stage)) return <section className="te-stack" data-testid={ring ? "te-ring" : "te-wire"}>
    <h4>{ring ? "TP 环与来源" : "方向与时间"}</h4>
    <p>{degree === 1 && ring ? "TP 1 由单卡恢复完整结果，无环消息。" : "本层没有可观察的通信阶段。"}</p>
  </section>;
  const directions = [...new Set(stage.messages.map(packet => packet.direction))];
  const visible = stage.messages.map((packet, index) => ({ packet, index })).filter(({ packet }) =>
    !point.direction || packet.direction === point.direction);
  const entry = visible.find(({ index }) => index === point.message) ?? visible[0];
  const packet = entry?.packet;
  const sent = packet ? tensorExpertSent(packet, until) : 0;
  const stageSent = stage.messages.reduce((sum, message) => sum + tensorExpertSent(message, until), 0);
  const layerSent = layer.stages.reduce((sum, item) =>
    sum + item.messages.reduce((amount, message) => amount + tensorExpertSent(message, until), 0), 0);
  const directionBusy = (direction: string) => stage.messages.filter(item => item.direction === direction)
    .reduce((sum, item) => sum + item.end - item.start, 0);
  const busiest = ties(directions, directionBusy);
  const packetTickets = packet?.tickets.map(index => layer.tickets[index]) ?? [];
  const tracked = packetTickets.find(item => sameTicket(point.ticket, item)) ?? packetTickets.at(-1);
  const previous = packet?.previous === null || packet?.previous === undefined ? null : stage.messages[packet.previous];
  const latestCommit = layer.stages.slice(0, stageIndex + 1).findLast(item =>
    item.phase === stage.phase && item.end <= until && (run.fault === null || item.start < run.fault));
  const stageTime = stage.end - stage.start;
  const rounds = layer.stages.filter(item => item.phase === stage.phase);
  return <section className="te-stack" data-testid={ring ? "te-ring" : "te-wire"} aria-label={views.find(([id]) => id === point.view)?.[1]}>
    <div className="te-heading"><h4>{stageLabel(stage)}</h4><p>
      [{n(stage.start)}, {n(stage.end)}) · 阶段{ring ? "轮" : ""}长 <NumberData value={stageTime} unit="步" testId="te-stage-duration"/>
    </p></div>
    {ring && <p>批量消息按条目拼接同号块。每轮冻结发送，方向全部完成后提交。</p>}
    <Facts items={[
      ["本阶段实发 / 本层累计", <><NumberData value={stageSent} unit="B" testId="te-stage-sent"/> / <NumberData value={layerSent} unit="B" testId="te-layer-sent"/></>],
      ["整列最终实发", <NumberData value={run.sent} unit="B" testId="te-run-sent"/>],
      ["最忙方向 · 并列", busiest.map(directionName).join("、") || "无"],
      ["最近同类提交", latestCommit ? stageLabel(latestCommit) + " · 步 " + n(latestCommit.end) : "尚无"],
    ]}/>
    {ring && rounds.length > 0 && <p>本集合 {rounds.length} 轮 · 每条目每块 {bytes(vector / degree)}</p>}
    <div className="te-controls">
      <label>物理方向
        <select value={point.direction} data-testid="te-direction" onChange={event => filter(event.target.value)}>
          <option value="">全部方向</option>
          {directions.map(item => <option key={item} value={item}>{directionName(item)}</option>)}
        </select>
      </label>
      {visible.length > 1 && <button type="button" data-testid="te-last-message" onClick={() => choose(visible.at(-1)!.index)}>选中最后一包</button>}
    </div>
    {visible.length === 0 ? <p>组内直接传递，无物理包。</p> : <Ledger label="物理包 · 同向串行，反向独立"
      testId="te-message-ledger" headers={["包 / 通道", "物理方向", "就绪 / 开始 / 结束", "占用 / 排队", "实发 / 计划", "状态"]}>
      {visible.map(({ packet: item, index }) => <tr key={index} data-selected={entry?.index === index}>
        <th scope="row"><button type="button" data-testid={"te-message-" + (index + 1)} aria-pressed={entry?.index === index}
          onClick={() => choose(index)}>包 {index + 1} · R{item.sender} → R{item.receiver}</button>
          <small className="te-secondary">G{cards[item.sender].group} · j={cards[item.sender].lane}</small>
        </th>
        <td>{directionName(item.direction)} · {item.remote ? "跨机" : "同机"}</td>
        <td>{n(item.ready)} / {n(item.start)} / {n(item.end)}</td><td>{steps(item.end - item.start)} / {steps(item.start - item.ready)}</td>
        <td>{bytes(tensorExpertSent(item, until))} / {bytes(item.bytes)}</td><td>{wireStatus(item, until, stage, run.fault)}</td>
      </tr>)}
    </Ledger>}
    {packet && entry && <div className="te-callout" data-testid="te-current-message" tabIndex={-1}>
      <strong>包 {entry.index + 1} · {cardLabel(cards[packet.sender])} → {cardLabel(cards[packet.receiver])}</strong>
      <Facts items={[
        ["方向 / 带宽 / 延迟", directionName(packet.direction) + " / " + bytes(packet.bandwidth) + "/步 / " + steps(packet.latency)],
        ["计划 / 实发 / 未发", <><NumberData value={packet.bytes} unit="B" testId="te-message-bytes"/> / <NumberData value={sent} unit="B"
          testId="te-message-sent"/> / <NumberData value={packet.bytes - sent} unit="B" testId="te-message-unsent"/></>],
        ["接收与提交", wireStatus(packet, until, stage, run.fault)],
        ["批量条目", packet.block === null ? n(packet.tickets.length) + " 份选择" : n(packet.bytes / (vector / degree)) + " 份同号块"],
        ...(packet.block === null ? [] : [
          ["发送块 / 来源", "块 " + packet.block + " · " + packet.sources.map(lane => "j" + lane).join(" + ")],
          ["接收后来源", packet.end > until ? "尚未完整接收" : stage.end > until ? "已接收，等待本轮提交" :
            "块 " + packet.block + " · " + (stage.ring === "reduce-scatter"
              ? [...packet.sources, cards[packet.receiver].lane].sort((a, b) => a - b) : packet.sources)
              .map(lane => "j" + lane).join(" + ")],
        ] as [string, string][]),
      ]}/>
      <div className="te-controls">
        {previous && packet.previous !== null && <button type="button" data-testid="te-previous-message"
          onClick={() => choose(packet.previous!, previous.start)}>前一包 · R{previous.sender} → R{previous.receiver}</button>}
        {([
          ["message-start", "服务开始", packet.start], ["latency-end", "延迟末", packet.start + packet.latency],
          ["before-message-end", "完成前一步", packet.end - 1], ["message-end", "末字节", packet.end], ["next-barrier", "下一屏障", stage.end],
        ] as const).map(([id, label, step]) => <button type="button" key={id} data-testid={"te-" + id}
          disabled={run.fault !== null && step > run.fault} onClick={() => jump(step)}>{label} · {n(step)}</button>)}
        {tracked && <button type="button" data-testid="te-merge-trace" onClick={event => openMerge(event.currentTarget)}>追踪原序合并</button>}
      </div>
      {packet.block !== null && stage.ring && <p>{ringTitles[stage.ring]} · {
        stage.ring === "reduce-scatter" ? "接收端把同号块的局部贡献相加。" : "接收端复制已经求和的块。"}</p>}
      {packet.block !== null && stage.phase === "shared-ring" && <p>条目 {
        layer.active.filter(active => run.plan.requests.find(request => request.id === active.request)?.home === cards[packet.sender].group)
          .map(item => item.request + " · 位置 " + item.token).join("、")}</p>}
      {packetTickets.length > 0 && <div className="te-controls">
        {packetTickets.map(item => <button type="button" key={item.request + "/" + item.choice} aria-pressed={sameTicket(point.ticket, item)}
          data-testid={`te-wire-ticket-${item.request}-${item.token}-${item.layer}-${item.choice}`}
          onClick={event => openTicket(item, event.currentTarget)}>{ticketLabel(item)}</button>)}
      </div>}
    </div>}
    {ring && <RingDemo degree={degree}/>}
  </section>;
}

function makePoint(run: TERun): Point {
  return {
    degree: run.plan.degree, step: 0, ...location(run, 0), rank: 0, stage: null, message: 0, direction: "",
    ticket: null, cell: null, view: "memory",
  };
}

export function TensorExpertResults({ comparison }: { comparison: TEComparison }) {
  const [point, setPoint] = useState(() => makePoint(comparison.runs[0]));
  const [clock, setClock] = useState("0");
  const [notice, setNotice] = useState("");
  const [playing, setPlaying] = useState(false);
  const [origin, setOrigin] = useState<ReturnPoint | null>(null);
  const [restore, setRestore] = useState<ReturnPoint | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const clockInput = useRef<HTMLInputElement>(null);
  const tabId = useId();
  const run = comparison.runs.find(item => item.plan.degree === point.degree) ?? comparison.runs[0];
  const layer = useMemo(() => observation(comparison.source, run, point.round, point.layer),
    [comparison.source, run, point.round, point.layer]);
  const until = cutoff(run, point.step);
  const actualIndex = layer ? stageAt(layer, run.fault === until && until > 0 ? until - 1 : until) : -1;
  const availableIndex = layer && phaseMatches(point.view, layer.stages[actualIndex]) ? actualIndex :
    layer?.stages.findIndex(stage => phaseMatches(point.view, stage)) ?? -1;
  const stageIndex = point.stage !== null && layer && phaseMatches(point.view, layer.stages[point.stage]) ? point.stage : availableIndex;
  const stage = layer?.stages[stageIndex];
  const shownPackets = stage?.messages.filter(packet => !point.direction || packet.direction === point.direction) ?? [];
  const packet = stage?.messages[point.message];
  const selectedPacket = packet && shownPackets.includes(packet) ? packet : shownPackets[0];
  const { previous, next } = timelineSteps(layer, run, point.step);
  const lastRound = run.rounds.at(-1);
  const nextRound = run.rounds.find(round => round.start > point.step);
  const currentRound = run.rounds[point.round - 1];
  const trackedTicket = layer?.tickets.find(item => sameTicket(point.ticket, item));

  function go(target: Point) {
    setPoint(target);
    setClock(String(target.step));
    setNotice("");
    setPlaying(false);
  }

  function findControl(id: string) {
    return root.current?.querySelector<HTMLElement>("[data-testid=" + CSS.escape(id) + "]");
  }

  useLayoutEffect(() => {
    if (!restore) return;
    const control = findControl(restore.control);
    if (control) {
      scrollContainers(control).forEach((node, index) => {
        const saved = restore.scroll[index];
        if (saved) {
          node.scrollLeft = saved.left;
          node.scrollTop = saved.top;
        }
      });
      control.focus({ preventScroll: true });
      control.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    setRestore(null);
  }, [restore]);

  useEffect(() => {
    if (!playing || next <= point.step) return;
    const timer = setTimeout(() => {
      setPoint(current => pointAt(current, run, next));
      setClock(String(next));
      if (next >= (run.end ?? 0)) setPlaying(false);
    }, 350);
    return () => clearTimeout(timer);
  }, [playing, next, point.step, run]);

  function remember(trigger: HTMLElement | undefined, snapshot = point) {
    const control = trigger?.dataset.testid;
    if (!origin && trigger && control) setOrigin({
      point: snapshot, control, scroll: scrollContainers(trigger).map(node => ({ left: node.scrollLeft, top: node.scrollTop })),
    });
  }

  function returnToOrigin() {
    if (!origin) return;
    go(origin.point);
    setRestore(origin);
    setOrigin(null);
  }

  function focusControl(control: string) {
    setRestore({ point, control, scroll: [] });
  }

  function chooseColumn(degree: number) {
    const targetRun = comparison.runs.find(item => item.plan.degree === degree);
    if (!targetRun || degree === point.degree) return;
    const initial = resetStage({ ...point, degree, step: Math.min(point.step, targetRun.end ?? 0), cell: null });
    if (point.ticket) {
      const key = point.ticket;
      const targetRound = targetRun.rounds.find(round => round.active.some(item => item.request === key.request && item.token === key.token));
      const target = targetRound && observation(comparison.source, targetRun, targetRound.round, key.layer);
      const match = target?.tickets.find(item => sameTicket(key, item));
      remember(findControl("te-column-" + point.degree));
      if (match && target) {
        go({
          ...initial, step: Math.min(target.end, targetRun.fault ?? target.end), round: target.round,
          layer: target.layer, ticket: match, cell: [match.home, match.owner], view: "routing",
        });
        return;
      }
      go({ ...initial, ...location(targetRun, initial.step), ticket: null, view: "routing" });
      setNotice("目标列没有运行这条请求、位置与层，使用返回键可回到原选择。");
      return;
    }
    go({ ...initial, ...location(targetRun, initial.step) });
  }

  function jump(step: number) {
    go(pointAt(point, run, step));
  }

  function absolute() {
    const step = integer(clock, 0, run.end ?? 0);
    if (step === null) {
      setNotice("请输入 0–" + n(run.end ?? 0) + " 内的整数步。");
      clockInput.current?.focus();
      return;
    }
    jump(step);
  }

  function seek(round: number, number: number) {
    const step = run.rounds[round - 1]?.layers[number - 1];
    if (step === undefined) return;
    go(resetStage({ ...point, round, layer: number, step, ticket: null, cell: null }));
  }

  function chooseStage(index: number) {
    const selected = layer?.stages[index];
    if (!selected) return;
    const view = selected.ring ? "ring" : selected.messages.length || selected.phase === "dispatch" || selected.phase === "combine"
      ? "wire" : point.view === "wire" || point.view === "ring" ? "routing" : point.view;
    go({ ...point, stage: index, message: 0, direction: "", step: Math.min(selected.start, run.end ?? 0), view });
  }

  function locatePhase(degree: number, phase: TEPhase | "idle") {
    const selected = comparison.runs.find(item => item.plan.degree === degree);
    if (!selected) return;
    const base = { ...makePoint(selected), view: point.view, rank: point.rank };
    if (phase === "idle") {
      const idle = selected.rounds.findIndex((round, index) => round.start > (selected.rounds[index - 1]?.end ??
        Math.min(...comparison.source.expert.settings.requests.map(request => request.arrivalStep))));
      const step = idle < 0 ? selected.fault ?? selected.end ?? 0 : selected.rounds[idle - 1]?.end ?? 0;
      go({ ...pointAt(base, selected, step), view: "requests" });
      return;
    }
    for (const round of selected.rounds) {
      for (const [index] of round.layers.entries()) {
        const observed = observeTensorExpert(comparison.source, selected, round.round, index + 1);
        const stage = observed.stages.findIndex(item => item.phase === phase && item.end > item.start);
        if (stage < 0) continue;
        const activity = observed.stages[stage];
        go({ ...base, round: round.round, layer: index + 1, stage, step: Math.min(activity.start, selected.end ?? 0),
          view: activity.ring ? "ring" : activity.messages.length ? "wire" : "routing" });
        focusControl("te-stage");
        return;
      }
    }
    go({ ...base, view: "requests" });
    setNotice("该列没有执行" + titles[phase] + "阶段。");
  }

  function selectTicket(ticket: ExpertTicket) {
    go({ ...point, ticket, cell: [ticket.home, ticket.owner], view: "routing" });
  }

  function tracePacket(index: number, messageIndex: number, trigger: HTMLElement) {
    const activity = layer?.stages[index];
    const item = activity?.messages[messageIndex];
    if (!activity || !item) return;
    const cellControl = point.cell && findControl(`te-cell-${point.cell[0]}-${point.cell[1]}`);
    remember(cellControl || trigger);
    const observed = point.step >= activity.start ? Math.min(point.step, activity.end) : activity.start;
    go({ ...point, view: activity.ring ? "ring" : "wire", stage: index, message: messageIndex,
      direction: "", step: Math.min(observed, run.end ?? 0) });
    focusControl("te-current-message");
  }

  function traceTicket(ticket: ExpertTicket, trigger: HTMLElement) {
    remember(trigger);
    selectTicket(ticket);
    focusControl("te-ticket-detail");
  }

  function traceMerge(trigger: HTMLElement) {
    const items = selectedPacket?.tickets.map(index => layer?.tickets[index]).filter((item): item is ExpertTicket => !!item) ?? [];
    const match = items.find(item => sameTicket(point.ticket, item)) ?? items.at(-1);
    if (!match || !layer) return;
    remember(trigger, { ...point, ticket: match, stage: stageIndex });
    const merge = layer.stages.findIndex(item => item.phase === "merge");
    const end = Math.min(layer.stages[merge]?.end ?? point.step, run.end ?? 0);
    go({ ...point, stage: merge < 0 ? null : merge, step: end, ticket: match, cell: [match.home, match.owner], view: "routing" });
    focusControl("te-merge");
  }

  function chooseView(view: View) {
    const keepStage = layer && point.stage !== null && phaseMatches(view, layer.stages[point.stage]);
    go({ ...point, view, stage: keepStage ? point.stage : null, direction: "" });
  }

  async function copyStep() {
    try {
      await navigator.clipboard.writeText(String(point.step));
      setNotice("已复制观察步。");
    } catch {
      setClock(String(point.step));
      clockInput.current?.focus();
      clockInput.current?.select();
      setNotice("已选中原始步数，可用 Ctrl+C 复制。");
    }
  }

  return <div className="te-results te-stack" ref={root} data-testid="te-result-observer">
    <Overview comparison={comparison} degree={run.plan.degree} choose={chooseColumn} locate={locatePhase}/>
    <div className="te-inspector te-stack">
      <div className="te-heading"><h3>TP {run.plan.degree} × EP {run.plan.groups}</h3>
        {origin && <button type="button" data-testid="te-return" onClick={returnToOrigin}>返回原观察点</button>}
      </div>
      <div className="te-control-card te-stack" aria-label="观察位置">
        <div className="te-controls">
          <label>绝对步<input ref={clockInput} className="te-clock-input" inputMode="numeric" value={clock} data-testid="te-step"
            onChange={event => setClock(event.target.value)}
            onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); absolute(); } }}/></label>
          <button type="button" data-testid="te-jump" onClick={absolute} disabled={run.end === null}>跳到绝对步</button>
          <button type="button" data-testid="te-copy-step" onClick={copyStep}>复制步数</button>
          <strong className="te-current" data-testid="te-current-step" data-step={point.step}>
            <NumberData value={run.end === null ? null : point.step}/> / {steps(run.end)}
          </strong>
        </div>
        <div className="te-controls">
          <button type="button" data-testid="te-prev-step" disabled={point.step === 0} onClick={() => jump(point.step - 1)}>前一逻辑步</button>
          <button type="button" data-testid="te-next-step" disabled={point.step >= (run.end ?? 0)} onClick={() => jump(point.step + 1)}>下一逻辑步</button>
          <button type="button" onClick={() => jump(previous)} disabled={previous === point.step}>前一边界</button>
          <button type="button" data-testid="te-observe-next-stage" onClick={() => jump(next)} disabled={next <= point.step}>下一阶段 / 环轮</button>
          <button type="button" data-testid="te-observe-next-round" disabled={!nextRound} onClick={() => nextRound && seek(nextRound.round, 1)}>下一解码轮</button>
          <button type="button" data-testid="te-play" onClick={() => setPlaying(!playing)}
            disabled={!playing && next <= point.step} aria-pressed={playing}>{playing ? "暂停观察" : "继续观察"}</button>
          <button type="button" onClick={() => jump(run.end ?? 0)} disabled={run.end === null || point.step === run.end}>观察结束</button>
        </div>
        {currentRound && <div className="te-controls">
          <label>解码轮<select data-testid="te-round" value={point.round} onChange={event => seek(Number(event.target.value), 1)}>
            {run.rounds.map(round => <option value={round.round} key={round.round}>第 {round.round} 轮 · 步 {n(round.start)}</option>)}
          </select></label>
          <label>全局层<select data-testid="te-layer" value={point.layer} onChange={event => seek(point.round, Number(event.target.value))}>
            {currentRound.layers.map((step, index) => <option key={index} value={index + 1}>第 {index + 1} 层 · 步 {n(step)}</option>)}
          </select></label>
          <label>阶段与环轮<select data-testid="te-stage" value={stageIndex} onChange={event => chooseStage(Number(event.target.value))}>
            {stageIndex < 0 && <option value={-1}>本层无可选阶段</option>}
            {layer?.stages.map((item, index) => <option key={index} value={index} data-phase={item.phase}
              data-ring={item.ring ?? undefined} data-iteration={item.iteration ?? undefined}>{stageLabel(item)}</option>)}
          </select></label>
          {lastRound && <button type="button" data-testid="te-last-layer"
            onClick={() => seek(lastRound.round, lastRound.layers.length)}>末轮末层</button>}
        </div>}
        {currentRound && <p className="te-current" data-testid="te-active-position">
          第 {point.round} 轮 · 第 {point.layer} 层 · {
            trackedTicket ? ticketLabel(trackedTicket) :
              currentRound.active.map(item => item.request + " / 位置 " + item.token).join("、")}
        </p>}
        {notice && <p role="status">{notice}</p>}
      </div>
      <div className="te-controls te-tabs" role="tablist" aria-label="结果明细">
        {views.map(([id, title], index) => <button type="button" key={id} id={tabId + "-" + id} role="tab"
          aria-controls={tabId + "-detail"} aria-selected={point.view === id} tabIndex={point.view === id ? 0 : -1}
          data-testid={"te-view-" + id} onClick={() => chooseView(id)} onKeyDown={event => {
            const to = event.key === "ArrowRight" ? (index + 1) % views.length :
              event.key === "ArrowLeft" ? (index + views.length - 1) % views.length :
              event.key === "Home" ? 0 : event.key === "End" ? views.length - 1 : null;
            if (to !== null) {
              event.preventDefault();
              chooseView(views[to][0]);
              findControl("te-view-" + views[to][0])?.focus();
            }
          }}>{title}</button>)}
      </div>
      <div role="tabpanel" id={tabId + "-detail"} aria-labelledby={tabId + "-" + point.view} className="te-stack">
        {point.view === "memory" && <Memory source={comparison.source} run={run} rank={point.rank} step={point.step}
          setRank={rank => go({ ...point, rank })} jump={jump}/>}
        {point.view === "requests" && <Requests source={comparison.source} run={run} step={point.step} jump={jump}
          inspectCard={rank => go({ ...point, rank, view: "memory" })}/>}
        {point.view === "routing" && layer && <Routing layer={layer} run={run} source={comparison.source} step={until}
          ticket={point.ticket} cell={point.cell} setCell={cell => go({ ...point, cell })}
          select={selectTicket} travel={tracePacket}/>}
        {(point.view === "ring" || point.view === "wire") && layer && <Wire layer={layer} stageIndex={stageIndex} point={point} run={run}
          jump={step => go({ ...point, stage: stageIndex, step })}
          choose={(message, step) => go({ ...point, stage: stageIndex, message, step: step ?? point.step })}
          filter={direction => go({ ...point, stage: stageIndex, direction })}
          openTicket={traceTicket} openMerge={traceMerge}/>}
        {!layer && point.view !== "memory" && point.view !== "requests" && <p>本列没有启动解码层。请查看布局或请求账。</p>}
        {layer && <StageLedger layer={layer} run={run} step={point.step} selected={stageIndex} choose={chooseStage}/>}
        <TimingSummary run={run}/>
      </div>
    </div>
  </div>;
}
