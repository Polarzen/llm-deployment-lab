import {
  type KeyboardEvent,
  type ReactNode,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CutRunSummary } from "../src/cut-search.ts";
import {
  type Coordinate,
  type CutWindowPreference,
  type CutWindowResult,
  cutWindowDelta,
  decideCutWindow,
  detailForWindow,
} from "../src/cut-window.ts";
import { tripleCohorts } from "../src/triple-scheduling.ts";
import {
  type TripleCardDemand,
  type TripleEvent,
  type TripleRun,
  type TripleSource,
  tripleColumns,
} from "../src/triple-types.ts";
import "./cut-window-results.css";

const columns = { serial: "串行", pipeline: "独立流水", shared: "共享流水" };
const statuses = { completed: "已完成", blocked: "预检受阻", interrupted: "故障中断" };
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
const fmt = (value: number | null) => (value === null ? "—" : format.format(value));
const bytes = (value: number) => `${fmt(value)} B`;
const keyOf = ({ cut, window }: Coordinate) => `${cut}-${window}`;
const pointName = ({ cut, window }: Coordinate) => `(${cut}, ${window})`;
const equal = (a: Coordinate | null, b: Coordinate) => a?.cut === b.cut && a.window === b.window;
const cutIndex = (result: CutWindowResult, { cut, window }: Coordinate) =>
  (window - 1) * (result.source.layers - 1) + cut - 1;
const batchesFor = (source: TripleSource, window: number) => tripleCohorts({ ...source, window });
const batchList = (batches: TripleSource["rows"][]) =>
  batches.map((batch) => batch.map((row) => row.id).join("、")).join(" / ");
const runTime = (run: CutRunSummary) => (run.status === "completed" ? run.end : null);
const runEndLabel = (run: CutRunSummary) =>
  run.end === null ? "—" : `${fmt(run.end)} 步${run.status === "interrupted" ? "（截断）" : ""}`;

type Props = {
  result: CutWindowResult;
  preference: CutWindowPreference;
  selected: Coordinate;
  onSelect: (coordinate: Coordinate) => void;
};
type Candidate = CutWindowResult["candidates"][number];
type Decision = ReturnType<typeof decideCutWindow>;
type Column = CutWindowPreference["column"];
type Account = Coordinate & { rank: number; batch: number };
type Scroll = { element: Element; left: number; top: number }[];
type Restore = { focus: HTMLElement; scroll: Scroll };
type Observation = { event: number; packet?: number; delivery?: number };
type TraceLocation = {
  point: Observation;
  restore: Restore;
  row: string;
  token: number;
  stage: string;
  layer: number;
  handoffRow: string;
  page: number;
};
type TraceSession = { point: Observation | null; restore: Restore };
type Delivery = TripleRun["deliveries"][number];

function remember(focus: HTMLElement): Restore {
  const scroll: Scroll = [];
  for (
    let element: Element | null = focus.parentElement;
    element;
    element = element.parentElement
  ) {
    if (element.scrollHeight > element.clientHeight || element.scrollWidth > element.clientWidth) {
      scroll.push({ element, left: element.scrollLeft, top: element.scrollTop });
    }
  }
  return { focus, scroll };
}

function restoreView({ focus, scroll }: Restore) {
  focus.focus({ preventScroll: true });
  for (const { element, left, top } of scroll) {
    element.scrollTo({ left, top, behavior: "instant" });
  }
}

