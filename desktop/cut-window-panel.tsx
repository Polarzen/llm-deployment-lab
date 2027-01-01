import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { type CutSearchControl, sourceDifferences } from "../src/cut-search.ts";
import {
  type Coordinate,
  type CutWindowPreference,
  type CutWindowProgress,
  type CutWindowResult,
  cutWindowDelta,
  decideCutWindow,
  searchCutWindowsAsync,
} from "../src/cut-window.ts";
import {
  type CutWindowExample,
  cutWindowExample,
  cutWindowExamples,
} from "../src/cut-window-examples.ts";
import {
  type CutWindowArchive,
  type CutWindowRecord,
  createCutWindowRecord,
  verifyCutWindowRecordAsync,
} from "../src/cut-window-record.ts";
import { GiB } from "../src/domain.ts";
import { type Experiment, encodeExperiment } from "../src/experiment.ts";
import { projectLimit } from "../src/project-file.ts";
import type { TripleRecord } from "../src/triple-record.ts";
import { tripleCohorts } from "../src/triple-scheduling.ts";
import { readTripleSource } from "../src/triple-source.ts";
import { type TripleColumn, type TripleSource, tripleColumns } from "../src/triple-types.ts";
import { CutWindowResults } from "./cut-window-results.tsx";
import "./cut-window-panel.css";

const columnNames: Record<TripleColumn, string> = {
  serial: "独立串行",
  pipeline: "独立流水",
  shared: "共享流水",
};
const strategyNames = { fastest: "最快完成", "min-peak": "最低峰值" } as const;
const statusNames = { completed: "已完成", blocked: "预检阻断", interrupted: "故障截断" } as const;
const fmt = (number: number) => number.toLocaleString("en-US");
const coordinateText = ({ cut, window }: Coordinate) => `(${cut},${window})`;
const defaultPreference: CutWindowPreference = {
  column: "pipeline",
  strategy: "fastest",
  peakLimit: null,
};
const emptyHistory: CutWindowRecord[] = [];

type Props = {
  scene: "A" | "B";
  identity: string;
  project: Experiment;
  includeTrace: boolean;
  composing: boolean;
  visible: boolean;
  tripleRecords: TripleRecord[];
  draftSignature: string;
  readDraft: () => TripleSource;
  attempt: (action: () => void) => void;
  ask: (text: string, apply: () => void) => void;
  previewSource: (source: TripleSource, title: string) => void;
  applyCoordinate: (cut: number, window: number) => void;
  update: (archive: CutWindowArchive | undefined) => void;
  setStatus: (status: string) => void;
};

type Search = { result: CutWindowResult; signature: string; generation: number };
type Job = { control: CutSearchControl; generation: number; record?: CutWindowRecord };
type Check = { signature: string; label: string; result?: CutWindowResult };

function baseline(source: TripleSource): Coordinate {
  return { cut: source.cut, window: Math.min(source.window, source.rows.length) };
}

function describeSource(source: TripleSource) {
  const effective = baseline(source);
  const original =
    effective.window === source.window
      ? ""
      : ` · 原窗口 ${source.window}，当前 ${source.rows.length} 行，等效窗口 ${effective.window}`;
  return `${source.layers} 层 · ${source.rows.length} 行 · 基准 ${coordinateText(effective)}${original}`;
}

function summarizeRun(run: { status: keyof typeof statusNames; end: number | null; peak: number }) {
  return `${statusNames[run.status]}${run.end === null ? "" : ` · ${fmt(run.end)} 步`} · ${fmt(run.peak)} B`;
}

function sameCoordinate(a: Coordinate, b: Coordinate) {
  return a.cut === b.cut && a.window === b.window;
}

function samePreference(a: CutWindowPreference, b: CutWindowPreference) {
  return a.column === b.column && a.strategy === b.strategy && a.peakLimit === b.peakLimit;
}

function differences(source: TripleSource, draft: TripleSource) {
  return sourceDifferences(source, { ...draft, cut: source.cut, window: source.window });
}

