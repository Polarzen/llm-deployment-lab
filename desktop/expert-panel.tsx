import type { CutSearchArchive } from "../src/cut-search-record.ts";
import type { CutWindowArchive } from "../src/cut-window-record.ts";
import type { TripleArchive } from "../src/triple-record.ts";
import { TriplePanel } from "./triple-panel.tsx";
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { TensorExpertPanel } from "./tensor-expert-panel.tsx";
import type { TensorExpertArchive } from "../src/tensor-expert-record.ts";
import type { RebalanceArchive } from "../src/expert-rebalance-record.ts";
import { RebalancePanel } from "./rebalance-panel.tsx";
import type { MigrationArchive } from "../src/expert-migration-record.ts";
import { MigrationPanel, type MigrationSeed } from "./migration-panel.tsx";
import { BalancePanel } from "./balance-panel.tsx";
import type { BalanceArchive } from "../src/expert-balance-record.ts";
import { exportNodeSetup, importNodeSetup, newClusterNode, openClusterSetup } from "../src/cluster-setup.ts";
import { expertExample, expertExamples, type ExpertExample } from "../src/expert-examples.ts";
import {
  captureExpertSetup,
  createExpertRecord,
  openExpertSetup,
  previewExpertRecord,
  verifyExpertRecordAsync,
  type ExpertArchive,
  type ExpertPoint,
  type ExpertRecord,
} from "../src/expert-record.ts";
import { compareExpertAsync } from "../src/expert-scheduling.ts";
import { captureExpert } from "../src/expert-source.ts";
import type { ExpertColumn, ExpertComparison, ExpertSource } from "../src/expert-types.ts";
import { activeScene, encodeExperiment, type Experiment } from "../src/experiment.ts";
import { openHybridSetup } from "../src/hybrid-record.ts";
import { projectLimit } from "../src/project-file.ts";
import { ExpertEditor, expertDraftFromNodes, type ExpertDraft } from "./expert-editor.tsx";
import { ExpertResults } from "./expert-results.tsx";
import "./tensor-panel.css";
import "./expert-panel.css";

type Props = {
  visible: boolean;
  scene: "A" | "B";
  session: number;
  project: Experiment;
  draftPending: boolean;
  includeTrace: boolean;
  update: (archive: ExpertArchive | undefined) => void;
  updateBalance: (archive: BalanceArchive | undefined) => void;
  updateRebalance: (archive: RebalanceArchive | undefined) => void;
  updateTriple: (archive: TripleArchive | undefined) => void;
  updateCutSearch: (archive: CutSearchArchive | undefined) => void;
  updateCutWindow: (archive: CutWindowArchive | undefined) => void;
  onTripleDirty: (dirty: boolean) => void;
  updateTensorExpert: (archive: TensorExpertArchive | undefined) => void;
  onTensorExpertDirty: (dirty: boolean) => void;
  updateMigration: (archive: MigrationArchive | undefined) => void;
  onMigrationDraftDirty: (dirty: boolean) => void;
  onClose: () => void;
};
type Tab = "editor" | "results" | "history";
type Origin = "blank" | "workspace" | "cluster" | "hybrid";
type Confirmation = { text: string; apply: () => void; trigger: HTMLElement | null };

const titles: Record<string, string> = {
  EP01: "激活与常驻",
  EP02: "两份选择，一个聚合包",
  EP03: "跨机量相同，完成步不同",
  EP04: "本地选择",
  EP05: "显存差 1 B",
  EP06: "物理方向争用",
  EP07: "后到与队首阻塞",
  EP08: "稀疏专家层与覆盖",
  EP09: "传输中断",
  EP10: "逆置换与权重",
  EP11: "保留与复算",
  EP12: "最大聚合包与长时钟",
  "EP12-fast": "长时钟 · 快方向",
  "EP12-grid": "八卡 · 最大编辑规模",
};
const columns: Record<ExpertColumn, string> = {
  replica: "全副本",
  linear: "连续",
  "round-robin": "轮转",
  manual: "手动",
};
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const formatBytes = (n: number) => n.toLocaleString("en-US");
const summary = (column: ExpertColumn, end: number | null) =>
  columns[column] + " " + (end === null ? "受阻" : end + " 步");
