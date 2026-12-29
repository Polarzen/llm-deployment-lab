import React from "react";
import type { MigrationBatch, MigrationOption, MigrationPoint, MigrationTransfer } from "../src/expert-migration-types.ts";
import { migrationPacket, migrationProgress } from "../src/expert-migration-wire.ts";
import { expertDirection } from "../src/expert-source.ts";
import { Exact, Facts, IntegerField, Table, fmt } from "./migration-result-format.tsx";

const min = (a: bigint, b: bigint) => a < b ? a : b;
const max = (a: bigint, b: bigint) => a > b ? a : b;
const copy = ({expert, rank}: {expert: number; rank: number}) => `E${expert}@R${rank}`;
function laneName(key: string) {
  const [from, fromGpu, to, toGpu] = JSON.parse(key) as [string, string | null, string, string | null];
  return fromGpu === null ? `${from}→${to}` : `${from}/${fromGpu}→${to}/${toGpu}`;
}

function optionOrder(a: MigrationOption, b: MigrationOption) {
  if (a.end === null || b.end === null) return a.end === b.end ? a.rank - b.rank : a.end === null ? 1 : -1;
  if (a.end !== b.end) return a.end < b.end ? -1 : 1;
  return Number(b.local) - Number(a.local) || Number(b.primary) - Number(a.primary) || a.rank - b.rank;
}

function SourceOptions({batch, point, item, winner}: {
  batch: MigrationBatch; point: MigrationPoint; item: { expert: number; rank: number; options: MigrationOption[] }; winner?: number;
}) {
  const ordered = [...item.options].sort(optionOrder);
  const best = ordered[0];
  const runner = ordered.find(candidate => candidate.rank !== winner && candidate.enabled);
  const reason = best?.end === null || !best ? "没有启用的直达方向" : !runner ? "唯一可用来源" : best.end !== runner.end ? "预计完成最早" : best.local !== runner.local ? "同机优先" : best.primary !== runner.primary ? "主份优先" : "Rank 较小";
  const removals = batch.removed.filter(entry => entry.expert === item.expert && entry.rank !== item.rank);
  const dropped = point.column === "drop-first" ? removals.filter(entry => !item.options.some(o => o.rank === entry.rank)) : [];
  const members = batch.source.source.settings.members;
  return <section className="wm-inset" aria-label={`${copy(item)} 选源`} data-testid="wm-sources">
    <h4>{copy(item)} · {winner === undefined ? reason : `R${winner} 胜出 · ${reason}`}</h4>
    <p className="wm-muted">排序依次比较预计完成步、同机、主份和 Rank。优先项记 0。</p>
    <Table label="直达来源评分" testId="wm-source-options" columns={["来源", "有向队列", "入队前尾步", "四元组", "可用性"]}>
      {ordered.map(option => <tr key={option.rank} data-active={winner === option.rank}>
        <th scope="row">E{item.expert}@R{option.rank} · {option.primary ? "主份" : "额外份"}</th>
        <td>{laneName(option.lane)}</td><td><Exact value={option.queued}/></td>
        <td>{option.end === null ? "—" : <>(<Exact value={option.end}/>, {option.local ? 0 : 1}, {option.primary ? 0 : 1}, {option.rank})</>}</td>
        <td>{winner === option.rank ? "胜出" : option.enabled ? "可读" : "方向禁用或未配置"}{option.enabled && removals.some(entry => entry.rank === option.rank) && " · 先建阶段仍可读的待移除份"}</td>
      </tr>)}
      {dropped.map(entry => <tr key={entry.rank}><th scope="row">{copy(entry)}</th><td>{laneName(expertDirection(members[entry.rank], members[item.rank]))}</td>
        <td>—</td><td>—</td><td>待移除份在此阶段不可读</td></tr>)}
    </Table>
  </section>;
}