function fitsLimit(peak: number, limit: number | null) {
  return limit === null || peak <= limit;
}

function validLimit(text: string) {
  return text === "" || (/^\d+$/.test(text) && Number(text) <= 8 * GiB);
}

function findRun(result: CutWindowResult, coordinate: Coordinate, column: TripleColumn) {
  return result.candidates
    .find((candidate) => sameCoordinate(candidate, coordinate))
    ?.runs.find((run) => run.column === column);
}

function historyCheck(checks: Map<string, Check>, entry: CutWindowRecord) {
  const check = checks.get(entry.id);
  return check?.signature === JSON.stringify(entry) ? check : undefined;
}

export function CutWindowPanel(p: Props) {
  return <CutWindowWorkbench key={`${p.identity}:${p.scene}`} {...p} />;
}

function CutWindowWorkbench(p: Props) {
  const records = p.project.cutWindow?.records ?? emptyHistory;
  const [fixture, setFixture] = useState<CutWindowExample>("JW01");
  const [search, setSearch] = useState<Search>();
  const [selectedOverride, setSelectedOverride] = useState<Coordinate>();
  const [preference, setPreference] = useState(defaultPreference);
  const [limitText, setLimitText] = useState("");
  const [work, setWork] = useState<Job>();
  const [progress, setProgress] = useState<CutWindowProgress>();
  const [searchError, setSearchError] = useState("");
  const [name, setName] = useState("联合搜索");
  const [selectedRecord, setSelectedRecord] = useState("");
  const [checks, setChecks] = useState(new Map<string, Check>());
  const [replay, setReplay] = useState<{ id: string; selected: Coordinate }>();
  const replayTrigger = useRef<HTMLButtonElement>(null);
  const replayBack = useRef<HTMLButtonElement>(null);
  const job = useRef<Job>();
  const generation = useRef(0);

  const draftInfo = useMemo(() => {
    try {
      return { source: readTripleSource(p.readDraft()), error: "" };
    } catch (error) {
      return { source: null, error: error instanceof Error ? error.message : String(error) };
    }
  }, [p.draftSignature, p.readDraft]);
  const result = search?.result;
  const stale = Boolean(search && search.signature !== p.draftSignature);
  const limitValid = validLimit(limitText);
  const decision = useMemo(
    () => (result ? decideCutWindow(result, preference) : undefined),
    [result, preference],
  );
  const selected = selectedOverride ?? decision?.recommended ?? result?.baseline;
  const selectedRun = result && selected ? findRun(result, selected, preference.column) : undefined;
  const applyDiffs =
    result && draftInfo.source
      ? differences(result.source, draftInfo.source)
      : result
        ? ["当前草稿不是合法来源"]
        : [];
  const applyable =
    !stale &&
    limitValid &&
    selectedRun?.status === "completed" &&
    fitsLimit(selectedRun.peak, preference.peakLimit) &&
    applyDiffs.length === 0;
  const record = records.find((entry) => entry.id === selectedRecord) ?? records[0];
  const recordResult = record ? historyCheck(checks, record)?.result : undefined;
  const replayResult = record && replay?.id === record.id ? recordResult : undefined;

  const snapshot = { p, search, preference, selected, limitValid, name, records };
  const latest = useRef<typeof snapshot>();
  useLayoutEffect(() => {
    latest.current = snapshot;
    return () => {
      latest.current = undefined;
    };
  });
  useLayoutEffect(() => {
    setWork(undefined);
    setProgress(undefined);
    return () => {
      if (job.current) job.current.control.cancelled = true;
      job.current = undefined;
    };
  }, [p.draftSignature, p.visible]);

  function startJob(entry?: CutWindowRecord) {
    if (job.current) job.current.control.cancelled = true;
    const next = { control: { cancelled: false }, generation: ++generation.current, record: entry };
    job.current = next;
    setWork(next);
    setProgress(undefined);
    return next;
  }

  function finishJob(mine: Job) {
    if (job.current !== mine || !latest.current?.p.visible) return false;
    job.current = undefined;
    setWork(undefined);
    setProgress(undefined);
    return true;
  }

  function cancelJob() {
    const mine = job.current;
    if (!mine) return;
    mine.control.cancelled = true;
    if (!finishJob(mine)) return;
    const entry = mine.record;
    if (entry) {
      setChecks((old) =>
        new Map(old).set(entry.id, {
          signature: JSON.stringify(entry),
          label: "复算已取消 · 历史值未复核",
        }),
      );
      p.setStatus("联合搜索复算已取消。");
    } else {
      p.setStatus("联合搜索已取消，保留上次完整结果。");
    }
  }

  function trackProgress(mine: Job, next: CutWindowProgress) {
    if (job.current === mine) setProgress(next);
  }

  function runSearch() {
    const source = readTripleSource(p.readDraft());
    const mine = startJob();
    const total = (source.layers - 1) * source.rows.length;
    const signature = p.draftSignature;
    setSearchError("");
    setProgress({ done: 0, total, cut: 1, window: 1 });
    p.setStatus(`联合搜索运行中 · 共 ${total} 个候选。`);
    void searchCutWindowsAsync(source, mine.control, (next) => trackProgress(mine, next))
      .then((found) => {
        if (!finishJob(mine)) return;
        if (!found) {
          p.setStatus("联合搜索已取消，保留上次完整结果。");
          return;
        }
        setSearch({ result: found, signature, generation: mine.generation });
        setSelectedOverride(decideCutWindow(found, latest.current?.preference ?? preference).recommended ?? found.baseline);
        setReplay(undefined);
        p.setStatus(
          `联合搜索完成 · ${found.candidates.length} 个候选、${found.candidates.length * 3} 列结果。`,
        );
      })
      .catch((error: unknown) => {
        if (!finishJob(mine)) return;
        const message = error instanceof Error ? error.message : String(error);
        setSearchError(message);
        p.setStatus(`联合搜索失败：${message}（保留上次完整结果）`);
      });
  }

  function previewSource(source: TripleSource, title: string) {
    const frozen = readTripleSource(source);
    p.previewSource(frozen, `场景 ${p.scene} · ${title} · ${describeSource(frozen)}`);
  }

  function applySelected() {
    if (!search || !result || !selected || !selectedRun || !applyable) return;
    const draft = readTripleSource(p.readDraft());
    if (sameCoordinate(baseline(draft), selected)) {
      p.setStatus("所选坐标与当前等效基准相同，无需更改。");
      return;
    }
    const target = selected;
    const baselineRun = findRun(result, result.baseline, preference.column);
    const index = result.candidates.findIndex((candidate) => sameCoordinate(candidate, target));
    const witness = decision?.ranks[index]?.witness;
    p.ask(
      [
        `应用所选方案至场景 ${p.scene} 的草稿？`,
        `原值 ${coordinateText(draft)} · 等效基准 ${coordinateText(result.baseline)}${baselineRun ? ` · ${summarizeRun(baselineRun)}` : ""}`,
        `写入 ${coordinateText(target)} · ${columnNames[preference.column]} · ${summarizeRun(selectedRun)}`,
        witness ? `支配见证 ${coordinateText(witness)}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
      () => {
        const now = latest.current;
        if (
          !now?.p.visible ||
          now.p.composing ||
          now.search !== search ||
          now.p.draftSignature !== search.signature ||
          !now.limitValid ||
          !now.selected ||
          !sameCoordinate(now.selected, target) ||
          !samePreference(now.preference, preference) ||
          job.current
        ) {
          p.setStatus("应用已取消：确认时场景、搜索或选择已变化。");
          return;
        }
        const current = readTripleSource(now.p.readDraft());
        if (!sameCoordinate(current, draft) || differences(result.source, current).length > 0) {
          p.setStatus("应用已取消：确认时草稿与搜索来源不同。");
          return;
        }
        const run = findRun(result, target, now.preference.column);
        if (run?.status !== "completed" || !fitsLimit(run.peak, now.preference.peakLimit)) {
          p.setStatus("应用已取消：所选方案不满足当前应用条件。");
          return;
        }
        now.p.applyCoordinate(target.cut, target.window);
      },
    );
  }

  function persist(
    next: CutWindowRecord[],
    prompt: string,
    isCurrent: (now: typeof snapshot) => boolean,
    after: () => void,
  ) {
    const cutWindow: CutWindowArchive | undefined = next.length
      ? { version: 1, records: next }
      : undefined;
    const encoded = encodeExperiment({ ...p.project, cutWindow }, p.includeTrace);
    const bytes = new TextEncoder().encode(encoded).length;
    p.ask(
      `${prompt}\n预计 ${fmt(bytes)} / ${fmt(projectLimit)} UTF-8 B · v${JSON.parse(encoded).schemaVersion}`,
      () => {
        const now = latest.current;
        if (
          !now?.p.visible ||
          now.p.composing ||
          now.p.project !== p.project ||
          now.p.includeTrace !== p.includeTrace ||
          !isCurrent(now)
        ) {
          p.setStatus("历史更新已取消：工程或输入已变化。");
          return;
        }
        now.p.update(cutWindow);
        after();
        p.setStatus("已更新工程，请保存到本地文件。");
      },
    );
  }

  function saveRecord() {
    if (!search || stale || !limitValid || job.current) return;
    if (records.length >= 2) throw Error("已达 2 条联合搜索上限。删除一条后可继续收录。");
    const entry = createCutWindowRecord(
      crypto.randomUUID(),
      name,
      p.scene,
      search.result,
      preference,
    );
    persist(
      [...records, entry],
      `收录完整联合搜索「${entry.name}」？将冻结来源、推荐偏好与 ${entry.expected.length} 个坐标的三列摘要。`,
      (now) =>
        now.search === search &&
        now.p.draftSignature === search.signature &&
        now.name === name &&
        now.limitValid &&
        samePreference(now.preference, preference) &&
        !job.current,
      () => setSelectedRecord(entry.id),
    );
  }

  function deleteRecord(entry: CutWindowRecord) {
    persist(
      records.filter((item) => item.id !== entry.id),
      `删除联合搜索「${entry.name}」？`,
      () => true,
      () => {
        if (job.current?.record?.id === entry.id) cancelJob();
        setChecks((old) => {
          const next = new Map(old);
          next.delete(entry.id);
          return next;
        });
        setReplay(undefined);
      },
    );
  }

  function verify(entry: CutWindowRecord) {
    const signature = JSON.stringify(entry);
    const mine = startJob(entry);
    setReplay(undefined);
    setChecks((old) => {
      const next = new Map(old);
      next.delete(entry.id);
      return next;
    });
    void verifyCutWindowRecordAsync(entry, mine.control, (next) => trackProgress(mine, next)).then(
      (outcome) => {
        if (!finishJob(mine)) return;
        const current = latest.current?.records.find((item) => item.id === entry.id);
        if (JSON.stringify(current) !== signature) return;
        let check: Check;
        switch (outcome.outcome) {
          case "consistent":
            check = { signature, label: "复算一致", result: outcome.result };
            break;
          case "difference": {
            const d = outcome.difference;
            check = {
              signature,
              label: `首个差异 · ${coordinateText(d)} · ${columnNames[d.column]} · ${d.path} · 存值 ${JSON.stringify(d.stored)} · 重算 ${JSON.stringify(d.recomputed)}`,
            };
            break;
          }
          case "cancelled":
            check = { signature, label: "复算已取消 · 历史值未复核" };
            break;
          case "failed":
            check = { signature, label: `复算失败：${outcome.error}` };
            break;
        }
        setChecks((old) => new Map(old).set(entry.id, check));
        p.setStatus(`${check.label} · ${entry.name}`);
      },
    );
  }

  function closeReplay() {
    setReplay(undefined);
    requestAnimationFrame(() => replayTrigger.current?.focus());
  }

  const peakLimitError = `请输入 0–${fmt(8 * GiB)} B 的整数，或留空。`;

  return (
    <section className="jw-panel" aria-label="联合搜索" data-testid="jw-panel">
      <p className="jw-intro">
        切点划分两个流水段，微批窗口决定每批最多纳入几行。用逻辑步比较完工时间，用字节比较最大单卡峰值。
      </p>
      <div className="tp-line te-controls">
        <label>
          JW 样例
          <select
            value={fixture}
            data-testid="jw-fixture"
            disabled={p.composing}
            onChange={(event) => setFixture(event.target.value as CutWindowExample)}
          >
            {cutWindowExamples.map((id) => (
              <option value={id} key={id}>{id}</option>
            ))}
          </select>
        </label>
        <button
          type="button"
          data-testid="jw-preview-fixture"
          disabled={p.composing}
          onClick={() => p.attempt(() => previewSource(cutWindowExample(fixture), `${fixture} 联合样例`))}
        >
          预览样例
        </button>
        <button
          type="button"
          data-testid="jw-preview-draft"
          disabled={p.composing}
          onClick={() => p.attempt(() => previewSource(p.readDraft(), "当前三维草稿"))}
        >
          预览当前草稿
        </button>
        {Boolean(p.tripleRecords.length || p.project.cutSearch?.records.length || records.length) && (
          <label>
            冻结来源
            <select
              data-testid="jw-frozen"
              defaultValue=""
              disabled={p.composing}
              onChange={(event) => {
                const [kind, id] = event.target.value.split(":");
                const group =
                  kind === "triple" ? p.tripleRecords : kind === "search" ? p.project.cutSearch?.records : records;
                const entry = group?.find((item) => item.id === id);
                event.target.value = "";
                if (entry)
                  p.attempt(() =>
                    previewSource(entry.source, `冻结来源「${entry.name}」· 原场景 ${entry.scene}`),
                  );
              }}
            >
              <option value="">选择后预览…</option>
              {p.tripleRecords.map((entry) => (
                <option value={`triple:${entry.id}`} key={`triple-${entry.id}`}>
                  三维比较 · {entry.name}
                </option>
              ))}
              {p.project.cutSearch?.records.map((entry) => (
                <option value={`search:${entry.id}`} key={`search-${entry.id}`}>
                  切点搜索 · {entry.name}
                </option>
              ))}
              {records.map((entry) => (
                <option value={`window:${entry.id}`} key={`window-${entry.id}`}>
                  联合搜索 · {entry.name}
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
          data-testid="jw-run"
          disabled={p.composing}
          onClick={() => p.attempt(runSearch)}
        >
          {work && !work.record ? "重新搜索" : "运行全部候选"}
        </button>
        {work && !work.record && (
          <button type="button" data-testid="jw-cancel" disabled={p.composing} onClick={cancelJob}>
            取消搜索
          </button>
        )}
        <span data-testid="jw-draft">
          {draftInfo.source
            ? `${describeSource(draftInfo.source)} · ${(draftInfo.source.layers - 1) * draftInfo.source.rows.length} 个候选`
            : `当前草稿不合法：${draftInfo.error}`}
        </span>
      </div>
      <div
        className="jw-progress"
        data-testid="jw-progress"
        role="status"
        data-done={work && !work.record ? progress?.done : undefined}
        data-total={work && !work.record ? progress?.total : undefined}
        data-cut={work && !work.record ? progress?.cut : undefined}
        data-window={work && !work.record ? progress?.window : undefined}
      >
        {work && !work.record && progress
          ? `已完成 ${progress.done}/${progress.total} 个候选 · 切点 ${progress.cut} · 窗口 ${progress.window}`
          : ""}
      </div>
      {searchError && <p role="alert" data-testid="jw-error">联合搜索失败：{searchError}</p>}
      {stale && result && (
        <div className="tp-line te-controls">
          <p className="jw-notice" role="status" data-testid="jw-stale">
            旧搜索已过期：{describeSource(result.source)}。重新搜索后可应用或收录。
          </p>
          <button
            type="button"
            data-testid="jw-restore-search"
            disabled={p.composing}
            onClick={() => p.attempt(() => previewSource(result.source, "上次联合搜索的冻结来源"))}
          >
            恢复来源至草稿
          </button>
        </div>
      )}
      <div className="tp-line te-controls" role="group" aria-label="联合搜索推荐偏好">
        {tripleColumns.map((column) => (
          <button
            type="button"
            key={column}
            data-testid={`jw-column-${column}`}
            aria-pressed={preference.column === column}
            disabled={p.composing}
            onClick={() => setPreference((old) => ({ ...old, column }))}
          >
            {columnNames[column]}
          </button>
        ))}
        <label>
          推荐策略
          <select
            data-testid="jw-strategy"
            value={preference.strategy}
            disabled={p.composing}
            onChange={(event) => {
              const strategy = event.target.value === "min-peak" ? "min-peak" : "fastest";
              setPreference((old) => ({ ...old, strategy }));
            }}
          >
            <option value="fastest">{strategyNames.fastest}</option>
            <option value="min-peak">{strategyNames["min-peak"]}</option>
          </select>
        </label>
        <label>
          峰值上限（B）
          <input
            className="jw-limit"
            inputMode="numeric"
            data-testid="jw-peak-limit"
            value={limitText}
            placeholder="不限"
            title="只筛选推荐和应用资格"
            aria-invalid={!limitValid || undefined}
            aria-describedby={limitValid ? undefined : "jw-limit-error"}
            onChange={(event) => {
              const value = event.target.value;
              setLimitText(value);
              if (validLimit(value))
                setPreference((old) => ({ ...old, peakLimit: value === "" ? null : Number(value) }));
            }}
          />
        </label>
        {!limitValid && (
          <span id="jw-limit-error" data-testid="jw-peak-limit-error" role="alert">
            {peakLimitError} 当前采用上一次有效上限。
          </span>
        )}
      </div>
      {search && selected && !replayResult && (
        <>
          <div className="tp-line te-controls">
            <button
              className="tp-action"
              type="button"
              data-testid="jw-apply"
              data-cut={selected.cut}
              data-window={selected.window}
              disabled={!applyable || p.composing || Boolean(work)}
              onClick={() => p.attempt(applySelected)}
            >
              应用所选方案
            </button>
            <span>所选 {coordinateText(selected)}{selectedRun ? ` · ${summarizeRun(selectedRun)}` : ""}</span>
            {applyable && draftInfo.source && sameCoordinate(baseline(draftInfo.source), selected) && (
              <span>与当前等效基准相同，无需更改。</span>
            )}
            {applyDiffs.length > 0 && (
              <span data-testid="jw-apply-diffs">草稿与搜索来源不同：{applyDiffs.join("；")}。</span>
            )}
            {selectedRun?.status === "completed" && !fitsLimit(selectedRun.peak, preference.peakLimit) && (
              <span>所选方案超过峰值上限。</span>
            )}
          </div>
          <div inert={p.composing}>
            <CutWindowResults
              key={search.generation}
              result={search.result}
              preference={preference}
              selected={selected}
              onSelect={setSelectedOverride}
            />
          </div>
          <div className="tp-line te-controls jw-record-actions">
            <label>
              记录名称
              <input
                className="jw-name"
                data-testid="jw-name"
                data-field="cutWindow.record.name"
                maxLength={64}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <button
              type="button"
              data-testid="jw-save-record"
              disabled={stale || p.composing || !limitValid || Boolean(work)}
              onClick={() => p.attempt(saveRecord)}
            >
              收录完整联合搜索
            </button>
            <span data-testid="jw-record-count">完整联合搜索 {records.length}/2 · cut-window-v1</span>
          </div>
        </>
      )}
      <section className="tp-history" aria-label="联合搜索历史" data-testid="jw-history">
        <h3>联合搜索历史（{records.length}/2）</h3>
        {record ? (
          <>
            <div className="tp-line te-controls">
              <label>
                查看记录
                <select
                  data-testid="jw-record"
                  value={record.id}
                  disabled={p.composing}
                  onChange={(event) => {
                    if (job.current?.record) cancelJob();
                    setSelectedRecord(event.target.value);
                    setReplay(undefined);
                  }}
                >
                  {records.map((entry) => (
                    <option value={entry.id} key={entry.id}>{entry.name}</option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                data-testid="jw-verify"
                disabled={p.composing || Boolean(work)}
                onClick={() => p.attempt(() => verify(record))}
              >
                独立复算
              </button>
              {work?.record?.id === record.id && (
                <>
                  <button type="button" data-testid="jw-verify-cancel" disabled={p.composing} onClick={cancelJob}>
                    取消复算
                  </button>
                  <span role="status" data-testid="jw-verify-progress">
                    {progress ? `已复算 ${progress.done}/${progress.total} · (${progress.cut},${progress.window})` : "复算中…"}
                  </span>
                </>
              )}
              <button
                type="button"
                data-testid="jw-restore-record"
                disabled={p.composing}
                onClick={() =>
                  p.attempt(() =>
                    previewSource(record.source, `冻结来源「${record.name}」· 原场景 ${record.scene}`),
                  )
                }
              >
                恢复来源至草稿
              </button>
              <button
                type="button"
                data-testid="jw-delete-record"
                disabled={p.composing}
                onClick={() => p.attempt(() => deleteRecord(record))}
              >
                删除记录
              </button>
              {recordResult && (
                <button
                  type="button"
                  ref={replayTrigger}
                  data-testid="jw-replay"
                  disabled={p.composing || Boolean(replayResult)}
                  onClick={() => {
                    setReplay({
                      id: record.id,
                      selected: decideCutWindow(recordResult, record.preference).recommended ?? recordResult.baseline,
                    });
                    requestAnimationFrame(() => replayBack.current?.focus());
                  }}
                >
                  查看复算结果
                </button>
              )}
            </div>
            {records.map((entry) => (
              <article
                key={entry.id}
                className="tp-entry"
                aria-current={entry.id === record.id}
                data-record-id={entry.id}
              >
                <h4 data-testid="jw-title">{entry.name}</h4>
                <p
                  data-testid="jw-history-source"
                  data-cut={entry.source.cut}
                  data-window={entry.source.window}
                  data-effective-window={baseline(entry.source).window}
                >
                  场景 {entry.scene} · {describeSource(entry.source)} · {entry.expected.length} 个候选
                </p>
                <p
                  data-testid="jw-history-preference"
                  data-column={entry.preference.column}
                  data-strategy={entry.preference.strategy}
                  data-peak-limit={entry.preference.peakLimit ?? ""}
                >
                  {columnNames[entry.preference.column]} · {strategyNames[entry.preference.strategy]} ·
                  峰值上限 {entry.preference.peakLimit === null ? "不限" : `${fmt(entry.preference.peakLimit)} B`}
                </p>
                <strong data-testid="jw-check" data-record-id={entry.id} role="status">
                  {work?.record?.id === entry.id
                    ? "复算中…"
                    : historyCheck(checks, entry)?.label ?? "历史值 · 未复核"}
                </strong>
                {entry.id === record.id && !replayResult && (
                  <HistorySummary entry={entry} result={recordResult} composing={p.composing} />
                )}
              </article>
            ))}
            {replayResult && replay && (
              <section aria-label="联合搜索复算结果" onKeyDown={(event) => {
                if (event.key === "Escape" && !event.defaultPrevented && !p.composing) {
                  event.stopPropagation();
                  closeReplay();
                }
              }}>
                <div className="tp-line te-controls">
                  <strong>{record.name} · 冻结偏好 · 复算一致</strong>
                  <button type="button" ref={replayBack} data-testid="jw-replay-back" disabled={p.composing} onClick={closeReplay}>
                    返回联合搜索历史
                  </button>
                </div>
                <div inert={p.composing}>
                  <CutWindowResults
                    key={replay.id}
                    result={replayResult}
                    preference={record.preference}
                    selected={replay.selected}
                    onSelect={(next) => setReplay({ id: replay.id, selected: next })}
                  />
                </div>
              </section>
            )}
          </>
        ) : (
          <p>运行全部候选后，可收录完整联合搜索。</p>
        )}
      </section>
    </section>
  );
}

function HistorySummary({
  entry,
  result,
  composing,
}: {
  entry: CutWindowRecord;
  result?: CutWindowResult;
  composing: boolean;
}) {
  const source = entry.source;
  const base = baseline(source);
  const width = source.layers - 1;
  const indexOf = (point: Coordinate) => (point.window - 1) * width + point.cut - 1;
  const [index, setIndex] = useState(indexOf(base));
  const target = entry.expected[index] ?? base;
  const column = tripleColumns.indexOf(entry.preference.column);
  const points = [
    base,
    { cut: target.cut, window: base.window },
    { cut: base.cut, window: target.window },
    target,
  ];
  const labels = ["基准", "只改切点", "只改窗口", "联合调整"];
  const recomputed = result ? cutWindowDelta(result, target, entry.preference.column).corners : undefined;
  return (
    <details className="jw-history-summary" data-testid="jw-history-summary">
      <summary>同列四格与冻结摘要</summary>
      <div className="tp-line te-controls">
        <label>
          历史坐标
          <select
            data-testid="jw-history-coordinate"
            value={index}
            disabled={composing}
            onChange={(event) => setIndex(Number(event.target.value))}
          >
            {entry.expected.map((point, i) => (
              <option value={i} key={coordinateText(point)}>{coordinateText(point)}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="tp-table-scroll jw-history-scroll" aria-label="历史四格对照" tabIndex={0}>
        <table className="tp-grid">
          <thead>
            <tr>
              <th scope="col">方案</th>
              <th scope="col">状态</th>
              <th scope="col">完工步</th>
              <th scope="col">峰值（B）</th>
              <th scope="col">批次</th>
              <th scope="col">首交付</th>
              <th scope="col">末交付</th>
              <th scope="col">S0 / S1 气泡</th>
            </tr>
          </thead>
          <tbody>
            {points.map((point, i) => {
              const saved = entry.expected[indexOf(point)].runs[column];
              const current = recomputed?.[i];
              const batches = tripleCohorts({ ...source, window: point.window });
              const first = current?.firstDelivery;
              const { end } = saved;
              const last = current?.lastDelivery ?? (saved.status === "completed" ? end : null);
              return (
                <tr key={labels[i]}>
                  <th scope="row">{labels[i]} {coordinateText(point)}</th>
                  <td>{statusNames[saved.status]}</td>
                  <td>{saved.status === "completed" && end !== null ? fmt(end) : "—"}</td>
                  <td>{fmt(saved.peak)}</td>
                  <td>{batches.map((rows) => rows.map((row) => row.id).join(" ")).join(" / ")}</td>
                  <td>{first != null ? fmt(first) : saved.delivered ? "待复算" : "无"}</td>
                  <td>{last !== null ? fmt(last) : saved.delivered ? "待复算" : "无"}</td>
                  <td>{end === null ? "—" : saved.busy.map((busy) => fmt(end - busy)).join(" / ")}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <details>
        <summary>冻结来源与三列摘要</summary>
        <pre tabIndex={0}>{JSON.stringify(entry, null, 2)}</pre>
      </details>
    </details>
  );
}
