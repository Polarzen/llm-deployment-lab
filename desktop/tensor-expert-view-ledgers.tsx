import { useState } from "react";
import { expertParameters } from "../src/domain.ts";
import type { ExpertRow } from "../src/expert-types.ts";
import { tePhases, type TEComparison, type TEPhase, type TERun, type TESource } from "../src/tensor-expert-types.ts";
import { blockerLabel, busyTime, bytes, cardLabel, directionName, Facts, Ledger, n, NumberData, pct, rowTitles, steps, ties, titles } from "./tensor-expert-view-shared.tsx";

export function Overview({ comparison, degree, choose, locate }: {
  comparison: TEComparison; degree: number; choose: (degree: number) => void;
  locate: (degree: number, phase: TEPhase | "idle") => void;
}) {
  const requested = comparison.source.expert.settings.requests.reduce((sum, request) => sum + request.outputTokens, 0);
  const base = comparison.runs.find(run => run.plan.degree === 1)?.duration ?? null;
  const successes = comparison.runs.flatMap(run => run.duration === null ? [] : [run.duration]);
  const best = successes.length ? Math.min(...successes) : null;
  return <section className="te-overview te-stack" data-testid="te-overview" aria-label="TP+EP 同源比较">
    <div className="te-heading"><h3>同源比较</h3><p>每列使用同一组物理卡 · 离线逻辑步</p></div>
    <div className="te-columns">{comparison.runs.map(run => {
      const { plan, duration } = run;
      const delivered = run.rows.reduce((sum, row) => sum + row.outputs.length, 0);
      const successCount = run.rows.filter(row => row.status === "delivered").length;
      const baseline = comparison.runs.find(item => item.plan.degree === 1);
      const delta = duration !== null && base !== null && plan.degree !== 1 ? duration - base : null;
      const segments = [...tePhases, "idle"] as const;
      const idle = run.times.idle;
      const differences = baseline && delta !== null ? segments.map(phase => ({ phase, value: run.times[phase] - baseline.times[phase] })) : [];
      const contribution = differences.reduce<(typeof differences)[number] | null>((max, item) =>
        Math.abs(item.value) > Math.abs(max?.value ?? 0) ? item : max, null);
      const peak = run.ranks.length ? Math.max(...run.ranks.map(rank => rank.peak)) : null;
      const pressureCards = plan.blockers.length ? [] : plan.cards.filter(card => card.available > 0);
      const peakOf = (rank: number) => run.ranks.find(item => item.rank === rank)?.peak ?? 0;
      const pressure = pressureCards.reduce<(typeof pressureCards)[number] | null>((max, card) => !max ||
        BigInt(peakOf(card.rank)) * BigInt(max.available) > BigInt(peakOf(max.rank)) * BigInt(card.available) ? card : max, null);
      const peakRanks = pressure && peakOf(pressure.rank) > 0 ? pressureCards.filter(card =>
        BigInt(peakOf(card.rank)) * BigInt(pressure.available) === BigInt(peakOf(pressure.rank)) * BigInt(card.available)) : [];
      return <article key={plan.degree} className="te-column" data-selected={degree === plan.degree}>
        <div className="te-column-head">
          <h4>TP {plan.degree} × EP {plan.groups}</h4>
          <span>{comparison.source.expert.settings.members.length} 张卡</span>
        </div>
        <div className="te-hero-number" data-testid={"te-total-" + plan.degree} {...{ value: String(duration ?? "") }}>
          <NumberData value={duration} unit="步"/>
          <span data-ok={duration !== null}>{plan.blockers.length ? "预检受阻" :
            duration === null ? run.fault === null ? "未交齐" : "离线中断" :
            duration === best ? successes.filter(value => value === best).length > 1 ? "并列最快" : "最快" : "交付完成"}</span>
        </div>
        <Facts items={[
          ["交付位置 · 成功整行", n(delivered) + " / " + n(requested) + " · " + n(successCount) + " 条"],
          ["首末交付", steps(run.firstToken) + " / " + steps(run.lastDelivery)],
          ["最高峰值", <NumberData value={peak} unit="B" testId={"te-peak-" + plan.degree}/>],
          ["最高压力卡", peakRanks.length && pressure ? peakRanks.map(card => "R" + card.rank).join(" / ") +
            " · " + pct(peakOf(pressure.rank), pressure.available) : "—"],
          ["共享 / 专家 / 合并", n(run.times.common) + " / " + n(run.times.compute) + " / " + steps(run.times.merge)],
          ["TP 两类环", n(run.times["shared-ring"]) + " / " + steps(run.times["expert-ring"]) + " · " + bytes(run.tpBytes)],
          ["EP 去 / 返", n(run.times.dispatch) + " / " + steps(run.times.combine) + " · " + bytes(run.epBytes)],
          ["同机 / 跨机", bytes(run.sent - run.remote) + " / " + bytes(run.remote)],
          ["逻辑本地率 / 跨机字节占比", pct(run.local, run.choices) + " / " + pct(run.remote, run.sent)],
          ["空闲", steps(idle)],
          ["停止 / 最后终态", steps(run.fault) + " / " + steps(run.end)],
        ]}/>
        {plan.blockers[0] && <p className="te-error">{blockerLabel(plan.blockers[0])}</p>}
        {delta !== null && <div className="te-stack">
          <button className="te-delta" type="button" data-testid={"te-delta-" + plan.degree}
            onClick={() => contribution ? locate(plan.degree, contribution.phase) : choose(plan.degree)}>
            相对 TP 1 {delta > 0 ? "+" : ""}{steps(delta)}
            {contribution && " · " + titles[contribution.phase]}
          </button>
          <small>{differences.filter(item => item.value !== 0).map(item => titles[item.phase] + " " +
            (item.value > 0 ? "+" : "") + n(item.value)).join(" · ") || "耗时并列"}
            {base !== null && duration !== null && duration > 0 && " · 加速比 " + (base / duration).toFixed(3) + "×"}</small>
        </div>}
        <button type="button" className="te-column-open" data-testid={"te-column-" + plan.degree} aria-pressed={degree === plan.degree}
          onClick={() => choose(plan.degree)}>观察 TP {plan.degree} × EP {plan.groups}</button>
      </article>;
    })}</div>
  </section>;
}

