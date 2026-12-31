import React, { useLayoutEffect, useRef, useState } from "react";
import { GiB } from "../src/domain.ts";
import { encodeExperiment, type Experiment } from "../src/experiment.ts";
import { projectLimit } from "../src/project-file.ts";
import { tripleExample, tripleExamples, type TripleExample } from "../src/triple-examples.ts";
import {
  createTripleRecord,
  type TripleArchive,
  type TripleRecord,
  verifyTripleRecord,
} from "../src/triple-record.ts";
import { compareTriple } from "../src/triple-scheduling.ts";
import { readTripleSource } from "../src/triple-source.ts";
import type { TripleComparison, TripleRow, TripleSource } from "../src/triple-types.ts";
import type { CutSearchArchive } from "../src/cut-search-record.ts";
import type { CutWindowArchive } from "../src/cut-window-record.ts";
import { sourceDifferences } from "../src/cut-search.ts";
import { CutSearchPanel } from "./cut-search-panel.tsx";
import { CutWindowPanel } from "./cut-window-panel.tsx";
import { TripleResults } from "./triple-results.tsx";
import "./tensor-expert-panel.css";
import "./triple-panel.css";

type Props = {
  project: Experiment;
  visible: boolean;
  includeTrace: boolean;
  update: (archive: TripleArchive | undefined) => void;
  updateCutSearch: (archive: CutSearchArchive | undefined) => void;
  updateCutWindow: (archive: CutWindowArchive | undefined) => void;
  onDraftDirty: (dirty: boolean) => void;
  onBack: () => void;
  onClose: () => void;
};

type Pending = { text: string; trigger: HTMLElement | null; apply: () => void };
const views = { editor: "来源与分段", results: "并行比较", cutsearch: "切点搜索", cutwindow: "联合搜索", history: "配置与历史" };
const fixtures: Record<TripleExample, string> = {
  TR01: "两个微批",
  TR02: "单个微批",
  TR03: "不同归属组",
  TR04: "不均衡分段",
  TR05: "非锚点卡缺 1 B",
  "TR05-fit": "恰好满足预算",
  TR06: "窗口为 1",
  TR07: "交接时离线",
  "TR07-at37": "步 37 离线",
  "TR07-at68": "步 68 离线",
  TR08: "低带宽交接",
  TR09: "禁用交接",
  TR10: "多轮交付",
  TR11: "第二段卡倍率",
  TR12: "最大层数与流量",
};
const sourceNumbers = [
  ["layers", "总层数", 2, 16],
  ["cut", "切点（S0 末层）", 1, 15],
  ["window", "批窗口", 1, 8],
  ["bandwidth", "层内带宽（B/步）", 1, 65536],
  ["latency", "层内延迟（步）", 0, 64],
  ["ppBandwidth", "交接带宽（B/步）", 1, 65536],
  ["ppLatency", "交接延迟（步）", 0, 64],
  ["fault", "离线时间（步，可留空）", 0, 1e12],
] as const;
const rowNumbers = [
  ["home", "归属组", 0, 1],
  ["input", "输入", 1, 120],
  ["output", "输出", 1, 8],
  ["first", "首选专家", 0, 3],
  ["second", "次选专家", 0, 3],
  ["weight", "首选权重", 1, 9999],
] as const;
const cardNumbers = [
  ["capacities", "净可用（B）", 0, 8 * GiB],
  ["multipliers", "计算倍率", 1, 8],
] as const;
type SourceNumber = (typeof sourceNumbers)[number][0];
type DraftRow = Record<keyof TripleRow, string>;
type Draft = Omit<TripleSource, SourceNumber | "rows" | "capacities" | "multipliers"> &
  Record<SourceNumber, string> & { rows: DraftRow[]; capacities: string[]; multipliers: string[] };

const integer = (value: string) => (/^\d+$/.test(value) ? Number(value) : NaN);
const fmt = (value: number) => value.toLocaleString("en-US");