function progress(transfer: MigrationTransfer, step: bigint) {
  const { sent, completedPackets } = migrationProgress(transfer, step);
  let delay = completedPackets * BigInt(transfer.latency);
  if (completedPackets < transfer.packets) {
    const current = migrationPacket(transfer, completedPackets + 1n);
    delay += min(BigInt(transfer.latency), max(0n, step - current.start));
  }
  return { sent, completedPackets, delay, busy: min(transfer.end - transfer.start, max(0n, step - transfer.start)) };
}

export function MigrationWire({batch, point, step, onPoint, observe, capacity, nextRoute}: {
  batch: MigrationBatch; point: MigrationPoint; step: bigint | null; onPoint: (point: MigrationPoint) => void;
  observe: (step: bigint) => void; capacity: (rank: number) => void; nextRoute?: () => void;
}) {
  const { action } = batch;
  const phase = action[point.phase];
  const transfer = phase.transfers[point.transfer - 1];
  const packetNo = BigInt(point.packet);
  const info = transfer ? migrationPacket(transfer, packetNo) : null;
  const attempted = action.status === "committed" || action.status === "rolled-back" || action.status === "failed";
  const occurred = attempted && (point.phase === "forward" || action.forward.interrupted);
  const now = step ?? phase.elapsed;
  const interrupted = step === null ? phase.interrupted : phase.interrupted && step >= phase.elapsed;
  const phaseStart = batch.start + batch.service + (point.phase === "recovery" && occurred ? action.forward.elapsed : 0n);
  const lanes = new Map<string, { transfers: number[]; wire: bigint; bytes: bigint; sent: bigint; packets: bigint; delay: bigint; busy: bigint }>();
  for (const [index, item] of phase.transfers.entries()) {
    const group = lanes.get(item.lane) ?? {transfers: [], wire: 0n, bytes: 0n, sent: 0n, packets: 0n, delay: 0n, busy: 0n};
    const actual = progress(item, now);
    group.transfers.push(index + 1);
    group.wire = item.end;
    group.bytes += item.bytes;
    group.sent += actual.sent;
    group.packets += actual.completedPackets;
    group.delay += actual.delay;
    group.busy += actual.busy;
    lanes.set(item.lane, group);
  }
  const chooseTransfer = (number: number) => onPoint({ ...point, transfer: number, packet: "1" });
  const choosePacket = (index: bigint, number = point.transfer) => onPoint({ ...point, transfer: number, packet: index.toString() });
  const matchStep = (requested: bigint) => {
    const target = min(requested, phase.elapsed);
    observe(target);
    if (!transfer) return;
    const indexes = lanes.get(transfer.lane)?.transfers ?? [];
    const active = indexes.find(number => {
      const candidate = phase.transfers[number - 1];
      return target >= candidate.start && target < candidate.end;
    });
    const number = active ?? indexes.at(-1) ?? point.transfer;
    const item = phase.transfers[number - 1];
    const { completedPackets } = migrationProgress(item, target);
    choosePacket(min(item.packets, completedPackets + 1n), number);
  };
  const faultTransfer = phase.interrupted && transfer && (lanes.get(transfer.lane)?.transfers.find(number => {
    const item = phase.transfers[number - 1];
    return item.start <= phase.elapsed && item.end > phase.elapsed;
  }) ?? phase.transfers.findIndex(item => item.start <= phase.elapsed && item.end > phase.elapsed) + 1);
  const members = batch.source.source.settings.members;
  const links = new Map(batch.source.source.settings.links.map(link => [JSON.stringify([link.from, link.fromGpu, link.to, link.toGpu]), link]));
  const actual = transfer ? migrationProgress(transfer, now) : null;
  const byteCount = info && transfer ? min(info.bytes, max(0n, now - info.start - BigInt(transfer.latency)) * BigInt(transfer.bandwidth)) : 0n;
  return <div className="wm-stack" data-testid="wm-wire">
    <div className="wm-heading"><h3>有向队列</h3><label>阶段<select data-testid="wm-phase" value={point.phase} disabled={step !== null} onChange={event => onPoint({ ...point, phase: event.target.value as MigrationPoint["phase"], transfer: 1, packet: "1" })}>
      <option value="forward">前向</option><option value="recovery">恢复</option>
    </select></label></div>
    {step !== null && <p className="wm-muted">在结算视图可切换阶段。</p>}
    {step === null && <p data-testid="wm-phase-status">{interrupted ? "阶段中断，所有方向同时停止" : occurred && phase.wire > 0n ? "阶段已完成" : !occurred && phase.transfers.length ? "仅预检计划，阶段未执行" : "无实际传输"}</p>}
    {!phase.transfers.length && !phase.missing.length && <p>{point.phase === "recovery" ? "没有需要重建的份或未生成恢复计划。" : "此边界没有权重传输计划。"}</p>}
    {phase.missing.length > 0 && <details open><summary>无可达来源的目标 · {phase.missing.length} 份</summary>
      {phase.missing.map(item => <SourceOptions key={copy(item)} batch={batch} item={item} point={point}/>)}
    </details>}
    {phase.transfers.length > 0 && <>
      <Facts items={[
        ["阶段计划墙钟 / 当前局部步", <><Exact value={phase.wire}/>{" / "}<Exact value={now}/></>],
        ["当前全程步", occurred ? <Exact value={phaseStart + now}/> : "未执行"],
        ["实发 / 未发 B", <><Exact value={[...lanes.values()].reduce((sum, lane) => sum + lane.sent, 0n)}/>{" / "}<Exact value={[...lanes.values()].reduce((sum, lane) => sum + lane.bytes - lane.sent, 0n)}/></>],
      ]}/>
      <Table label="独立方向进度" testId="wm-direction-table" columns={["方向", "份数", "计划末步", "延迟 / 发送 / 空闲步", "实发 / 计划 B", "完整包"]}>
        {[...lanes].map(([key, lane]) => <tr key={key} data-active={transfer?.lane === key}>
          <th scope="row"><button type="button" aria-pressed={transfer?.lane === key} onClick={() => chooseTransfer(lane.transfers[0])}>{laneName(key)}</button></th><td>{lane.transfers.length}</td><td><Exact value={lane.wire}/></td>
          <td><Exact value={lane.delay}/>{" / "}<Exact value={lane.busy - lane.delay}/>{" / "}<Exact value={now - lane.busy}/></td>
          <td><Exact value={lane.sent}/>{" / "}<Exact value={lane.bytes}/></td><td><Exact value={lane.packets}/></td>
        </tr>)}
      </Table>
      <div className="wm-controls">
        <label>方向<select data-testid="wm-lane" value={transfer?.lane ?? ""} onChange={event => chooseTransfer(lanes.get(event.target.value)!.transfers[0])}>
          {[...lanes.keys()].map(key => <option key={key} value={key}>{laneName(key)}</option>)}
        </select></label>
        <label>权重份<select data-testid="wm-transfer" value={point.transfer} onChange={event => chooseTransfer(Number(event.target.value))}>
          {(transfer ? lanes.get(transfer.lane)?.transfers : [])?.map(number => <option key={number} value={number}>第 {number} 份 · {copy(phase.transfers[number - 1])}</option>)}
        </select></label>
        {occurred && <IntegerField key={point.phase} label="阶段局部步" initial={now} max={phase.wire} testId="wm-local-step" buttonId="wm-step-jump" apply={matchStep}/>}
        {step === null && !!faultTransfer && <button type="button" data-testid="wm-fault-step" onClick={() => {
          const item = phase.transfers[faultTransfer - 1];
          choosePacket(min(item.packets, migrationProgress(item, phase.elapsed).completedPackets + 1n), faultTransfer);
          observe(phase.elapsed);
        }}>跳到中断步 {fmt(phase.elapsed)}</button>}
      </div>
      {transfer && <Table label="当前方向 FIFO" testId="wm-fifo" columns={["目标份", "来源卡", "等待 / 开始 / 计划完成", "实发 B / 完整包", "状态"]}>
        {lanes.get(transfer.lane)?.transfers.map(number => {
          const item = phase.transfers[number - 1];
          const result = migrationProgress(item, now);
          return <tr key={number} data-active={number === point.transfer}>
            <th scope="row"><button type="button" data-testid={`wm-transfer-${number}`} aria-pressed={number === point.transfer} onClick={() => chooseTransfer(number)}>{copy(item)}</button></th>
            <td>R{item.from}</td><td><Exact value={item.start}/>{" / "}<Exact value={item.start}/>{" / "}<Exact value={item.end}/></td>
            <td><Exact value={result.sent}/>{" / "}<Exact value={result.completedPackets}/></td>
            <td>{!occurred ? "仅计划" : interrupted ? result.sent === item.bytes ? "完整传输后作废" : result.sent > 0n ? "部分实发后作废" : "未发，取消" : now >= item.end ? "完整写入" : now < item.start ? "等待" : "处理中"}</td>
          </tr>;
        })}
      </Table>}
    </>}
    {transfer && info && actual && <>
      <section className="wm-inset" aria-label="分包定位" data-testid="wm-packet-detail">
        <h4>{copy(transfer)} · 第 <Exact value={packetNo}/> / <Exact value={transfer.packets}/> 包</h4>
        <Facts items={[
          ["本包区间（局部步）", <>[<Exact value={info.start}/>, <Exact value={info.end}/>)</>],
          ["延迟结束 / 有效发送步", <><Exact value={info.start + BigInt(transfer.latency)}/>{" / "}<Exact value={info.end - info.start - BigInt(transfer.latency)}/></>],
          ["单包大小 / 实发 B", <><Exact value={info.bytes}/>{" / "}<Exact value={byteCount}/> {info.bytes < BigInt(transfer.packet) ? "· 短尾" : "· 整包"}</>],
          ["带宽 / 每包延迟", `${fmt(transfer.bandwidth)} B/步 / ${fmt(transfer.latency)} 步`],
          ["此份累计实发 B / 完整包数", <><Exact value={actual.sent}/>{" / "}<Exact value={actual.completedPackets}/></>],
        ]}/>
        <div className="wm-controls">
          <button type="button" data-testid="wm-previous-packet" disabled={packetNo <= 1n} onClick={() => choosePacket(packetNo - 1n)}>上一包</button>
          <button type="button" data-testid="wm-next-packet" disabled={packetNo >= transfer.packets} onClick={() => choosePacket(packetNo + 1n)}>下一包</button>
          <button type="button" data-testid="wm-last-packet" onClick={() => choosePacket(transfer.packets)}>末包</button>
          <IntegerField key={point.transfer} label="包号" min={1n} initial={packetNo} max={transfer.packets} testId="wm-packet" buttonId="wm-packet-jump" apply={choosePacket}/>
          {occurred && <button type="button" data-testid="wm-packet-start" onClick={() => observe(min(info.start, phase.elapsed))}>观察包开始</button>}
          {occurred && <button type="button" data-testid="wm-packet-end" onClick={() => observe(min(info.end, phase.elapsed))}>观察包末步</button>}
          {interrupted && actual.completedPackets > 0n && <button type="button" data-testid="wm-last-completed" onClick={() => choosePacket(actual.completedPackets)}>最后完整包</button>}
          <button type="button" data-testid="wm-transfer-capacity" onClick={() => capacity(transfer.rank)}>R{transfer.rank} 显存</button>
          {nextRoute && <button type="button" data-testid="wm-wire-next-route" onClick={nextRoute}>追踪下一批路由</button>}
        </div>
      </section>
      <SourceOptions batch={batch} point={point} item={transfer} winner={transfer.from}/>
    </>}
    <details><summary>物理卡方向配置</summary>
      <Table label="方向配置（行是发送卡）" testId="wm-direction-grid" columns={["发送 / 接收", ...members.map((_, rank) => `R${rank}`)]}>
        {members.map((from, rank) => <tr key={rank}><th scope="row">R{rank}</th>{members.map((to, index) => {
          const link = rank === index ? undefined : links.get(expertDirection(from, to));
          return <td key={index}>{rank === index ? "本卡" : link?.enabled ? `${fmt(link.bandwidth)} B/步 · ${link.latency} 步` : "未启用"}</td>;
        })}</tr>)}
      </Table>
    </details>
  </div>;
}