type CapacityView = "peak" | "before" | "after" | "released";
const memoryViews = { peak: "首次峰值", before: "准入前", after: "准入后", released: "释放后" };

function range(total: number | undefined, lane: number, degree: number) {
  if (total == null || total % degree !== 0) return "—";
  const width = total / degree;
  return "[" + n(lane * width) + ", " + n((lane + 1) * width) + ")";
}

function fitReason(reason: string | null) {
  if (!reason) return null;
  if (/context/i.test(reason)) return "超出运行上下文";
  if (/offline|fault/i.test(reason)) return "物理成员离线";
  if (reason.startsWith("alone-memory:")) return "空组也无法容纳本行";
  return reason;
}

export function Memory({ source, run, rank, setRank, step, jump }: {
  source: TESource; run: TERun; rank: number; setRank: (rank: number) => void; step: number; jump: (step: number) => void;
}) {
  const [mode, setMode] = useState<CapacityView>("peak");
  const [admission, setAdmission] = useState("");
  const { cards, degree, groups, requests, blockers, pools } = run.plan;
  const model = source.expert.model.definition;
  const geometry = expertParameters(model);
  const shared = geometry && geometry.common - source.replicated;
  const card = cards.find(item => item.rank === rank) ?? cards[0];
  const rows = run.rows;
  const selectedAdmission = rows.find(row => row.id === admission) ?? rows.find(row =>
    row.start !== null && row.start <= step && row.end > step) ?? rows.find(row => row.start !== null);
  const admissionStep = selectedAdmission?.start ?? null;
  const topology = source.expert.settings.members.map((member, index) => ({
    ...member, rank: index, group: Math.floor(index / degree), lane: index % degree,
  }));
  const live = [];
  for (const row of rows) {
    if (admissionStep === null || row.start === null || row.end <= admissionStep) continue;
    if (row.start < admissionStep || (mode === "after" && row.start === admissionStep)) live.push(row.id);
  }
  function usedBy(group: number, ids: string[]) {
    return requests.filter(request => request.home === group && ids.includes(request.id)).reduce((sum, request) => sum + request.bytes, 0);
  }
  return <section className="te-stack" data-testid="te-memory" aria-label="布局与显存">
    <div className="te-heading"><h4>二维卡表与显存账</h4><p>每行是一个 TP 组 · 每列是一个 EP 通道</p></div>
    {blockers.length > 0 && <ul className="te-errors">{blockers.map(reason => <li key={reason}>{blockerLabel(reason)}</li>)}</ul>}
    <Ledger label="TP 组 × EP 通道" testId="te-topology" headers={["TP 组 / 常驻专家",
        ...Array.from({ length: degree }, (_, lane) => "通道 j=" + lane)]}>
        {Array.from({ length: groups }, (_, group) => {
          const members = topology.filter(item => item.group === group);
          const experts = run.plan.owners.flatMap((owner, expert) => owner === group ? ["E" + expert] : []);
          return <tr key={group}><th scope="row">G{group}<small className="te-experts">{experts.join(" · ") || "无分配专家"}</small></th>
            {members.map(member => <td key={member.rank}><button type="button" aria-pressed={member.rank === card?.rank}
              disabled={!card} data-testid={"te-card-" + member.rank} onClick={() => setRank(member.rank)}>{cardLabel(member)}</button></td>)}</tr>;
        })}
    </Ledger>
    {card && <>
      <div className="te-controls">
        {(Object.entries(memoryViews) as [CapacityView, string][]).map(([id, title]) =>
          <button type="button" key={id} aria-pressed={mode === id} onClick={() => setMode(id)}>{title}</button>)}
        {(mode === "before" || mode === "after") && <label>准入批次
          <select value={selectedAdmission?.id ?? ""} onChange={event => setAdmission(event.target.value)}>
            {rows.filter(row => row.start !== null).map(row => <option key={row.id} value={row.id}>{row.id} · {steps(row.start)}</option>)}
            {admissionStep === null && <option value="">无准入</option>}
          </select>
        </label>}
      </div>
      <Ledger label="逐卡参数、头区间与动态占用" headers={["卡 / 倍率", "共享 U 段 / 每层每专家段", "查询头 / KV 头",
        "权重 W", "交换区 B / 环 Z", "常驻 F / 净可用", memoryViews[mode], "余量"]}>
        {cards.map(member => {
          const peak = run.ranks.find(item => item.rank === member.rank);
          const ids = mode === "peak" ? peak?.peakRequests ?? [] : mode === "released" ? [] : live;
          const allocated = blockers.length ? 0 : mode === "released" ? 0 : mode === "peak" ? peak?.peak ?? 0 :
            admissionStep === null || (mode === "after" && run.fault !== null && admissionStep >= run.fault) ? 0 :
            member.resident + usedBy(member.group, ids);
          return <tr key={member.rank} data-selected={member.rank === card.rank}><th scope="row">{cardLabel(member)} · ×{member.multiplier}</th>
            <td>{range(shared ?? undefined, member.lane, degree)} / {range(geometry?.parametersPerExpert, member.lane, degree)}</td>
            <td>{range(model.heads, member.lane, degree)} / {range(model.kvHeads, member.lane, degree)}</td>
            <td>{bytes(member.weight)}</td><td>{bytes(member.buffer)} / {bytes(member.scratch)}</td>
            <td>{bytes(member.resident)} / {bytes(member.available)}</td>
            <td>{bytes(allocated)}{ids.length > 0 && <small className="te-secondary">{ids.join("、")}</small>}
              {mode === "peak" && !blockers.length && peak && <button type="button" onClick={() => jump(peak.peakStep)}>步 {n(peak.peakStep)}</button>}</td>
            <td>{bytes(member.available - allocated)}</td>
          </tr>;
        })}
      </Ledger>
      <div className="te-callout" data-testid="te-card-detail">
        <strong>{cardLabel(card)} · G{card.group} · j={card.lane}</strong>
        <Facts items={[
          ["共享复制参数 R / 组内切分 U", n(source.replicated) + " / " + n(shared)],
          ["每位置激活参数", n(geometry?.active)],
          ["常驻 F = W + B + Z", <><NumberData value={card.resident} unit="B" testId="te-card-resident"/> = {bytes(card.weight)} + {bytes(card.buffer)} + {bytes(card.scratch)}</>],
          ["净可用 / 常驻后余量", <><NumberData value={card.available} unit="B" testId="te-card-available"/> / {bytes(card.available - card.resident)}</>],
          ["每卡每 KV 槽", bytes(card.kvPerSlot)],
          ["全卡权重合计", bytes(cards.reduce((sum, item) => sum + item.weight, 0))],
        ]}/>
        <p>权重按登记的参数预算分配。头区间用于切分校验和 KV 账。</p>
      </div>
      {requests.some(req => req.home === card.group) && <Ledger label="本组空闲时的单行试放"
        headers={["请求 / 物理锚点", "KV 槽 / KV 字节", "激活位置区", "行增量 Y", "F + Y", "试放结果"]}>
        {requests.filter(req => req.home === card.group).map(req => {
          const input = source.expert.settings.requests.find(item => item.id === req.id);
          const kv = req.slots * card.kvPerSlot;
          const deficit = card.resident + req.bytes - card.available;
          return <tr data-testid={"te-request-fit-" + req.id} key={req.id}>
            <th scope="row">{req.id}{input && <small className="te-secondary">{input.home.node}/{input.home.gpu}</small>}</th>
            <td>{n(req.slots)} / {bytes(kv)}</td><td>{bytes(req.bytes - kv)}</td><td><NumberData value={req.bytes} unit="B" testId="te-request-bytes"/></td><td>{bytes(card.resident + req.bytes)}</td>
            <td className={deficit > 0 ? "te-error" : undefined}>{deficit > 0 ? <>单行缺 <NumberData value={deficit} unit="B" testId="te-request-deficit"/></> :
              deficit === 0 ? "恰好可放" : "剩余 " + bytes(-deficit)}</td>
          </tr>;
        })}
      </Ledger>}
    </>}
    {pools.length > 0 && <Ledger label="节点模型文件与内存" headers={["主机", "资源", "可用", "需求"]}>
      {pools.map(pool => <tr key={pool.node + "/" + pool.id}><th scope="row">{pool.node}</th>
        <td>{pool.id}</td><td>{pool.available === null ? "未知" : bytes(pool.available)}</td><td>{bytes(pool.required)}</td></tr>)}
    </Ledger>}
  </section>;
}