function toDraft(source: TripleSource): Draft {
  const { rule, handoff, capacities, multipliers, rows } = source;
  return {
    rule,
    handoff,
    layers: String(source.layers),
    cut: String(source.cut),
    window: String(source.window),
    bandwidth: String(source.bandwidth),
    latency: String(source.latency),
    ppBandwidth: String(source.ppBandwidth),
    ppLatency: String(source.ppLatency),
    fault: source.fault === null ? "" : String(source.fault),
    capacities: capacities.map(String),
    multipliers: multipliers.map(String),
    rows: rows.map(({ id, home, input, output, first, second, weight }) => ({
      id,
      home: String(home),
      input: String(input),
      output: String(output),
      first: String(first),
      second: String(second),
      weight: String(weight),
    })),
  };
}

function readDraft(draft: Draft): TripleSource {
  return readTripleSource({
    ...draft,
    layers: integer(draft.layers),
    cut: integer(draft.cut),
    window: integer(draft.window),
    bandwidth: integer(draft.bandwidth),
    latency: integer(draft.latency),
    ppBandwidth: integer(draft.ppBandwidth),
    ppLatency: integer(draft.ppLatency),
    fault: draft.fault === "" ? null : integer(draft.fault),
    capacities: draft.capacities.map(integer),
    multipliers: draft.multipliers.map(integer),
    rows: draft.rows.map(({ id, home, input, output, first, second, weight }) => ({
      id,
      home: integer(home),
      input: integer(input),
      output: integer(output),
      first: integer(first),
      second: integer(second),
      weight: integer(weight),
    })),
  });
}

function describe(source: TripleSource) {
  return [
    `S0 层 1–${source.cut} · S1 层 ${source.cut + 1}–${source.layers} · 批窗口 ${source.window}`,
    source.rows
      .map(
        (r) =>
          `${r.id} G${r.home} · 输入 ${r.input} / 输出 ${r.output} · E${r.first}/${r.second} ${r.weight}/${10000 - r.weight}`,
      )
      .join("\n"),
    `层内 ${source.bandwidth} B/步 + ${source.latency} 步 · ${source.handoff ? `交接 ${source.ppBandwidth} B/步 + ${source.ppLatency} 步` : "交接已禁用"}`,
    `R0–R7 预算（B） ${source.capacities.map(fmt).join(" / ")}`,
    `R0–R7 倍率 ${source.multipliers.join(" / ")} · ${source.fault === null ? "无离线" : `步 ${fmt(source.fault)} 离线`}`,
  ].join("\n");
}

function NumberField({
  path,
  label,
  min,
  max,
  value,
  invalid,
  change,
}: {
  path: string;
  label: string;
  min: number;
  max: number;
  value: string;
  invalid: boolean;
  change: (value: string) => void;
}) {
  return (
    <input
      type={path === "fault" ? "text" : "number"}
      inputMode="numeric"
      aria-label={label}
      aria-invalid={invalid || undefined}
      title={`整数 ${min}–${max}`}
      min={min}
      max={max}
      step={1}
      value={value}
      data-field={path}
      onChange={(e) => change(e.target.value)}
    />
  );
}

