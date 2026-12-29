import { useState } from "react";
import { weightedExpertMerge } from "../src/expert-exchange.ts";
import type { ExpertTicket } from "../src/expert-types.ts";
import type { ReactNode } from "react";
import type { TEActive, TECard, TELayer, TEPhase, TERun, TESource, TEStage } from "../src/tensor-expert-types.ts";

export const titles: Record<TEPhase | "idle", string> = {
  common: "共享计算",
  "shared-ring": "共享环",
  dispatch: "EP 分发",
  compute: "专家计算",
  "expert-ring": "专家环",
  combine: "EP 回送",
  merge: "加权合并",
  idle: "空闲",
};
export const ringTitles = { "reduce-scatter": "归约散射", "all-gather": "全收集" };
export const rowTitles = { delivered: "已完成", failed: "已中断", rejected: "已拒绝" };

const numberFormat = new Intl.NumberFormat("zh-CN");
export const n = (value: number | null | undefined) => value == null ? "—" : numberFormat.format(value);
export const steps = (value: number | null | undefined) => value == null ? "—" : n(value) + " 步";
export const bytes = (value: number | null | undefined) => value == null ? "—" : n(value) + " B";
export const pct = (value: number, total: number) => total === 0 ? "无数据" : (100 * value / total).toFixed(1) + "%";
export const cardLabel = (card: Pick<TECard, "rank" | "node" | "gpu"> | undefined) => card ? "R" + card.rank + " · " + card.node + "/" + card.gpu : "—";
export const stageLabel = (stage: TEStage) => titles[stage.phase] +
  (stage.ring !== null && stage.iteration !== null ? " · " + ringTitles[stage.ring] + " " + (stage.iteration + 1) : "");

export function directionName(key: string) {
  try {
    const [from, fromGpu, to, toGpu] = JSON.parse(key);
    return (fromGpu == null ? from : from + "/" + fromGpu) + " → " + (toGpu == null ? to : to + "/" + toGpu);
  } catch {
    return key;
  }
}

const dimensions: Record<string, string> = {
  H: "H（隐藏维度）", Q: "Q（查询头）", J: "J（KV 头）",
  U: "U（共享切分参数）", Ne: "Ne（每专家参数）",
};

export function blockerLabel(reason: string) {
  const geometry = /^(H|Q|J|U|Ne) \([^)]*\) (\d+) \/ (\d+) remainder (\d+)$/.exec(reason);
  if (geometry) return dimensions[geometry[1]] + " " + geometry[2] + " ÷ " + geometry[3] + "，余 " + geometry[4];
  return reason.replace(/^Rank (\d+)/, "R$1")
    .replace(/(\d+) B resident shortage$/, "常驻缺 $1 B")
    .replace(/unavailable GPU$/, "GPU 不可用");
}

export function NumberData({ value, testId, unit }: { value: number | null; testId?: string; unit?: string }) {
  return <data value={value == null ? "" : String(value)} title={value == null ? undefined : String(value)}
    data-testid={testId}>{n(value)}{value != null && unit ? " " + unit : ""}</data>;
}

export function Ledger({ label, headers, children, testId }: {
  label: string; headers: string[]; children: ReactNode; testId?: string;
}) {
  return <div className="te-table" role="region" aria-label={label} tabIndex={0} data-testid={testId}>
    <table>
      <caption>{label}</caption>
      <thead><tr>{headers.map(header => <th scope="col" key={header}>{header}</th>)}</tr></thead>
      <tbody>{children}</tbody>
    </table>
  </div>;
}

export function Facts({ items }: { items: [string, ReactNode][] }) {
  return <dl className="te-facts">{items.map(([label, content]) =>
    <div key={label}><dt>{label}</dt><dd>{content}</dd></div>)}</dl>;
}

export function integer(text: string, min: number, max: number) {
  const value = Number(text);
  return /^\d+$/.test(text) && Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
}

export type TETicketKey = TEActive & { layer: number; choice: number };

export function sameTicket(a: TETicketKey | null, b: TETicketKey) {
  return a !== null && a.request === b.request && a.token === b.token && a.layer === b.layer && a.choice === b.choice;
}

export function ticketId(ticket: TETicketKey) {
  return [ticket.request, ticket.token, ticket.layer, ticket.choice].join("-");
}

export function ticketLabel(ticket: ExpertTicket) {
  return ticket.request + " · 位置 " + ticket.token + " · 选择 " + ticket.choice + " · E" + ticket.expert;
}

export function ties<T>(values: readonly T[], score: (value: T) => number): T[] {
  const max = Math.max(0, ...values.map(score));
  return max === 0 ? [] : values.filter(value => score(value) === max);
}

export function busyTime(run: TERun) {
  return Object.values(run.times).reduce((sum, time) => sum + time, 0) - run.times.idle;
}