export function Requests({ run, source, step, jump, inspectCard }: {
  run: TERun; source: TESource; step: number; jump: (step: number) => void; inspectCard: (rank: number) => void;
}) {
  const { plan } = run;
  const living = run.rows.filter(row => row.start !== null && row.start <= step && step < row.end);
  const fifo = run.rows.filter(row => row.arrival <= step && step < row.end && (row.start === null || row.start > step));
  fifo.sort((a, b) => a.arrival - b.arrival);
  const planFor = (id: string) => plan.requests.find(request => request.id === id);
  const head = fifo[0] && planFor(fifo[0].id);
  const headCards = head ? plan.cards.filter(card => card.group === head.home) : [];
  const usage = (group: number) => living.reduce((sum, row) => {
    const req = planFor(row.id);
    return sum + (req?.home === group ? req.bytes : 0);
  }, 0);
  function atStep(row: ExpertRow) {
    if (step >= row.end) return rowTitles[row.status];
    if (step < row.arrival) return "尚未到达";
    return living.includes(row) ? "活动" : "FIFO 等待";
  }
  return <section className="te-stack" aria-label="请求与故障" data-testid="te-requests">
    <div className="te-heading"><h4>请求与故障</h4><p>步 {n(step)} · 先结算，再离线，再到达与准入</p></div>
    {run.fault !== null && <div className="te-callout" data-testid="te-fault">
      <strong>步 {n(run.fault)} · 整列停止</strong>
      <p>离线目标 {source.expert.settings.offline.filter(event => event.step === run.fault).map(event =>
        event.gpu === null ? event.node : event.node + "/" + event.gpu).join("、") || "—"} · 已交付位置保留</p>
      <Facts items={[
        ["活动请求增量释放", bytes(run.rows.filter(row => row.status === "failed" && row.end === run.fault).reduce((sum, row) =>
          sum + (planFor(row.id)?.bytes ?? 0) * plan.degree, 0))],
        ["常驻释放", bytes(plan.cards.reduce((sum, card) => sum + card.resident, 0))],
        ["失败列末次交付 / 最后拒绝", steps(run.lastDelivery) + " / " +
          steps(run.rows.some(row => row.status === "rejected")
            ? Math.max(...run.rows.filter(row => row.status === "rejected").map(row => row.end)) : null)],
      ]}/>
      <button type="button" onClick={() => run.fault !== null && jump(run.fault)}>观察离线步</button>
    </div>}
    <div className="te-callout">
      <span>活动请求 {living.map(row => row.id).join("、") || "无"} · 当前排队 {fifo.map(row => row.id).join(" → ") || "无"}</span>
      {head && <div className="te-controls">
        <strong>队首 {head.id}</strong>
        {living.length >= source.expert.settings.window && <span>活动名额用尽</span>}
        {headCards.filter(card => card.resident + usage(card.group) + head.bytes > card.available).map(card =>
          <button type="button" key={card.rank} onClick={() => inspectCard(card.rank)}>{cardLabel(card)} · 当前差 {bytes(card.resident + usage(card.group) + head.bytes - card.available)}</button>)}
        <span>只在轮边界准入 · 后继等待队首</span>
      </div>}
    </div>
    <Ledger label="请求时序与交付前缀" headers={["请求 / 归属", "到达", "准入 / 等待", "当前状态", "最终状态", "交付位置 / 计划"]}>
      {run.rows.map(row => {
        const request = source.expert.settings.requests.find(item => item.id === row.id);
        const entry = planFor(row.id);
        const member = entry && plan.cards.find(card => card.node === request?.home.node && card.gpu === request.home.gpu);
        const gap = entry && plan.cards.filter(card => card.group === entry.home).reduce<(typeof plan.cards)[number] | null>((worst, card) =>
          !worst || card.available - card.resident < worst.available - worst.resident ? card : worst, null);
        const deficit = gap && entry ? gap.resident + entry.bytes - gap.available : 0;
        return <tr key={row.id}><th scope="row">{row.id}{member && <small className="te-secondary">{cardLabel(member)} · G{member.group}</small>}</th>
          <td><button type="button" onClick={() => jump(row.arrival)}>{steps(row.arrival)}</button></td>
          <td>{row.start === null ? "—" : <><button type="button" onClick={() => jump(row.start ?? 0)}>{steps(row.start)}</button> / {steps(row.start - row.arrival)}</>}</td>
          <td>{atStep(row)}</td>
          <td>{rowTitles[row.status]} · {steps(row.end)}<small className="te-secondary">{fitReason(row.reason)}</small>
            {row.status === "rejected" && deficit > 0 && gap && entry && <button type="button" className="te-error"
              onClick={() => inspectCard(gap.rank)}>{cardLabel(gap)} · 单行缺 {bytes(deficit)} · F {bytes(gap.resident)} + Y {bytes(entry.bytes)}</button>}</td>
          <td><div>{n(row.outputs.filter(output => output <= step).length)} / {n(request?.outputTokens)}</div>
            <div className="te-controls">{row.outputs.map((output, i) =>
              <button type="button" key={output} onClick={() => jump(output)}>{i + 1} · {n(output)}</button>)}</div></td>
        </tr>;
      })}
    </Ledger>
  </section>;
}