export function TriplePanel(p: Props) {
  const scene = p.project.active;
  const archive: TripleArchive = p.project.triple ?? { version: 1, setups: [], records: [] };
  const retained = archive.setups.find((item) => item.scene === scene);
  const [draft, setDraft] = useState(() => toDraft(retained?.source ?? tripleExample("TR01")));
  const [draftRevision, setDraftRevision] = useState(0);
  const [origin, setOrigin] = useState(retained ? "保留配置" : "TR01");
  const [fixture, setFixture] = useState<TripleExample>("TR01");
  const [view, setView] = useState<keyof typeof views>("editor");
  const [dirty, setDirty] = useState(false);
  const [name, setName] = useState("三维混合比较");
  const [nameDirty, setNameDirty] = useState(false);
  const [status, setStatus] = useState("运行 TR01，比较两个微批的交付时间。");
  const [error, setError] = useState("");
  const [invalid, setInvalid] = useState("");
  const [selected, setSelected] = useState("");
  const record = archive.records.find((item) => item.id === selected) ?? archive.records[0];
  const [checks, setChecks] = useState(new Map<TripleRecord, string>());
  const [result, setResult] = useState<{
    comparison: TripleComparison;
    input: Draft;
    key: number;
  }>();
  const current = result?.input === draft;
  const root = useRef<HTMLElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const [confirm, setConfirm] = useState<Pending>();
  const [composing, setComposing] = useState(false);
  const ime = useRef(false);

  useLayoutEffect(() => p.onDraftDirty(dirty || nameDirty), [dirty, nameDirty, p.onDraftDirty]);
  useLayoutEffect(() => {
    if (confirm) {
      dialog.current?.showModal();
      cancelButton.current?.focus();
    }
  }, [confirm]);

  function show(next: keyof typeof views, focus = false) {
    setView(next);
    root.current?.scrollTo(0, 0);
    if (focus)
      requestAnimationFrame(() =>
        root.current?.querySelector<HTMLElement>(`[data-testid="tr-${next}"]`)?.focus(),
      );
  }

  function attempt(action: () => void) {
    if (ime.current) return;
    setError("");
    setInvalid("");
    try {
      action();
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      setError(message);
      const field = message.match(/^triple\.([^:]+):/)?.[1];
      if (field && root.current?.querySelector(`[data-field="${field}"]`)) {
        setInvalid(field);
        show(field === "record.name" ? "results" : field.startsWith("cutSearch") ? "cutsearch" : field.startsWith("cutWindow") ? "cutwindow" : "editor");
        requestAnimationFrame(() =>
          root.current?.querySelector<HTMLElement>(`[data-field="${field}"]`)?.focus(),
        );
      } else {
        root.current?.scrollTo(0, 0);
      }
    }
  }

  function change(next: Draft) {
    setDraft(next);
    setDraftRevision((revision) => revision + 1);
    setDirty(true);
    setError("");
    setInvalid("");
    setStatus("草稿已修改，重新比较后查看结果。");
  }

  function changeRow(index: number, field: keyof TripleRow, value: string) {
    change({
      ...draft,
      rows: draft.rows.map((row, i) => (i === index ? { ...row, [field]: value } : row)),
    });
  }

  function addRow() {
    const id = Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ").find((candidate) =>
      draft.rows.every((row) => row.id !== candidate),
    );
    if (!id) return;
    change({
      ...draft,
      rows: [
        ...draft.rows,
        { id, home: "0", input: "3", output: "1", first: "0", second: "2", weight: "6000" },
      ],
    });
    requestAnimationFrame(() =>
      root.current
        ?.querySelector<HTMLElement>(`[data-field="rows[${draft.rows.length}].id"]`)
        ?.focus(),
    );
  }

  function removeRow(index: number) {
    change({ ...draft, rows: draft.rows.filter((_, i) => i !== index) });
    const nextIndex = Math.min(index, draft.rows.length - 2);
    requestAnimationFrame(() =>
      root.current?.querySelector<HTMLElement>(`[data-field="rows[${nextIndex}].id"]`)?.focus(),
    );
  }

  function ask(text: string, apply: () => void) {
    setConfirm({ text, trigger: document.activeElement as HTMLElement | null, apply });
  }

  function dismiss(ok = false) {
    if (!confirm || ime.current) return;
    dialog.current?.close();
    setConfirm(undefined);
    confirm.trigger?.focus({ preventScroll: true });
    if (ok) attempt(confirm.apply);
  }

  function preview(value: TripleSource, title: string, kept = false) {
    const source = readTripleSource(value);
    const next = toDraft(source);
    let differences = "";
    try {
      const diffs = sourceDifferences(readDraft(draft), source);
      differences = diffs.length ? `与当前草稿差异：${diffs.join("；")}` : "与当前草稿相同。";
    } catch {
      differences = "当前草稿不合法，将被替换。";
    }
    ask(
      [
        title,
        dirty ? "当前未保留的输入将被替换。" : "将替换当前草稿。",
        describe(source),
        differences,
      ].join("\n"),
      () => {
        setDraft(next);
        setDraftRevision((revision) => revision + 1);
        setDirty(
          !kept &&
            JSON.stringify(next) !==
              JSON.stringify(toDraft(retained?.source ?? tripleExample("TR01"))),
        );
        setOrigin(title.replace(/^场景 [AB] · /, ""));
        setStatus("已载入 " + title);
        show("editor", true);
      },
    );
  }

  function persist(next: TripleArchive, prompt: string, after?: () => void) {
    const triple = next.setups.length || next.records.length ? next : undefined;
    const encoded = encodeExperiment({ ...p.project, triple }, p.includeTrace);
    const bytes = new TextEncoder().encode(encoded).length;
    ask(
      `${prompt}\n预计 ${fmt(bytes)} / ${fmt(projectLimit)} UTF-8 B · v${JSON.parse(encoded).schemaVersion}`,
      () => {
        p.update(triple);
        after?.();
        setStatus("已更新工程，请保存到本地文件。");
        show("history", true);
      },
    );
  }

  function retain() {
    const source = readDraft(draft);
    persist(
      {
        ...archive,
        setups: [...archive.setups.filter((item) => item.scene !== scene), { scene, source }],
      },
      `保留场景 ${scene} 的 TP+PP+EP 配置？${retained ? "将替换该场景已保留的配置。" : ""}`,
      () => {
        setDirty(false);
        setOrigin("保留配置");
      },
    );
  }

  function run() {
    const comparison = compareTriple(readDraft(draft));
    setResult((previous) => ({ comparison, input: draft, key: (previous?.key ?? 0) + 1 }));
    setStatus(`比较完成 · ${comparison.runs.length} 列已结算。`);
    show("results", true);
  }

  function saveRecord() {
    if (!result || !current) return;
    if (archive.records.length >= 2) throw Error("已达 2 条比较上限。删除一条后可继续收录。");
    const entry = createTripleRecord(crypto.randomUUID(), name, scene, result.comparison);
    persist(
      { ...archive, records: [...archive.records, entry] },
      `收录完整比较「${entry.name}」？将冻结输入和三列结算结果。`,
      () => {
        setSelected(entry.id);
        setName(entry.name);
        setNameDirty(false);
        setDirty(false);
      },
    );
  }

  function verify(entry: TripleRecord) {
    const { difference } = verifyTripleRecord(entry);
    const check = difference
      ? `首个差异 · ${difference.path} · 预期 ${JSON.stringify(difference.expected)} · 实际 ${JSON.stringify(difference.actual)}`
      : "复算一致";
    setChecks((old) => new Map(old).set(entry, check));
    setStatus("复算完成 · " + entry.name);
  }

  function deleteRecord(entry: TripleRecord) {
    persist(
      { ...archive, records: archive.records.filter((item) => item.id !== entry.id) },
      `删除比较「${entry.name}」？`,
      () => {
        setChecks((old) => {
          const next = new Map(old);
          next.delete(entry);
          return next;
        });
      },
    );
  }

  function deleteSetup() {
    if (!retained) return;
    persist(
      { ...archive, setups: archive.setups.filter((item) => item.scene !== scene) },
      `删除场景 ${scene} 的保留配置？`,
      () => {
        if (JSON.stringify(draft) === JSON.stringify(toDraft(retained.source))) {
          setOrigin("当前草稿");
          setDirty(JSON.stringify(draft) !== JSON.stringify(toDraft(tripleExample("TR01"))));
        }
      },
    );
  }

  return (
    <section
      ref={root}
      className="tensor-panel expert-panel te-panel tr-panel"
      aria-label="TP+PP+EP 混合推理"
      hidden={!p.visible}
      data-testid="tr-panel"
      onCompositionStartCapture={() => {
        ime.current = true;
        setComposing(true);
      }}
      onCompositionEndCapture={() => {
        ime.current = false;
        setComposing(false);
      }}
      onKeyDownCapture={(e) => {
        if (
          (ime.current || e.nativeEvent.isComposing || e.keyCode === 229) &&
          (e.key === "Enter" || e.key === "Escape")
        )
          e.stopPropagation();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        e.stopPropagation();
        if (!confirm && !(e.target instanceof HTMLSelectElement)) p.onBack();
      }}
    >
      <div className="tp-shell">
        <div className="tp-line tp-head">
          <h2>TP+PP+EP 混合推理</h2>
          <span className="tp-scene">
            场景 {scene} · {origin}
            {dirty ? " · 未保留草稿" : ""}
          </span>
          <button type="button" disabled={composing} data-testid="tr-parent" onClick={p.onBack}>
            返回专家并行
          </button>
          <button type="button" disabled={composing} data-testid="tr-close" onClick={p.onClose}>
            返回工作区
          </button>
        </div>
        <div className="tp-line tp-nav">
          {(Object.keys(views) as (keyof typeof views)[]).map((key) => (
            <button
              type="button"
              key={key}
              data-testid={`tr-${key}`}
              aria-pressed={view === key}
              disabled={composing}
              onClick={() => show(key)}
            >
              {views[key]}
              {key === "history" ? ` (${archive.records.length})` : ""}
            </button>
          ))}
          <span className="tp-message" data-testid="tr-status" role="status">
            {status}
          </span>
        </div>
        {error && (
          <p className="tp-error" data-testid="tr-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="tp-body">
        <div className="tp-line te-controls">
          <button
            className="tp-action"
            type="button"
            data-testid="tr-run"
            disabled={composing}
            onClick={() => attempt(run)}
          >
            运行比较
          </button>
          <small>离线教学模拟 · TP=2、PP=2、EP=2 · 逻辑步 / B</small>
        </div>
        <div hidden={view !== "editor"}>
          <div className="te-source-bar">
            <div className="tp-line">
              <label>
                样例{" "}
                <select
                  value={fixture}
                  data-testid="tr-fixture"
                  disabled={composing}
                  onChange={(e) => setFixture(e.target.value as TripleExample)}
                >
                  {tripleExamples.map((id) => (
                    <option value={id} key={id}>
                      {id} {fixtures[id]}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                data-testid="tr-preview"
                disabled={composing}
                onClick={() =>
                  attempt(() =>
                    preview(tripleExample(fixture), `${fixture} · ${fixtures[fixture]}`),
                  )
                }
              >
                预览样例
              </button>
            </div>
            <div className="tp-line tr-setup-actions">
              <button
                type="button"
                data-testid="tr-save-setup"
                disabled={composing}
                onClick={() => attempt(retain)}
              >
                保留配置
              </button>
              {retained && (
                <>
                  <button
                    type="button"
                    data-testid="tr-restore-setup"
                    disabled={composing}
                    onClick={() => attempt(() => preview(retained.source, "保留配置", true))}
                  >
                    恢复配置
                  </button>
                  <button
                    type="button"
                    data-testid="tr-delete-setup"
                    disabled={composing}
                    onClick={() => attempt(deleteSetup)}
                  >
                    删除配置
                  </button>
                </>
              )}
            </div>
          </div>
          <fieldset className="tr-fields">
            <legend>分段、方向与批窗口</legend>
            <div className="tr-source-fields">
              {sourceNumbers.map(([field, label, min, max]) => (
                <label key={field}>
                  {label}
                  <NumberField
                    path={field}
                    label={label}
                    min={min}
                    max={
                      field === "cut"
                        ? Math.max(1, Math.min(15, integer(draft.layers) - 1 || 15))
                        : max
                    }
                    value={draft[field]}
                    invalid={invalid === field}
                    change={(value) => change({ ...draft, [field]: value })}
                  />
                </label>
              ))}
              <label className="tr-toggle">
                <input
                  type="checkbox"
                  checked={draft.handoff}
                  onChange={(e) => change({ ...draft, handoff: e.target.checked })}
                />{" "}
                启用段间交接
              </label>
            </div>
          </fieldset>
          <fieldset className="tr-fields">
            <legend>八张卡的预算与计算倍率</legend>
            <div className="tr-card-fields">
              {draft.capacities.map((_, rank) => (
                <div className="tr-card-field" key={rank}>
                  <strong>
                    R{rank} · S{Math.floor(rank / 4)} G{Math.floor(rank / 2) % 2} J{rank % 2}
                  </strong>
                  {cardNumbers.map(([field, label, min, max]) => {
                    const path = `${field}[${rank}]`;
                    return (
                      <label key={field}>
                        {label}
                        <NumberField
                          path={path}
                          label={`R${rank} ${label}`}
                          min={min}
                          max={max}
                          value={draft[field][rank]}
                          invalid={invalid === path}
                          change={(value) =>
                            change({
                              ...draft,
                              [field]: draft[field].map((number, i) =>
                                i === rank ? value : number,
                              ),
                            })
                          }
                        />
                      </label>
                    );
                  })}
                </div>
              ))}
            </div>
          </fieldset>
          <fieldset className="tr-fields">
            <legend>请求与专家选择</legend>
            <p className="tr-hint">
              按输入顺序分批。标识为大写字母开头的 1–8 位大写字母或数字。两个专家须互异，权重合计
              10,000。
            </p>
            <div className="tr-row-table">
              <table className="tp-grid" aria-label="请求编辑">
                <thead>
                  <tr>
                    <th scope="col">标识</th>
                    {rowNumbers.map(([field, label]) => (
                      <th scope="col" key={field}>
                        {label}
                      </th>
                    ))}
                    <th scope="col">次选权重</th>
                    <th scope="col">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {draft.rows.map((row, index) => {
                    const rowPath = `rows[${index}]`;
                    return (
                      <tr key={index}>
                        <td>
                          <input
                            aria-label={`第 ${index + 1} 行标识`}
                            data-field={`${rowPath}.id`}
                            aria-invalid={invalid === `${rowPath}.id` || undefined}
                            value={row.id}
                            maxLength={8}
                            onChange={(e) => changeRow(index, "id", e.target.value)}
                          />
                        </td>
                        {rowNumbers.map(([field, label, min, max]) => {
                          const path = `${rowPath}.${field}`;
                          return (
                            <td key={field}>
                              <NumberField
                                path={path}
                                label={`第 ${index + 1} 行${label}`}
                                min={min}
                                max={max}
                                value={row[field]}
                                invalid={invalid === path}
                                change={(value) => changeRow(index, field, value)}
                              />
                            </td>
                          );
                        })}
                        <td>
                          {integer(row.weight) >= 1 && integer(row.weight) <= 9999
                            ? 10000 - integer(row.weight)
                            : "—"}
                        </td>
                        <td>
                          <button
                            type="button"
                            disabled={composing || draft.rows.length <= 1}
                            aria-label={`删除第 ${index + 1} 行`}
                            onClick={() => removeRow(index)}
                          >
                            删除
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <button
              type="button"
              data-testid="tr-add-row"
              disabled={composing || draft.rows.length >= 8}
              onClick={addRow}
            >
              添加请求
            </button>
          </fieldset>
        </div>
        <div hidden={view !== "results"}>
          {result ? (
            <>
              <div className="tp-line te-controls">
                {!current && (
                  <strong role="status" data-testid="tr-stale">
                    上次比较 · 当前草稿已更改，请重新运行。
                  </strong>
                )}
                <label>
                  记录名称{" "}
                  <input
                    data-testid="tr-name"
                    data-field="record.name"
                    aria-invalid={invalid === "record.name" || undefined}
                    maxLength={64}
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      setNameDirty(true);
                      setError("");
                      setInvalid("");
                    }}
                  />
                </label>
                <button
                  type="button"
                  data-testid="tr-save-record"
                  disabled={!current || composing}
                  onClick={() => attempt(saveRecord)}
                >
                  收录完整比较
                </button>
              </div>
              <TripleResults key={result.key} comparison={result.comparison} />
            </>
          ) : (
            <p>运行当前草稿后，可查看三列结果。</p>
          )}
        </div>
        <div hidden={view !== "cutsearch"}>
          <CutSearchPanel
            scene={scene}
            identity={`${p.project.projectId}:${scene}`}
            project={p.project}
            includeTrace={p.includeTrace}
            composing={composing}
            tripleRecords={archive.records}
            draftSignature={JSON.stringify(draft)}
            readDraft={() => readDraft(draft)}
            attempt={attempt}
            ask={ask}
            previewSource={(source, title) => preview(source, title)}
            applyCut={(cut) => {
              change({ ...draft, cut: String(cut) });
              setStatus(`已将切点 ${cut} 写回草稿。手工运行比较可核实三列结果。`);
              show("cutsearch", true);
            }}
            update={p.updateCutSearch}
            setStatus={setStatus}
          />
        </div>
        <div hidden={view !== "cutwindow"}>
          <CutWindowPanel
            visible={p.visible && view === "cutwindow"}
            scene={scene}
            identity={`${p.project.projectId}:${scene}`}
            project={p.project}
            includeTrace={p.includeTrace}
            composing={composing}
            tripleRecords={archive.records}
            draftSignature={String(draftRevision)}
            readDraft={() => readDraft(draft)}
            attempt={attempt}
            ask={ask}
            previewSource={(source, title) => preview(source, title)}
            applyCoordinate={(cut, window) => {
              change({ ...draft, cut: String(cut), window: String(window) });
              setStatus(`已应用切点 ${cut}、窗口 ${window}。运行比较可核对三列结果。`);
              show("cutwindow", true);
            }}
            update={p.updateCutWindow}
            setStatus={setStatus}
          />
        </div>
        <section
          className="tp-history"
          aria-label="TP+PP+EP 配置与历史"
          hidden={view !== "history"}
        >
          <p>
            完整比较 {archive.records.length}/2 · 工程上限 {fmt(projectLimit)} B · triple-v1
          </p>
          {record ? (
            <>
              <div className="tp-line te-controls">
                <label>
                  查看记录{" "}
                  <select
                    data-testid="tr-record"
                    value={record.id}
                    disabled={composing}
                    onChange={(e) => setSelected(e.target.value)}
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
                  data-testid="tr-verify"
                  disabled={composing}
                  onClick={() => attempt(() => verify(record))}
                >
                  独立复算
                </button>
                <button
                  type="button"
                  data-testid="tr-restore-record"
                  disabled={composing}
                  onClick={() => attempt(() => preview(record.source, `冻结来源 · ${record.name}`))}
                >
                  恢复来源至草稿
                </button>
                <button
                  type="button"
                  data-testid="tr-delete-record"
                  disabled={composing}
                  onClick={() => attempt(() => deleteRecord(record))}
                >
                  删除记录
                </button>
              </div>
              {archive.records.map((entry) => (
                <article key={entry.id} className="tp-entry" aria-current={entry.id === record.id}>
                  <h3 data-testid="tr-title">{entry.name}</h3>
                  <p>
                    场景 {entry.scene} · {entry.source.layers} 层 · 切点 {entry.source.cut} ·{" "}
                    {entry.source.rows.length} 行请求
                  </p>
                  <strong data-testid="tr-check" role="status">
                    {checks.get(entry) ?? "未复核"}
                  </strong>
                  <details>
                    <summary>冻结输入与预期</summary>
                    <pre tabIndex={0}>{JSON.stringify(entry, null, 2)}</pre>
                  </details>
                </article>
              ))}
            </>
          ) : (
            <p>尚未收录比较。完成运行后，可在“并行比较”页收录。</p>
          )}
        </section>
      </div>
      {confirm && (
        <dialog
          ref={dialog}
          aria-label="确认修改"
          onCancel={(e) => {
            e.preventDefault();
            dismiss();
          }}
        >
          <h2>确认修改</h2>
          <p tabIndex={0} data-testid="tr-preview-text">
            {confirm.text}
          </p>
          <div className="tp-line">
            <button
              type="button"
              ref={cancelButton}
              data-testid="tr-cancel"
              onClick={() => dismiss()}
            >
              取消
            </button>
            <button
              type="button"
              className="tp-action"
              data-testid="tr-confirm"
              onClick={() => dismiss(true)}
            >
              确认
            </button>
          </div>
        </dialog>
      )}
    </section>
  );
}