export type TECell = [home: number, owner: number];
type Travel = (stage: number, message: number, trigger: HTMLElement) => void;

function RouteMatrix({ matrix, cell, setCell }: {
  matrix: number[][]; cell: TECell | null; setCell: (cell: TECell) => void;
}) {
  const labels = matrix.map((_, index) => "G" + index);
  const sum = (items: number[]) => items.reduce((total, item) => total + item, 0);
  const totals = matrix.map((_, column) => sum(matrix.map(row => row[column])));
  const selected = (home: number, owner: number) => cell?.[0] === home && cell[1] === owner;
  return <div className="te-route-matrices">
    <Ledger label="X · 归属组 → 执行组" testId="te-route-matrix" headers={["归属组", ...labels, "行和"]}>
      {matrix.map((row, home) => <tr key={home}><th scope="row">{labels[home]}</th>
        {row.map((count, owner) => <td key={owner}>{count ? <button type="button"
          aria-label={`X[${home},${owner}] · ${count} 份选择`} aria-pressed={selected(home, owner)}
          data-testid={`te-cell-${home}-${owner}`} onClick={() => setCell([home, owner])}>{count}</button> : 0}</td>)}
        <td>{n(sum(row))}</td></tr>)}
      <tr><th scope="row">列和</th>{totals.map((count, index) => <td key={index}>{n(count)}</td>)}<td>{n(sum(totals))}</td></tr>
    </Ledger>
    <Ledger label="Xᵀ · 执行组 → 归属组" headers={["执行组", ...labels, "行和"]}>
      {totals.map((count, owner) => <tr key={owner}><th scope="row">{labels[owner]}</th>
        {matrix.map((row, home) => <td key={home}>{n(row[owner])}</td>)}<td>{n(count)}</td></tr>)}
      <tr><th scope="row">列和</th>{matrix.map((row, index) => <td key={index}>{n(sum(row))}</td>)}<td>{n(sum(totals))}</td></tr>
    </Ledger>
  </div>;
}

function MergeDemo({ tickets, execution, complete }: { tickets: ExpertTicket[]; execution: ExpertTicket[]; complete: boolean }) {
  const [values, setValues] = useState<Record<number, string>>({});
  const valueOf = (expert: number) => values[expert] ?? String((expert + 1) * 10);
  const returned = execution.map(ticket => ({ ticket, value: integer(valueOf(ticket.expert), 0, 10_000) }));
  const result = returned.some(item => item.value === null) ? null :
    weightedExpertMerge(tickets, returned.map(item => ({ ticket: item.ticket, value: item.value ?? 0 })));
  return <div className="te-callout" data-testid="te-merge" tabIndex={-1}>
    <strong>原序归位与加权合并 · {complete ? "已提交" : "未提交"}</strong>
    <p>执行顺序 {execution.map(item => "E" + item.expert).join(" → ")} · 归位顺序 {
      tickets.map(item => "E" + item.expert + " → 槽 " + item.choice).join("、")}</p>
    <div className="te-controls">
      {tickets.map(ticket => <label key={ticket.expert}>E{ticket.expert} 教学标量
        <input className="te-short-input" inputMode="numeric" value={valueOf(ticket.expert)}
          onChange={event => setValues({ ...values, [ticket.expert]: event.target.value })}/>
      </label>)}
      <output data-testid="te-merge-result">{result === null ? "请输入 0–10000 的整数" :
        tickets.map(ticket => ticket.weight + "×" + valueOf(ticket.expert)).join(" + ") + "，除以 10000 = " +
        result.toLocaleString("zh-CN", { maximumFractionDigits: 4 })}</output>
    </div>
    <small>每个归属通道使用同一批已求和结果，各选择只占一个逻辑槽。</small>
  </div>;
}

