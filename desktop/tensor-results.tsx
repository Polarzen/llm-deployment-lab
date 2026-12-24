import { type ReactNode, useEffect, useState } from "react";
import { ringBlock } from "../src/tensor-ring.ts";
import { observeTensor } from "../src/tensor-scheduling.ts";
import type {
  RingPhase,
  TensorComparison,
  TensorEdge,
  TensorObservation,
  TensorPoint,
  TensorRow,
  TensorRun,
  TensorTransfer,
} from "../src/tensor-types.ts";
import "./tensor-results.css";

const fmt = (value: number | bigint) => value.toLocaleString("zh-CN");
const bytes = (value: number | bigint) => `${fmt(value)} B`;
const steps = (value: number | null) => (value === null ? "—" : `${fmt(value)} 步`);
const interval = (start: number, end: number) => `[${fmt(start)}, ${fmt(end)})`;
const percent = (value: number) =>
  `${(value * 100).toLocaleString("zh-CN", { maximumFractionDigits: 2 })}%`;
const phaseName: Record<RingPhase, string> = {
  "reduce-scatter": "归约分块 · Reduce-Scatter",
  "all-gather": "收集分块 · All-Gather",
};
const partName = { attention: "注意力", ffn: "门控前馈" };
const requestStatus = { delivered: "已交付", rejected: "已拒绝", failed: "中断失败" };
const range = (index: number, width: number, degree: number) =>
  interval((index * width) / degree, ((index + 1) * width) / degree);
const numbers = (count: number) => Array.from({ length: count }, (_, index) => index);