function fromCaptured({ nodes, source }: { nodes: ExpertDraft["nodes"]; source: ExpertSource }): ExpertDraft {
  return { nodes, settings: structuredClone(source.settings) };
}

function RecordEvidence({ record }: { record: ExpertRecord }) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>原始条件与紧凑证据</summary>
      {open && <pre tabIndex={0}>{JSON.stringify({
        origin: record.origin, source: record.source, selected: record.selected, expected: record.expected,
      }, null, 2)}</pre>}
    </details>
  );
}

function ExpertPlacementPanel(p: Props & { onBalance: (draft: ExpertDraft) => void; onMigration: () => void; onTriple: () => void; onTensorExpert: (draft: ExpertDraft) => void }) {
  const archive: ExpertArchive = p.project.expert ?? { version: 1, setups: [], records: [] };
  const setup = archive.setups.find((s) => s.scene === p.scene);
  const cluster = p.project.cluster?.setups.find((s) => s.scene === p.scene);
  const hybrid = p.project.hybrid?.setups.find((s) => s.scene === p.scene);
  const scene = activeScene(p.project);
  const workspaceRevision = scene.workspace.snapshot.revision;
  const [draft, setDraft] = useState<ExpertDraft>(() =>
    fromCaptured(setup ? openExpertSetup(setup) : expertExample("EP03")),
  );
  const [fixture, setFixture] = useState<ExpertExample | "">(setup ? "" : "EP03");
  const [origin, setOrigin] = useState(setup ? "保留配置" : "EP03");
  const [epoch, setEpoch] = useState(0);
  const [tab, setTab] = useState<Tab>("editor");
  const [status, setStatus] = useState(
    setup ? "已载入当前配置，尚未运行。" : "可运行 EP03，也可复制本场景的设备。",
  );
  const [error, setError] = useState("");
  const [job, setJob] = useState<"run" | "verify">();
  const [editing, setEditing] = useState(false);
  const [comparison, setComparison] = useState<ExpertComparison>();
  const [point, setPoint] = useState<ExpertPoint | null>(null);
  const [name, setName] = useState("专家并行对照");
  const [checks, setChecks] = useState<Map<ExpertRecord, string>>(() => new Map());
  const [confirm, setConfirm] = useState<Confirmation>();
  const editor = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const ticket = useRef(0);
  const revision = useRef(0);
  const unfinished = useRef(false);
  const current = useRef({ p, workspaceRevision, cluster, hybrid });
  current.current = { p, workspaceRevision, cluster, hybrid };

  function clearRun() {
    ticket.current++;
    setJob(undefined);
    setComparison(undefined);
    setPoint(null);
    setConfirm(undefined);
  }

  useEffect(() => () => { ticket.current++; }, []);
  useLayoutEffect(() => {
    if (!p.visible) {
      if (job) stop();
      setPoint(null);
      setConfirm(undefined);
    }
  }, [p.visible]);
  const previousSource = useRef({ workspaceRevision, cluster, hybrid });
  useLayoutEffect(() => {
    const previous = previousSource.current;
    previousSource.current = { workspaceRevision, cluster, hybrid };
    if (previous.workspaceRevision !== workspaceRevision || previous.cluster !== cluster || previous.hybrid !== hybrid) {
      clearRun();
      setStatus("工程来源已变化。可重新复制设备并运行。");
    }
  }, [workspaceRevision, cluster, hybrid]);

  useLayoutEffect(() => {
    ticket.current++;
    setJob(undefined);
  }, [p.project.expert]);

  useLayoutEffect(() => {
    if (confirm && dialog.current && !dialog.current.open) {
      dialog.current.showModal();
      dialog.current.querySelector<HTMLElement>("[data-testid=expert-cancel]")?.focus();
    }
  }, [confirm]);

  function show(next: Tab) {
    setTab(next);
    if (panel.current) panel.current.scrollTop = 0;
  }

  function attempt(fn: () => void) {
    setError("");
    try {
      fn();
    } catch (e) {
      setError(errorText(e));
    }
  }

  function ask(text: string, apply: () => void) {
    const snapshot = current.current;
    const draftRevision = revision.current;
    setConfirm({
      text,
      trigger: document.activeElement instanceof HTMLElement ? document.activeElement : null,
      apply: () => {
        const now = current.current;
        if (!now.p.visible || now.p.project !== snapshot.p.project ||
            now.p.session !== snapshot.p.session || now.p.scene !== snapshot.p.scene ||
            now.p.includeTrace !== snapshot.p.includeTrace ||
            now.workspaceRevision !== snapshot.workspaceRevision || revision.current !== draftRevision) {
          throw new Error("工程或草稿已变化，请重新预览。");
        }
        apply();
      },
    });
  }

  function dismiss(yes = false) {
    const saved = confirm;
    dialog.current?.close();
    setConfirm(undefined);
    if (yes && saved) attempt(saved.apply);
    requestAnimationFrame(() => {
      if (!current.current.p.visible) return;
      const trigger = saved?.trigger;
      if (trigger?.isConnected && !trigger.closest("[hidden]")) trigger.focus();
      else panel.current?.querySelector<HTMLElement>(".tp-nav [aria-pressed=true]")?.focus();
    });
  }

  function change(next: ExpertDraft) {
    revision.current++;
    clearRun();
    setDraft(next);
    setFixture("");
    setError("");
    setStatus("配置已编辑。重新运行后可收录。");
  }

  function editPending(value: boolean) {
    if (unfinished.current === value) return;
    unfinished.current = value;
    setEditing(value);
    if (value) {
      revision.current++;
      clearRun();
      setStatus("请完成当前输入后再运行或保留配置。");
    } else {
      setStatus("当前编辑已结束，可运行对照或保留配置。");
    }
  }

  function replace(next: ExpertDraft, title: string, sample: ExpertExample | "" = "") {
    change(next);
    unfinished.current = false;
    setEditing(false);
    setEpoch((i) => i + 1);
    setFixture(sample);
    setOrigin(title);
    setStatus("已载入" + title + "。请核对设备、专家层和选择。");
    show("editor");
  }

  function checkEditor() {
    const invalid = editor.current?.querySelector<HTMLElement>(
      "input:invalid,select:invalid,textarea:invalid,[aria-invalid=true]",
    );
    if (!unfinished.current && !invalid) return;
    show("editor");
    if (invalid) {
      for (let el = invalid.parentElement; el && el !== editor.current; el = el.parentElement) {
        if (el instanceof HTMLDetailsElement) el.open = true;
      }
      requestAnimationFrame(() => {
        invalid.focus();
        invalid.scrollIntoView({ block: "center" });
      });
    }
    throw new Error("请先修正标记的输入，再继续。");
  }

  function start(kind: NonNullable<typeof job>) {
    const key = ++ticket.current;
    const snapshot = current.current;
    setError("");
    setJob(kind);
    return () => {
      const now = current.current;
      return key !== ticket.current || !now.p.visible ||
        now.p.session !== snapshot.p.session || now.p.scene !== snapshot.p.scene ||
        now.workspaceRevision !== snapshot.workspaceRevision || now.cluster !== snapshot.cluster ||
        now.hybrid !== snapshot.hybrid || now.p.project.expert !== snapshot.p.project.expert;
    };
  }

  async function run() {
    clearRun();
    const stale = start("run");
    try {
      checkEditor();
      const source = captureExpert(draft.nodes, draft.settings);
      setStatus("正在以同一份硬件和请求预检、计算四列…");
      const result = await compareExpertAsync(source, stale);
      if (stale() || !result) return;
      setComparison(result);
      show("results");
      setStatus("比较完成。 " + result.runs.map(({ plan, end }) => summary(plan.column, end)).join("　"));
    } catch (e) {
      if (!stale()) {
        setError(errorText(e));
        setStatus("无法完成比较。");
      }
    } finally {
      if (!stale()) setJob(undefined);
    }
  }

  async function verify(record: ExpertRecord) {
    const stale = start("verify");
    setStatus("正在按记录中的条件独立复算…");
    try {
      const check = await verifyExpertRecordAsync(record, stale);
      if (stale()) return;
      const message = check.status === "unavailable"
        ? "无法复核　" + check.reason
        : check.status === "consistent"
          ? "复算一致"
          : "复算发现 " + check.differences.length + " 处差异。首处　" + JSON.stringify(check.firstDifference);
      setChecks((prev) => new Map(prev).set(record, message));
      setStatus(check.status === "consistent"
        ? "复算一致。未保存的时间区间按记录规则重建。"
        : "请查看记录下的复算详情。");
    } catch (e) {
      if (!stale()) {
        setError(errorText(e));
        setStatus("无法完成复算。");
      }
    } finally {
      if (!stale()) setJob(undefined);
    }
  }

  function stop() {
    ticket.current++;
    setJob(undefined);
    setStatus(job === "verify" ? "已取消复算。" : "已取消计算。可按同一输入重新运行。");
  }

  function write(next: ExpertArchive, question: string, message: string, done?: () => void) {
    const expert = next.records.length || next.setups.length ? next : undefined;
    let encoded: string;
    try {
      encoded = encodeExperiment({ ...p.project, expert }, p.includeTrace);
    } catch (e) {
      const limit = errorText(e).match(/([0-9]+) \/ ([0-9]+) UTF-8 B/);
      if (!limit) throw e;
      const [bytes, maximum] = limit.slice(1).map(Number);
      throw new Error("预计工程 " + formatBytes(bytes) + " / " + formatBytes(maximum) +
        " UTF-8 B，超出 " + formatBytes(bytes - maximum) + " B。可删除不需要的记录或配置，也可在工程菜单取消附带轨迹后重试。");
    }
    const bytes = new TextEncoder().encode(encoded).length;
    const size = "预计工程 " + formatBytes(bytes) + " / " + formatBytes(projectLimit) + " UTF-8 B";
    const compatibility = expert
      ? "保存格式 v15。旧客户端无法打开，可从工程菜单另存副本。"
      : "保存格式 v" + (JSON.parse(encoded) as { schemaVersion: number }).schemaVersion + "。";
    ask(question + "\n" + size + "\n" + compatibility, () => {
      p.update(expert);
      setStatus(message + "　" + size + "。未写入文件，请从工程菜单保存。");
      done?.();
    });
  }

  function retain() {
    checkEditor();
    const item = captureExpertSetup(p.scene, draft.nodes, captureExpert(draft.nodes, draft.settings));
    write(
      { ...archive, setups: [...archive.setups.filter((s) => s.scene !== p.scene), item] },
      (setup ? "覆盖" : "保留") + "场景 " + p.scene + " 的配置？",
      "已保留场景 " + p.scene + " 的配置。",
    );
  }

  function record() {
    if (!comparison || job || unfinished.current) throw new Error("请先完成当前比较。");
    if (!name.trim()) throw new Error("请输入记录名称。");
    if (archive.records.length >= 2) throw new Error("本工程已有两条专家记录。请先另存或删除一条。");
    // A blocked column has diagnostics but no observed clock position to save.
    const selected = point && comparison.runs.some(run => run.plan.column === point.column && run.end !== null)
      ? point : null;
    const entry = createExpertRecord(crypto.randomUUID(), name.trim(), p.scene, comparison, selected, {
      session: p.session, sourceRevision: workspaceRevision, draftRevision: revision.current,
    });
    write(
      { ...archive, records: [...archive.records, entry] },
      "收录「" + entry.name + "」及本次完整对照？",
      "已收录「" + entry.name + "」。",
      () => show("history"),
    );
  }

  function preview(record: ExpertRecord) {
    checkEditor();
    const { settings, differences } = previewExpertRecord(draft.nodes, draft.settings, record);
    const changes = differences.map(({ path, expected, actual }) =>
      path + "　" + JSON.stringify(expected) + " → " + JSON.stringify(actual)).join("\n");
    ask(
      "载入「" + record.name + "」的 " + settings.requests.length + " 条请求、" +
        settings.overrides.length + " 处覆盖与 " + settings.offline.length + " 项离线事件？\n" +
        "请求归属随物理卡。继续使用当前设备、卡序、放置和链路。\n" +
        "历史 → 当前草稿，共 " + differences.length + " 处差异\n" + changes,
      () => replace({ ...draft, settings }, "历史请求与故障"),
    );
  }

  function previewCopy(next: ExpertDraft, title: string, sample: ExpertExample | "" = "", note = "") {
    const nodes = next.nodes.map((node) => {
      const cards = node.workspace.snapshot.devices.filter((d) => d.kind === "gpu");
      return node.name + " [" + node.id + "]　" + (cards.map((card) => card.name + " [" + card.id + "]").join("、") || "无 GPU");
    }).join("\n");
    const cardCount = next.nodes.reduce((count, node) =>
      count + node.workspace.snapshot.devices.filter((device) => device.kind === "gpu").length, 0);
    const selectedCount = next.settings.members.filter((member) => member.gpu).length;
    const rankHint = cardCount > selectedCount ? "\n" + (cardCount - selectedCount) + " 张设备未参与，确认后可手动选卡。" : "";
    const ranks = next.settings.members.map((m, i) =>
      "R" + i + "　" + (m.gpu ? m.node + "/" + m.gpu : "待选") + "　倍率 " + m.multiplier).join("\n");
    ask(
      "将" + title + "复制到场景 " + p.scene + " 的草稿？未保留的编辑会被替换。\n" +
        "工作区修订 " + workspaceRevision + " · 草稿修订 " + revision.current + "\n" +
        "模型 " + (next.settings.modelId || "待选 MoE 模型") + "\n" +
        nodes + "\n" + ranks + rankHint + "\n" + next.settings.links.length + " 个单向链路。" + (note ? "\n" + note : ""),
      () => replace(next, title, sample),
    );
  }

  function copy(kind: Origin) {
    if (kind === "blank") {
      previewCopy(expertDraftFromNodes([newClusterNode("H1", "虚拟主机")]), "空白节点");
    } else if (kind === "workspace") {
      const node = importNodeSetup(exportNodeSetup({
        id: "H1", name: "当前单机", workspace: scene.workspace, positions: scene.positions, instances: [],
      }));
      previewCopy(expertDraftFromNodes([node]), "当前单机", "",
        p.draftPending ? "仅复制已应用的单机配置。" : "");
    } else if (kind === "cluster" && cluster) {
      const { nodes, links } = openClusterSetup(cluster);
      previewCopy(
        expertDraftFromNodes(nodes, links.map((link) => ({ ...link, fromGpu: null, toGpu: null }))),
        "已保留集群", "",
        "保留机间方向。同机方向请核对编辑器中的初始值。",
      );
    } else if (kind === "hybrid" && hybrid) {
      const { nodes, source } = openHybridSetup(hybrid);
      const next = expertDraftFromNodes(nodes, source.settings.links, source.settings.members);
      const copied = source.settings.links;
      next.settings.links = next.settings.links.filter((edge) => copied.some((link) =>
        edge.from === link.from && edge.to === link.to && edge.fromGpu === link.fromGpu && edge.toGpu === link.toGpu,
      ));
      previewCopy(
        next,
        "已保留混合并行", "",
        "按原阶段和段内 Rank 排序。原混合模型需重新选择 MoE 模型。",
      );
    } else {
      throw new Error("本场景尚未保留对应配置。");
    }
  }

  const pending = job !== undefined;
  return (
    <section
      ref={panel}
      className="tensor-panel expert-panel"
      hidden={!p.visible}
      data-testid="expert-panel"
      aria-label="专家并行实验"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) {
          e.stopPropagation();
        } else if (e.key === "Escape" && !e.defaultPrevented && !confirm && !panel.current?.querySelector("dialog[open]")) {
          e.stopPropagation();
          p.onClose();
        }
      }}
    >
      <div className="tp-shell">
        <div className="tp-line tp-head">
          <h2>专家并行</h2>
          <button type="button" data-testid="expert-tensor-expert-mode" onClick={() => {
            clearRun();
            p.onTensorExpert(draft);
          }}>TP+EP 混合推理</button>
          <button type="button" data-testid="expert-triple-mode" onClick={() => {
            clearRun();
            p.onTriple();
          }}>TP+PP+EP 混合推理</button>
          <button type="button" data-testid="expert-migration-mode" onClick={p.onMigration}>专家权重迁移</button>
          <button type="button" data-testid="expert-balance-mode" onClick={()=>{clearRun();p.onBalance({nodes:draft.nodes.map(node=>importNodeSetup(exportNodeSetup(node))),settings:structuredClone(draft.settings)});}}>复制与均衡</button>
          <span className="tp-scene">
            场景 {p.scene} · Simulation · {point && tab === "results" ? columns[point.column] : "四列对照"} · 修订 {workspaceRevision}/{revision.current}
          </span>
          <label>
            参考输入{" "}
            <select
              data-testid="expert-example"
              value={fixture}
              onChange={(e) => setFixture(e.target.value as ExpertExample)}
            >
              <option disabled value="">当前草稿</option>
              {expertExamples.map((id) => <option key={id} value={id}>{id}　{titles[id]}</option>)}
            </select>
          </label>
          <button type="button" data-testid="expert-example-preview" disabled={!fixture}
            onClick={() => attempt(() => {
              if (fixture) previewCopy(fromCaptured(expertExample(fixture)),
                fixture + (titles[fixture] ? " · " + titles[fixture] : ""), fixture);
            })}>
            预览样例
          </button>
          <button type="button" className="tp-action" data-testid="expert-run" disabled={pending} onClick={run}>
            运行对照
          </button>
          {pending && (
            <button type="button" data-testid="expert-stop" onClick={stop}>
              {job === "verify" ? "取消复算" : "取消计算"}
            </button>
          )}
          <button type="button" data-testid="expert-close" onClick={p.onClose}>返回工作区</button>
        </div>
        <div className="tp-line tp-nav" role="group" aria-label="专家并行视图">
          {(["editor", "results", "history"] as const).map((key, i) => (
            <button type="button" key={key} aria-pressed={tab === key} data-testid={"expert-view-" + key}
              onClick={() => show(key)}>
              {["布置与资源", "结果对照", "配置与历史 (" + archive.records.length + ")"][i]}
            </button>
          ))}
          <span className="tp-message" role="status" data-testid="expert-status">{status}</span>
        </div>
        {error && <div className="tp-error" role="alert">{error}</div>}
      </div>
      <div className="tp-body">
        <div hidden={tab !== "editor"}>
          <div className="tp-line tp-sources">
            <strong>复制来源</strong>
            <button type="button" data-testid="expert-from-blank" onClick={() => attempt(() => copy("blank"))}>空白节点</button>
            <button type="button" data-testid="expert-from-workspace" onClick={() => attempt(() => copy("workspace"))}>当前单机</button>
            <button type="button" data-testid="expert-from-cluster" disabled={!cluster} onClick={() => attempt(() => copy("cluster"))}>已保留集群</button>
            <button type="button" data-testid="expert-from-hybrid" disabled={!hybrid} onClick={() => attempt(() => copy("hybrid"))}>已保留混合并行</button>
            <button type="button" data-testid="expert-setup" disabled={pending || editing} onClick={() => attempt(retain)}>保留当前配置</button>
            {setup && (
              <button type="button" data-testid="expert-restore" onClick={() => attempt(() =>
                previewCopy(fromCaptured(openExpertSetup(setup)), "本场景保留的配置"))}>
                恢复配置
              </button>
            )}
          </div>
          <p className="tp-caption">
            来源 {origin} · 每份选择由归属卡发送，专家计算后返回原位置。方向预检检查全部脚本位置，包括可能被拒绝的请求。
          </p>
          <div ref={editor}>
            <ExpertEditor key={epoch} draft={draft} onChange={change} onPending={editPending} />
          </div>
        </div>
        {tab === "results" && (
          comparison ? (
            <>
              <div className="tp-line tp-save">
                <label>
                  记录名称{" "}
                  <input data-testid="expert-record-name" value={name} maxLength={64}
                    onChange={(e) => setName(e.target.value)} />
                </label>
                <button type="button" data-testid="expert-record" disabled={pending} onClick={() => attempt(record)}>
                  收录完整比较
                </button>
                <span>脚本选择 · 离线解码 · 整数 B 与逻辑步</span>
              </div>
              {p.visible && <ExpertResults comparison={comparison} point={point} onPoint={setPoint} />}
            </>
          ) : <p>{job === "run" ? "四列比较正在运行。" : "配置设备、专家放置和请求后运行四列比较。"}</p>
        )}
        <div hidden={tab !== "history"} className="tp-history">
          <h2>保留的配置与运行记录</h2>
          <p>保留配置用于继续编辑。记录包含原条件和紧凑证据，可独立复算。配置与记录分别写入工程 v15。</p>
          {archive.setups.map((item) => (
            <div className="tp-line" key={item.scene}>
              <strong>场景 {item.scene} · {item.source.settings.modelId} · {item.source.settings.members.length} 张卡</strong>
              {item.scene === p.scene && (
                <button type="button" onClick={() => attempt(() =>
                  previewCopy(fromCaptured(openExpertSetup(item)), "本场景保留的配置"))}>
                  恢复到编辑器
                </button>
              )}
              <button type="button" data-testid="expert-delete-setup" disabled={pending} onClick={() => attempt(() =>
                write({ ...archive, setups: archive.setups.filter((s) => s !== item) },
                  "删除场景 " + item.scene + " 的保留配置？", "已删除配置。"))}>
                删除配置
              </button>
            </div>
          ))}
          {!archive.records.length && <p>还没有运行记录。完成四列比较后，可选择观察点并收录。</p>}
          {archive.records.map((entry) => (
            <section key={entry.id} className="tp-entry">
              <div className="tp-line">
                <h3>{entry.name}</h3>
                <span>场景 {entry.scene} · {entry.source.settings.modelId} · {entry.source.rule} / {entry.source.linkRule}</span>
                <button type="button" data-testid="expert-verify" disabled={pending} onClick={() => verify(entry)}>独立复算</button>
                <button type="button" data-testid="expert-load" disabled={pending || editing} onClick={() => attempt(() => preview(entry))}>
                  载入请求与故障
                </button>
                <button type="button" data-testid="expert-delete-record" disabled={pending} onClick={() => attempt(() =>
                  write({ ...archive, records: archive.records.filter((r) => r !== entry) },
                    "确认删除「" + entry.name + "」？", "已删除记录。", () => {
                      setChecks((old) => {
                        const next = new Map(old);
                        next.delete(entry);
                        return next;
                      });
                    }))}>
                  删除记录
                </button>
              </div>
              <p>
                {entry.source.settings.members.map((m) => m.node + "/" + m.gpu).join(" → ")}
                {entry.source.settings.requests.length} 条请求
              </p>
              <p>{entry.expected.map(({ column, end }) => summary(column, end)).join("　　")}</p>
              <strong role="status">{checks.get(entry) ?? "未复核"}</strong>
              <RecordEvidence record={entry} />
            </section>
          ))}
        </div>
      </div>
      {confirm && (
        <dialog ref={dialog} aria-label="确认修改" onCancel={(e) => {
          e.preventDefault();
          dismiss();
        }}>
          <h2>确认修改</h2>
          <p tabIndex={0}>{confirm.text}</p>
          <div className="tp-line">
            <button type="button" data-testid="expert-cancel" onClick={() => dismiss()}>取消</button>
            <button type="button" className="tp-action" data-testid="expert-confirm" onClick={() => dismiss(true)}>确认</button>
          </div>
        </dialog>
      )}
    </section>
  );
}