export function Routing({ layer, run, source, step, ticket, cell, setCell, select, travel }: {
  layer: TELayer; run: TERun; source: TESource; step: number; ticket: TETicketKey | null;
  cell: TECell | null; setCell: (cell: TECell) => void;
  select: (ticket: ExpertTicket) => void; travel: Travel;
}) {
  const { groups, degree, cards } = run.plan;
  const { matrix, tickets, execution, stages } = layer;
  if (!matrix.length) return <section className="te-stack" data-testid="te-routing">
    <h4>路由与归位</h4><p>第 {layer.layer} 层为普通层，执行共享计算与共享求和。</p>
  </section>;
  const onCell = (item: ExpertTicket) => cell === null || item.home === cell[0] && item.owner === cell[1];
  const selected = tickets.find(item => sameTicket(ticket, item));
  const taskIndex = selected ? tickets.indexOf(selected) : -1;
  const local = tickets.filter(item => item.home === item.owner).length;
  const max = Math.max(...execution.map(items => items.length));
  const merge = stages.find(stage => stage.phase === "merge");
  const complete = merge !== undefined && merge.end <= step;
  const committedExpert = stages.findLast(stage => stage.phase === "expert-ring" || stage.phase === "compute");
  const perExpert = source.expert.model.definition.moe?.parametersPerExpert ?? 0;
  const forSelectedRequest = (item: ExpertTicket) => item.request === selected?.request && item.token === selected.token;
  const original = tickets.filter(forSelectedRequest);
  const sorted = execution.flatMap(items => items.map(index => tickets[index])).filter(forSelectedRequest);
  return <section className="te-stack" data-testid="te-routing" aria-label="路由与归位">
    <div className="te-heading"><h4>路由与归位</h4><p>一份逻辑选择对应 {degree} 片计算 · 归位按原始选择顺序</p></div>
    <Facts items={[
      ["逻辑选择 / 分片计算", n(tickets.length) + " / " + n(tickets.length * degree)],
      ["逻辑本地率", pct(local, tickets.length)],
      ["最忙执行组", execution.flatMap((items, group) => items.length === max ? ["G" + group] : []).join("、")],
      ["负载倾斜", tickets.length ? (max * groups / tickets.length).toFixed(3) + "×" : "无数据"],
    ]}/>
    <RouteMatrix matrix={matrix} cell={cell} setCell={setCell}/>
    <p data-testid="te-route-cell">{cell ? `X[${cell[0]},${cell[1]}] · ${matrix[cell[0]][cell[1]]} 份选择` : "所有选择"}</p>
    <Ledger label="有序逻辑选择" headers={["请求 / 位置 / 选择", "权重", "归属 → 执行", "执行后归位"]}>
      {tickets.filter(onCell).map(item => <tr key={ticketId(item)} data-selected={sameTicket(ticket, item)}>
        <th scope="row"><button type="button" data-testid={"te-ticket-" + ticketId(item)}
          aria-pressed={sameTicket(ticket, item)} onClick={() => select(item)}>{ticketLabel(item)}</button></th>
        <td>{n(item.weight)} / 10,000</td><td>G{item.home} → G{item.owner} · {item.home === item.owner ? "逻辑本地" : "跨组"}</td>
        <td>槽 {item.choice} · {complete ? "已合并" : merge && merge.start <= step ? "已归位" : "未归齐"}</td>
      </tr>)}
    </Ledger>
    {selected && <div className="te-stack">
      <div className="te-callout" data-testid="te-ticket-detail" tabIndex={-1}>
        <strong>{ticketLabel(selected)} · 第 {selected.layer} 层 · {selected.home === selected.owner ? "逻辑本地" : "跨组"}</strong>
        <p>归属 G{selected.home} → 专家 E{selected.expert} · 执行 G{selected.owner} → 归位槽 {selected.choice}</p>
        <p>专家 {committedExpert && committedExpert.end <= step ? "完整结果已恢复" : "完整结果未提交"} · {
          degree === 1 ? "单卡直接求值" : "每个通道收到相同完整结果"}</p>
        <Ledger label="专家权重分片与物理归属" headers={["通道", "归属卡", "执行卡", "每层权重参数区间", "交换"]}>
          {cards.filter(card => card.group === selected.owner).map(card => {
            const home = cards[selected.home * degree + card.lane];
            return <tr key={card.rank}><th scope="row">j={card.lane}</th><td>{cardLabel(home)}</td><td>{cardLabel(card)}</td>
              <td>[{n(card.lane * perExpert / degree)}, {n((card.lane + 1) * perExpert / degree)})</td>
              <td>{selected.home === selected.owner ? "组内" : card.node === home.node ? "同机异组" : "跨机"}</td></tr>;
          })}
        </Ledger>
        <div className="te-controls">
          {stages.flatMap((stage, stageIndex) => stage.phase === "dispatch" || stage.phase === "combine"
            ? stage.messages.flatMap((packet, message) => packet.tickets.includes(taskIndex) ? [
              <button type="button" key={stage.phase + message}
                data-testid={`te-${stage.phase}-${cards[packet.sender].lane}`}
                onClick={event => travel(stageIndex, message, event.currentTarget)}>
                {titles[stage.phase]} · j={cards[packet.sender].lane}
              </button>,
            ] : [])
            : [])}
          {stages.flatMap((stage, stageIndex) => stage.phase === "expert-ring" && stage.ring === "all-gather" &&
            stage.iteration === degree - 2 ? stage.messages.flatMap((packet, message) => packet.tickets.includes(taskIndex) ? [
              <button type="button" key={message} onClick={event => travel(stageIndex, message, event.currentTarget)}>
                专家环来源 · R{packet.sender}
              </button>,
            ] : []) : [])}
        </div>
      </div>
      <MergeDemo key={`${layer.round}/${selected.request}/${selected.token}/${selected.layer}`}
        tickets={original} execution={sorted} complete={complete}/>
    </div>}
  </section>;
}
