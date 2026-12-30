import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { encodeExperiment, type Experiment } from "../src/experiment.ts";
import { captureExpert } from "../src/expert-source.ts";
import { projectLimit } from "../src/project-file.ts";
import { tensorExpertExample, tensorExpertExamples, type TEExample } from "../src/tensor-expert-examples.ts";
import {
  createTensorExpertRecord,
  verifyTensorExpertRecordAsync,
  type TensorExpertArchive,
  type TensorExpertRecord,
} from "../src/tensor-expert-record.ts";
import { compareTensorExpertAsync } from "../src/tensor-expert-scheduling.ts";
import {
  fromExpert,
  loadTensorExpertFlow,
  readTensorExpertSource,
  tensorExpertPlans,
} from "../src/tensor-expert-source.ts";
import type { TEComparison, TEPlacement, TEProgress, TESource } from "../src/tensor-expert-types.ts";
import type { ExpertDraft } from "./expert-editor.tsx";
import { focusTensorExpertIssue, TensorExpertEditor } from "./tensor-expert-editor.tsx";
import { TensorExpertResults } from "./tensor-expert-results.tsx";
import "./tensor-expert-panel.css";

type Props = {
  project: Experiment;
  seed: ExpertDraft;
  visible: boolean;
  includeTrace: boolean;
  update: (archive: TensorExpertArchive | undefined) => void;
  onDraftDirty: (dirty: boolean) => void;
  onBack: () => void;
  onClose: () => void;
};
type Mode = "run" | "stage" | "round";
type Job = { abort: AbortController; mode: Mode; pause: boolean; next?: () => void; last?: TEProgress };
type Pending = { text: string; trigger: HTMLElement | null; apply: () => void };
const views = { editor: "来源与分组", results: "并行比较", history: "配置与历史" };
const labels = {
  common: "共享计算",
  "shared-ring": "共享环",
  dispatch: "分发",
  compute: "专家计算",
  "expert-ring": "专家环",
  combine: "回送",
  merge: "合并",
};
const modes = { linear: "连续", "round-robin": "轮转", manual: "手动" };
const fmt = (value: number) => value.toLocaleString("en-US");
const titles: Record<string, string> = {
  TE01: "两类通信的代价",
  TE02: "带宽与排名",
  TE03: "全双工",
  TE04: "交错卡序",
  TE05: "缺 1 B",
  TE06: "队首等待",
  TE07: "稀疏层与归位",
  TE08: "纯 EP 对照",
  TE09: "在途截断",
  TE10: "缺失方向",
  TE11: "工程复现",
  TE12: "长时钟",
};
function describe(source: TESource) {
  const { members, requests, modelId, overrides, offline } = source.expert.settings;
  const plans = tensorExpertPlans(source).map(
    (plan) => "TP " + plan.degree + " × EP " + plan.groups + "　" + (plan.blockers[0] ?? "可运行"),
  );
  return [
    modelId +
      " · " +
      members.length +
      " 卡 · " +
      modes[source.placement] +
      "放置 · R = " +
      fmt(source.replicated),
    requests.length + " 行请求 · " + overrides.length + " 处覆盖 · " + offline.length + " 个离线目标",
    ...plans,
  ].join("\n");
}
function progressLabel(p: TEProgress) {
  const phase = p.phase ? labels[p.phase] : "";
  const iteration = p.ring
    ? " · " + (p.ring === "all-gather" ? "收集" : "归约散射") + " " + ((p.iteration ?? 0) + 1)
    : "";
  return (
    "TP " +
    p.degree +
    " · 第 " +
    p.round +
    " 轮 · 第 " +
    p.layer +
    " 层 · " +
    phase +
    iteration +
    " · " +
    fmt(p.step) +
    " 步"
  );
}

