import { useEffect, useMemo, useRef, useState } from "react";
import {
  type CutSearchControl,
  type CutSearchResult,
  capacityInterval,
  cutDelta,
  cutEvidence,
  detailForCut,
  searchCutsAsync,
  sourceDifferences,
} from "../src/cut-search.ts";
import {
  type CutSearchExample,
  cutSearchExample,
  cutSearchExamples,
} from "../src/cut-search-examples.ts";
import {
  type CutSearchArchive,
  type CutSearchRecord,
  createCutSearchRecord,
  verifyCutSearchRecordAsync,
} from "../src/cut-search-record.ts";
import { encodeExperiment, type Experiment } from "../src/experiment.ts";
import { projectLimit } from "../src/project-file.ts";
import type { TripleRecord } from "../src/triple-record.ts";
import { type TripleColumn, type TripleSource, tripleColumns } from "../src/triple-types.ts";
import { TripleResults } from "./triple-results.tsx";
import "./cut-search-panel.css";

const columnNames: Record<TripleColumn, string> = {
  serial: "独立串行",
  pipeline: "独立流水",
  shared: "共享流水",
};
const statusNames = { completed: "已完成", blocked: "预检阻断", interrupted: "故障截断" } as const;
const fmt = (value: number) => value.toLocaleString("en-US");

type Props = {
  scene: "A" | "B";
  identity: string;
  project: Experiment;
  includeTrace: boolean;
  composing: boolean;
  tripleRecords: TripleRecord[];
  draftSignature: string;
  readDraft: () => TripleSource;
  attempt: (action: () => void) => void;
  ask: (text: string, apply: () => void) => void;
  previewSource: (source: TripleSource, title: string) => void;
  applyCut: (cut: number) => void;
  update: (archive: CutSearchArchive | undefined) => void;
  setStatus: (status: string) => void;
};