function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="jw-facts">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Matrix({
  result,
  preference,
  selected,
  columnIndex,
  decision,
  onSelect,
}: Props & { columnIndex: number; decision: Decision }) {
  const edge = result.source.layers - 1;
  const windows = result.capacities.length;
  const [focused, setFocused] = useState<Coordinate | null>(null);
  const grid = useRef<HTMLTableElement>(null);
  const frontier = new Set(decision.frontier.map(keyOf));
  const active = focused && focused.cut <= edge && focused.window <= windows ? focused : selected;
  function move(event: KeyboardEvent<HTMLButtonElement>, candidate: Coordinate) {
    if (event.nativeEvent.isComposing || event.altKey || event.metaKey) return;
    let { cut, window } = candidate;
    switch (event.key) {
      case "ArrowLeft":
        cut = Math.max(1, cut - 1);
        break;
      case "ArrowRight":
        cut = Math.min(edge, cut + 1);
        break;
      case "ArrowUp":
        window = Math.max(1, window - 1);
        break;
      case "ArrowDown":
        window = Math.min(windows, window + 1);
        break;
      case "Home":
        cut = 1;
        if (event.ctrlKey) window = 1;
        break;
      case "End":
        cut = edge;
        if (event.ctrlKey) window = windows;
        break;
      case "Escape":
        cut = selected.cut;
        window = selected.window;
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    const target = grid.current?.querySelector<HTMLButtonElement>(
      `[data-testid="jw-cell-${cut}-${window}"]`,
    );
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  return (
    <section className="jw-box" aria-label="联合搜索矩阵">
      <h3>
        {columns[preference.column]} · {result.candidates.length} 个坐标
      </h3>
      <p className="jw-muted" id="jw-matrix-keys">
        横向为切点，纵向为窗口。Tab 进入矩阵，方向键移动，Enter 选中，Ctrl+Home / End 到首末格，Esc
        回所选。
      </p>
      <div className="jw-scroll jw-matrix-scroll" data-testid="jw-matrix-scroll">
        <table
          ref={grid}
          className="jw-matrix"
          role="grid"
          aria-label="按窗口与切点查看"
          aria-describedby="jw-matrix-keys"
          data-testid="jw-matrix"
        >
          <thead>
            <tr>
              <th scope="col">窗口 ↓ / 切点 →</th>
              {Array.from({ length: edge }, (_, index) => index + 1).map((cut) => (
                <th key={cut} scope="col">
                  {cut}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {result.capacities.map((capacity, rowIndex) => {
              const window = rowIndex + 1;
              return (
                <tr key={window}>
                  <th scope="row">
                    窗口 {window}
                    <small>{intervalLabel(capacity)}</small>
                  </th>
                  {result.candidates.slice(rowIndex * edge, window * edge).map((candidate) => {
                    const key = keyOf(candidate);
                    const run = candidate.runs[columnIndex];
                    const baseline = equal(result.baseline, candidate);
                    const isSelected = equal(selected, candidate);
                    const recommended = equal(decision.recommended, candidate);
                    const isFrontier = frontier.has(key);
                    const eligible =
                      run.status === "completed" &&
                      (preference.peakLimit === null || run.peak <= preference.peakLimit);
                    const labels = [
                      baseline && "基准",
                      isSelected && "所选",
                      recommended && "推荐",
                      isFrontier && "前沿",
                    ]
                      .filter(Boolean)
                      .join(" ");
                    const summary =
                      run.status === "completed" ? runEndLabel(run) : statuses[run.status];
                    return (
                      <td key={key} aria-selected={isSelected}>
                        <button
                          type="button"
                          data-testid={`jw-cell-${key}`}
                          data-cut={candidate.cut}
                          data-window={window}
                          data-status={run.status}
                          data-time={runTime(run) ?? undefined}
                          data-peak={run.peak}
                          data-feasible={candidate.preflight.capacityFeasible}
                          data-eligible={eligible}
                          data-baseline={baseline}
                          data-selected={isSelected}
                          data-recommended={recommended}
                          data-frontier={isFrontier}
                          aria-pressed={isSelected}
                          aria-label={`切点 ${candidate.cut}，窗口 ${window}，${summary}，单卡峰值 ${bytes(run.peak)}${labels ? `，${labels}` : ""}`}
                          tabIndex={equal(active, candidate) ? 0 : -1}
                          onFocus={() => setFocused(candidate)}
                          onBlur={(event) => {
                            if (!grid.current?.contains(event.relatedTarget)) setFocused(null);
                          }}
                          onKeyDown={(event) => move(event, candidate)}
                          onClick={() => onSelect({ cut: candidate.cut, window })}
                        >
                          <strong>{summary}</strong>
                          {labels && <small>{labels}</small>}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Rankings({
  result,
  selected,
  decision,
  columnIndex,
  locate,
}: {
  result: CutWindowResult;
  selected: Coordinate;
  decision: Decision;
  columnIndex: number;
  locate: (coordinate: Coordinate) => void;
}) {
  const [filter, setFilter] = useState("frontier");
  const [sort, setSort] = useState<"time" | "peak">("peak");
  const frontier = new Set(decision.frontier.map(keyOf));
  const entries = result.candidates
    .map((candidate, index) => ({
      candidate,
      run: candidate.runs[columnIndex],
      rank: decision.ranks[index],
    }))
    .filter(
      ({ candidate, run }) =>
        filter === "all" ||
        (filter === "frontier" ? frontier.has(keyOf(candidate)) : run.status === "completed"),
    )
    .sort((a, b) => {
      const time = (runTime(a.run) ?? Infinity) - (runTime(b.run) ?? Infinity);
      const peak = a.run.peak - b.run.peak;
      return (
        (sort === "time"
          ? time || peak
          : (a.rank.peak ?? Infinity) - (b.rank.peak ?? Infinity) || time) ||
        a.candidate.window - b.candidate.window ||
        a.candidate.cut - b.candidate.cut
      );
    });
  const ties: [string, string, Coordinate[]][] = [
    ["jw-fastest", "并列最快", decision.fastest],
    ["jw-lowest", "并列最低峰值", decision.lowest],
    ["jw-optimal", "当前策略同优", decision.optimal],
  ];
  return (
    <section className="jw-box" aria-label="名次与 Pareto 前沿">
      <h3>名次与 Pareto 前沿</h3>
      <p>
        完成 {decision.completed} · 受阻 {decision.blocked} · 中断 {decision.interrupted}
        。前沿上的方案无法同时改善耗时和峰值。
      </p>
      <div className="jw-ties">
        {ties.map(([id, label, list]) => (
          <div className="jw-controls" key={id} data-testid={id}>
            <strong>{label}</strong>
            {list.length ? (
              list.map((coordinate) => (
                <button
                  type="button"
                  key={keyOf(coordinate)}
                  data-cut={coordinate.cut}
                  data-window={coordinate.window}
                  onClick={() => locate(coordinate)}
                >
                  {pointName(coordinate)}
                </button>
              ))
            ) : (
              <span>—</span>
            )}
          </div>
        ))}
      </div>
      <div className="jw-controls">
        <label>
          显示{" "}
          <select
            data-testid="jw-filter"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          >
            <option value="frontier">前沿</option>
            <option value="completed">完整交付</option>
            <option value="all">全部</option>
          </select>
        </label>
        <button
          type="button"
          data-testid="jw-sort-peak"
          aria-pressed={sort === "peak"}
          onClick={() => setSort("peak")}
        >
          按峰值
        </button>
        <button
          type="button"
          data-testid="jw-sort-time"
          aria-pressed={sort === "time"}
          onClick={() => setSort("time")}
        >
          按耗时
        </button>
      </div>
      <div
        className="jw-scroll jw-ranking-scroll"
        role="region"
        aria-label="坐标排名表"
        tabIndex={0}
      >
        <table data-testid="jw-frontier">
          <thead>
            <tr>
              {["切点 / 窗口", "交付状态", "完工步", "峰值（B）", "时／峰名次", "支配见证"].map(
                (label) => (
                  <th key={label} scope="col">
                    {label}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {entries.map(({ candidate, run, rank }) => (
              <tr key={keyOf(candidate)} data-selected={equal(selected, candidate)}>
                <th scope="row">
                  <button
                    type="button"
                    data-testid={`jw-frontier-${keyOf(candidate)}`}
                    data-cut={candidate.cut}
                    data-window={candidate.window}
                    onClick={() => locate(candidate)}
                  >
                    {pointName(candidate)}
                  </button>
                </th>
                <td>
                  {statuses[run.status]}
                  {frontier.has(keyOf(candidate)) ? " · 前沿" : ""}
                </td>
                <td>{fmt(runTime(run))}</td>
                <td>{fmt(run.peak)}</td>
                <td>
                  {fmt(rank.time)} / {fmt(rank.peak)}
                </td>
                <td>
                  {rank.witness ? (
                    <button type="button" onClick={() => rank.witness && locate(rank.witness)}>
                      {pointName(rank.witness)}
                    </button>
                  ) : (
                    "—"
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!entries.length && <p>没有匹配的坐标。</p>}
      </div>
    </section>
  );
}

function Savings({ value, unit, id }: { value: number | null; unit: string; id: string }) {
  return (
    <span data-testid={id} data-value={value ?? undefined}>
      {value === null ? "—" : `${value < 0 ? "多用" : "节省"} ${fmt(Math.abs(value))} ${unit}`}
    </span>
  );
}

function Delta({
  result,
  selected,
  column,
}: {
  result: CutWindowResult;
  selected: Coordinate;
  column: Column;
}) {
  const delta = cutWindowDelta(result, selected, column);
  const labels = ["基准", "只改切点", "只改窗口", "联合调整"];
  const ids = ["00", "10", "01", "11"];
  return (
    <section className="jw-box" data-testid="jw-delta" aria-label="同列四格对照">
      <h3>{columns[column]} · 同列四格对照</h3>
      <div className="jw-corners">
        {delta.corners.map((run, index) => (
          <article
            key={ids[index]}
            data-testid={`jw-corner-${ids[index]}`}
            data-cut={run.cut}
            data-window={run.window}
            data-status={run.status}
            data-time={runTime(run) ?? undefined}
            data-peak={run.peak}
          >
            <h4>
              {labels[index]} {pointName(run)}
            </h4>
            <p>
              <strong>{runEndLabel(run)}</strong> · {statuses[run.status]}
            </p>
            {run.blockers.length > 0 && <p>{run.blockers.map(blockerLabel).join("、")}</p>}
            <p className="jw-batches">批次 {batchList(batchesFor(result.source, run.window))}</p>
            <p>
              峰值 {bytes(run.peak)}
              {run.peakCards.length > 0 &&
                ` · ${run.peakCards.map((rank) => `R${rank}`).join("、")}`}
            </p>
            <p>
              首 / 末交付{" "}
              {run.firstDelivery === null
                ? "无"
                : `${fmt(run.firstDelivery)} / ${fmt(run.lastDelivery)} 步`}
            </p>
            <p>S0 / S1 气泡 {run.bubble.map(fmt).join(" / ")}</p>
          </article>
        ))}
      </div>
      <Facts
        items={[
          ["只改切点", <Savings value={delta.cutSaved} unit="步" id="jw-cut-saved" />],
          ["只改窗口", <Savings value={delta.windowSaved} unit="步" id="jw-window-saved" />],
          ["联合节省", <Savings value={delta.jointSaved} unit="步" id="jw-joint-saved" />],
          [
            "交互项（算术差额）",
            <span data-testid="jw-interaction" data-value={delta.interaction ?? undefined}>
              {delta.interaction === null
                ? "—"
                : `${delta.interaction > 0 ? "+" : ""}${fmt(delta.interaction)} 步`}
            </span>,
          ],
          ["联合显存差额", <Savings value={delta.peakSaved} unit="B" id="jw-peak-saved" />],
          [
            "加速比",
            <span data-testid="jw-ratio" data-value={delta.ratio ?? undefined}>
              {delta.ratio === null ? "—" : `${delta.ratio.toFixed(2)} 倍`}
            </span>,
          ],
        ]}
      />
      {delta.corners[0].status !== "completed" && delta.corners[3].status === "completed" && (
        <strong>相对基准恢复完整交付</strong>
      )}
    </section>
  );
}

function intervalLabel({ lo, hi }: CutWindowResult["capacities"][number]) {
  return `[${lo}, ${hi}]${lo > hi ? " 无解" : ""}`;
}

const blockerLabel = (blocker: string) =>
  blocker === "Missing handoff" ? "缺少 PP 交接" : blocker;
const batchTitle = (batch: number) => `批 ${batch}`;
const fitLabel = (capacity: number, demand: number) =>
  demand > capacity
    ? `缺 ${bytes(demand - capacity)}`
    : demand === capacity
      ? "恰好放入"
      : `余 ${bytes(capacity - demand)}`;

function accountData(
  window: number,
  card: TripleCardDemand,
  request: TripleCardDemand["batches"][number],
) {
  return {
    "data-window": window,
    "data-rank": card.rank,
    "data-batch": request.batch,
    "data-required": request.demand,
    "data-capacity": card.capacity,
    "data-gap": request.gap,
  };
}

function Capacity({
  result,
  selected,
  candidate,
  run,
  selectWindow,
}: {
  result: CutWindowResult;
  selected: Coordinate;
  candidate: Candidate;
  run: TripleRun | undefined;
  selectWindow: (window: number) => void;
}) {
  const [account, setAccount] = useState<Account | null>(null);
  const accountRoot = useRef<HTMLElement>(null);
  const accountFocus = useRef(false);
  const current = account?.cut === selected.cut ? account : null;
  const demand = current
    ? result.candidates[cutIndex(result, current)]?.preflight.cards[current.rank]
    : null;
  const request = current && demand ? demand.batches[current.batch - 1] : null;
  const choice = [...candidate.preflight.cards].sort(
    (a, b) => a.capacity - a.required - (b.capacity - b.required) || a.rank - b.rank,
  )[0];

  useLayoutEffect(() => {
    if (accountFocus.current) {
      accountFocus.current = false;
      accountRoot.current?.focus({ preventScroll: true });
      accountRoot.current?.scrollIntoView({ block: "nearest" });
    }
  }, [account]);

  useLayoutEffect(() => setAccount(null), [result, selected.cut]);

  function open(window: number, rank: number, batch: number) {
    accountFocus.current = true;
    setAccount({ cut: selected.cut, window, rank, batch });
  }

  return (
    <section
      className="jw-box"
      data-testid="jw-capacity-balance"
      data-cut={selected.cut}
      aria-label="逐窗口容量对照"
    >
      <h3>切点 {selected.cut} · 逐窗口容量对照</h3>
      <p>
        S0 层 1–{selected.cut} · S1 层 {selected.cut + 1}–{result.source.layers}
        。点击限制卡查看该批逐行字节账。
      </p>
      <div className="jw-scroll" tabIndex={0} role="region" aria-label="各窗口允许的切点及限制卡">
        <table data-testid="jw-capacity">
          <thead>
            <tr>
              {["窗口 / 切点闭区间", "S0 限制卡与批次", "S1 限制卡与批次"].map((label) => (
                <th key={label} scope="col">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {result.capacities.map((interval, index) => {
              const window = index + 1;
              const cell = result.candidates[cutIndex(result, { cut: selected.cut, window })];
              return (
                <tr
                  key={window}
                  data-testid={`jw-capacity-window-${window}`}
                  data-lo={interval.lo}
                  data-hi={interval.hi}
                >
                  <th scope="row">
                    <button
                      type="button"
                      aria-pressed={window === selected.window}
                      onClick={() => selectWindow(window)}
                    >
                      窗口 {window}
                    </button>
                    <small>
                      {intervalLabel(interval)} ·{" "}
                      {cell.preflight.capacityFeasible ? "容量可行" : "容量不足"}
                    </small>
                  </th>
                  {[interval.upperWitnesses, interval.lowerWitnesses].map((witnesses, stage) => {
                    const buttons = witnesses.map((witness) => {
                      const card = cell.preflight.cards[witness.rank];
                      const batch = card.batches[witness.batch - 1];
                      return (
                        <button
                          key={`${card.rank}-${batch.batch}`}
                          type="button"
                          data-testid={`jw-capacity-card-${window}-${batch.batch}-${card.rank}`}
                          {...accountData(window, card, batch)}
                          onClick={() => open(window, card.rank, batch.batch)}
                        >
                          R{card.rank} · {batchTitle(batch.batch)} · {bytes(batch.demand)} ·{" "}
                          {fitLabel(card.capacity, batch.demand)}
                        </button>
                      );
                    });
                    return (
                      <td key={stage}>
                        <div className="jw-controls">
                          {buttons[0]}
                          {buttons.length > 1 && (
                            <details>
                              <summary>另 {buttons.length - 1} 个并列</summary>
                              <div className="jw-controls">{buttons.slice(1)}</div>
                            </details>
                          )}
                        </div>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {current && demand && request && (
        <section
          className="jw-account"
          ref={accountRoot}
          tabIndex={-1}
          aria-label="批内行字节账"
          data-testid="jw-capacity-account"
          {...accountData(current.window, demand, request)}
        >
          <h4>
            窗口 {current.window} · {batchTitle(request.batch)} · R{demand.rank} / S{demand.stage} G
            {demand.group} J{demand.lane}
          </h4>
          <p>
            批内行 {batchList([batchesFor(result.source, current.window)[request.batch - 1]])}。
            常驻 {bytes(demand.resident)}，容量 {bytes(demand.capacity)}，常驻后余额{" "}
            {bytes(demand.capacity - demand.resident)}。 批需求 {bytes(request.demand)}，最大批需求{" "}
            {bytes(demand.required)}，{fitLabel(demand.capacity, request.demand)}。
          </p>
          {request.rows.length ? (
            <ul>
              {result.source.rows.flatMap((row, index) =>
                request.rows.includes(row.id) ? (
                  <li key={row.id}>
                    第 {index + 1} 行 {row.id} · G{row.home} · 输入 {row.input} / 输出 {row.output}{" "}
                    · 增量 {bytes(8 * (row.input + row.output) * demand.layers + 48)}
                  </li>
                ) : (
                  []
                ),
              )}
            </ul>
          ) : (
            <p>该批无本组行，仅计常驻。</p>
          )}
        </section>
      )}
      <div className="jw-controls">
        <strong>窗口 {selected.window} · 逐卡预检需求与运行账</strong>
        <button
          type="button"
          data-testid="jw-show-limiting"
          onClick={() => open(selected.window, choice.rank, choice.limitingBatches[0])}
        >
          定位容量余量最小的卡
        </button>
      </div>
      <div className="jw-scroll" tabIndex={0} role="region" aria-label="选定窗口逐卡账">
        <table>
          <thead>
            <tr>
              {[
                "物理卡 / 阶段",
                "常驻",
                "常驻后余额",
                "最大需求",
                "缺口",
                "实际峰值",
                "已释放 / 终态",
                "逐批需求",
              ].map((label) => (
                <th key={label} scope="col">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {candidate.preflight.cards.map((card) => {
              const actual = run?.cards[card.rank];
              return (
                <tr key={card.rank}>
                  <th scope="row">
                    R{card.rank} · S{card.stage}
                    <small>
                      {actual?.node} / {actual?.gpu}
                    </small>
                  </th>
                  <td>{bytes(card.resident)}</td>
                  <td>{bytes(card.capacity - card.resident)}</td>
                  <td>{bytes(card.required)}</td>
                  <td>{bytes(card.gap)}</td>
                  <td>{actual ? bytes(actual.peak) : "—"}</td>
                  <td>
                    {actual
                      ? `${bytes(actual.released)} / ${bytes(actual.peak - actual.released)}`
                      : "—"}
                  </td>
                  <td>
                    <div className="jw-controls">
                      {card.batches.map((batch) => (
                        <button
                          key={batch.batch}
                          type="button"
                          onClick={() => open(selected.window, card.rank, batch.batch)}
                          title={`${bytes(batch.demand)} · ${fitLabel(card.capacity, batch.demand)}`}
                        >
                          {batchTitle(batch.batch)}
                          {batch.gap > 0 ? " · 缺" : ""}
                        </button>
                      ))}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
function deliveryPoint(run: TripleRun, item: Delivery): Observation | null {
  const event = run.events.findLastIndex(
    (entry) =>
      entry.stage === 1 &&
      entry.row === item.row &&
      entry.token === item.token &&
      entry.committed &&
      entry.end === item.step,
  );
  return event < 0 ? null : { event, delivery: item.step };
}

function DeliveryTable({
  run,
  source,
  open,
}: {
  run: TripleRun;
  source: TripleSource;
  open: (point: Observation, focus: HTMLElement) => void;
}) {
  const [onlyRow, setOnlyRow] = useState("");
  const selectedRow = source.rows.some((row) => row.id === onlyRow) ? onlyRow : "";
  const deliveries = run.deliveries.filter((item) => !selectedRow || item.row === selectedRow);
  return (
    <section className="jw-deliveries" data-testid="jw-deliveries" aria-label="交付表">
      <div className="jw-controls">
        <h4>位置交付账</h4>
        <label>
          行{" "}
          <select value={selectedRow} onChange={(event) => setOnlyRow(event.target.value)}>
            <option value="">全部</option>
            {source.rows.map((row) => (
              <option key={row.id} value={row.id}>
                {row.id}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div
        className="jw-scroll jw-delivery-scroll"
        tabIndex={0}
        role="region"
        aria-label="已交付位置"
      >
        <table>
          <thead>
            <tr>
              {["行", "批次", "位置", "交付步"].map((label) => (
                <th scope="col" key={label}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {deliveries.map((item) => {
              const batch =
                Math.floor(source.rows.findIndex((row) => row.id === item.row) / source.window) + 1;
              return (
                <tr
                  key={`${item.row}-${item.token}`}
                  data-row={item.row}
                  data-token={item.token}
                  data-batch={batch}
                  data-step={item.step}
                >
                  <th scope="row">{item.row}</th>
                  <td>{batch}</td>
                  <td>{item.token}</td>
                  <td>
                    <button
                      type="button"
                      onClick={(event) => {
                        const point = deliveryPoint(run, item);
                        if (point) open(point, event.currentTarget);
                      }}
                    >
                      {fmt(item.step)} 步
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!deliveries.length && <p>无交付。</p>}
      </div>
    </section>
  );
}

function Trace({
  source,
  run,
  initial,
  close,
}: {
  source: TripleSource;
  run: TripleRun;
  initial: Observation | null;
  close: () => void;
}) {
  const [point, setPoint] = useState(initial);
  const [row, setRow] = useState("");
  const [token, setToken] = useState(0);
  const [stage, setStage] = useState("");
  const [handoffRow, setHandoffRow] = useState("");
  const [layer, setLayer] = useState(0);
  const [page, setPage] = useState(0);
  const [history, setHistory] = useState<TraceLocation[]>([]);
  const detail = useRef<HTMLElement>(null);
  const action = useRef<"detail" | Restore | null>("detail");
  const evidence = useMemo(() => {
    const owners: number[] = [];
    const cohorts = tripleCohorts(source);
    const batchOf = new Map<string, number>();
    cohorts.forEach((cohort, index) => {
      for (const item of cohort) batchOf.set(item.id, index + 1);
    });
    const bounds: { start: number; end: number }[] = [];
    run.events.forEach((event, index) => {
      for (const packet of event.packets) owners[packet] ??= index;
      const batch = (batchOf.get(event.row) ?? 1) - 1;
      const end = Math.min(event.end, run.end ?? event.end);
      const old = bounds[batch];
      bounds[batch] = old
        ? { start: Math.min(old.start, event.start), end: Math.max(old.end, end) }
        : { start: event.start, end };
    });
    return { owners, cohorts, batchOf, bounds };
  }, [source, run]);
  const matching = useMemo(
    () =>
      run.events.flatMap((entry, index) =>
        (!row || row === entry.row) &&
        (!token || token === entry.token) &&
        (!stage || Number(stage) === entry.stage) &&
        (!layer || layer === entry.layer)
          ? [{ entry, index }]
          : [],
      ),
    [run, row, token, stage, layer],
  );

  useLayoutEffect(() => {
    const target = action.current;
    action.current = null;
    if (target === "detail") {
      detail.current?.focus({ preventScroll: true });
      detail.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    } else if (target) {
      restoreView(target);
    }
  }, [point]);

  function show(next: Observation) {
    action.current = "detail";
    setPoint(next);
  }

  function goBack() {
    const last = history.at(-1);
    if (!last) return;
    action.current = last.restore;
    setHistory(history.slice(0, -1));
    setPoint(last.point);
    setRow(last.row);
    setToken(last.token);
    setStage(last.stage);
    setLayer(last.layer);
    setHandoffRow(last.handoffRow);
    setPage(last.page);
  }

  const event = point ? run.events[point.event] : undefined;
  const packetIndex = point?.packet ?? event?.packets[0];
  const packet = packetIndex === undefined ? undefined : run.packets[packetIndex];
  const batch = event ? evidence.batchOf.get(event.row) : undefined;
  const end = run.end ?? 0;
  const step =
    point?.delivery ??
    (packet ? Math.min(packet.end, end) : event ? Math.min(event.end, end) : undefined);
  const pageSize = 8;
  const rows = row ? source.rows.filter((item) => item.id === row) : source.rows;
  const positions = Math.max(...rows.map((item) => item.output));
  const previous = packet?.previous == null ? undefined : evidence.owners[packet.previous];
  const handoff = handoffRow
    ? run.events.findIndex((entry) => entry.phase === "handoff" && entry.row === handoffRow)
    : -1;

  return (
    <section
      className="jw-box jw-trace"
      data-testid="jw-trace"
      data-cut={source.cut}
      data-window={source.window}
      data-column={run.column}
      aria-label="所选坐标运行追踪"
      onKeyDown={(e) => {
        if (!e.nativeEvent.isComposing && e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
      }}
    >
      <div className="jw-controls">
        <h3>
          {columns[run.column]} {pointName(source)} · 阶段与数据包
        </h3>
        <button type="button" data-testid="jw-trace-back" onClick={close}>
          返回联合搜索（Esc）
        </button>
      </div>
      <p>
        S0 层 1–{source.cut} · S1 层 {source.cut + 1}–{source.layers}。{statuses[run.status]} ·
        故障步 {fmt(source.fault)} · 结算步 {fmt(run.end)}。
      </p>
      <section
        className="jw-account"
        ref={detail}
        tabIndex={-1}
        aria-label="事件详情"
        data-testid="jw-trace-detail"
        data-row={event?.row}
        data-token={event?.token}
        data-layer={event?.layer}
        data-batch={batch}
        data-step={step}
        data-event={point?.event}
        data-packet={packetIndex}
        data-stage={event?.stage}
        data-phase={event?.phase}
        data-committed={event?.committed}
      >
        <div className="jw-controls">
          <h4>
            {event
              ? `${point?.delivery === undefined ? phases[event.phase] : "交付"} · 批 ${batch} · ${event.row} 第 ${event.token} 位置 · S${event.stage} 第 ${event.layer} 层 · ${fmt(step ?? null)} 步`
              : "无事件可以观察"}
          </h4>
          <button type="button" data-testid="jw-return" disabled={!history.length} onClick={goBack}>
            返回上个观察点
          </button>
        </div>
        {point && event && (
          <>
            <p>
              阶段区间 [{fmt(event.start)}, {fmt(event.end)}) 步 ·{" "}
              {event.committed ? "已提交" : "未提交"}
            </p>
            {event.packets.length > 0 && (
              <div className="jw-controls" aria-label="阶段数据包">
                {event.packets.map((index) => (
                  <button
                    type="button"
                    key={index}
                    aria-pressed={index === packetIndex}
                    onClick={() => setPoint({ event: point.event, packet: index })}
                  >
                    #{index} · R{run.packets[index].from} → R{run.packets[index].to}
                  </button>
                ))}
              </div>
            )}
            {packet && (
              <div
                data-testid="jw-packet"
                data-packet={packetIndex}
                data-ready={packet.ready}
                data-start={packet.start}
                data-end={packet.end}
                data-bytes={packet.bytes}
                data-sent={packet.sent}
                data-previous={packet.previous ?? undefined}
                data-from={packet.from}
                data-to={packet.to}
                data-direction={packet.direction}
              >
                <Facts
                  items={[
                    [
                      "包 / 物理方向",
                      `#${packetIndex} · R${packet.from} → R${packet.to} · ${packet.direction}`,
                    ],
                    [
                      "就绪 / 开始 / 计划结束",
                      `${fmt(packet.ready)} / ${fmt(packet.start)} / ${fmt(packet.end)} 步`,
                    ],
                    ["方向排队", `${fmt(packet.start - packet.ready)} 步`],
                    ["计划 / 结算实发", `${bytes(packet.bytes)} / ${bytes(packet.sent)}`],
                    [
                      "整包到达",
                      packet.end <= end && packet.sent === packet.bytes ? "已到达" : "未到达",
                    ],
                    ...(packet.block === null
                      ? []
                      : [
                          [
                            "TP 分块 / 来源通道",
                            `#${packet.block} / ${packet.sources.map((lane) => `J${lane}`).join("、")}`,
                          ] as [string, ReactNode],
                        ]),
                    ...(packet.tickets.length === 0
                      ? []
                      : [
                          ["EP 票据", packet.tickets.map((ticket) => `#${ticket}`).join("、")] as [
                            string,
                            ReactNode,
                          ],
                        ]),
                  ]}
                />
                <button
                  type="button"
                  data-testid="jw-previous-packet"
                  disabled={previous === undefined}
                  onClick={(e) => {
                    if (previous === undefined || packet.previous === null) return;
                    const restore = remember(e.currentTarget);
                    setHistory((old) => [
                      ...old,
                      { point, restore, row, token, stage, layer, handoffRow, page },
                    ]);
                    show({ event: previous, packet: packet.previous });
                  }}
                >
                  {previous === undefined ? "同向链路无前包" : `查看同向前包 #${packet.previous}`}
                </button>
              </div>
            )}
          </>
        )}
      </section>
      <div className="jw-controls">
        <label>
          交接行{" "}
          <select
            data-testid="jw-handoff-row"
            value={handoffRow}
            onChange={(e) => setHandoffRow(e.target.value)}
          >
            <option value="">请选择</option>
            {source.rows.map((row) => (
              <option key={row.id}>{row.id}</option>
            ))}
          </select>
        </label>
        <button
          type="button"
          data-testid="jw-find-handoff"
          disabled={handoff < 0}
          title={handoff < 0 ? "请选择有交接事件的行" : undefined}
          onClick={() => show({ event: handoff })}
        >
          定位该行交接
        </button>
      </div>
      <div className="jw-controls" aria-label="筛选阶段与数据包">
        <label>
          行{" "}
          <select
            data-testid="jw-trace-row"
            value={row}
            onChange={(e) => {
              setRow(e.target.value);
              setToken(0);
              setPage(0);
            }}
          >
            <option value="">全部</option>
            {source.rows.map((row) => (
              <option key={row.id}>{row.id}</option>
            ))}
          </select>
        </label>
        <label>
          位置{" "}
          <select
            data-testid="jw-trace-token"
            value={token}
            onChange={(e) => {
              setToken(Number(e.target.value));
              setPage(0);
            }}
          >
            <option value={0}>全部</option>
            {Array.from({ length: positions }, (_, index) => (
              <option key={index + 1}>{index + 1}</option>
            ))}
          </select>
        </label>
        <label>
          段{" "}
          <select
            value={stage}
            onChange={(e) => {
              setStage(e.target.value);
              setPage(0);
            }}
          >
            <option value="">全部</option>
            <option value="0">S0</option>
            <option value="1">S1</option>
          </select>
        </label>
        <label>
          全局层{" "}
          <select
            data-testid="jw-trace-layer"
            value={layer}
            onChange={(e) => {
              setLayer(Number(e.target.value));
              setPage(0);
            }}
          >
            <option value={0}>全部</option>
            {Array.from({ length: source.layers }, (_, index) => (
              <option key={index + 1}>{index + 1}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="jw-controls" data-testid="jw-trace-events">
        {matching.slice(page * pageSize, (page + 1) * pageSize).map(({ entry, index }) => (
          <button
            type="button"
            key={index}
            aria-pressed={point?.event === index}
            onClick={() => show({ event: index })}
          >
            {entry.row}/{entry.token} · S{entry.stage} 层 {entry.layer} · {phases[entry.phase]} ·{" "}
            {fmt(entry.start)}–{fmt(entry.end)} 步
          </button>
        ))}
        {!matching.length && <p>无匹配事件。</p>}
      </div>
      {matching.length > pageSize && (
        <div className="jw-controls">
          <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>
            上一页事件
          </button>
          <small>
            {page + 1} / {Math.ceil(matching.length / pageSize)} 页
          </small>
          <button
            type="button"
            disabled={(page + 1) * pageSize >= matching.length}
            onClick={() => setPage(page + 1)}
          >
            下一页事件
          </button>
        </div>
      )}
      <section aria-label="批次边界">
        <h4>批间边界</h4>
        <div className="jw-controls">
          {evidence.cohorts.map((cohort, index) => {
            const bound = evidence.bounds[index];
            const first = run.events.findIndex(
              (event) => evidence.batchOf.get(event.row) === index + 1,
            );
            return (
              <button
                key={index}
                type="button"
                disabled={first < 0}
                onClick={() => show({ event: first })}
              >
                批 {index + 1} · {batchList([cohort])} ·{" "}
                {bound ? `${fmt(bound.start)}–${fmt(bound.end)} 步` : "未开始"}
              </button>
            );
          })}
        </div>
      </section>
    </section>
  );
}

function Recommendation({
  result,
  decision,
  preference,
  columnIndex,
  locate,
}: Pick<Props, "result" | "preference"> & {
  decision: Decision;
  columnIndex: number;
  locate: (coordinate: Coordinate) => void;
}) {
  const pick = decision.recommended;
  const recommended = pick && result.candidates[cutIndex(result, pick)].runs[columnIndex];
  return (
    <div
      className="jw-controls jw-recommendation"
      data-testid="jw-detail-recommendation"
      data-cut={pick?.cut}
      data-window={pick?.window}
      data-time={recommended?.end ?? undefined}
      data-peak={recommended?.peak}
    >
      {recommended && pick ? (
        <>
          <strong>推荐 {pointName(pick)}</strong>
          <span>
            {runEndLabel(recommended)} · {bytes(recommended.peak)} ·{" "}
            {preference.strategy === "fastest"
              ? "先比较耗时，再比较峰值"
              : "先比较峰值，再比较耗时"}
          </span>
          {preference.peakLimit !== null && <span>上限 {bytes(preference.peakLimit)}</span>}
          <button type="button" data-testid="jw-recommendation-select" onClick={() => locate(pick)}>
            定位推荐
          </button>
        </>
      ) : decision.minimumPeak === null ? (
        <strong>无完整交付</strong>
      ) : (
        <strong>
          没有满足上限的方案。最低可达 {bytes(decision.minimumPeak)}，超出{" "}
          {bytes(decision.minimumPeak - (preference.peakLimit ?? 0))}。
        </strong>
      )}
    </div>
  );
}

function CoordinateDetail({
  result,
  preference,
  selected,
  candidate,
  summary,
  decision,
  columnIndex,
  locate,
  run,
  source,
  detailError,
  open,
}: Omit<Props, "onSelect"> & {
  candidate: Candidate;
  summary: CutRunSummary;
  decision: Decision;
  columnIndex: number;
  locate: (coordinate: Coordinate) => void;
  run: TripleRun | undefined;
  source: TripleSource | undefined;
  detailError: string | undefined;
  open: (point: Observation | null, focus: HTMLElement) => void;
}) {
  const rank = decision.ranks[cutIndex(result, selected)];
  const witness = rank.witness;
  const witnessRun = witness && result.candidates[cutIndex(result, witness)].runs[columnIndex];
  const peakGap = witnessRun && summary.peak - witnessRun.peak;
  const timeGap = witnessRun && (summary.end ?? 0) - (witnessRun.end ?? 0);
  const firstHandoff = run?.events.findIndex((event) => event.phase === "handoff") ?? -1;
  let previous: Observation | null = null;
  if (run) {
    for (const [index, event] of run.events.entries()) {
      if (event.phase !== "handoff") continue;
      const packet = event.packets.find((id) => run.packets[id].previous !== null);
      if (packet !== undefined) {
        previous = { event: index, packet };
        break;
      }
    }
  }
  const lastDelivery = run?.deliveries.at(-1);
  const last = run && lastDelivery ? deliveryPoint(run, lastDelivery) : null;
  const lastObserved = run?.events.findLastIndex((event) => !event.committed) ?? -1;
  const eligible =
    summary.status === "completed" &&
    (preference.peakLimit === null || summary.peak <= preference.peakLimit);
  return (
    <section
      className="jw-box"
      data-testid="jw-detail"
      data-cut={selected.cut}
      data-window={selected.window}
      data-column={preference.column}
      data-time={runTime(summary) ?? undefined}
      data-peak={summary.peak}
      aria-label="所选坐标详情"
    >
      <h3>
        所选 {pointName(selected)} · {columns[preference.column]} · {statuses[summary.status]}
      </h3>
      <Recommendation
        result={result}
        preference={preference}
        decision={decision}
        columnIndex={columnIndex}
        locate={locate}
      />
      {witness && witnessRun && (
        <div
          className="jw-controls jw-witness"
          data-testid="jw-witness"
          data-cut={witness.cut}
          data-window={witness.window}
          data-time-gap={timeGap}
          data-peak-gap={peakGap}
        >
          <strong>
            支配见证 {pointName(witness)} · {runEndLabel(witnessRun)} · {bytes(witnessRun.peak)}
          </strong>
          <span>
            所选{timeGap ? `多用 ${fmt(timeGap)} 步` : "耗时相同"}，
            {peakGap ? `多用 ${bytes(peakGap)}` : "峰值相同"}。
          </span>
          <button type="button" data-testid="jw-witness-select" onClick={() => locate(witness)}>
            定位见证
          </button>
        </div>
      )}
      <Facts
        items={[
          ["容量", candidate.preflight.capacityFeasible ? "硬件容量可行" : "硬件容量不足"],
          [
            "交付 / 推荐资格",
            `${summary.delivered} / ${summary.expectedDeliveries} · ${eligible ? "满足推荐条件" : summary.status !== "completed" ? "未完整交付" : "超出推荐上限"}`,
          ],
          ["完工或截断", runEndLabel(summary)],
          ["时间 / 峰值名次", `${fmt(rank.time)} / ${fmt(rank.peak)}`],
          [
            "实际单卡峰值",
            `${bytes(summary.peak)}${summary.peakCards.length ? ` · ${summary.peakCards.map((rank) => `R${rank}`).join("、")}` : ""}`,
          ],
          ["S0 / S1 忙步", summary.busy.map(fmt).join(" / ")],
          ["S0 / S1 气泡", summary.bubble.map(fmt).join(" / ")],
          ["总方向排队", `${fmt(summary.queued)} 步`],
          [
            "TP / EP / PP 实发",
            `${fmt(summary.tpBytes)} / ${fmt(summary.epBytes)} / ${fmt(summary.ppBytes)} B`,
          ],
        ]}
      />
      {summary.blockers.length > 0 && (
        <ul data-testid="jw-blockers">
          {summary.blockers.map((blocker) => (
            <li key={blocker}>{blockerLabel(blocker)}</li>
          ))}
        </ul>
      )}
      {detailError && (
        <p role="alert" data-testid="jw-detail-error">
          所选坐标摘要复核失败。{detailError}
        </p>
      )}
      <div className="jw-controls">
        <button
          type="button"
          data-testid="jw-open-trace"
          disabled={!run?.events.length}
          title={!run?.events.length ? "该结果未启动可追踪事件" : undefined}
          onClick={(e) => open({ event: 0 }, e.currentTarget)}
        >
          打开只读追踪
        </button>
        <button
          type="button"
          data-testid="jw-show-handoff"
          disabled={firstHandoff < 0}
          title={firstHandoff < 0 ? "该结果未启动交接" : undefined}
          onClick={(e) => open({ event: firstHandoff }, e.currentTarget)}
        >
          首次交接
        </button>
        <button
          type="button"
          data-testid="jw-show-previous"
          disabled={!previous}
          title={!previous ? "该结果无带前包的交接" : undefined}
          onClick={(e) => previous && open(previous, e.currentTarget)}
        >
          交接的同向前包
        </button>
        <button
          type="button"
          data-testid="jw-show-last"
          disabled={!last}
          title={!last ? "该结果没有交付" : undefined}
          onClick={(e) => last && open(last, e.currentTarget)}
        >
          末次交付
        </button>
        {summary.status === "interrupted" && (
          <button
            type="button"
            data-testid="jw-show-fault"
            disabled={lastObserved < 0}
            title={lastObserved < 0 ? "故障前无未提交事件" : undefined}
            onClick={(e) => open({ event: lastObserved }, e.currentTarget)}
          >
            故障前未提交事件
          </button>
        )}
      </div>
      {run && source && <DeliveryTable run={run} source={source} open={open} />}
    </section>
  );
}

export function CutWindowResults({ result, preference, selected, onSelect }: Props) {
  const root = useRef<HTMLElement>(null);
  const returning = useRef<Restore | null>(null);
  const nextCell = useRef<Coordinate | null>(null);
  const [trace, setTrace] = useState<
    (TraceSession & { result: CutWindowResult; column: Column; selected: Coordinate }) | null
  >(null);
  const activeTrace =
    trace?.result === result &&
    trace.column === preference.column &&
    equal(trace.selected, selected)
      ? trace
      : null;
  const columnIndex = tripleColumns.indexOf(preference.column);
  const decision = useMemo(() => decideCutWindow(result, preference), [result, preference]);
  const candidate = result.candidates[cutIndex(result, selected)];
  const verified = useMemo(() => {
    try {
      return {
        comparison: detailForWindow(result, { cut: selected.cut, window: selected.window }),
      };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }, [result, selected.cut, selected.window]);
  const run = verified.comparison?.runs[columnIndex];

  useLayoutEffect(() => {
    if (trace && !activeTrace) setTrace(null);
    if (!activeTrace && returning.current) {
      restoreView(returning.current);
      returning.current = null;
    }
    if (nextCell.current && !activeTrace) {
      const cell = root.current?.querySelector<HTMLButtonElement>(
        `[data-testid="jw-cell-${keyOf(nextCell.current)}"]`,
      );
      nextCell.current = null;
      cell?.focus({ preventScroll: true });
      cell?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  });

  function locate(coordinate: Coordinate) {
    const cell = root.current?.querySelector<HTMLButtonElement>(
      `[data-testid="jw-cell-${keyOf(coordinate)}"]`,
    );
    if (equal(selected, coordinate)) {
      cell?.focus({ preventScroll: true });
      cell?.scrollIntoView({ block: "nearest", inline: "nearest" });
    } else {
      nextCell.current = coordinate;
      onSelect({ cut: coordinate.cut, window: coordinate.window });
    }
  }

  function open(point: Observation | null, focus: HTMLElement) {
    if (!run || !point) return;
    setTrace({ result, column: preference.column, selected, point, restore: remember(focus) });
  }

  if (!candidate) return null;
  return (
    <section
      ref={root}
      className="jw-results"
      data-testid="jw-results"
      data-column={preference.column}
      data-cut={selected.cut}
      data-window={selected.window}
      aria-label="联合搜索结果"
    >
      <div className="jw-results-view" hidden={!!activeTrace}>
        <Matrix
          result={result}
          preference={preference}
          selected={selected}
          onSelect={onSelect}
          columnIndex={columnIndex}
          decision={decision}
        />
        <CoordinateDetail
          result={result}
          preference={preference}
          selected={selected}
          candidate={candidate}
          summary={candidate.runs[columnIndex]}
          decision={decision}
          columnIndex={columnIndex}
          locate={locate}
          run={run}
          source={verified.comparison?.source}
          detailError={verified.error}
          open={open}
        />
        <Delta result={result} selected={selected} column={preference.column} />
        <Capacity
          result={result}
          selected={selected}
          candidate={candidate}
          run={run}
          selectWindow={(window) => locate({ cut: selected.cut, window })}
        />
        <Rankings
          result={result}
          selected={selected}
          decision={decision}
          columnIndex={columnIndex}
          locate={locate}
        />
      </div>
      {activeTrace && verified.comparison && run && (
        <Trace
          source={verified.comparison.source}
          run={run}
          initial={activeTrace.point}
          close={() => {
            returning.current = activeTrace.restore;
            setTrace(null);
          }}
        />
      )}
    </section>
  );
}