export function TensorExpertPanel(p: Props) {
  const scene = p.project.active;
  const archive: TensorExpertArchive = p.project.tensorExpert ?? { version: 1, setups: [], records: [] };
  const retained = archive.setups.find((item) => item.scene === scene);
  const [draft, setDraft] = useState<TESource>(() =>
    retained ? structuredClone(retained.source) : tensorExpertExample("TE01"),
  );
  const [origin, setOrigin] = useState(retained ? "保留配置" : "TE01");
  const [fixture, setFixture] = useState<TEExample>("TE01");
  const [placement, setPlacement] = useState<TEPlacement>("linear");
  const [epoch, setEpoch] = useState(0);
  const [view, setView] = useState<keyof typeof views>("editor");
  const [dirty, setDirty] = useState(false);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("分片比较");
  const [nameDirty, setNameDirty] = useState(false);
  const [status, setStatus] = useState("先运行 TE01，对照四张卡的三种分组。");
  const [error, setError] = useState("");
  const [selected, setSelected] = useState("");
  const record = archive.records.find((r) => r.id === selected) ?? archive.records[0];
  const [checks, setChecks] = useState(new Map<TensorExpertRecord, string>());
  const [result, setResult] = useState<{
    comparison: TEComparison;
    input: TESource;
    history?: string;
    key: number;
  }>();
  const current = result?.input === draft && !editing;
  const root = useRef<HTMLElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [confirm, setConfirm] = useState<Pending>();
  const [composing, setComposing] = useState(false);
  const ime = useRef(false);
  const [activity, setActivity] = useState<"running" | "paused" | "verify" | "rebuild">();
  const job = useRef<Job>();
  const pending = !!activity;
  const locked = pending || composing;
  const blocked = locked || editing;
  useLayoutEffect(
    () => p.onDraftDirty(dirty || editing || nameDirty),
    [dirty, editing, nameDirty, p.onDraftDirty],
  );
  useEffect(
    () => () => {
      job.current?.abort.abort();
      job.current?.next?.();
      job.current = undefined;
    },
    [],
  );
  useLayoutEffect(() => {
    if (confirm) dialog.current?.showModal();
  }, [confirm]);
  function show(next: keyof typeof views) {
    setView(next);
    root.current?.scrollTo(0, 0);
  }
  function fail(cause: unknown) {
    setError(cause instanceof Error ? cause.message : String(cause));
    root.current?.scrollTo(0, 0);
  }
  function attempt(action: () => void) {
    setError("");
    try {
      action();
    } catch (e) {
      fail(e);
    }
  }
  function ask(text: string, apply: () => void) {
    setConfirm({ text, trigger: document.activeElement as HTMLElement | null, apply });
  }
  function dismiss(ok = false) {
    dialog.current?.close();
    setConfirm(undefined);
    confirm?.trigger?.focus({ preventScroll: true });
    if (ok && confirm) attempt(confirm.apply);
  }
  function preview(value: TESource, title: string, kept = false, flow = false) {
    const source = readTensorExpertSource(value);
    const scope = flow
      ? "只替换请求、归属、选择、覆盖和离线脚本。保留当前模型、卡序、放置、容量、方向与计算成本。"
      : "替换本页来源和配置，不修改原专家并行实验或已收录历史。";
    ask(
      [title, scope, dirty || editing ? "当前未保留的输入将被替换。" : "", describe(source)]
        .filter(Boolean)
        .join("\n"),
      () => {
        setDraft(source);
        setEpoch((old) => old + 1);
        setEditing(false);
        setDirty(!kept);
        setOrigin(title);
        setStatus("已载入 " + title);
        show("editor");
      },
    );
  }
  function persist(next: TensorExpertArchive, text: string, after?: () => void) {
    const tensorExpert = next.records.length || next.setups.length ? next : undefined;
    let encoded: string;
    try {
      encoded = encodeExperiment({ ...p.project, tensorExpert }, p.includeTrace);
    } catch (failure) {
      const size = String(failure).match(/(\d+)\s*\/\s*(\d+)\s*UTF-8 B/i);
      if (!size || Number(size[2]) !== projectLimit) throw failure;
      const used = Number(size[1]);
      const removable = [
        ...archive.setups.map((item) => "场景 " + item.scene + " 的配置"),
        ...archive.records.map((item) => "「" + item.name + "」"),
      ];
      fail(
        "工程预计 " +
          fmt(used) +
          " / " +
          fmt(projectLimit) +
          " UTF-8 B，超出 " +
          fmt(used - projectLimit) +
          " B。可删除" +
          (removable.join("、") || "工程内的其他实验记录") +
          "后再试。",
      );
      return;
    }
    const bytes = new TextEncoder().encode(encoded).length;
    ask(
      text +
        "\n预计 " +
        fmt(bytes) +
        " / " +
        fmt(projectLimit) +
        " UTF-8 B · v" +
        JSON.parse(encoded).schemaVersion,
      () => {
        p.update(tensorExpert);
        after?.();
        setStatus("已更新工程，请保存到本地文件。");
        show("history");
      },
    );
  }
  function retain() {
    const source = readTensorExpertSource(draft);
    persist(
      { ...archive, setups: [...archive.setups.filter((s) => s.scene !== scene), { scene, source }] },
      "保留场景 " + scene + " 的 TP+EP 配置？" + (retained ? "将替换该场景的原配置。" : ""),
      () => setDirty(false),
    );
  }
  function saveRecord() {
    if (!result || !current || result.history) return;
    if (archive.records.length >= 2) throw Error("已达 2 条比较上限。请先删除不再需要的记录。");
    const entry = createTensorExpertRecord(crypto.randomUUID(), name, scene, result.comparison);
    persist(
      { ...archive, records: [...archive.records, entry] },
      "收录完整比较「" + entry.name + "」？将冻结输入和所有候选的结算结果。",
      () => {
        setSelected(entry.id);
        setNameDirty(false);
        setDirty(false);
      },
    );
  }
  function stop() {
    const active = job.current;
    if (!active) return;
    job.current = undefined;
    active.abort.abort();
    active.next?.();
    setActivity(undefined);
    setStatus("已取消，保留上次有效结果和观察点。");
  }
  function advance(mode: Mode) {
    const active = job.current;
    if (!active) {
      void execute(mode);
      return;
    }
    if (!active.next) return;
    const wake = active.next;
    active.mode = mode;
    active.next = undefined;
    active.pause = false;
    setActivity("running");
    wake();
  }
  async function execute(mode: Mode, history?: TensorExpertRecord, verify = false) {
    if (job.current) return;
    const active: Job = { abort: new AbortController(), mode, pause: false };
    job.current = active;
    setError("");
    setActivity(verify ? "verify" : history ? "rebuild" : "running");
    setStatus(verify ? "正在独立复算…" : history ? "正在重建冻结结果…" : "正在比较…");
    let lastUpdate = -Infinity;
    function progress(point: TEProgress) {
      if (job.current !== active) return;
      const prev = active.last;
      active.last = point;
      if (
        active.pause ||
        (prev &&
          (active.mode === "stage" ||
            (active.mode === "round" && (prev.round !== point.round || prev.degree !== point.degree))))
      ) {
        setStatus("已暂停 · 下一段 " + progressLabel(point));
        setActivity("paused");
        return new Promise<void>((resolve) => {
          active.next = resolve;
        });
      }
      const now = performance.now();
      if (now - lastUpdate > 100) {
        lastUpdate = now;
        setStatus((verify ? "复算中 · " : history ? "重建中 · " : "运行中 · ") + progressLabel(point));
      }
    }
    try {
      const options = { signal: active.abort.signal, progress, stages: !history };
      if (history && verify) {
        const { difference } = await verifyTensorExpertRecordAsync(history, options);
        if (job.current !== active) return;
        const message = difference
          ? "存在差异 · " +
            difference.path +
            " " +
            JSON.stringify({ expected: difference.expected, actual: difference.actual })
          : "复算一致";
        setChecks((old) => new Map(old).set(history, message));
        setStatus("复算完成。");
        return;
      }
      const comparison = await compareTensorExpertAsync(history?.source ?? draft, options);
      if (job.current !== active) return;
      setResult((old) => ({
        comparison,
        input: history?.source ?? draft,
        history: history?.name,
        key: (old?.key ?? 0) + 1,
      }));
      setStatus((history ? "重建完成" : "比较完成") + " · " + comparison.runs.length + " 列已结算。");
      show("results");
    } catch (e) {
      if (job.current === active) {
        fail(e);
        setStatus("执行未完成。");
      }
    } finally {
      if (job.current === active) {
        job.current = undefined;
        setActivity(undefined);
      }
    }
  }
  return (
    <section
      ref={root}
      className="tensor-panel expert-panel te-panel"
      aria-label="TP+EP 混合推理"
      hidden={!p.visible}
      data-testid="te-panel"
      onCompositionStartCapture={() => {
        ime.current = true;
        setComposing(true);
      }}
      onCompositionEndCapture={() => {
        ime.current = false;
        setComposing(false);
      }}
      onKeyDownCapture={(event) => {
        if (
          (ime.current || event.nativeEvent.isComposing || event.keyCode === 229) &&
          (event.key === "Escape" || event.key === "Enter")
        )
          event.stopPropagation();
      }}
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          !confirm &&
          !root.current?.querySelector("dialog[open]") &&
          !(event.target instanceof HTMLSelectElement)
        ) {
          event.stopPropagation();
          if (pending) stop();
          else p.onBack();
        }
      }}
    >
      <div className="tp-shell">
        <div className="tp-line tp-head">
          <h2>TP+EP 混合推理</h2>
          <span className="tp-scene">
            场景 {scene} · {origin}
            {dirty || editing ? " · 未保留草稿" : ""}
          </span>
          <button type="button" disabled={locked} data-testid="te-parent" onClick={p.onBack}>
            返回专家并行
          </button>
          <button type="button" disabled={locked} data-testid="te-close" onClick={p.onClose}>
            返回工作区
          </button>
        </div>
        <div className="tp-line tp-nav">
          {(Object.keys(views) as (keyof typeof views)[]).map((key) => (
            <button
              type="button"
              key={key}
              data-testid={"te-" + key}
              aria-pressed={view === key}
              disabled={composing}
              onClick={() => show(key)}
            >
              {views[key]}
              {key === "history" ? " (" + archive.records.length + ")" : ""}
            </button>
          ))}
          <span className="tp-message" data-testid="te-status" role="status">
            {status}
          </span>
        </div>
        {editing && !composing && (
          <button
            type="button"
            data-testid="te-fix"
            onClick={() => {
              show("editor");
              requestAnimationFrame(() => {
                if (root.current) focusTensorExpertIssue(root.current);
              });
            }}
          >
            定位未完成的输入
          </button>
        )}
        {error && (
          <p role="alert" className="tp-error" data-testid="te-error">
            {error}
          </p>
        )}
      </div>
      <div className="tp-body">
        <div className="tp-line te-controls">
          <button
            type="button"
            className="tp-action"
            disabled={blocked}
            data-testid="te-run"
            onClick={() => advance("run")}
          >
            全部执行
          </button>
          {(["round", "stage"] as const).map((k) => (
            <button
              type="button"
              key={k}
              data-testid={"te-next-" + k}
              disabled={editing || composing || (pending && activity !== "paused")}
              onClick={() => advance(k)}
            >
              {k === "stage" ? "下一阶段 / 环轮" : "下一解码轮"}
            </button>
          ))}
          {activity === "running" && (
            <button
              type="button"
              data-testid="te-pause"
              onClick={() => {
                if (job.current) job.current.pause = true;
              }}
            >
              暂停
            </button>
          )}
          {activity === "paused" && (
            <button type="button" data-testid="te-resume" onClick={() => advance("run")}>
              继续
            </button>
          )}
          {pending && (
            <button type="button" data-testid="te-stop" onClick={stop}>
              {activity === "verify" ? "取消复算" : activity === "rebuild" ? "取消重建" : "取消运行"}
            </button>
          )}
          <small>离线模拟 · 同号通道各发完整向量 · 阶段间同步 · 逻辑步 / B</small>
        </div>
        <div hidden={view !== "editor"}>
          <div className="te-source-bar">
            <div className="tp-line">
              <label>
                样例{" "}
                <select
                  disabled={locked}
                  value={fixture}
                  data-testid="te-fixture"
                  onChange={(e) => setFixture(e.target.value as TEExample)}
                >
                  {tensorExpertExamples.map((id) => (
                    <option key={id} value={id}>
                      {id} {titles[id]}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                disabled={locked}
                data-testid="te-preview"
                onClick={() => attempt(() => preview(tensorExpertExample(fixture), fixture))}
              >
                预览样例
              </button>
            </div>
            <div className="tp-line">
              <label>
                EP 放置{" "}
                <select
                  value={placement}
                  disabled={locked}
                  data-testid="te-import-placement"
                  onChange={(e) => setPlacement(e.target.value as TEPlacement)}
                >
                  {(Object.keys(modes) as TEPlacement[]).map((key) => (
                    <option key={key} value={key}>
                      {modes[key]}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                disabled={locked}
                data-testid="te-from-expert"
                onClick={() =>
                  attempt(() =>
                    preview(
                      fromExpert(captureExpert(p.seed.nodes, p.seed.settings), placement),
                      "专家并行 · " + modes[placement],
                    ),
                  )
                }
              >
                从专家并行复制
              </button>
            </div>
            <button
              type="button"
              disabled={blocked}
              data-testid="te-save-setup"
              onClick={() => attempt(retain)}
            >
              保留配置
            </button>
          </div>
          <TensorExpertEditor
            key={epoch}
            source={draft}
            onChange={(value) => {
              setDraft(value);
              setDirty(true);
              setError("");
              setStatus("草稿已修改，运行后查看新结果。");
            }}
            onEditing={setEditing}
            disabled={pending}
          />
        </div>
        <div hidden={view !== "results"}>
          {result ? (
            <>
              <div className="tp-line te-controls">
                {result.history ? (
                  <strong>冻结历史 · {result.history}</strong>
                ) : (
                  <>
                    {!current && (
                      <strong role="status" data-testid="te-stale">
                        上次比较 · 当前草稿已更改，请重新执行。
                      </strong>
                    )}
                    <label>
                      记录名称{" "}
                      <input
                        data-testid="te-name"
                        maxLength={64}
                        value={name}
                        disabled={pending}
                        onChange={(e) => {
                          setName(e.target.value);
                          setNameDirty(true);
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      data-testid="te-save-record"
                      disabled={blocked || !current}
                      onClick={() => attempt(saveRecord)}
                    >
                      收录完整比较
                    </button>
                  </>
                )}
              </div>
              <TensorExpertResults key={result.key} comparison={result.comparison} />
            </>
          ) : (
            <p>运行当前草稿后可按 TP 宽度对照各列。</p>
          )}
        </div>
        <section className="tp-history" hidden={view !== "history"} aria-label="TP+EP 配置与历史">
          <p>
            比较 {archive.records.length}/2 · 工程上限 {fmt(projectLimit)} B · tensor-expert-v1
          </p>
          {retained && (
            <div className="tp-line te-controls">
              <strong>
                场景 {scene} · {retained.source.expert.settings.modelId}
              </strong>
              <button
                type="button"
                disabled={locked}
                data-testid="te-restore"
                onClick={() => attempt(() => preview(retained.source, "保留配置", true))}
              >
                恢复配置
              </button>
              <button
                type="button"
                disabled={locked}
                data-testid="te-delete-setup"
                onClick={() =>
                  persist(
                    { ...archive, setups: archive.setups.filter((x) => x !== retained) },
                    "删除场景 " + scene + " 的配置？已收录比较仍可复算。",
                  )
                }
              >
                删除配置
              </button>
            </div>
          )}
          {record ? (
            <>
              <div className="tp-line te-controls">
                <label>
                  查看记录{" "}
                  <select
                    data-testid="te-record"
                    value={record.id}
                    disabled={locked}
                    onChange={(e) => setSelected(e.target.value)}
                  >
                    {archive.records.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  disabled={locked}
                  data-testid="te-verify"
                  onClick={() => void execute("run", record, true)}
                >
                  独立复算
                </button>
                <button
                  type="button"
                  disabled={locked}
                  data-testid="te-rebuild"
                  onClick={() => void execute("run", record)}
                >
                  重建结果
                </button>
                <button
                  type="button"
                  disabled={locked}
                  data-testid="te-copy-record"
                  onClick={() => attempt(() => preview(record.source, "冻结来源 · " + record.name))}
                >
                  复制冻结来源
                </button>
                <button
                  type="button"
                  disabled={blocked}
                  data-testid="te-load"
                  onClick={() =>
                    attempt(() =>
                      preview(
                        loadTensorExpertFlow(draft, record.source),
                        "仅载入流量 · " + record.name,
                        false,
                        true,
                      ),
                    )
                  }
                >
                  仅载入流量
                </button>
                <button
                  type="button"
                  disabled={locked}
                  data-testid="te-delete-record"
                  onClick={() =>
                    persist(
                      { ...archive, records: archive.records.filter((r) => r !== record) },
                      "删除比较「" + record.name + "」？",
                      () => {
                        setChecks((old) => {
                          const next = new Map(old);
                          next.delete(record);
                          return next;
                        });
                      },
                    )
                  }
                >
                  删除记录
                </button>
              </div>
              {archive.records.map((entry) => (
                <article key={entry.id} className="tp-entry" aria-current={entry === record}>
                  <h3 data-testid="te-title">{entry.name}</h3>
                  <p>
                    场景 {entry.scene} · {entry.source.expert.settings.modelId} ·{" "}
                    {entry.source.expert.settings.members.length} 卡 · {modes[entry.source.placement]}
                  </p>
                  <strong data-testid="te-check" role="status">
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
            <p>尚未收录比较。运行后可在“并行比较”页收录完整结果。</p>
          )}
        </section>
      </div>
      {confirm && (
        <dialog
          ref={dialog}
          aria-label="确认修改"
          onCancel={(event) => {
            event.preventDefault();
            dismiss();
          }}
        >
          <h2>确认修改</h2>
          <p tabIndex={0} data-testid="te-preview-text">
            {confirm.text}
          </p>
          <div className="tp-line">
            <button type="button" data-testid="te-cancel" onClick={() => dismiss()}>
              取消
            </button>
            <button type="button" data-testid="te-confirm" className="tp-action" onClick={() => dismiss(true)}>
              确认
            </button>
          </div>
        </dialog>
      )}
    </section>
  );
}
