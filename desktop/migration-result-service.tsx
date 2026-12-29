import React, { useEffect, useRef, useState } from "react";
import { locateRebalanceAsync, observeRebalanceAsync } from "../src/expert-rebalance.ts";
import type { MigrationBatch } from "../src/expert-migration-types.ts";
import type { ExpertTicket } from "../src/expert-types.ts";
import { Exact, Facts, IntegerField, Table, fmt } from "./migration-result-format.tsx";

export type ServiceTarget = Pick<ExpertTicket, "request" | "token" | "layer" | "choice">;
type Observation = NonNullable<Awaited<ReturnType<typeof observeRebalanceAsync>>>;
const rowStatus = { delivered: "交付", failed: "中断", rejected: "拒绝" };
const ticketKey = (ticket: ServiceTarget) => `${ticket.request}/${ticket.token}/${ticket.layer}/${ticket.choice}`;
const phaseName = { common: "共享计算", dispatch: "分发", compute: "专家执行", combine: "回送", merge: "合并" };

export function MigrationService({batch, target, setTarget, initialStep, autoLocate, settled, observe, align, canPrevious, canNext}: {
  batch: MigrationBatch; target: ServiceTarget | null; setTarget: (target: ServiceTarget) => void;
  initialStep: number | null; autoLocate: boolean; settled: boolean; observe: (step: number) => void;
  align: (batch: number, target: ServiceTarget) => void; canPrevious: boolean; canNext: boolean;
}) {
  const requests = batch.source.source.settings.requests;
  const layers = batch.source.source.settings.layers;
  const active = target ?? {request: requests[0]?.id ?? "", token: 1, layer: layers[0], choice: 1};
  const request = requests.find(row => row.id === active.request);
  const result = batch.run.result;
  const job = useRef(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [observation, setObservation] = useState<Observation | null>(null);
  const cancel = () => { job.current++; setBusy(false); };
  const start = (find: (cancelled: () => boolean) => Promise<number | null>, reveal = true) => {
    if (result.end === null) return;
    const id = ++job.current;
    const cancelled = () => id !== job.current;
    setBusy(true);
    setError("");
    void (async () => {
      try {
        const step = await find(cancelled);
        if (cancelled()) return;
        if (step === null) {
          setError("该批没有此业务坐标的专家执行事件。");
          return;
        }
        const result = await observeRebalanceAsync(batch, step, cancelled);
        if (cancelled() || !result) return;
        setObservation(result);
        if (reveal) observe(step);
      } catch (cause) {
        if (!cancelled()) setError(cause instanceof Error ? cause.message : "观察失败");
      } finally {
        if (!cancelled()) setBusy(false);
      }
    })();
  };
  const locate = (coordinate: ServiceTarget, limit?: number) => start(async cancelled => {
    const step = await locateRebalanceAsync(batch, coordinate.request, coordinate.token, coordinate.layer, "compute", cancelled);
    return step !== null && (limit === undefined || step <= limit) ? step : null;
  });
  useEffect(() => {
    if (initialStep !== null) start(async () => initialStep, false);
    else if (autoLocate && target) locate(target);
    return () => { job.current++; };
  }, [batch]);
  const update = (coordinate: ServiceTarget) => { cancel(); setTarget(coordinate); setError(""); };
  const shown = !settled ? observation : null;
  const selected = shown?.decisions.find(entry => ticketKey(entry.ticket) === ticketKey(active));
  const numbers = batch.source.source.model.definition.moe?.activeExperts ?? 1;
  return <div className="wm-stack" data-testid="wm-service">
    <div className="wm-heading"><h3>服务路由与请求</h3><p className="wm-muted">跨批追踪按请求、输出位置、全局层和选择序号对齐。</p></div>
    <div className="wm-controls">
      <label>请求<select data-testid="wm-route-request" value={active.request} onChange={event => update({ ...active, request: event.target.value, token: 1 })}>
        {!request && <option value={active.request}>{active.request}（此批无该请求）</option>}
        {requests.map(row => <option key={row.id} value={row.id}>{row.id}</option>)}
      </select></label>
      <label>输出位置<input data-testid="wm-route-token" type="number" min={1} max={request?.outputTokens ?? 64} value={active.token} onChange={event => update({ ...active, token: Number(event.target.value) })}/></label>
      <label>全局层<select data-testid="wm-route-layer" value={active.layer} onChange={event => update({ ...active, layer: Number(event.target.value) })}>
        {layers.map(layer => <option key={layer} value={layer}>{layer}</option>)}
      </select></label>
      <label>选择序号<select data-testid="wm-route-choice" value={active.choice} onChange={event => update({ ...active, choice: Number(event.target.value) })}>
        {Array.from({length: numbers}, (_, index) => <option key={index} value={index + 1}>{index + 1}</option>)}
      </select></label>
      <button type="button" data-testid="wm-route-locate" disabled={busy || result.end === null || !request || active.token < 1 || active.token > request.outputTokens} onClick={() => locate(active, shown?.step)}>定位执行</button>
      <button type="button" data-testid="wm-route-previous" disabled={!canPrevious} onClick={() => align(batch.index - 1, active)}>上一批同坐标</button>
      <button type="button" data-testid="wm-route-next" disabled={!canNext} onClick={() => align(batch.index + 1, active)}>下一批同坐标</button>
      {result.end !== null && <IntegerField testId="wm-service-step" buttonId="wm-service-step-jump" label="服务局部步" initial={BigInt(shown?.step ?? result.end)} max={BigInt(result.end)} apply={value => start(async () => Number(value))}/>}
    </div>
    {busy && <p role="status">正在查找服务坐标… <button type="button" data-testid="wm-cancel-observation" onClick={cancel}>取消观察</button></p>}
    {error && <p role="alert">{error}</p>}
    {result.end === null && <p>无服务时钟 · {result.plan.blockers.join("、")}</p>}
    {shown && <>
      <Facts items={[
        ["本层阶段", shown.phase ? `${phaseName[shown.phase]} · 第 ${shown.layer ?? "—"} 层` : "空闲"],
        ["局部 / 全程步", <><Exact value={shown.step}/>{" / "}<Exact value={batch.start + BigInt(shown.step)}/></>],
        ["已终结的请求", shown.terminals.map(row => `${row.request} · ${rowStatus[row.status]}`).join("、") || "无"],
      ]}/>
      <div className="wm-controls">
        <button type="button" disabled={busy || shown.previous === null} onClick={() => start(async () => shown.previous)}>上一事件</button>
        <button type="button" disabled={busy || shown.next === null} onClick={() => start(async () => shown.next)}>下一事件</button>
      </div>
      {shown.decisions.length > 0 && <Table label="当前层所有选择" testId="wm-route-tickets" columns={["请求/位置/层/选择", "逻辑专家", "归属 / 执行卡"]}>
        {shown.decisions.map(({ticket}) => <tr key={ticketKey(ticket)} data-active={ticketKey(ticket) === ticketKey(active)}>
          <th scope="row"><button type="button" aria-pressed={ticketKey(ticket) === ticketKey(active)} onClick={() => update(ticket)}>{ticketKey(ticket)}</button></th>
          <td>E{ticket.expert}</td><td>R{ticket.home} / R{ticket.owner}</td>
        </tr>)}
      </Table>}
      {selected && <div className="wm-inset" data-testid="wm-route-selected"><h4>{ticketKey(selected.ticket)} · E{selected.ticket.expert} → R{selected.ticket.owner}</h4>
        <Table label="路由候选卡" columns={["持有卡", "预计工作量", "评分", "可用性"]}>
          {selected.candidates.map(candidate => <tr key={candidate.rank} data-active={candidate.rank === selected.ticket.owner}>
            <th scope="row">R{candidate.rank} · {candidate.primary ? "主份" : "额外份"}</th><td>{fmt(candidate.projected)}</td><td>{candidate.key.join(" / ") || "—"}</td>
            <td>{candidate.missing.length > 0 ? candidate.missing.map(stage => phaseName[stage]).join("、") + "方向不可达" : candidate.rank === selected.ticket.owner ? "已选择" : "可用"}</td>
          </tr>)}
        </Table>
      </div>}
      {shown.events.length > 0 && <details><summary>本步事件</summary><ul>{shown.events.map((event, index) => <li key={index}>{event.type} · {event.detail}</li>)}</ul></details>}
    </>}
    {settled && <>
      <p>{batch.valid ? "本批完整交付" : "本批未完整交付，热度贡献为零"} · 激活实发 {fmt(result.sent)} B</p>
      <Table label="实发激活方向" testId="wm-activation" columns={["阶段", "方向", "实发 B", "完整包"]}>
        {result.directions.map(direction => <tr key={`${direction.phase}/${direction.direction}`}><th scope="row">{phaseName[direction.phase]}</th>
          <td>{direction.direction}</td><td>{fmt(direction.sent)}</td><td>{fmt(direction.completed)}</td></tr>)}
      </Table>
      <Table label="各请求交付时钟" testId="wm-service-rows" columns={["请求", "到达 / 开始 / 终结", "交付位置@局部步", "状态"]}>
        {result.rows.map(row => <tr key={row.id}><th scope="row">{row.id}</th>
          <td>{fmt(row.arrival)} / {row.start === null ? "—" : fmt(row.start)} / {fmt(row.end)}</td>
          <td>{row.outputs.map((output, index) => `${index + 1}@${fmt(output)}`).join("、") || "—"}</td><td>{rowStatus[row.status]} {row.reason}</td>
        </tr>)}
      </Table>
    </>}
  </div>;
}