export function TimingSummary({ run }: { run: TERun }) {
  const busy = busyTime(run);
  const slowest = ties(run.ranks, rank => rank.busy);
  const physical = new Map<string, number>();
  for (const row of run.directions) physical.set(row.direction, (physical.get(row.direction) ?? 0) + row.busy);
  const busiest = ties([...physical], ([, amount]) => amount);
  return <details className="te-run-breakdown">
    <summary>阶段占比与整批方向账</summary>
    <Facts items={[
      ["实际忙步 / 空闲", steps(busy) + " / " + steps(run.times.idle)],
      ["最忙方向", busiest.map(([key]) => directionName(key)).join("、") || "—"],
      ["最长服务卡", slowest.map(item => "R" + item.rank).join("、") || "—"],
      ["最重倾斜层", run.worst ? "轮 " + run.worst.round + " · 层 " + run.worst.layer +
        " · " + (run.worst.max * run.plan.groups / run.worst.total).toFixed(3) + "×" : "—"],
    ]}/>
    <Ledger label="各阶段墙钟耗时" headers={["阶段", "步数", "实际忙步占比"]}>
      {tePhases.map(phase => <tr key={phase}><th scope="row">{titles[phase]}</th><td>{steps(run.times[phase])}</td>
        <td>{pct(run.times[phase], busy)}</td></tr>)}
    </Ledger>
    {run.directions.length > 0 && <Ledger label="物理方向 · 按发送端记账" headers={["方向 / 类别", "阶段",
      "实发", "占用", "排队", "已完成 / 计划包"]}>
      {run.directions.map(row => <tr key={row.phase + row.direction}><th scope="row">{directionName(row.direction)} · {row.remote ? "跨机" : "同机"}</th>
        <td>{titles[row.phase]}</td><td>{bytes(row.sent)}</td><td>{steps(row.busy)}</td><td>{steps(row.queued)}</td>
        <td>{n(row.completed)} / {n(row.messages)}</td></tr>)}
    </Ledger>}
  </details>;
}