export function ExpertPanel(p: Props) {
  const [mode,setMode]=useState<"placement"|"balance"|"rebalance"|"migration"|"tensorExpert"|"triple">("placement");
  const [tripleVisited,setTripleVisited]=useState(false);
  const [tensorExpertSeed,setTensorExpertSeed]=useState<ExpertDraft>();
  const [migrationVisited,setMigrationVisited]=useState(false);
  const [migrationBack,setMigrationBack]=useState<"placement"|"rebalance">("placement");
  const [migrationSeed,setMigrationSeed]=useState<MigrationSeed>();

  function startMigration(back: typeof migrationBack, source?: MigrationSeed) {
    setMigrationBack(back);
    setMigrationSeed(source);
    setMigrationVisited(true);
    setMode("migration");
  }

  function leaveMigration() {
    setMode(migrationBack);
    requestAnimationFrame(() => document.querySelector<HTMLElement>(
      `[data-testid="${migrationBack === "rebalance" ? "rebalance" : "expert"}-migration-mode"]`,
    )?.focus());
  }
  const [balanceSeed,setBalanceSeed]=useState<React.ComponentProps<typeof RebalancePanel>["seed"]>();
  const [visited,setVisited]=useState(false);
  const [seed,setSeed]=useState<ExpertDraft|null>(null);
  return <>
    <ExpertPlacementPanel {...p} visible={p.visible&&mode==="placement"} onBalance={draft=>{setSeed(draft);setVisited(true);setMode("balance");}}
      onMigration={()=>startMigration("placement")}
      onTriple={()=>{setTripleVisited(true);setMode("triple");}}
      onTensorExpert={current=>{setTensorExpertSeed(current);setMode("tensorExpert");}}/>
    {tripleVisited&&<TriplePanel visible={p.visible&&mode==="triple"} project={p.project}
      update={p.updateTriple} updateCutSearch={p.updateCutSearch} updateCutWindow={p.updateCutWindow} includeTrace={p.includeTrace} onDraftDirty={p.onTripleDirty}
      onClose={p.onClose} onBack={()=>{
        setMode("placement");
        requestAnimationFrame(()=>document.querySelector<HTMLElement>('[data-testid="expert-triple-mode"]')?.focus());
      }}/>}
    {tensorExpertSeed&&<TensorExpertPanel visible={p.visible&&mode==="tensorExpert"} project={p.project}
      seed={tensorExpertSeed} update={p.updateTensorExpert} includeTrace={p.includeTrace}
      onDraftDirty={p.onTensorExpertDirty} onClose={p.onClose} onBack={()=>{
        setMode("placement");
        requestAnimationFrame(()=>document.querySelector<HTMLElement>('[data-testid="expert-tensor-expert-mode"]')?.focus());
      }}/> }
    {visited&&<BalancePanel visible={p.visible&&mode==="balance"} scene={p.scene} session={p.session}
      project={p.project} draftPending={p.draftPending} includeTrace={p.includeTrace} seed={seed}
      update={p.updateBalance} onExpert={()=>setMode("placement")} onClose={p.onClose}
      onRebalance={value=>{setBalanceSeed(value);setMode("rebalance");}}/>}
    {balanceSeed!==undefined&&<RebalancePanel visible={p.visible&&mode==="rebalance"} scene={p.scene} session={p.session}
      project={p.project} draftPending={p.draftPending} includeTrace={p.includeTrace} seed={balanceSeed}
      update={p.updateRebalance} onBalance={()=>setMode("balance")}
      onMigration={source=>startMigration("rebalance",source)} onClose={p.onClose}/>}
    {migrationVisited&&<MigrationPanel visible={p.visible&&mode==="migration"} project={p.project}
      includeTrace={p.includeTrace} update={p.updateMigration} seed={migrationSeed}
      onDraftDirty={p.onMigrationDraftDirty} onBack={leaveMigration} onClose={p.onClose}
      backLabel={migrationBack==="rebalance"?"返回动态重平衡":"返回专家并行"}/>}
  </>;
}