export function CutSearchPanel(p: Props) {
  const archive: CutSearchArchive = p.project.cutSearch ?? { version: 1, records: [] };
  const [fixture, setFixture] = useState<CutSearchExample>("CS01");
  const [result, setResult] = useState<CutSearchResult>();
  const [resultSignature, setResultSignature] = useState("");
  const [column, setColumn] = useState<TripleColumn>("pipeline");
  const [selected, setSelected] = useState<number | null>(null);
  const [onlyCompleted, setOnlyCompleted] = useState(false);
  const [sortByRank, setSortByRank] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number; current: number | null }>();
  const [searching, setSearching] = useState(false);
  const [name, setName] = useState("切点搜索");
  const [evidenceKind, setEvidenceKind] = useState<string>("");
  const [traceCut, setTraceCut] = useState<number | null>(null);
  const [checks, setChecks] = useState(new Map<string, string>());
  const [searchError, setSearchError] = useState("");
  const [verifying, setVerifying] = useState("");
  const [selectedRecord, setSelectedRecord] = useState("");
  const control = useRef<CutSearchControl>({ cancelled: false });
  const verifyControl = useRef<CutSearchControl>({ cancelled: false });
  const generation = useRef(0);
  // Identity of the current project/scene/draft (cut included). A late
  // search or verify result whose identity no longer matches is discarded
  // so it can never overwrite the previous complete result or history.
  const identity = `${p.identity}:${p.draftSignature}`;
  const latest = useRef({ identity, scene: p.scene, draftSignature: p.draftSignature, result, stale: false, archive });
  latest.current = { identity, scene: p.scene, draftSignature: p.draftSignature, result, stale: Boolean(result) && resultSignature !== p.draftSignature, archive };
  const tableWrap = useRef<HTMLDivElement>(null);
  const savedView = useRef<{ scrollTop: number; scrollLeft: number; focus: string }>();

  const stale = Boolean(result) && resultSignature !== p.draftSignature;
  const ranking = result?.columns.find((entry) => entry.column === column);
  const record = archive.records.find((entry) => entry.id === selectedRecord) ?? archive.records[0];

  useEffect(
    () => () => {
      control.current.cancelled = true;
      verifyControl.current.cancelled = true;
      generation.current++;
    },
    [],
  );
  const seenIdentity = useRef(identity);
  useEffect(() => {
    if (seenIdentity.current === identity) return;
    seenIdentity.current = identity;
    // Draft, source, scene or project changed: invalidate in-flight work.
    control.current.cancelled = true;
    verifyControl.current.cancelled = true;
    generation.current++;
    setSearching(false);
    setProgress(undefined);
    setVerifying("");
  }, [identity]);

  const draftInterval = useMemo(() => {
    try {
      const source = p.readDraft();
      return { source, interval: capacityInterval(source) };
    } catch {
      return null;
    }
    // draftSignature changes exactly when the draft (cut included) changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.draftSignature]);

  const visibleCandidates = useMemo(() => {
    if (!result || !ranking) return [];
    const rows = result.candidates.filter(
      (candidate) =>
        !onlyCompleted ||
        candidate.runs.find((run) => run.column === column)?.status === "completed",
    );
    if (!sortByRank) return rows;
    return [...rows].sort((a, b) => {
      const rankA = ranking.ranks[a.cut] ?? Number.MAX_SAFE_INTEGER;
      const rankB = ranking.ranks[b.cut] ?? Number.MAX_SAFE_INTEGER;
      return rankA - rankB || a.cut - b.cut;
    });
  }, [result, ranking, onlyCompleted, sortByRank, column]);

  const selectedCandidate = result?.candidates.find((candidate) => candidate.cut === selected);
  const baselineCandidate = result?.candidates.find((candidate) => candidate.cut === result.baseline);
  const selectedRun = selectedCandidate?.runs.find((run) => run.column === column);
  const baselineRun = baselineCandidate?.runs.find((run) => run.column === column);
  const delta =
    baselineRun && selectedRun ? cutDelta(baselineRun, selectedRun) : null;

  const applyDiffs = useMemo(() => {
    if (!result) return [];
    try {
      return sourceDifferences(result.source, p.readDraft(), true);
    } catch {
      return ["当前草稿不是合法来源"];
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result, p.draftSignature]);
  const canApply = Boolean(
    result && !stale && selectedRun?.status === "completed" && applyDiffs.length === 0,
  );

  function runSearch() {
    const source = p.readDraft();
    const signature = p.draftSignature;
    const ticket = ++generation.current;
    const mineIdentity = identity;
    control.current = { cancelled: false };
    const mine = control.current;
    setSearching(true);
    setSearchError("");
    setProgress({ done: 0, total: source.layers - 1, current: 1 });
    p.setStatus(`切点搜索运行中 · 共 ${source.layers - 1} 个候选。`);
    void searchCutsAsync(source, mine, (next) => {
      if (generation.current === ticket) setProgress(next);
    })
      .then((found) => {
        if (generation.current !== ticket) return;
        setSearching(false);
        setProgress(undefined);
        if (latest.current.identity !== mineIdentity) {
          p.setStatus("来源已变更，迟到的搜索结果已丢弃，保留上次完整结果。");
          return;
        }
        if (!found) {
          p.setStatus("切点搜索已取消，未保留半张表。");
          return;
        }
        setResult(found);
        setResultSignature(signature);
        setColumn("pipeline");
        setOnlyCompleted(false);
        setSortByRank(false);
        setEvidenceKind("");
        setTraceCut(null);
        const pipeline = found.columns[1];
        setSelected(pipeline.defaultSelected ?? found.baseline);
        p.setStatus(
          found.candidates.length === 1
            ? "搜索完成 · 仅一个合法切点。"
            : `搜索完成 · ${found.candidates.length} 个候选、${found.candidates.length * 3} 列结果。`,
        );
      })
      .catch((error: unknown) => {
        if (generation.current !== ticket) return;
        setSearching(false);
        setProgress(undefined);
        const message = error instanceof Error ? error.message : String(error);
        setSearchError(message);
        p.setStatus(`切点搜索失败：${message}（保留上次完整结果）`);
      });
  }

  function cancelSearch() {
    control.current.cancelled = true;
    generation.current++;
    setSearching(false);
    setProgress(undefined);
    p.setStatus("切点搜索已取消，未保留半张表。");
  }

  function openTrace(cut: number, focusTestId: string) {
    if (!result) return;
    savedView.current = {
      scrollTop: tableWrap.current?.scrollTop ?? 0,
      scrollLeft: tableWrap.current?.scrollLeft ?? 0,
      focus: focusTestId,
    };
    // Recompute and verify against the search summary before tracing.
    detailForCut(result, cut);
    setTraceCut(cut);
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>('[data-testid="cs-trace-back"]')?.focus(),
    );
  }

  function closeTrace() {
    setTraceCut(null);
    const saved = savedView.current;
    requestAnimationFrame(() => {
      if (tableWrap.current && saved) {
        tableWrap.current.scrollTop = saved.scrollTop;
        tableWrap.current.scrollLeft = saved.scrollLeft;
      }
      if (saved)
        document
          .querySelector<HTMLElement>(`[data-testid="${saved.focus}"]`)
          ?.focus({ preventScroll: true });
    });
  }

  function applySelected() {
    if (!result || !selectedCandidate || !selectedRun || !baselineRun) return;
    if (selectedCandidate.cut === result.baseline) {
      p.setStatus("所选切点与当前基准相同，无需更改。");
      return;
    }
    const layers = result.source.layers;
    const target = selectedCandidate.cut;
    const searched = result;
    const searchedColumn = column;
    p.ask(
      [
        `应用所选切点？仅更新场景 ${p.scene} 草稿的 cut，不改布局、不运行、不保存。`,
        `基准切点 ${result.baseline}（S0 层 1–${result.baseline} · S1 层 ${result.baseline + 1}–${layers}）${baselineRun.end === null ? " · 未完成" : ` · ${columnNames[column]} ${fmt(baselineRun.end)} 步`} · 最大单卡峰值 ${fmt(baselineRun.peak)} B`,
        `目标切点 ${selectedCandidate.cut}（S0 层 1–${selectedCandidate.cut} · S1 层 ${selectedCandidate.cut + 1}–${layers}）· ${columnNames[column]} ${selectedRun.end === null ? "—" : fmt(selectedRun.end)} 步 · 最大单卡峰值 ${fmt(selectedRun.peak)} B`,
      ].join("\n"),
      () => {
        // Re-check at confirm time: same scene, same search, not stale,
        // normalised draft identical apart from cut, baseline unchanged,
        // and the selected run still completed in its column.
        const now = latest.current;
        let diffs: string[] = [];
        let draftCut: number | null = null;
        try {
          const draft = p.readDraft();
          draftCut = draft.cut;
          diffs = sourceDifferences(searched.source, draft, true);
        } catch {
          diffs = ["当前草稿不是合法来源"];
        }
        const runNow = searched.candidates
          .find((candidate) => candidate.cut === target)
          ?.runs.find((run) => run.column === searchedColumn);
        if (
          now.scene !== p.scene ||
          now.result !== searched ||
          now.stale ||
          diffs.length > 0 ||
          draftCut !== searched.baseline ||
          runNow?.status !== "completed"
        ) {
          p.setStatus(
            `应用已取消：确认时场景/来源/所选状态已变化${diffs.length ? `（${diffs.join("；")}）` : ""}，草稿未修改。`,
          );
          return;
        }
        p.applyCut(target);
      },
    );
  }

  function persist(next: CutSearchArchive, prompt: string, after?: () => void) {
    const cutSearch = next.records.length ? next : undefined;
    const encoded = encodeExperiment({ ...p.project, cutSearch }, p.includeTrace);
    const bytes = new TextEncoder().encode(encoded).length;
    p.ask(
      `${prompt}\n预计 ${fmt(bytes)} / ${fmt(projectLimit)} UTF-8 B · v${JSON.parse(encoded).schemaVersion}`,
      () => {
        p.update(cutSearch);
        after?.();
        p.setStatus("已更新工程，请保存到本地文件。");
      },
    );
  }

  function saveRecord() {
    if (!result || stale) return;
    if (archive.records.length >= 2)
      throw Error("已达 2 条切点搜索上限。删除一条后可继续收录。");
    const entry = createCutSearchRecord(crypto.randomUUID(), name, p.scene, result);
    persist(
      { version: 1, records: [...archive.records, entry] },
      `收录完整搜索「${entry.name}」？将冻结来源与 ${result.candidates.length} 个切点的三列摘要。`,
      () => setSelectedRecord(entry.id),
    );
  }

  function verify(entry: CutSearchRecord) {
    const frozen = JSON.stringify(entry);
    verifyControl.current = { cancelled: false };
    const mine = verifyControl.current;
    setVerifying(entry.id);
    setChecks((old) => new Map(old).set(entry.id, "复算中…"));
    void verifyCutSearchRecordAsync(entry, mine).then((outcome) => {
      setVerifying((current) => (current === entry.id ? "" : current));
      const current = latest.current.archive.records.find((item) => item.id === entry.id);
      if (!current || JSON.stringify(current) !== frozen) {
        p.setStatus("历史记录已替换，迟到的复算结果已丢弃，原记录不变。");
        return;
      }
      const check =
        outcome.outcome === "difference"
          ? `首个差异 · ${outcome.difference.path} · 存值 ${JSON.stringify(outcome.difference.stored)} · 重算 ${JSON.stringify(outcome.difference.recomputed)}（切点 ${outcome.difference.cut} · ${columnNames[outcome.difference.column]}）`
          : outcome.outcome === "consistent"
            ? "复算一致"
            : outcome.outcome === "cancelled"
              ? "复算已取消 · 历史值未复核，原记录不变"
              : `复算失败：${outcome.error}（原记录不变）`;
      setChecks((old) => new Map(old).set(entry.id, check));
      p.setStatus(`复算${outcome.outcome === "consistent" ? "完成" : "结束"} · ${entry.name}`);
    });
  }

  const traceDetail = traceCut !== null && result ? detailForCut(result, traceCut) : null;
  const selectedEvidence =
    result && selectedCandidate
      ? cutEvidence(
          detailForCut(result, selectedCandidate.cut).comparison.runs.find(
            (run) => run.column === column,
          ) as never,
        )
      : null;

  return (
    <section aria-label="切点搜索" data-testid="cs-panel">
      <p>
        固定模型、请求、八张卡与链路，只改变两个流水段之间的切点，穷举全部合法切点并逐个完整排程。
        结论只对当前合成输入和所选比较列成立，不外推真实 GPU 吞吐。
      </p>
      <div className="tp-line te-controls">
        <label>
          CS 样例{" "}
          <select
            value={fixture}
            data-testid="cs-fixture"
            disabled={p.composing}
            onChange={(e) => setFixture(e.target.value as CutSearchExample)}
          >
            {cutSearchExamples.map((id) => (
              <option value={id} key={id}>
                {id}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          data-testid="cs-preview-fixture"
          disabled={p.composing}
          onClick={() =>
            p.attempt(() => p.previewSource(cutSearchExample(fixture), `${fixture} 切点样例`))
          }
        >
          预览样例
        </button>
        {(p.tripleRecords.length > 0 || archive.records.length > 0) && (
          <label>
            冻结来源{" "}
            <select
              data-testid="cs-frozen"
              defaultValue=""
              disabled={p.composing}
              onChange={(e) => {
                const [kind, id] = e.target.value.split(":");
                const source =
                  kind === "triple"
                    ? p.tripleRecords.find((entry) => entry.id === id)?.source
                    : archive.records.find((entry) => entry.id === id)?.source;
                if (source)
                  p.attempt(() => p.previewSource(source, `冻结来源 · ${id}`));
                e.target.value = "";
              }}
            >
              <option value="">选择后预览…</option>
              {p.tripleRecords.map((entry) => (
                <option value={`triple:${entry.id}`} key={`triple-${entry.id}`}>
                  三维比较 · {entry.name}
                </option>
              ))}
              {archive.records.map((entry) => (
                <option value={`search:${entry.id}`} key={`search-${entry.id}`}>
                  切点搜索 · {entry.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div className="tp-line te-controls">
        <button
          className="tp-action"
          type="button"
          data-testid="cs-run"
          disabled={p.composing || searching}
          onClick={() => p.attempt(runSearch)}
        >
          运行全部候选
        </button>
        {searching && (
          <button type="button" data-testid="cs-cancel" onClick={cancelSearch}>
            取消搜索
          </button>
        )}
        <span data-testid="cs-progress" role="status">
          {searching && progress
            ? `已完成 ${progress.done}/${progress.total} 个候选${progress.current ? ` · 正在计算切点 ${progress.current}` : ""}`
            : draftInterval
              ? `${draftInterval.source.layers} 层 · 基准切点 ${draftInterval.source.cut} · 候选 1…${draftInterval.source.layers - 1} · 容量可行区间 [${draftInterval.interval.lo}, ${draftInterval.interval.hi}]${draftInterval.interval.feasible.length ? `（${draftInterval.interval.feasible.join("、")}）` : "（空集）"}`
              : "当前草稿不合法，修正后可搜索。"}
        </span>
      </div>
      {searchError && (
        <p role="alert" data-testid="cs-error">
          <strong>切点搜索失败：{searchError}</strong>
        </p>
      )}
      {stale && (
        <p role="status" data-testid="cs-stale">
          <strong>旧搜索已过期：草稿已修改，不能直接应用或收录，请重新搜索。</strong>
        </p>
      )}
      {result && ranking && (
        <>
          <div className="tp-line te-controls" role="group" aria-label="比较列">
            {tripleColumns.map((name) => (
              <button
                type="button"
                key={name}
                data-testid={`cs-column-${name}`}
                aria-pressed={column === name}
                disabled={p.composing}
                onClick={() => setColumn(name)}
              >
                {columnNames[name]}
              </button>
            ))}
            <button
              type="button"
              data-testid="cs-sort-cut"
              aria-pressed={!sortByRank}
              onClick={() => setSortByRank(false)}
            >
              按切点还原
            </button>
            <button
              type="button"
              data-testid="cs-sort-rank"
              aria-pressed={sortByRank}
              onClick={() => setSortByRank(true)}
            >
              按名次排序
            </button>
            <button
              type="button"
              data-testid="cs-filter-completed"
              aria-pressed={onlyCompleted}
              onClick={() => setOnlyCompleted((value) => !value)}
            >
              {onlyCompleted ? "查看全部" : "只看完成"}
            </button>
          </div>
          <p data-testid="cs-summary" role="status">
            {columnNames[column]} · 完成 {ranking.completed} · 受阻 {ranking.blocked} · 中断{" "}
            {ranking.interrupted}（共 {result.candidates.length} 个切点）·{" "}
            {ranking.optimal.length
              ? `最优切点 ${ranking.optimal.join("、")}${ranking.optimal.length > 1 ? `（${ranking.optimal.length} 个并列）` : ""} · 最快 ${fmt(Math.min(...result.candidates.flatMap((c) => c.runs.filter((r) => r.column === column && r.end !== null).map((r) => r.end as number))))} 步`
              : "无完整交付，无推荐"}
            {" · "}容量可行区间 [{result.capacity.lo}, {result.capacity.hi}]
            {result.candidates.length === 1 ? " · 仅一个合法切点" : ""}
          </p>
          <div className="cs-table-wrap" ref={tableWrap} tabIndex={0} role="region" aria-label="切点候选表">
            <table className="tp-grid cs-table" data-testid="cs-table">
              <thead>
                <tr>
                  <th scope="col">切点</th>
                  <th scope="col">S0 / S1 层</th>
                  {tripleColumns.map((name) => (
                    <th scope="col" key={name}>
                      {columnNames[name]}
                    </th>
                  ))}
                  <th scope="col">名次（{columnNames[column]}）</th>
                  <th scope="col">相对基准</th>
                  <th scope="col">最大单卡峰值</th>
                  <th scope="col">标记</th>
                </tr>
              </thead>
              <tbody>
                {visibleCandidates.map((candidate) => {
                  const run = candidate.runs.find((entry) => entry.column === column);
                  const rank = ranking.ranks[candidate.cut];
                  const rowDelta =
                    baselineRun && run ? cutDelta(baselineRun, run) : null;
                  return (
                    <tr key={candidate.cut} data-cut={candidate.cut} aria-selected={selected === candidate.cut}>
                      <th scope="row">
                        <button
                          type="button"
                          data-testid={`cs-row-${candidate.cut}`}
                          aria-pressed={selected === candidate.cut}
                          onClick={() => setSelected(candidate.cut)}
                        >
                          切点 {candidate.cut}
                        </button>
                      </th>
                      <td>
                        1–{candidate.cut} / {candidate.cut + 1}–{result.source.layers}
                      </td>
                      {candidate.runs.map((entry) => (
                        <td key={entry.column}>
                          <data
                            data-testid={`cs-end-${candidate.cut}-${entry.column}`}
                            value={entry.end ?? ""}
                          >
                            {entry.end === null ? "—" : `${fmt(entry.end)} 步`}
                          </data>{" "}
                          {statusNames[entry.status]}
                        </td>
                      ))}
                      <td data-testid={`cs-rank-${candidate.cut}`}>
                        {rank === null || rank === undefined ? "无名次" : `第 ${rank} 名`}
                      </td>
                      <td>
                        {rowDelta?.kind === "compared"
                          ? rowDelta.saved >= 0
                            ? `节省 ${fmt(rowDelta.saved)} 步 · ${rowDelta.ratio.toFixed(2)} 倍`
                            : `慢 ${fmt(-rowDelta.saved)} 步 · ${rowDelta.ratio.toFixed(2)} 倍`
                          : rowDelta?.kind === "recovered"
                            ? "恢复完整交付"
                            : "—"}
                      </td>
                      <td>{run ? `${fmt(run.peak)} B` : "—"}</td>
                      <td>
                        {[
                          candidate.cut === result.baseline ? "基准" : "",
                          ranking.optimal.includes(candidate.cut)
                            ? ranking.optimal.length > 1
                              ? "并列最优"
                              : "最优"
                            : "",
                          candidate.preflight.capacityFeasible ? "" : "容量不可行",
                          candidate.preflight.handoff ? "" : "缺交接",
                        ]
                          .filter(Boolean)
                          .join(" · ") || "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {selectedCandidate && selectedRun && baselineRun && (
            <section aria-label="所选切点详情" data-testid="cs-detail">
              <h3>
                切点 {selectedCandidate.cut} · {columnNames[column]} · {statusNames[selectedRun.status]}
                {selectedRun.end !== null ? ` · ${fmt(selectedRun.end)} 步` : ""}
                {selectedRun.status === "interrupted"
                  ? `（截断于 ${fmt(selectedRun.end ?? 0)} 步，已交付 ${selectedRun.delivered}/${selectedRun.expectedDeliveries}）`
                  : ""}
              </h3>
              <p data-testid="cs-delta">
                {delta?.kind === "compared"
                  ? delta.saved >= 0
                    ? `相对基准节省 ${fmt(delta.saved)} 步 · ${delta.ratio.toFixed(2)} 倍`
                    : `相对基准慢 ${fmt(-delta.saved)} 步 · ${delta.ratio.toFixed(2)} 倍`
                  : delta?.kind === "recovered"
                    ? "恢复完整交付（基准未完成，无差值与比值）"
                    : "基准或所选未完成，无差值与比值"}
              </p>
              <div className="cs-table-wrap" tabIndex={0} role="region" aria-label="基准与所选对照">
                <table className="tp-grid cs-table">
                  <thead>
                    <tr>
                      <th scope="col">观察点</th>
                      <th scope="col">基准切点 {result.baseline}</th>
                      <th scope="col">所选切点 {selectedCandidate.cut}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(
                      [
                        ["S0 / S1 层区间", (c: number) => `1–${c} / ${c + 1}–${result.source.layers}`],
                        ["S0 / S1 忙步", (_c: number, r: typeof selectedRun) => r.busy.map(fmt).join(" / ")],
                        [
                          "S0 / S1 气泡",
                          (_c: number, r: typeof selectedRun) =>
                            r.bubble.map((v) => (v === null ? "—" : fmt(v))).join(" / "),
                        ],
                        [
                          "首 / 末交付步",
                          (_c: number, r: typeof selectedRun) =>
                            r.firstDelivery === null
                              ? "—"
                              : `${fmt(r.firstDelivery)} / ${fmt(r.lastDelivery ?? 0)}`,
                        ],
                        [
                          "最大单卡峰值",
                          (_c: number, r: typeof selectedRun) =>
                            `${fmt(r.peak)} B${r.peakCards.length ? `（${r.peakCards.map((rank) => `R${rank}`).join("、")}）` : ""}`,
                        ],
                        ["方向累计等待", (_c: number, r: typeof selectedRun) => `${fmt(r.queued)} 步`],
                        [
                          "TP / EP / PP 实发",
                          (_c: number, r: typeof selectedRun) =>
                            `${fmt(r.tpBytes)} / ${fmt(r.epBytes)} / ${fmt(r.ppBytes)} B`,
                        ],
                      ] as [string, (cut: number, run: typeof selectedRun) => string][]
                    ).map(([label, read]) => (
                      <tr key={label}>
                        <th scope="row">{label}</th>
                        <td>{read(result.baseline, baselineRun)}</td>
                        <td>{read(selectedCandidate.cut, selectedRun)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!selectedCandidate.preflight.feasible && (
                <div data-testid="cs-blockers">
                  <p>
                    {selectedCandidate.preflight.handoff ? "" : "交接已禁用（缺交接）。"}
                    {selectedCandidate.preflight.overCapacity.length
                      ? `超限卡：${selectedCandidate.preflight.overCapacity
                          .map(
                            (card) =>
                              `R${card.rank} 容量 ${fmt(card.capacity)} B，最大批需求 ${fmt(card.required)} B，缺 ${fmt(card.gap)} B（制约批次 ${card.limitingBatches.join("、")}）`,
                          )
                          .join("；")}`
                      : ""}
                  </p>
                  {selectedCandidate.preflight.overCapacity.map((card) => (
                    <details key={card.rank}>
                      <summary>
                        R{card.rank} 逐批需求（常驻 {fmt(card.resident)} B · 容量 {fmt(card.capacity)} B）
                      </summary>
                      <ul>
                        {card.batches.map((batch) => (
                          <li key={batch.batch}>
                            第 {batch.batch} 批{batch.rows.length ? `（${batch.rows.join("、")}）` : "（空归属组）"}：
                            需求 {fmt(batch.demand)} B · 缺口 {fmt(batch.gap)} B
                          </li>
                        ))}
                      </ul>
                    </details>
                  ))}
                </div>
              )}
              <div className="tp-line te-controls">
                <button
                  type="button"
                  data-testid="cs-show-limiting"
                  disabled={selectedCandidate.preflight.overCapacity.length === 0}
                  title={
                    selectedCandidate.preflight.overCapacity.length === 0
                      ? "该切点没有超限卡"
                      : undefined
                  }
                  onClick={() => setEvidenceKind("limiting")}
                >
                  定位受限卡与批次
                </button>
                <button
                  type="button"
                  data-testid="cs-show-handoff"
                  disabled={!selectedEvidence?.firstHandoff}
                  title={!selectedEvidence?.firstHandoff ? "该结果没有交接事件" : undefined}
                  onClick={() => setEvidenceKind("handoff")}
                >
                  首次交接
                </button>
                <button
                  type="button"
                  data-testid="cs-show-previous"
                  disabled={
                    !selectedEvidence?.handoffs.some((handoff) =>
                      handoff.packets.some((packet) => packet.previous !== null),
                    ) && !(selectedEvidence && selectedEvidence.waits.length > 0)
                  }
                  title="同物理方向前包"
                  onClick={() => setEvidenceKind("previous")}
                >
                  同向前包
                </button>
                <button
                  type="button"
                  data-testid="cs-show-last"
                  disabled={!selectedEvidence?.lastDelivery}
                  title={!selectedEvidence?.lastDelivery ? "该结果没有交付" : undefined}
                  onClick={() => setEvidenceKind("last")}
                >
                  末次交付
                </button>
                <button
                  type="button"
                  data-testid="cs-open-trace"
                  onClick={(e) =>
                    p.attempt(() =>
                      openTrace(selectedCandidate.cut, e.currentTarget.dataset.testid ?? ""),
                    )
                  }
                >
                  打开只读追踪
                </button>
              </div>
              {evidenceKind && selectedEvidence && (
                <div data-testid="cs-evidence" role="status">
                  {evidenceKind === "limiting" &&
                    selectedCandidate.preflight.overCapacity.map((card) => (
                      <p key={card.rank}>
                        R{card.rank}（S{card.stage} G{card.group}）容量 {fmt(card.capacity)} B，最大批需求{" "}
                        {fmt(card.required)} B，缺 {fmt(card.gap)} B，制约批次{" "}
                        {card.limitingBatches.join("、")}。
                      </p>
                    ))}
                  {evidenceKind === "handoff" &&
                    selectedEvidence.handoffs.map((handoff) => (
                      <p key={`${handoff.row}-${handoff.token}`}>
                        交接 {handoff.row} 位置 {handoff.token}：就绪 {fmt(handoff.ready)} 步，
                        两包收齐于 {fmt(handoff.end)} 步（区间左闭右开，不把并行区间相加）；
                        {handoff.packets
                          .map(
                            (packet) =>
                              `包 #${packet.index} R${packet.from}→R${packet.to} 就绪 ${fmt(packet.ready)} 步 [${fmt(packet.start)}, ${fmt(packet.end)}) 实发 ${fmt(packet.sent)} B`,
                          )
                          .join("；")}
                        。
                      </p>
                    ))}
                  {evidenceKind === "previous" && (
                    <p>
                      {selectedEvidence.handoffs
                        .flatMap((handoff) =>
                          handoff.packets.map((packet) =>
                            packet.previousPacket === null
                              ? `${handoff.row} 包 #${packet.index} 无同向前包`
                              : `${handoff.row} 包 #${packet.index} 的同向前包为 #${packet.previousPacket.index} [${fmt(packet.previousPacket.start)}, ${fmt(packet.previousPacket.end)})（${packet.direction}，本包就绪 ${fmt(packet.ready)} 步、开始 ${fmt(packet.start)} 步，等待 ${fmt(packet.start - packet.ready)} 步）`,
                          ),
                        )
                        .join("；")}
                      。
                      {selectedEvidence.waits.length > 0 &&
                        `全部排队等待：${selectedEvidence.waits
                          .map(
                            (wait) =>
                              `${wait.row ?? "?"} 位置 ${wait.token ?? "?"} 包 #${wait.index} 就绪 ${fmt(wait.ready)} 步、开始 ${fmt(wait.start)} 步，等待 ${fmt(wait.wait)} 步`,
                          )
                          .join("；")}。`}
                    </p>
                  )}
                  {evidenceKind === "last" && selectedEvidence.lastDelivery && (
                    <p>
                      末次交付 {selectedEvidence.lastDelivery.row} 第{" "}
                      {selectedEvidence.lastDelivery.token} 位置于{" "}
                      {fmt(selectedEvidence.lastDelivery.step)} 步
                      {selectedEvidence.lastEvent
                        ? `，末层为第 ${selectedEvidence.lastEvent.layer} 层（S${selectedEvidence.lastEvent.stage}）`
                        : ""}
                      。
                    </p>
                  )}
                </div>
              )}
              <div className="tp-line te-controls">
                <button
                  className="tp-action"
                  type="button"
                  data-testid="cs-apply"
                  disabled={!canApply || p.composing}
                  onClick={() => p.attempt(applySelected)}
                >
                  应用所选切点
                </button>
                {selectedCandidate.cut === result.baseline && <span>与当前基准相同，无需更改。</span>}
                {applyDiffs.length > 0 && (
                  <span data-testid="cs-apply-diffs">
                    草稿与搜索来源不同，不能应用：{applyDiffs.join("；")}。可预览恢复来源后重新搜索。
                  </span>
                )}
                {ranking.optimal.length === 0 && <span>无完整交付，禁止应用推荐。</span>}
              </div>
            </section>
          )}
          {traceDetail && traceCut !== null && (
            <section aria-label="只读追踪" data-testid="cs-trace">
              <div className="tp-line te-controls">
                <strong>切点 {traceCut} 只读追踪（不写草稿、不改手工比较）</strong>
                <button type="button" data-testid="cs-trace-back" onClick={closeTrace}>
                  返回切点表
                </button>
              </div>
              <TripleResults key={traceCut} comparison={traceDetail.comparison} />
            </section>
          )}
          <div className="tp-line te-controls">
            <label>
              记录名称{" "}
              <input
                data-testid="cs-name"
                data-field="cutSearch.record.name"
                maxLength={64}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <button
              type="button"
              data-testid="cs-save-record"
              disabled={stale || p.composing}
              onClick={() => p.attempt(saveRecord)}
            >
              收录完整搜索
            </button>
            <span>完整搜索 {archive.records.length}/2 · cut-search-v1</span>
          </div>
        </>
      )}
      <section aria-label="切点搜索历史" data-testid="cs-history">
        <h3>切点搜索历史（{archive.records.length}/2）</h3>
        {record ? (
          <>
            <div className="tp-line te-controls">
              <label>
                查看记录{" "}
                <select
                  data-testid="cs-record"
                  value={record.id}
                  disabled={p.composing}
                  onChange={(e) => setSelectedRecord(e.target.value)}
                >
                  {archive.records.map((entry) => (
                    <option value={entry.id} key={entry.id}>
                      {entry.name}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                data-testid="cs-verify"
                disabled={p.composing || verifying === record.id}
                onClick={() => p.attempt(() => verify(record))}
              >
                独立复算
              </button>
              {verifying === record.id && (
                <button
                  type="button"
                  data-testid="cs-verify-cancel"
                  onClick={() => {
                    verifyControl.current.cancelled = true;
                  }}
                >
                  取消复算
                </button>
              )}
              <button
                type="button"
                data-testid="cs-restore-record"
                disabled={p.composing}
                onClick={() =>
                  p.attempt(() => p.previewSource(record.source, `冻结来源 · ${record.name}`))
                }
              >
                恢复来源至草稿
              </button>
              <button
                type="button"
                data-testid="cs-delete-record"
                disabled={p.composing}
                onClick={() =>
                  p.attempt(() =>
                    persist(
                      {
                        version: 1,
                        records: archive.records.filter((entry) => entry.id !== record.id),
                      },
                      `删除切点搜索「${record.name}」？`,
                    ),
                  )
                }
              >
                删除记录
              </button>
            </div>
            {archive.records.map((entry) => (
              <article key={entry.id} className="tp-entry" aria-current={entry.id === record.id}>
                <h4 data-testid="cs-title">{entry.name}</h4>
                <p>
                  场景 {entry.scene} · {entry.source.layers} 层 · 基准切点 {entry.source.cut} ·{" "}
                  {entry.expected.length} 个候选
                </p>
                <strong data-testid="cs-check" role="status">
                  {checks.get(entry.id) ?? "历史值 · 未复核"}
                </strong>
                <details>
                  <summary>冻结来源与摘要</summary>
                  <pre tabIndex={0}>{JSON.stringify(entry, null, 2)}</pre>
                </details>
              </article>
            ))}
          </>
        ) : (
          <p>尚未收录切点搜索。运行全部候选后，可显式收录完整搜索（无成功候选也可收录）。</p>
        )}
      </section>
    </section>
  );
}