function Table({
  label,
  headers,
  rows,
}: {
  label: string;
  headers: string[];
  rows: { id: string | number; cells: ReactNode[] }[];
}) {
  return (
    <div className="tp-table" tabIndex={0} role="region" aria-label={label}>
      <table>
        <thead>
          <tr>
            {headers.map((header) => (
              <th key={header} scope="col">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ id, cells }) => (
            <tr key={id}>
              {cells.map((cell, index) =>
                index === 0 ? (
                  <th key={headers[index]} scope="row">
                    {cell}
                  </th>
                ) : (
                  <td key={headers[index]}>{cell}</td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="tp-facts">
      {items.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Overview({
  comparison,
  degree,
  choose,
}: {
  comparison: TensorComparison;
  degree: number;
  choose: (degree: number) => void;
}) {
  const { runs, source } = comparison;
  const firstArrival = Math.min(...source.settings.requests.map((request) => request.arrivalStep));
  const baselineEnd = runs.find((run) => run.degree === 1)?.end ?? null;
  const longest = Math.max(1, ...runs.map((run) => run.compute + run.communication));
  const comparable = runs.filter((run) => run.speedup !== null);
  return (
    <section aria-labelledby="tp-comparison-heading">
      <h3 id="tp-comparison-heading">TP 度对照</h3>
      <p className="tp-note">本次各列使用同一冻结输入。计算条按组历时对齐，入口等待单独计量。</p>
      <div className="tp-comparison" data-testid="tp-comparison">
        {runs.map((run) => {
          const total = run.compute + run.communication;
          const end = run.end;
          const heading = run.blockers.length
            ? "候选受阻"
            : run.rows.every((row) => row.status === "delivered")
              ? "全部交付"
              : "已结算 · 含拒绝或中断";
          return (
            <article
              key={run.degree}
              data-active={degree === run.degree}
              data-testid={`tp-comparison-${run.degree}`}
            >
              <div className="tp-card-head">
                <h4>TP={run.degree}</h4>
                <span>{heading}</span>
              </div>
              <p className="tp-members">
                {source.settings.members.slice(0, run.degree).map((card, index) => (
                  <span key={index}>
                    Rank {index} · {card.node}/{card.gpu}
                  </span>
                ))}
              </p>
              {run.blockers.length ? (
                <ul className="tp-problems">
                  {run.blockers.map((item, index) => (
                    <li key={index}>{item}</li>
                  ))}
                </ul>
              ) : (
                <>
                  <p
                    className="tp-hero-number"
                    data-testid={`tp-end-${run.degree}`}
                    data-step={end ?? undefined}
                  >
                    {steps(end)} <small>最晚终态</small>
                  </p>
                  <div
                    className="tp-service-bar"
                    aria-label={`计算 ${run.compute} 步，通信 ${run.communication} 步`}
                  >
                    <span
                      className="tp-compute"
                      style={{ width: percent(run.compute / longest) }}
                    />
                    <span
                      className="tp-communication"
                      style={{ width: percent(run.communication / longest) }}
                    />
                  </div>
                  <Facts
                    items={[
                      ["组计算 / 集合通信", `${steps(run.compute)} / ${steps(run.communication)}`],
                      ["通信占比", total ? percent(run.communication / total) : "不适用"],
                      [
                        "有效 / 丢弃输出",
                        `${fmt(run.deliveredTokens)} / ${fmt(run.discardedTokens)}`,
                      ],
                      [
                        "交付 / 拒绝 / 失败",
                        ["delivered", "rejected", "failed"]
                          .map((status) => run.rows.filter((row) => row.status === status).length)
                          .join(" / "),
                      ],
                      ["已完成集合 / 轮次", `${fmt(run.collectives)} / ${fmt(run.rounds)}`],
                      ["全组已发 / 跨机", `${bytes(run.sent)} / ${bytes(run.remote)}`],
                      [
                        "最高实际卡峰值",
                        run.ranks.length
                          ? bytes(Math.max(...run.ranks.map((rank) => rank.peak)))
                          : "—",
                      ],
                      [
                        "加速比 / 并行效率",
                        run.speedup === null || run.efficiency === null
                          ? "不适用"
                          : `${run.speedup.toLocaleString("zh-CN", { maximumFractionDigits: 3 })}× / ${percent(run.efficiency)}`,
                      ],
                      ...(run.speedup === null || baselineEnd === null || end === null
                        ? []
                        : [
                            [
                              "加速比分子 / 分母",
                              `${steps(baselineEnd - firstArrival)} / ${steps(end - firstArrival)}`,
                            ] as [string, ReactNode],
                          ]),
                    ]}
                  />
                </>
              )}
              <button
                type="button"
                aria-pressed={degree === run.degree}
                data-testid={`tp-view-${run.degree}`}
                onClick={() => choose(run.degree)}
              >
                查看 TP={run.degree} 详情
              </button>
            </article>
          );
        })}
      </div>
      {comparable.length < runs.length && (
        <p className="tp-note">
          加速比以实际 TP=1 为基线，要求两列全部交付且交付量可比。时间从最早到达开始计。
        </p>
      )}
      {runs.slice(1).map((run, index) => {
        const previous = runs[index];
        if (run.blockers.length || previous.blockers.length) return null;
        const layers = source.model.definition.layers;
        const compute =
          (run.plan.attentionSteps +
            run.plan.ffnSteps -
            (previous.plan.attentionSteps + previous.plan.ffnSteps)) *
          layers;
        const communication = run.plan.tokenSteps - previous.plan.tokenSteps - compute;
        const delta = (value: number) =>
          value === 0 ? "持平" : `${value > 0 ? "增加" : "节省"} ${steps(Math.abs(value))}`;
        return (
          <p className="tp-delta" key={run.degree}>
            TP={run.degree} 相比 TP={previous.degree}，每个输出位置的计算{delta(compute)}，通信
            {delta(communication)}，完整输出位置历时{delta(compute + communication)}。
            {previous.speedup !== null && run.speedup !== null && run.end === previous.end
              ? ` 两列均在第 ${fmt(run.end ?? 0)} 步交付。`
              : ""}
          </p>
        );
      })}
    </section>
  );
}

function MatrixGeometry({
  comparison,
  run,
  rank,
  layer,
  chooseRank,
}: {
  comparison: TensorComparison;
  run: TensorRun;
  rank: number;
  layer: number;
  chooseRank: (rank: number) => void;
}) {
  const { source } = comparison;
  const model = source.model.definition;
  const [part, setPart] = useState<TensorPoint["part"]>("attention");
  const p = run.degree;
  const { hidden: h, heads: q, kvHeads: k, headDim: d, layers } = model;
  const f = source.settings.ffn;
  const { attention, mlp, split, replicated } = run.budget.geometry;
  const legal = k !== undefined && d !== undefined && [h, q, k, f].every((dim) => dim % p === 0);
  const qd = q * (d ?? 0),
    kd = (k ?? 0) * (d ?? 0);
  const matrices: {
    id: string;
    input: number;
    output: number;
    axis: "列" | "行";
    label: string;
  }[] =
    part === "attention"
      ? [
          { id: "Wq", input: h, output: qd, axis: "列", label: "查询投影" },
          { id: "Wk", input: h, output: kd, axis: "列", label: "键投影" },
          { id: "Wv", input: h, output: kd, axis: "列", label: "值投影" },
          { id: "Wo", input: qd, output: h, axis: "行", label: "注意力输出" },
        ]
      : [
          { id: "Wgate", input: h, output: f, axis: "列", label: "门控投影" },
          { id: "Wup", input: h, output: f, axis: "列", label: "上投影" },
          { id: "Wdown", input: f, output: h, axis: "行", label: "下投影" },
        ];
  const original = BigInt(model.parameters) * 2n;
  const extra = BigInt(replicated) * 2n * BigInt(p - 1);
  return (
    <details open className="tp-section" data-testid="tp-geometry">
      <summary>矩阵切分与参数</summary>
      <p>
        查看第 {layer} 层。所有入组 Rank 都计算第 1–{layers} 层，每层使用相同的切分。PP
        的各个阶段分别计算一段层。
      </p>
      <p className="tp-note">
        {model.id} · {model.architecture.toUpperCase()} · FP16 · H={fmt(h)} · Q={fmt(q)} · KV=
        {k ?? "—"} · 头维 {d ?? "—"} · 教学前馈宽度 F={fmt(f)}。形状按输入维 × 输出维书写，使用 Y =
        XW。
      </p>
      <Facts
        items={[
          ["注意力 / 前馈矩阵参数", `${fmt(attention)} / ${fmt(mlp)}`],
          ["可切分 / 教学规则下复制参数", `${fmt(split)} / ${fmt(replicated)}`],
          [
            "一份原模型权重",
            `${bytes(original)} · ${(Number(original) / 1e9).toFixed(3)} GB · ${(Number(original) / 2 ** 30).toFixed(3)} GiB`,
          ],
          [
            "每卡可切分 / 复制权重",
            legal
              ? `${bytes(BigInt(split / p) * 2n)} / ${bytes(BigInt(replicated) * 2n)}`
              : "维度不满足等分",
          ],
          [
            "全组权重 / 额外复制",
            legal ? `${bytes(original + extra)} / ${bytes(extra)}` : "维度不满足等分",
          ],
        ]}
      />
      {legal ? (
        <>
          <div className="tp-controls">
            <label>
              子层
              <select
                value={part}
                onChange={(event) => setPart(event.target.value === "ffn" ? "ffn" : "attention")}
                data-testid="tp-matrix-part"
              >
                <option value="attention">注意力</option>
                <option value="ffn">门控前馈</option>
              </select>
            </label>
            <label>
              矩阵 Rank
              <select
                value={rank}
                onChange={(event) => chooseRank(Number(event.target.value))}
                data-testid="tp-matrix-rank"
              >
                {numbers(p).map((index) => (
                  <option key={index} value={index}>
                    Rank {index}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p data-testid="tp-head-ranges">
            Rank {rank} · 查询头 {range(rank, q, p)} · KV 头 {range(rank, k, p)} · 前馈通道{" "}
            {range(rank, f, p)}
          </p>
          <div className="tp-matrices">
            {matrices.map((matrix) => {
              const column = matrix.axis === "列";
              const dim = column ? matrix.output : matrix.input;
              return (
                <div key={matrix.id} data-testid={`tp-matrix-${matrix.id}`}>
                  <h4>
                    {matrix.id} · {matrix.label}
                  </h4>
                  <p>
                    完整 {fmt(matrix.input)} × {fmt(matrix.output)}
                    <br />
                    每卡 {fmt(matrix.input / (column ? 1 : p))} ×{" "}
                    {fmt(matrix.output / (column ? p : 1))}
                  </p>
                  <div
                    className="tp-matrix"
                    data-axis={matrix.axis}
                    role="group"
                    aria-label={`${matrix.id} 的${matrix.axis}切分`}
                  >
                    {numbers(p).map((index) => (
                      <button
                        key={index}
                        type="button"
                        aria-pressed={index === rank}
                        aria-label={`${matrix.id} Rank ${index} ${matrix.axis}范围 ${range(index, dim, p)}`}
                        title={`Rank ${index} · ${range(index, dim, p)}`}
                        onClick={() => chooseRank(index)}
                      >
                        R{index}
                      </button>
                    ))}
                  </div>
                  <p>
                    Rank {rank} · {matrix.axis}范围 {range(rank, dim, p)}
                  </p>
                </div>
              );
            })}
          </div>
          <p className="tp-explanation">
            {part === "attention"
              ? "Wq 的输出列与 Wo 的输入行按同一查询头范围配对。Wk 与 Wv 的输出列按对应的 KV 头范围一起留在本地。"
              : "Wgate 与 Wup 共用一段输出列，在本地逐元素组合。该通道范围正好对应 Wdown 的输入行。"}
            {p > 1
              ? ` 每张卡产生 ${fmt(h)} 个局部贡献，通过一次 All-Reduce 逐元素求和。`
              : ` 单卡直接得到 ${fmt(h)} 个输出元素。`}
          </p>
        </>
      ) : (
        <p className="tp-problems">当前候选无法按完整头或通道等分。具体维度见候选诊断。</p>
      )}
    </details>
  );
}

function Billing({
  comparison,
  run,
  requestId,
}: {
  comparison: TensorComparison;
  run: TensorRun;
  requestId: string;
}) {
  const { source } = comparison;
  const request = source.settings.requests.find((item) => item.id === requestId);
  const granularity = source.settings.engine === "vllm" ? 16 : 1;
  const logical = request ? request.inputTokens + request.outputTokens : 0;
  const slots = Math.ceil(logical / granularity) * granularity;
  const ranked = run.budget.cards.flatMap((card) => {
    const stats = run.ranks.find((item) => item.rank === card.rank);
    return stats
      ? [
          {
            rank: card.rank,
            peak: BigInt(stats.peak),
            available: BigInt(card.available),
            margin: card.available - stats.peak,
          },
        ]
      : [];
  });
  const minMargin = Math.min(...ranked.map((item) => item.margin));
  const highPressure = ranked
    .filter(
      (a) => a.available > 0n && ranked.every((b) => a.peak * b.available >= b.peak * a.available),
    )
    .map((item) => `Rank ${item.rank}`);
  return (
    <details open className="tp-section" data-testid="tp-billing">
      <summary>逐卡资源账单</summary>
      <p className="tp-note">
        {request
          ? `请求 ${request.id} · ${fmt(logical)} 个逻辑位置 → ${fmt(slots)} 个 KV 槽（${source.settings.engine} 按 ${granularity} 槽对齐）。`
          : "选择请求可检查逐卡试放。"}{" "}
        激活与接收临时块跨层、子层和输出位置复用，整条请求结束后统一释放。
      </p>
      {ranked.length > 0 && (
        <p>
          最大峰值压力 {highPressure.length ? highPressure.join("、") : "—"}。最小实际字节余量{" "}
          {ranked
            .filter((item) => item.margin === minMargin)
            .map((item) => `Rank ${item.rank}`)
            .join("、")}{" "}
          · {bytes(minMargin)}。
        </p>
      )}
      <div className="tp-bills">
        {run.budget.cards.map((card) => {
          const stats = run.ranks.find((item) => item.rank === card.rank);
          const node = source.nodes.find((item) => item.node === card.node);
          const pool = node?.pools.find((item) => item.kind === "gpu" && item.id === card.gpu);
          const owners = pool?.owners.reduce((sum, owner) => sum + BigInt(owner.bytes), 0n);
          const pressure = node?.faults.reduce(
            (sum, fault) =>
              sum +
              (fault.enabled && fault.target === card.gpu && fault.kind === "vram-pressure"
                ? BigInt(fault.bytes)
                : 0n),
            0n,
          );
          const available = BigInt(card.available),
            weight = BigInt(card.weight);
          const kv = BigInt(card.kvPerSlot) * BigInt(slots);
          const demand = weight + kv + BigInt(card.activation) + BigInt(card.scratch);
          const shortage = demand > available ? demand - available : 0n;
          const residentShortage = weight > available ? weight - available : 0n;
          return (
            <div key={card.rank} data-testid={`tp-bill-rank-${card.rank}`}>
              <h4>
                Rank {card.rank} · {card.node}/{card.gpu}
              </h4>
              <Facts
                items={[
                  [
                    "容量 / 系统保留",
                    pool ? `${bytes(pool.capacity)} / ${bytes(pool.reserved)}` : "未知",
                  ],
                  [
                    "其他所有者 / 有效压力",
                    `${owners === undefined ? "未知" : bytes(owners)} / ${pressure === undefined ? "未知" : bytes(pressure)}`,
                  ],
                  ["净可用量", bytes(available)],
                  ["常驻权重", bytes(weight)],
                  ["权重驻留缺口", bytes(residentShortage)],
                  ["每槽 KV / 本请求 KV", `${bytes(card.kvPerSlot)} / ${bytes(kv)}`],
                  ["原位激活 / 接收临时块", `${bytes(card.activation)} / ${bytes(card.scratch)}`],
                  ["试放需求", bytes(demand)],
                  [
                    "试放缺口",
                    <strong
                      className={shortage ? "tp-problems" : undefined}
                      data-testid={`tp-shortage-${card.rank}`}
                      data-bytes={shortage.toString()}
                    >
                      {bytes(shortage)}
                    </strong>,
                  ],
                  [
                    "实际峰值 / 首次峰值步",
                    stats ? `${bytes(stats.peak)} / ${steps(stats.peakStep)}` : "—",
                  ],
                  ["峰值余量", stats ? bytes(card.available - stats.peak) : "—"],
                ]}
              />
            </div>
          );
        })}
      </div>
      {!run.budget.cards.length && <p>当前候选无法计算逐卡账单。</p>}
      {run.budget.pools.length > 0 && (
        <Table
          label="节点资源池"
          headers={["节点 · 资源池", "净可用量", "需求", "缺口"]}
          rows={run.budget.pools.map((pool) => ({
            id: `${pool.node}/${pool.id}`,
            cells: [
              `${pool.node} · ${pool.kind === "ram" ? "RAM" : "存储"} · ${pool.id}`,
              pool.available === null ? "未知 · 仅核对内存" : bytes(pool.available),
              pool.required === null ? "—" : bytes(pool.required),
              pool.available === null || pool.required === null
                ? "—"
                : bytes(Math.max(0, pool.required - pool.available)),
            ],
          }))}
        />
      )}
      {Array.from(
        new Set(source.settings.members.slice(0, run.degree).map((member) => member.node)),
      )
        .filter(
          (node) => !run.budget.pools.some((pool) => pool.node === node && pool.kind === "storage"),
        )
        .map((node) => (
          <p className="tp-note" key={node}>
            {node} 未建模存储，仅核对内存。
          </p>
        ))}
    </details>
  );
}

const reasonName: Record<string, string> = {
  "tensor-offline": "所用物理卡或节点离线，TP 组无法继续",
  context: "逻辑长度超过配置上下文",
  "alone-memory": "逐卡共同试放失败",
};

function Requests({
  run,
  requestId,
  choose,
}: {
  run: TensorRun;
  requestId: string;
  choose: (id: string) => void;
}) {
  return (
    <details className="tp-section" data-testid="tp-requests">
      <summary>请求终态</summary>
      <Table
        label="请求终态"
        headers={[
          "请求",
          "到达",
          "准入",
          "首个输出位置",
          "最后终态",
          "入口等待",
          "服务",
          "有效 / 丢弃",
          "状态与原因",
        ]}
        rows={run.rows.map((row) => ({
          id: row.id,
          cells: [
            <button
              type="button"
              aria-pressed={requestId === row.id}
              onClick={() => choose(row.id)}
            >
              {row.id}
            </button>,
            steps(row.arrival),
            steps(row.start),
            steps(row.start !== null && row.outputs > 0 ? row.start + run.plan.tokenSteps : null),
            steps(row.end),
            steps(row.wait),
            steps(row.start === null ? null : row.end - row.start),
            `${row.status === "delivered" ? row.outputs : 0} / ${row.status === "failed" ? row.outputs : 0}`,
            <>
              {requestStatus[row.status]}
              {row.reason && ` · ${reasonName[row.reason] ?? row.reason}`}
              {row.shortages.some(Boolean) && (
                <ul className="tp-problems">
                  {row.shortages.map(
                    (n, i) =>
                      n > 0 && (
                        <li key={i}>
                          Rank {i} 缺 {bytes(n)}
                        </li>
                      ),
                  )}
                </ul>
              )}
            </>,
          ],
        }))}
      />
    </details>
  );
}

function directionName(comparison: TensorComparison, edge: TensorEdge) {
  const { members } = comparison.source.settings;
  const from = members[edge.sender],
    to = members[edge.receiver];
  return edge.remote ? `${from.node} → ${to.node}` : `${from.node} · ${from.gpu} → ${to.gpu}`;
}

function edgeGroups(edges: TensorEdge[]) {
  return Array.from(new Set(edges.map((edge) => edge.direction)), (direction) =>
    edges.filter((edge) => edge.direction === direction),
  );
}

function Topology({
  comparison,
  run,
  direction,
  choose,
}: {
  comparison: TensorComparison;
  run: TensorRun;
  direction: string | null;
  choose: (id: string | null) => void;
}) {
  if (run.degree === 1) return <p className="tp-note">TP=1 不建立通信环。</p>;
  const members = comparison.source.settings.members;
  const keys = edgeGroups(run.plan.edges);
  const missing = numbers(run.degree).filter(
    (rank) => !run.plan.edges.some((edge) => edge.sender === rank),
  );
  return (
    <details className="tp-section" data-testid="tp-topology">
      <summary>环与物理方向</summary>
      <p className="tp-ring" aria-label="有向环">
        {[...numbers(run.degree), 0].map((rank, i) => (
          <span key={i}>
            {i > 0 && <span aria-hidden="true"> → </span>}Rank {rank}
          </span>
        ))}
      </p>
      <p className="tp-note">同方向按发送 Rank 顺序串行，每条消息承担一次固定延迟。反向可并行。</p>
      <Table
        label="环与物理方向"
        headers={[
          "物理方向",
          "逻辑边（发送顺序）",
          "带宽 / 固定延迟",
          "轮内最后完成",
          "全实验已发 / 完整消息",
          "方向占用 / 排队",
        ]}
        rows={keys.map((edges) => {
          const edge = edges[0];
          const stats = run.directions.find((item) => item.direction === edge.direction);
          const latest = Math.max(...edges.map((item) => item.end));
          return {
            id: edge.direction,
            cells: [
              <button
                type="button"
                aria-pressed={direction === edge.direction}
                data-testid={`tp-direction-${edge.sender}`}
                onClick={() => choose(direction === edge.direction ? null : edge.direction)}
              >
                {directionName(comparison, edge)}
              </button>,
              edges.map((item) => `Rank ${item.sender} → ${item.receiver}`).join("、"),
              `${fmt(edge.bandwidth)} B/步 / ${steps(edge.latency)}`,
              <>
                {steps(latest)}
                {latest === run.plan.roundSteps && " · 屏障方向"}
              </>,
              stats ? `${bytes(stats.sent)} / ${fmt(stats.completed)}` : "—",
              stats ? `${steps(stats.busy)} / ${steps(stats.queued)}` : "—",
            ],
          };
        })}
      />
      {direction && <p>已在通信时间图定位该物理方向及对应逻辑边。</p>}
      {missing.length > 0 && (
        <ul className="tp-problems">
          {missing.map((rank) => {
            const to = (rank + 1) % run.degree;
            return (
              <li key={rank}>
                Rank {rank} → {to} · {members[rank].node}/{members[rank].gpu} → {members[to].node}/
                {members[to].gpu} · 无可用轮次映射
              </li>
            );
          })}
        </ul>
      )}
    </details>
  );
}

function layerWindow(run: TensorRun, row: TensorRow, token: number, layer: number) {
  if (row.start === null || run.plan.layerSteps === 0) return null;
  const start = row.start + (token - 1) * run.plan.tokenSteps + (layer - 1) * run.plan.layerSteps;
  const attentionEnd = start + run.plan.attentionSteps;
  const collective = 2 * (run.degree - 1) * run.plan.roundSteps;
  const ffn = attentionEnd + collective;
  const ffnEnd = ffn + run.plan.ffnSteps;
  return { start, attentionEnd, ffn, ffnEnd, end: ffnEnd + collective };
}

function roundStart(
  run: TensorRun,
  layer: NonNullable<ReturnType<typeof layerWindow>>,
  point: TensorPoint,
) {
  const collectiveStart = point.part === "attention" ? layer.attentionEnd : layer.ffnEnd;
  return (
    collectiveStart +
    (point.round + (point.phase === "all-gather" ? run.degree - 1 : 0)) * run.plan.roundSteps
  );
}

function atStep(run: TensorRun, row: TensorRow, step: number): TensorPoint | null {
  if (row.start === null || row.start >= row.end) return null;
  // At a terminal boundary retain the last stage, even when its successor would
  // have started at the same step in the absence of a failure.
  const elapsed = Math.max(0, Math.min(row.end - 1, step) - row.start);
  const token = Math.floor(elapsed / run.plan.tokenSteps) + 1;
  const layer = Math.floor((elapsed % run.plan.tokenSteps) / run.plan.layerSteps) + 1;
  const within = elapsed % run.plan.layerSteps;
  const count = run.degree - 1;
  const ffn = run.plan.attentionSteps + 2 * count * run.plan.roundSteps;
  const part = within < ffn ? "attention" : "ffn";
  const offset =
    within - (part === "attention" ? run.plan.attentionSteps : ffn + run.plan.ffnSteps);
  const index = count ? Math.max(0, Math.floor(offset / run.plan.roundSteps)) : 0;
  return {
    degree: run.degree,
    request: row.id,
    token,
    layer,
    part,
    phase: count && index >= count ? "all-gather" : "reduce-scatter",
    round: count ? index % count : 0,
  };
}

function rowAtStep(run: TensorRun, step: number) {
  return (
    run.rows.find((row) => row.start !== null && row.start <= step && step < row.end) ??
    run.rows
      .filter((row) => row.start !== null && row.end <= step)
      .sort((a, b) => b.end - a.end)[0] ??
    run.rows
      .filter((row) => row.start !== null)
      .sort((a, b) => (a.start ?? 0) - (b.start ?? 0))[0] ??
    run.rows.filter((row) => row.end <= step).sort((a, b) => b.end - a.end)[0] ??
    run.rows[0]
  );
}

type ClockEvent = { step: number; order: number; text: string };

function clockEvents(comparison: TensorComparison, run: TensorRun, step: number): ClockEvent[] {
  const events: ClockEvent[] = [];
  const add = (step: number, order: number, text: string) => events.push({ step, order, text });
  for (const row of run.rows) {
    add(row.arrival, 3, `请求 ${row.id} 到达`);
    if (row.start !== null) add(row.start, 5, `请求 ${row.id} 准入`);
    add(
      row.end,
      row.status === "delivered" ? 1 : row.status === "failed" || row.wait > 0 ? 2.5 : 4,
      `请求 ${row.id} ${requestStatus[row.status]}`,
    );
  }
  for (const fault of comparison.source.settings.offline) {
    if (
      fault.step <= (run.end ?? -1) &&
      comparison.source.settings.members
        .slice(0, run.degree)
        .some((card) => card.node === fault.node && (fault.gpu === null || card.gpu === fault.gpu))
    )
      add(fault.step, 2, `${fault.node}${fault.gpu === null ? " 节点" : `/${fault.gpu}`}离线`);
  }
  for (const row of run.rows.filter(
    (item) => item.start !== null && item.start <= step && step <= item.end,
  )) {
    const points = [atStep(run, row, step - 1), atStep(run, row, step)];
    const unique = new Map(
      points.flatMap((point) => (point ? [[`${point.token}/${point.layer}`, point] as const] : [])),
    );
    for (const point of unique.values()) {
      const layer = layerWindow(run, row, point.token, point.layer);
      if (!layer || layer.start >= row.end) continue;
      const { attention, feedForward } = comparison.source.settings;
      for (const item of [
        { label: "注意力", start: layer.start, end: layer.attentionEnd, cost: attention },
        { label: "门控前馈", start: layer.ffn, end: layer.ffnEnd, cost: feedForward },
      ]) {
        if (item.start >= row.end) continue;
        add(item.start, 6, `${item.label}计算开始`);
        for (const [rank, card] of run.budget.cards.entries()) {
          const done = item.start + Math.ceil(item.cost / run.degree) * card.multiplier;
          if (done <= row.end) add(done, 0, `Rank ${rank} ${item.label}计算完成`);
        }
        if (item.end <= row.end) add(item.end, 1, `${item.label}组计算完成`);
        for (const index of numbers(2 * (run.degree - 1))) {
          const start = item.end + index * run.plan.roundSteps;
          if (start >= row.end) continue;
          const stage = index < run.degree - 1 ? "归约分块" : "收集分块";
          const label = `${item.label} ${stage} 第 ${index % (run.degree - 1)} 轮`;
          add(start, 6, `${label}开始`);
          for (const edges of edgeGroups(run.plan.edges).sort(([a], [b]) =>
            a.direction < b.direction ? -1 : Number(a.direction > b.direction),
          ))
            for (const edge of edges) {
              if (start + edge.start < row.end)
                add(start + edge.start, 7, `Rank ${edge.sender} → ${edge.receiver} 发送启动`);
              if (start + edge.end <= row.end)
                add(start + edge.end, 0, `Rank ${edge.sender} → ${edge.receiver} 消息完成`);
            }
          if (start + run.plan.roundSteps <= row.end)
            add(start + run.plan.roundSteps, 1, `${label}提交`);
          if (index === 2 * (run.degree - 1) - 1 && start + run.plan.roundSteps <= row.end)
            add(start + run.plan.roundSteps, 1, `${item.label} All-Reduce 完成`);
        }
      }
      if (layer.end <= row.end) add(layer.end, 1, `第 ${point.layer} 层完成`);
      const tokenEnd = (row.start ?? 0) + point.token * run.plan.tokenSteps;
      if (layer.end === tokenEnd && tokenEnd <= row.end)
        add(tokenEnd, 1, `第 ${point.token} 个输出位置完成`);
    }
  }
  return events.sort((a, b) => a.step - b.step || a.order - b.order);
}

type Bar = { start: number; end: number; kind: string; label: string };

function Track({
  start,
  end,
  probe,
  bars,
}: {
  start: number;
  end: number;
  probe: number;
  bars: Bar[];
}) {
  const position = (value: number) =>
    `${(100 * (Math.min(end, Math.max(start, value)) - start)) / (end - start)}%`;
  return (
    <div className="tp-track" aria-hidden="true">
      {bars
        .filter((bar) => bar.end > bar.start)
        .map((bar, index) => (
          <span
            key={index}
            className={`tp-bar ${bar.kind}`}
            title={`${bar.label} ${interval(bar.start, bar.end)}`}
            style={{ left: position(bar.start), right: `calc(100% - ${position(bar.end)})` }}
          />
        ))}
      {probe >= start && probe <= end && (
        <span className="tp-clock-marker" style={{ left: position(probe) }} />
      )}
    </div>
  );
}

function LayerTimeline({
  comparison,
  run,
  row,
  layer,
  probe,
  rank,
}: {
  comparison: TensorComparison;
  run: TensorRun;
  row: TensorRow;
  layer: NonNullable<ReturnType<typeof layerWindow>>;
  probe: number;
  rank: number;
}) {
  const { attention, feedForward } = comparison.source.settings;
  const cutoff = Math.min(row.end, probe);
  const stages = [
    { label: "注意力计算", kind: "tp-compute", start: layer.start, end: layer.attentionEnd },
    {
      label: "注意力 All-Reduce",
      kind: "tp-communication",
      start: layer.attentionEnd,
      end: layer.ffn,
    },
    { label: "门控前馈计算", kind: "tp-compute", start: layer.ffn, end: layer.ffnEnd },
    { label: "门控前馈 All-Reduce", kind: "tp-communication", start: layer.ffnEnd, end: layer.end },
  ].filter((stage) => stage.end > stage.start);
  const details = (start: number, end: number) =>
    cutoff <= start ? "尚未执行" : interval(start, Math.min(cutoff, end));
  return (
    <section className="tp-timeline" aria-label="逐 Rank 层时间图" data-testid="tp-layer-timeline">
      <div className="tp-axis">
        <span>第 {fmt(layer.start)} 步</span>
        <span>计划层终点 {fmt(layer.end)} 步</span>
      </div>
      <div className="tp-lane">
        <strong>整组</strong>
        <Track
          start={layer.start}
          end={layer.end}
          probe={probe}
          bars={stages.flatMap((item) => [
            { ...item, kind: "tp-planned" },
            { ...item, end: Math.min(item.end, cutoff) },
          ])}
        />
      </div>
      {run.budget.cards.map((card) => {
        const a = layer.start + Math.ceil(attention / run.degree) * card.multiplier;
        const f = layer.ffn + Math.ceil(feedForward / run.degree) * card.multiplier;
        const bars: Bar[] = [
          { start: layer.start, end: a, kind: "tp-compute", label: "注意力计算" },
          { start: a, end: layer.attentionEnd, kind: "tp-wait", label: "等待慢卡" },
          { start: layer.ffn, end: f, kind: "tp-compute", label: "前馈计算" },
          { start: f, end: layer.ffnEnd, kind: "tp-wait", label: "等待慢卡" },
          ...stages.filter((item) => item.kind === "tp-communication"),
        ];
        return (
          <div className="tp-lane" data-active={rank === card.rank} key={card.rank}>
            <strong>
              Rank {card.rank} · ×{card.multiplier}
            </strong>
            <Track
              start={layer.start}
              end={layer.end}
              probe={probe}
              bars={bars.map((bar) => ({ ...bar, end: Math.min(bar.end, cutoff) }))}
            />
          </div>
        );
      })}
      <p className="tp-legend">
        <span className="tp-compute" />
        计算 <span className="tp-wait" />
        等待慢卡 <span className="tp-communication" />
        集合通信 <span className="tp-planned" />
        计划区间
      </p>
      <p className="tp-note">
        {stages.map((item) => `${item.label} ${interval(item.start, item.end)}`).join(" · ")}
      </p>
      <Table
        label="各 Rank 计算与等待区间"
        headers={["Rank", "注意力计算 / 等待慢卡", "前馈计算 / 等待慢卡"]}
        rows={run.budget.cards.map((card) => {
          const a = layer.start + Math.ceil(attention / run.degree) * card.multiplier;
          const f = layer.ffn + Math.ceil(feedForward / run.degree) * card.multiplier;
          return {
            id: card.rank,
            cells: [
              `Rank ${card.rank}`,
              `${details(layer.start, a)} / ${a < layer.attentionEnd ? details(a, layer.attentionEnd) : "0 步"}`,
              `${details(layer.ffn, f)} / ${f < layer.ffnEnd ? details(f, layer.ffnEnd) : "0 步"}`,
            ],
          };
        })}
      />
    </section>
  );
}

function transferStatus(
  transfer: TensorTransfer | undefined,
  observation: TensorObservation,
  edge: TensorEdge,
) {
  if (!transfer) return "排队未启动";
  if (transfer.complete) return "已传完";
  return observation.end - transfer.start < edge.latency ? "固定延迟中" : "传输中";
}

function RoundDetails({
  comparison,
  run,
  row,
  observation,
  direction,
  chooseDirection,
}: {
  comparison: TensorComparison;
  run: TensorRun;
  row: TensorRow;
  observation: TensorObservation;
  direction: string | null;
  chooseDirection: (id: string | null) => void;
}) {
  const { start, end, complete, transfers, phase, round } = observation;
  const plannedEnd = start + run.plan.roundSteps;
  const bySender = new Map(transfers.map((item) => [item.sender, item]));
  const groups = edgeGroups(run.plan.edges);
  const shown = direction ? groups.filter(([edge]) => edge.direction === direction) : groups;
  const interrupted = !complete && row.status === "failed" && end === row.end;
  function wireBars(edge: TensorEdge): Bar[] {
    const onWire = start + edge.start;
    const transferStart = onWire + edge.latency;
    const actualEnd = bySender.get(edge.sender)?.end ?? end;
    return [
      { start: onWire, end: start + edge.end, kind: "tp-planned", label: "计划占用" },
      {
        start: onWire,
        end: Math.min(transferStart, actualEnd),
        kind: "tp-latency",
        label: "固定延迟",
      },
      { start: transferStart, end: actualEnd, kind: "tp-communication", label: "实际传输" },
    ];
  }
  return (
    <section
      className="tp-round"
      aria-label="通信轮详情"
      data-testid="tp-round-detail"
      data-start={start}
      data-end={end}
      data-complete={complete}
    >
      <h4>
        {phaseName[phase]} · 第 {round} 轮
      </h4>
      <p aria-live="polite">
        轮区间 {interval(start, end)} · 计划屏障第 {fmt(plannedEnd)} 步 · 每消息{" "}
        {bytes(run.plan.chunk)} · 观察已发{" "}
        <strong
          data-testid="tp-round-bytes"
          data-bytes={transfers.reduce((sum, transfer) => sum + transfer.sent, 0)}
        >
          {bytes(transfers.reduce((sum, transfer) => sum + transfer.sent, 0))}
        </strong>
      </p>
      <p className={interrupted ? "tp-problems" : "tp-note"} data-testid="tp-round-state">
        {complete
          ? "整轮已提交，所有分块已同步。"
          : interrupted
            ? "离线中断：已发字节保留，本轮未提交。该请求的 KV、激活和接收临时块已释放。"
            : "本轮尚未提交，等待全组消息收齐。"}
      </p>
      <div className="tp-controls">
        <label>
          物理方向
          <select
            value={direction ?? ""}
            onChange={(event) => chooseDirection(event.target.value || null)}
            data-testid="tp-direction-filter"
          >
            <option value="">全部方向</option>
            {groups.map(([edge]) => (
              <option key={edge.direction} value={edge.direction}>
                {directionName(comparison, edge)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="tp-axis">
        <span>轮起点 {fmt(start)} 步</span>
        <span>整轮屏障 {fmt(plannedEnd)} 步</span>
      </div>
      {shown.map((edges) => (
        <div className="tp-direction-lanes" key={edges[0].direction}>
          <div className="tp-lane" data-testid={`tp-physical-lane-${edges[0].sender}`}>
            <strong>{directionName(comparison, edges[0])}</strong>
            <Track start={start} end={plannedEnd} probe={end} bars={edges.flatMap(wireBars)} />
          </div>
          {edges.map((edge) => {
            const transfer = bySender.get(edge.sender);
            return (
              <div
                className="tp-lane"
                key={edge.sender}
                data-testid={`tp-edge-${edge.sender}`}
                data-start={transfer?.start}
                data-end={transfer?.end}
                data-direction={edge.direction}
              >
                <span>
                  Rank {edge.sender} → {edge.receiver}
                </span>
                <Track
                  start={start}
                  end={plannedEnd}
                  probe={end}
                  bars={[
                    {
                      start,
                      end: Math.min(start + edge.start, end),
                      kind: "tp-wait",
                      label: "同向排队",
                    },
                    ...wireBars(edge),
                  ]}
                />
              </div>
            );
          })}
        </div>
      ))}
      <p className="tp-legend">
        <span className="tp-wait" />
        同向排队 <span className="tp-latency" />
        固定延迟 <span className="tp-communication" />
        实际传输 <span className="tp-planned" />
        计划占用
      </p>
      <Table
        label="逻辑边与实际发送"
        headers={[
          "逻辑边",
          "物理方向",
          "分块与发送方来源",
          "同向排队",
          "带宽 / 延迟",
          "实际占用",
          "已发 / 状态",
          "方向余量",
        ]}
        rows={shown.flatMap((edges) =>
          edges.map((edge) => {
            const transfer = bySender.get(edge.sender);
            const sources =
              phase === "reduce-scatter"
                ? numbers(round + 1)
                    .map((i) => (edge.sender - i + run.degree) % run.degree)
                    .sort((a, b) => a - b)
                : numbers(run.degree);
            const block = transfer?.block ?? ringBlock(edge.sender, run.degree, phase, round);
            const state = transferStatus(transfer, observation, edge);
            return {
              id: edge.sender,
              cells: [
                `Rank ${edge.sender} → ${edge.receiver}`,
                <button
                  type="button"
                  aria-pressed={direction === edge.direction}
                  onClick={() =>
                    chooseDirection(direction === edge.direction ? null : edge.direction)
                  }
                >
                  {directionName(comparison, edge)}
                </button>,
                `块 ${block} · 元素 ${range(block, comparison.source.model.definition.hidden, run.degree)} · 来源 Rank ${sources.join("、")}`,
                steps(Math.min(edge.start, end - start)),
                `${fmt(edge.bandwidth)} B/步 / ${steps(edge.latency)}`,
                transfer ? interval(transfer.start, transfer.end) : "—",
                `${bytes(transfer?.sent ?? 0)} · ${interrupted && !transfer?.complete ? `${state} · 中断` : state}`,
                transfer?.complete ? `${steps(plannedEnd - transfer.end)} 至屏障` : "—",
              ],
            };
          }),
        )}
      />
      <Table
        label="Rank 收齐与轮末等待"
        headers={["Rank", "发送 / 接收完成步", "收齐步", "已轮末等待"]}
        rows={numbers(run.degree).map((rank) => {
          const outgoing = bySender.get(rank),
            incoming = bySender.get((rank + run.degree - 1) % run.degree);
          const ready =
            outgoing?.complete && incoming?.complete ? Math.max(outgoing.end, incoming.end) : null;
          return {
            id: rank,
            cells: [
              `Rank ${rank}`,
              `${steps(outgoing?.complete ? outgoing.end : null)} / ${steps(incoming?.complete ? incoming.end : null)}`,
              steps(ready),
              ready === null ? "未收齐" : steps(end - ready),
            ],
          };
        })}
      />
      <p className="tp-note">
        {phase === "reduce-scatter"
          ? "本轮收齐后，接收者才把收到的部分和加到其本地贡献。归约阶段结束时 Rank i 持有完整归约块 i。"
          : "接收到的块已归约，轮提交时按原块号写回。收集阶段完成时各 Rank 都有完整的逐元素和。"}
      </p>
    </section>
  );
}

function initialPoint(run: TensorRun, request: string): TensorPoint {
  return {
    degree: run.degree,
    request,
    token: 1,
    layer: 1,
    part: "attention",
    phase: "reduce-scatter",
    round: 0,
  };
}

function defaultProbe(run: TensorRun, point: TensorPoint) {
  const row = run.rows.find((item) => item.id === point.request);
  if (!row) return 0;
  if (row.start === null) return row.end;
  if (run.degree === 1)
    return Math.min(
      row.end,
      row.start + (point.token - 1) * run.plan.tokenSteps + point.layer * run.plan.layerSteps,
    );
  const observation = observeTensor(run, point);
  return observation?.end ?? row.end;
}

function CoordinateComparison({
  comparison,
  point,
}: {
  comparison: TensorComparison;
  point: TensorPoint;
}) {
  return (
    <div className="tp-coordinate" data-testid="tp-coordinate">
      <span>同一请求、输出位置与层的绝对步区间</span>
      {comparison.runs.map((run) => {
        const row = run.rows.find((item) => item.id === point.request);
        const layer = row && layerWindow(run, row, point.token, point.layer);
        return (
          <span key={run.degree}>
            TP={run.degree}{" "}
            {run.blockers.length
              ? "受阻"
              : row && layer && layer.start < row.end
                ? interval(layer.start, Math.min(layer.end, row.end))
                : "未执行此层"}
          </span>
        );
      })}
    </div>
  );
}

type Position = { point: TensorPoint; probe: number };

function Timeline({
  comparison,
  run,
  position,
  rank,
  direction,
  chooseDirection,
  move,
}: {
  comparison: TensorComparison;
  run: TensorRun;
  position: Position;
  rank: number;
  direction: string | null;
  chooseDirection: (id: string | null) => void;
  move: (position: Position) => void;
}) {
  const { point, probe } = position;
  const row = run.rows.find((item) => item.id === point.request);
  const request = comparison.source.settings.requests.find((item) => item.id === point.request);
  const [draft, setDraft] = useState<{ probe: number; text: string } | null>(null);
  const [error, setError] = useState("");
  const [playing, setPlaying] = useState(false);
  const [focus, setFocus] = useState({ probe: -1, index: 0 });
  const events = clockEvents(comparison, run, probe);
  const eventsHere = events.filter((event) => event.step === probe);
  const next = events.find((event) => event.step > probe)?.step;
  const previous = events.findLast((event) => event.step < probe)?.step;
  function jump(step: number) {
    const active = rowAtStep(run, step);
    if (!active) return;
    const nextPoint = atStep(run, active, step) ?? initialPoint(run, active.id);
    setError("");
    setDraft(null);
    move({ point: nextPoint, probe: step });
  }
  useEffect(() => {
    if (!playing) return;
    if (next === undefined) {
      setPlaying(false);
      return;
    }
    const timer = setTimeout(() => jump(next), 380);
    return () => clearTimeout(timer);
  });
  if (run.end === null || !row || !request)
    return <p className="tp-note">候选受阻。修正驻留或几何与方向条件后可查看时间图。</p>;
  const layer = layerWindow(run, row, point.token, point.layer);
  const observation = observeTensor(run, point, probe);
  const started = row.start !== null && row.start <= probe && probe <= row.end;
  const layerVisible = layer && layer.start < row.end;
  const scheduledRound = layer ? roundStart(run, layer, point) : null;
  const reached = (end: number) => end <= probe && end <= row.end;
  const change = (partial: Partial<TensorPoint>) => {
    const update = { ...point, ...partial };
    setPlaying(false);
    setDraft(null);
    setError("");
    move({ point: update, probe: defaultProbe(run, update) });
  };
  return (
    <section
      className="tp-section tp-inspector"
      aria-labelledby="tp-inspector-heading"
      data-testid="tp-inspector"
    >
      <h4 id="tp-inspector-heading">通信时间图 · TP={run.degree}</h4>
      <div className="tp-controls">
        <label>
          输出位置
          <select
            value={point.token}
            onChange={(event) => change({ token: Number(event.target.value) })}
            data-testid="tp-token"
          >
            {numbers(request.outputTokens).map((i) => (
              <option value={i + 1} key={i}>
                {i + 1}
              </option>
            ))}
          </select>
        </label>
        <label>
          层
          <select
            value={point.layer}
            onChange={(event) => change({ layer: Number(event.target.value) })}
            data-testid="tp-layer"
          >
            {numbers(comparison.source.model.definition.layers).map((i) => (
              <option value={i + 1} key={i}>
                {i + 1}
              </option>
            ))}
          </select>
        </label>
        <label>
          子层
          <select
            value={point.part}
            onChange={(event) =>
              change({ part: event.target.value === "ffn" ? "ffn" : "attention" })
            }
            data-testid="tp-part"
          >
            <option value="attention">注意力</option>
            <option value="ffn">门控前馈</option>
          </select>
        </label>
        {run.degree > 1 && (
          <>
            <label>
              All-Reduce 阶段
              <select
                value={point.phase}
                onChange={(event) =>
                  change({
                    phase: event.target.value === "all-gather" ? "all-gather" : "reduce-scatter",
                  })
                }
                data-testid="tp-phase"
              >
                <option value="reduce-scatter">{phaseName["reduce-scatter"]}</option>
                <option value="all-gather">{phaseName["all-gather"]}</option>
              </select>
            </label>
            <label>
              轮次
              <select
                value={point.round}
                onChange={(event) => change({ round: Number(event.target.value) })}
                data-testid="tp-round"
              >
                {numbers(run.degree - 1).map((index) => (
                  <option value={index} key={index}>
                    {index}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
      </div>
      <form
        className="tp-controls tp-clock-controls"
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.nativeEvent.isComposing || event.keyCode === 229))
            event.preventDefault();
        }}
        onSubmit={(event) => {
          event.preventDefault();
          const raw = draft?.probe === probe ? draft.text : String(probe);
          const value = Number(raw);
          if (!/^[0-9]+$/.test(raw) || !Number.isSafeInteger(value) || value > (run.end ?? 0)) {
            setError(`请输入 0 至 ${fmt(run.end ?? 0)} 的整数步号。`);
            return;
          }
          setPlaying(false);
          jump(value);
        }}
      >
        <label>
          绝对步号
          <input
            type="text"
            inputMode="numeric"
            autoComplete="off"
            value={draft?.probe === probe ? draft.text : String(probe)}
            data-testid="tp-step"
            aria-invalid={Boolean(error)}
            aria-describedby={error ? "tp-step-error" : undefined}
            onChange={(event) => {
              setDraft({ probe, text: event.target.value });
              setError("");
            }}
          />
        </label>
        <button type="submit" data-testid="tp-jump">
          跳到步号
        </button>
        <button
          type="button"
          disabled={previous === undefined}
          onClick={() => {
            if (previous !== undefined) {
              setPlaying(false);
              jump(previous);
            }
          }}
          data-testid="tp-prev-event"
        >
          上一个事件步
        </button>
        <button
          type="button"
          disabled={next === undefined}
          onClick={() => {
            if (next !== undefined) {
              setPlaying(false);
              jump(next);
            }
          }}
          data-testid="tp-next-event"
        >
          下一个事件步
        </button>
        <button
          type="button"
          disabled={!playing && next === undefined}
          aria-pressed={playing}
          onClick={() => setPlaying(!playing)}
          data-testid="tp-play"
        >
          {playing ? "暂停" : "按事件步播放"}
        </button>
      </form>
      {error && (
        <p className="tp-problems" role="alert" id="tp-step-error">
          {error}
        </p>
      )}
      <p className="tp-clock" data-testid="tp-observed-step" data-step={probe}>
        第 {fmt(probe)} 步 · 请求 {row.id} · 输出位置 {point.token} · 第 {point.layer} 层 ·{" "}
        {partName[point.part]}
      </p>
      <CoordinateComparison comparison={comparison} point={point} />
      <p className="tp-note">
        本列实际终态 {steps(run.end)}，输入计算上界 {steps(run.plan.bound)}
        。横轴使用绝对步，状态以该步已结算的事实为准。
      </p>
      {eventsHere.length > 0 && (
        <label className="tp-event-order">
          本步事件顺序
          <select
            data-testid="tp-event-order"
            value={focus.probe === probe ? focus.index : 0}
            onChange={(event) => setFocus({ probe, index: Number(event.target.value) })}
          >
            {eventsHere.map((event, index) => (
              <option key={index} value={index}>
                {index + 1} · {event.text}
              </option>
            ))}
          </select>
        </label>
      )}
      {!started && (
        <p>
          {probe < row.arrival
            ? "该请求尚未到达。"
            : row.start === null && probe >= row.end
              ? `${requestStatus[row.status]}：${reasonName[row.reason ?? ""] ?? "未准入"}。`
              : probe > row.end
                ? "该请求已终结。"
                : "该请求正在入口等待。"}
        </p>
      )}
      {layerVisible && (
        <LayerTimeline
          comparison={comparison}
          run={run}
          row={row}
          layer={layer}
          probe={probe}
          rank={rank}
        />
      )}
      {layer && (
        <Facts
          items={[
            ...(run.degree > 1
              ? ([
                  [
                    "消息",
                    observation
                      ? `${observation.transfers.filter((edge) => edge.complete).length} / ${run.degree} 传完`
                      : "尚未启动",
                  ],
                  ["整轮", observation?.complete ? "已提交" : "未提交"],
                  [
                    "本次集合",
                    reached(point.part === "attention" ? layer.ffn : layer.end)
                      ? "已完成"
                      : "未完成",
                  ],
                ] as [string, ReactNode][])
              : []),
            [
              "子层",
              reached(point.part === "attention" ? layer.ffn : layer.end) ? "已完成" : "未完成",
            ],
            [
              "输出位置",
              row.start !== null && reached(row.start + point.token * run.plan.tokenSteps)
                ? "已完成"
                : "未完成",
            ],
            [
              "整条请求",
              probe >= row.end
                ? requestStatus[row.status]
                : row.start !== null && probe >= row.start
                  ? "执行中"
                  : "未准入",
            ],
          ]}
        />
      )}
      {observation ? (
        <RoundDetails
          comparison={comparison}
          run={run}
          row={row}
          observation={observation}
          direction={direction}
          chooseDirection={chooseDirection}
        />
      ) : (
        run.degree > 1 && (
          <p className="tp-note">
            {scheduledRound === null
              ? "该请求没有可观察的通信轮。"
              : scheduledRound >= row.end
                ? "目标轮次未启动，请求已在该轮之前终结。"
                : `选中轮次在第 ${fmt(scheduledRound)} 步启动。`}
          </p>
        )
      )}
    </section>
  );
}

function RankTotals({ run }: { run: TensorRun }) {
  return (
    <details className="tp-section">
      <summary>全实验逐 Rank 用时与字节</summary>
      <p className="tp-note">组计算以同一时段中最慢的成员计，集合通信以整个通信轮计。</p>
      <Table
        label="全实验逐 Rank 用时与字节"
        headers={["Rank", "本地计算", "等待慢卡", "轮末同步等待", "已发", "已收"]}
        rows={run.ranks.map((item) => ({
          id: item.rank,
          cells: [
            `Rank ${item.rank}`,
            steps(item.busy),
            steps(item.wait),
            steps(item.syncWait),
            bytes(item.sent),
            bytes(item.received),
          ],
        }))}
      />
    </details>
  );
}

type ResultsView = Position & { comparison: TensorComparison };

export function TensorResults({
  comparison,
  selected,
  onSelect,
}: {
  comparison: TensorComparison;
  selected: TensorPoint | null;
  onSelect: (point: TensorPoint | null) => void;
}) {
  const [view, setView] = useState<ResultsView | null>(null);
  const [highlight, setHighlight] = useState<{ run: TensorRun; rank: number } | null>(null);
  const [scope, setScope] = useState<{ run: TensorRun; direction: string | null } | null>(null);
  const local = view?.comparison === comparison ? view : null;
  const wanted = local?.point ?? selected;
  const run =
    comparison.runs.find((item) => item.degree === wanted?.degree) ??
    comparison.runs.find((item) => item.degree > 1 && !item.blockers.length) ??
    comparison.runs[0];
  if (!run) return null;
  const fallbackRequest =
    run.rows.find((row) => row.start !== null)?.id ?? comparison.source.settings.requests[0].id;
  const point = wanted?.degree === run.degree ? wanted : initialPoint(run, fallbackRequest);
  const probe = local?.probe ?? defaultProbe(run, point);
  const rank = highlight?.run === run ? highlight.rank : 0;
  const direction = scope?.run === run ? scope.direction : null;

  function move(position: Position) {
    const target = comparison.runs.find((item) => item.degree === position.point.degree);
    setView({ comparison, ...position });
    const observed = target && observeTensor(target, position.point);
    onSelect(observed ? position.point : null);
  }

  function chooseDegree(degree: number) {
    const target = comparison.runs.find((item) => item.degree === degree);
    if (!target) return;
    const next = { ...point, degree, round: Math.max(0, Math.min(point.round, degree - 2)) };
    move({ point: next, probe: defaultProbe(target, next) });
  }

  function chooseRequest(request: string) {
    const next = initialPoint(run, request);
    move({ point: next, probe: defaultProbe(run, next) });
  }

  return (
    <div className="tp-results" data-testid="tp-results">
      <Overview comparison={comparison} degree={run.degree} choose={chooseDegree} />
      <section
        className="tp-detail"
        aria-labelledby="tp-detail-heading"
        data-testid="tp-detail"
        data-degree={run.degree}
      >
        <h3 id="tp-detail-heading">TP={run.degree} 详情</h3>
        <div className="tp-controls">
          <label>
            请求
            <select
              value={point.request}
              onChange={(event) => chooseRequest(event.target.value)}
              data-testid="tp-request"
            >
              {comparison.source.settings.requests.map((request) => (
                <option key={request.id} value={request.id}>
                  {request.id} · 输入 {request.inputTokens} · 输出 {request.outputTokens}
                </option>
              ))}
            </select>
          </label>
        </div>
        {run.rows.length > 0 && (
          <Requests run={run} requestId={point.request} choose={chooseRequest} />
        )}
        <MatrixGeometry
          comparison={comparison}
          run={run}
          rank={rank}
          layer={point.layer}
          chooseRank={(value) => setHighlight({ run, rank: value })}
        />
        <Billing comparison={comparison} run={run} requestId={point.request} />
        <Topology
          comparison={comparison}
          run={run}
          direction={direction}
          choose={(id) => setScope({ run, direction: id })}
        />
        <Timeline
          key={run.degree}
          comparison={comparison}
          run={run}
          position={{ point, probe }}
          rank={rank}
          direction={direction}
          chooseDirection={(id) => setScope({ run, direction: id })}
          move={move}
        />
        {run.ranks.length > 0 && <RankTotals run={run} />}
      </section>
    </div>
  );
}
