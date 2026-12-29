import React, { useCallback, useLayoutEffect, useRef, useState } from "react";
import {
  type EditableNode, exportNodeSetup, importNodeSetup, newClusterNode, openClusterSetup,
} from "../src/cluster-setup.ts";
import { compareRebalanceAsync } from "../src/expert-rebalance.ts";
import {
  rebalanceExample, rebalanceExamples, type RebalanceExample,
} from "../src/expert-rebalance-examples.ts";
import {
  captureRebalanceSetup, createRebalanceRecord, openRebalanceSetup, verifyRebalanceRecordAsync,
  type RebalanceArchive, type RebalancePoint, type RebalanceRecord,
} from "../src/expert-rebalance-record.ts";
import {
  initialRebalance, loadRebalanceFlow, readRebalanceSource,
} from "../src/expert-rebalance-source.ts";
import type {
  RebalanceColumn, RebalanceComparison, RebalanceSource,
} from "../src/expert-rebalance-types.ts";
import { openBalanceSetup } from "../src/expert-balance-record.ts";
import { openExpertSetup } from "../src/expert-record.ts";
import { initialBalance, type BalanceSource } from "../src/expert-replication.ts";
import { captureExpert, expertOwners } from "../src/expert-source.ts";
import { activeScene, encodeExperiment, type Experiment } from "../src/experiment.ts";
import { openHybridSetup } from "../src/hybrid-record.ts";
import { projectLimit } from "../src/project-file.ts";
import { expertDraftFromNodes, type ExpertDraft } from "./expert-editor.tsx";
import { RebalanceEditor } from "./rebalance-editor.tsx";
import { RebalanceResults } from "./rebalance-results.tsx";
import "./rebalance-panel.css";

type Config = { nodes: EditableNode[]; source: RebalanceSource };
type Props = {
  visible: boolean;
  scene: "A" | "B";
  session: number;
  project: Experiment;
  includeTrace: boolean;
  draftPending: boolean;
  seed: { nodes: EditableNode[]; source: BalanceSource } | null;
  update: (archive: RebalanceArchive | undefined) => void;
  onBalance: () => void;
  onMigration: (value: Config) => void;
  onClose: () => void;
};
type View = "editor" | "results" | "history";
type Activity = "running" | "stepping" | "pausing" | "paused" | "verifying";
type DeviceSource = "blank" | "workspace" | "cluster" | "hybrid" | "expert";
type Confirmation = {
  title: string;
  text: string;
  trigger: HTMLElement | null;
  applies: () => boolean;
  apply?: () => void;
};
type Context = {
  visible: boolean; scene: Props["scene"]; session: number; project: Experiment;
  workspaceRevision: number;
};
type Result = { comparison: RebalanceComparison; complete: boolean };
type Job = {
  kind: "comparison" | "verification";
  context: Context;
  pauseAtBoundary: boolean;
  previousResult?: Result;
  release?: () => void;
};

const emptyArchive: RebalanceArchive = { version: 1, setups: [], records: [] };
const initialLabels: Record<RebalanceSource["initial"], string> = {
  primary: "仅主份", manual: "复制手动额外表", auto: "复制已预览的自动表",
};
const heatLabels: Record<BalanceSource["heat"]["kind"], string> = {
  manual: "手动冻结热度", planned: "先验配置（批次计划热度）", history: "历史实绩热度",
};
const columnLabels: Record<RebalanceColumn, string> = {
  static: "静态", periodic: "固定周期", threshold: "失衡阈值", guarded: "阈值与冷却",
};
const numberText = (value: number) => value.toLocaleString("en-US");
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const deviceSources: Array<{ id: DeviceSource; label: string }> = [
  { id: "blank", label: "空白草稿" },
  { id: "workspace", label: "当前单机" },
  { id: "cluster", label: "保留集群" },
  { id: "hybrid", label: "保留混合" },
  { id: "expert", label: "保留 EP" },
];

function sameContext(a: Context, b: Context) {
  return b.visible && a.scene === b.scene && a.session === b.session &&
    a.project === b.project && a.workspaceRevision === b.workspaceRevision;
}

function openDraft(project: Experiment, scene: Props["scene"]) {
  const setup = project.rebalance?.setups.find(item => item.scene === scene);
  return setup
    ? { value: openRebalanceSetup(setup), origin: "本场景保留配置" }
    : { value: rebalanceExample("RB01"), origin: "RB01" };
}

function deviceDraft({ nodes, settings }: ExpertDraft): Config {
  try {
    const base = initialBalance(captureExpert(nodes, settings));
    return { nodes, source: initialRebalance(base, "primary") };
  } catch {
    // The editor needs a form value before the selected nodes can constitute an ExpertSource.
    const { source } = rebalanceExample("RB01");
    const { requests, overrides, offline } = settings;
    return {
      nodes,
      source: {
        ...source,
        initial: "primary",
        base: {
          ...source.base, budget: 0, copies: [],
          heat: {
            ...source.base.heat, kind: "manual", layers: settings.layers,
            counts: settings.manual.map(() => 0),
          },
          source: { ...source.base.source, nodes: [], settings },
        },
        templates: [{ id: "A", requests, overrides, offline }],
        sequence: ["A"],
      },
    };
  }
}

function describeSource(value: Config, scene: Props["scene"], title: string) {
  const { base, initial, templates, sequence } = value.source;
  const { settings, model, nodes } = base.source;
  const list = (rows: string[], fallback = "无") => rows.length ? rows.join("；") : fallback;
  return [
    `场景 ${scene} · ${title}`,
    `节点 ${list(value.nodes.map(node => node.name + " (" + node.id + ")"))}`,
    `物理卡 ${list(settings.members.filter(member => member.node && member.gpu).map(
      (member) => member.node + "/" + member.gpu + " ×" + member.multiplier,
    ), "待指定")}`,
    `模型 ${settings.modelId || "待指定"}${settings.modelId && model.revision ? " · " + model.revision : ""}；专家层 ${settings.layers.join(", ") || "待指定"}`,
    `框架 ${settings.engine}；Ctx ${settings.context}；P ${settings.window}；共享/专家/合并成本 ${settings.common}/${settings.compute}/${settings.merge}`,
    `主份 ${list(settings.manual.map((rank, expert) => "E" + expert + "@R" + rank), "待指定")}`,
    `预算 ${base.budget}；${initialLabels[initial]}：${list(base.copies.map(copy => "E" + copy.expert + "@R" + copy.rank))}`,
    `初始表依据 ${initial === "primary" ? "主份" : heatLabels[base.heat.kind]}${initial === "auto" ? " · 建立时物化" : ""}；滚动窗口为空`,
    `方向 ${list(settings.links.map(link => (link.fromGpu ? link.from + "/" + link.fromGpu : link.from) +
      "→" + (link.toGpu ? link.to + "/" + link.toGpu : link.to) +
      " " + link.bandwidth + " B/步 + " + link.latency + " 步" + (link.enabled ? "" : "（禁用）")))}`,
    `脚本 ${templates.length} 个模板、${sequence.length} 批；各模板（请求/覆盖/离线） ${list(templates.map(
      template => template.id + " " + template.requests.length + "/" + template.overrides.length + "/" + template.offline.length,
    ))}`,
    `资源占用 ${list(nodes.flatMap(node => node.pools.map(pool =>
      node.node + "/" + pool.id + " " + pool.reserved + "/" + pool.capacity + " B" +
      (pool.owners.length ? " · " + pool.owners.map(owner => owner.ownerId + " " + owner.bytes + " B").join("、") : ""),
    )), "待建立设备绑定")}`,
    `设备压力与故障 ${list(nodes.flatMap(node => node.faults.filter(fault => fault.enabled).map(
      fault => node.node + "/" + fault.target + " " + fault.kind +
        ("bytes" in fault ? " " + fault.bytes + " B" : ""),
    )))}`,
    `模板离线事件 ${list(templates.flatMap(template => template.offline.map(fault =>
      template.id + " · " + fault.node + "/" + (fault.gpu ?? "整机") + " @ " + fault.step + " 步",
    )))}`,
    "输入与设备快照复制到独立草稿。",
  ].join("\n");
}

function Evidence({ record }: { record: RebalanceRecord }) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>冻结输入与证据</summary>
      {open && <pre tabIndex={0}>{JSON.stringify(record, null, 2)}</pre>}
    </details>
  );
}

export function RebalancePanel(p: Props) {
  const archive = p.project.rebalance ?? emptyArchive;
  const workspaceRevision = activeScene(p.project).workspace.snapshot.revision;
  const [draft, setDraft] = useState(() => openDraft(p.project, p.scene));
  const [epoch, setEpoch] = useState(0);
  const [fixture, setFixture] = useState<RebalanceExample>("RB01");
  const [initial, setInitial] = useState<RebalanceSource["initial"]>("manual");
  const [primary, setPrimary] = useState<"manual" | "linear" | "round-robin">("manual");
  const [tab, setTab] = useState<View>("editor");
  const [status, setStatus] = useState("草稿已就绪。");
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [composing, setComposing] = useState(false);
  const [activity, setActivity] = useState<Activity>();
  const [result, setResult] = useState<Result>();
  const [name, setName] = useState("动态重平衡比较");
  const [checks, setChecks] = useState(() => new Map<RebalanceRecord, string>());
  const [confirmation, setConfirmation] = useState<Confirmation>();

  const root = useRef<HTMLElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const unfinished = useRef(false);
  const composition = useRef(false);
  const point = useRef<RebalancePoint | null>(null);
  const job = useRef<Job>();
  const current = useRef<Context>({ ...p, workspaceRevision });
  const previous = useRef(current.current);
  const draftRevision = useRef(0);
  const revealed = useRef(0);
  const view = useRef<View>("editor");
  const scroll = useRef<Partial<Record<View, number>>>({});
  const viewFocus = useRef<Partial<Record<View, HTMLElement>>>({});
  current.current = {
    visible: p.visible, scene: p.scene, session: p.session, project: p.project, workspaceRevision,
  };

  function show(next: View, restoreFocus = false) {
    if (view.current === next) return;
    if (root.current) scroll.current[view.current] = root.current.scrollTop;
    view.current = next;
    setTab(next);
    requestAnimationFrame(() => {
      if (view.current !== next || !current.current.visible || !root.current) return;
      root.current.scrollTop = scroll.current[next] ?? 0;
      const target = viewFocus.current[next];
      if (restoreFocus && target?.isConnected && target.getClientRects().length)
        target.focus({ preventScroll: true });
    });
  }

  function detachJob() {
    const work = job.current;
    job.current = undefined;
    work?.release?.();
    return work;
  }

  useLayoutEffect(() => () => { detachJob(); }, []);

  useLayoutEffect(() => {
    const before = previous.current;
    const now = current.current;
    previous.current = now;
    if (before.scene !== now.scene || before.session !== now.session ||
      before.project.projectId !== now.project.projectId) {
      detachJob();
      draftRevision.current++;
      revealed.current = 0;
      unfinished.current = false;
      composition.current = false;
      point.current = null;
      view.current = "editor";
      scroll.current = {};
      viewFocus.current = {};
      setDraft(openDraft(now.project, now.scene));
      setEpoch(value => value + 1);
      setTab("editor");
      setStatus("草稿已就绪。");
      setError("");
      setActivity(undefined);
      setEditing(false);
      setComposing(false);
      setResult(undefined);
      setName("动态重平衡比较");
      setChecks(new Map());
      setConfirmation(undefined);
      if (root.current) root.current.scrollTop = 0;
    } else if (!sameContext(before, now)) {
      const stopped = detachJob();
      if (stopped?.kind === "comparison") {
        setResult(undefined);
        point.current = null;
      }
      if (stopped) setStatus("会话已改变，计算已取消。");
      setActivity(undefined);
      setConfirmation(undefined);
      if (!now.visible && composition.current) {
        composition.current = false;
        setComposing(false);
      }
    }
  }, [p.project, p.scene, p.session, p.visible, workspaceRevision]);

  useLayoutEffect(() => {
    if (confirmation && dialog.current && !dialog.current.open) {
      dialog.current.showModal();
      dialog.current.querySelector<HTMLElement>("[data-testid=rb-cancel]")?.focus();
    }
  }, [confirmation]);

  const markEditing = useCallback((blocked: boolean) => {
    unfinished.current = blocked;
    setEditing(blocked);
  }, []);
  const markPoint = useCallback((value: RebalancePoint | null) => { point.current = value; }, []);

  function attempt(action: () => void) {
    if (composition.current) return;
    setError("");
    try { action(); } catch (failure) { setError(errorText(failure)); }
  }

  function ask(title: string, text: string, apply?: () => void) {
    const snapshot = current.current;
    const revision = draftRevision.current;
    setConfirmation({
      title, text, apply,
      applies: () => sameContext(snapshot, current.current) && revision === draftRevision.current,
      trigger: document.activeElement instanceof HTMLElement ? document.activeElement : null,
    });
  }

  function dismiss(accepted = false) {
    if (composition.current || !confirmation) return;
    const modal = confirmation;
    dialog.current?.close();
    setConfirmation(undefined);
    if (accepted && modal.apply) attempt(() => {
      if (!modal.applies()) throw Error("草稿或工程已改变，请重新预览。");
      modal.apply?.();
    });
    requestAnimationFrame(() => {
      if (!current.current.visible) return;
      if (modal.trigger?.isConnected && !modal.trigger.closest("[hidden]") &&
        !modal.trigger.matches(":disabled")) {
        modal.trigger.focus();
      } else {
        root.current?.querySelector<HTMLElement>(`[data-rb-view=${view.current}]`)?.focus();
      }
    });
  }

  function edited(value: Config) {
    if (job.current?.kind === "comparison") {
      detachJob();
      setActivity(undefined);
    }
    draftRevision.current++;
    setDraft(old => ({ ...old, value }));
    setResult(undefined);
    point.current = null;
    setStatus(result ? "草稿已更新。旧比较已失效，请重新运行。" : "草稿已更新。");
    setError("");
  }

  function replace(value: Config, origin: string) {
    edited(value);
    setDraft({ value, origin });
    unfinished.current = false;
    setEditing(false);
    setEpoch(value => value + 1);
    show("editor");
    setStatus("已载入 " + origin + "。");
  }

  function capture() {
    const invalid = editor.current?.querySelector<HTMLElement>(
      "input:invalid, textarea:invalid, select:invalid, [aria-invalid=true]",
    );
    if (unfinished.current || invalid) {
      show("editor");
      if (invalid) {
        for (let parent = invalid.parentElement; parent && parent !== editor.current;
          parent = parent.parentElement) {
          if (parent instanceof HTMLDetailsElement) parent.open = true;
        }
        requestAnimationFrame(() => {
          invalid.focus();
          invalid.scrollIntoView({ block: "center" });
        });
      }
      throw Error("请完成标记的草稿字段。");
    }
    const { nodes, source } = draft.value;
    return readRebalanceSource({
      ...source,
      base: { ...source.base, source: captureExpert(nodes, source.base.source.settings) },
    });
  }

  function previewSource(value: Config, title: string) {
    ask("预览来源", describeSource(value, p.scene, title), () => replace(value, title));
  }

  function copyBalance(from: "current" | "stored") {
    const retained = p.project.balance?.setups.find(item => item.scene === p.scene);
    const value = from === "current" ? p.seed : retained ? openBalanceSetup(retained) : null;
    if (!value) throw Error("没有可复制的复制与均衡配置。");
    const nodes = value.nodes.map(node => importNodeSetup(exportNodeSetup(node)));
    const source = initialRebalance(value.source, initial);
    previewSource({ nodes, source }, from === "current" ? "当前复制与均衡" : "保留复制与均衡");
  }

  function copyDevices(kind: DeviceSource, title: string) {
    if (kind === "blank") {
      previewSource(deviceDraft(expertDraftFromNodes([newClusterNode("H1", "虚拟主机")])), title);
      return;
    }
    if (kind === "workspace") {
      const scene = activeScene(p.project);
      const node = importNodeSetup(exportNodeSetup({
        id: "H1", name: "当前单机", workspace: scene.workspace, positions: scene.positions,
        instances: [],
      }));
      previewSource(deviceDraft(expertDraftFromNodes([node])),
        p.draftPending ? "当前单机已应用配置" : title);
      return;
    }
    if (kind === "cluster") {
      const setup = p.project.cluster?.setups.find(item => item.scene === p.scene);
      if (!setup) throw Error("没有保留集群配置。");
      const { nodes, links } = openClusterSetup(setup);
      previewSource(deviceDraft(expertDraftFromNodes(nodes, links.map(link =>
        ({ ...link, fromGpu: null, toGpu: null })))), title);
      return;
    }
    if (kind === "hybrid") {
      const setup = p.project.hybrid?.setups.find(item => item.scene === p.scene);
      if (!setup) throw Error("没有保留混合配置。");
      const { nodes, source } = openHybridSetup(setup);
      previewSource(deviceDraft(expertDraftFromNodes(nodes, source.settings.links, source.settings.members)), title);
      return;
    }
    const setup = p.project.expert?.setups.find(item => item.scene === p.scene);
    if (!setup) throw Error("没有保留 EP 配置。");
    const { nodes, source } = openExpertSetup(setup);
    const settings = {
      ...source.settings,
      manual: expertOwners(primary, source.settings.manual.length, source.settings.members.length,
        source.settings.manual),
    };
    previewSource(deviceDraft({ nodes, settings }), title + " · 主份 " +
      (primary === "manual" ? "手动" : primary === "linear" ? "连续" : "轮转"));
  }

  function startJob(kind: Job["kind"], pauseAtBoundary = false) {
    const work: Job = { kind, pauseAtBoundary, context: current.current };
    job.current = work;
    return work;
  }

  function stale(work: Job) {
    return job.current !== work || !sameContext(work.context, current.current);
  }

  async function run(step = false) {
    if (job.current || composition.current) return;
    setError("");
    let source: RebalanceSource;
    try { source = capture(); } catch (failure) { setError(errorText(failure)); return; }

    const work = startJob("comparison", step);
    work.previousResult = result?.complete ? result : undefined;
    point.current = null;
    revealed.current = 0;
    setResult(undefined);
    setActivity(step ? "stepping" : "running");
    setStatus("正在结算首批四列…");
    scroll.current.results = 0;
    delete viewFocus.current.results;
    if (view.current === "results" && root.current) root.current.scrollTop = 0;
    show("results");
    try {
      const comparison = await compareRebalanceAsync(source, () => stale(work), async prefix => {
        if (stale(work)) return;
        const completed = prefix.runs[0]?.batches.length ?? 0;
        revealed.current = completed;
        setResult({ comparison: prefix, complete: false });
        if (completed < source.sequence.length && work.pauseAtBoundary) {
          setActivity("paused");
          setStatus(`已暂停。已结算 ${completed} / ${source.sequence.length} 批。`);
          await new Promise<void>(resolve => { work.release = resolve; });
          work.release = undefined;
        } else {
          setStatus(`已结算 ${completed} / ${source.sequence.length} 批。`);
        }
      });
      if (stale(work) || !comparison) return;
      setResult({ comparison, complete: true });
      setStatus(`比较完成。已结算 ${source.sequence.length} 批四列。`);
    } catch (failure) {
      if (stale(work)) return;
      setResult(undefined);
      point.current = null;
      setError(errorText(failure));
      setStatus("比较失败。");
    } finally {
      if (!stale(work)) {
        detachJob();
        setActivity(undefined);
      }
    }
  }

  function pause() {
    const work = job.current;
    if (work?.kind !== "comparison" || work.pauseAtBoundary || composition.current) return;
    work.pauseAtBoundary = true;
    setActivity("pausing");
    setStatus("将在本批四列均结算后暂停。");
  }

  function advance(step: boolean) {
    const work = job.current;
    if (work?.kind !== "comparison" || !work.release || composition.current) return;
    work.pauseAtBoundary = step;
    const release = work.release;
    work.release = undefined;
    setActivity(step ? "stepping" : "running");
    setStatus(`正在结算第 ${revealed.current + 1} 批…`);
    release();
  }

  function stop() {
    const work = detachJob();
    if (!work) return;
    if (work.kind === "comparison") {
      setResult(sameContext(work.context, current.current) ? work.previousResult : undefined);
      point.current = null;
    }
    setActivity(undefined);
    setStatus(work.kind === "comparison" ? "比较已取消。" : "复算已取消。");
  }

  function persist(next: RebalanceArchive, question: string, done?: () => void) {
    const rebalance = next.setups.length || next.records.length ? next : undefined;
    try {
      const encoded = encodeExperiment({ ...p.project, rebalance }, p.includeTrace);
      const bytes = new TextEncoder().encode(encoded).length;
      const version = JSON.parse(encoded).schemaVersion;
      ask("确认修改", `${question}\n预计 ${numberText(bytes)} / ${numberText(projectLimit)} UTF-8 B · v${version}`,
        () => {
          p.update(rebalance);
          setStatus("工程内配置与历史已更新。请从工程菜单保存。");
          done?.();
        });
    } catch (failure) {
      const message = errorText(failure);
      const size = message.match(/(\d+)\s*\/\s*(\d+)\s*UTF-8 B/i);
      if (!size || Number(size[2]) !== projectLimit) throw failure;
      const removable = [
        ...archive.setups.map(item => "场景 " + item.scene + " 的保留配置"),
        ...archive.records.map(item => "「" + item.name + "」"),
      ];
      ask("工程超出容量",
        `预计 ${numberText(Number(size[1]))} / ${numberText(projectLimit)} UTF-8 B。超出 ${numberText(Number(size[1]) - projectLimit)} B。\n当前可删除：${removable.join("、") || "请检查工程内其他实验记录。"}`);
    }
  }

  function retain() {
    const item = captureRebalanceSetup(p.scene, draft.value.nodes, capture());
    persist({ ...archive, setups: [...archive.setups.filter(old => old.scene !== p.scene), item] },
      "保留场景 " + p.scene + " 的独立配置？");
  }

  function saveRecord() {
    if (!result?.complete || job.current || unfinished.current)
      throw Error("请先完成当前草稿的四列比较。");
    if (archive.records.length >= 2) throw Error("已有两条比较。请先显式删除一条记录。");
    const record = createRebalanceRecord(crypto.randomUUID(), name, p.scene, result.comparison,
      point.current);
    persist({ ...archive, records: [...archive.records, record] },
      "收录完整比较「" + record.name + "」？", () => show("history"));
  }

  async function verify(record: RebalanceRecord) {
    if (job.current || composition.current) return;
    const work = startJob("verification");
    setActivity("verifying");
    setError("");
    setStatus("正在从冻结输入独立复算「" + record.name + "」…");
    try {
      const checked = await verifyRebalanceRecordAsync(record, () => stale(work));
      if (stale(work)) return;
      const mark = checked.status === "consistent" ? "复算一致"
        : checked.status === "different"
          ? `存在差异（${checked.differenceCount} 项）。首差 ${JSON.stringify(checked.firstDifference)}`
          : "无法复核：" + checked.reason;
      setChecks(old => new Map(old).set(record, mark));
      setStatus(checked.status === "consistent" ? mark : "复算完成。详见记录。");
    } catch (failure) {
      if (!stale(work)) {
        setError(errorText(failure));
        setStatus("无法复核。");
      }
    } finally {
      if (!stale(work)) {
        detachJob();
        setActivity(undefined);
      }
    }
  }

  function load(record: RebalanceRecord) {
    try {
      const source = loadRebalanceFlow(capture(), record.source);
      const positions = new Map(source.templates.map(template => [
        template.id, template.requests.reduce((sum, request) => sum + request.outputTokens, 0),
      ]));
      ask("预览载入批次流",
        `来自「${record.name}」（场景 ${record.scene}）：${source.templates.length} 个模板，${source.sequence.length} 批。\n` +
        source.sequence.map((id, index) => `${index + 1}. ${id} · ${positions.get(id)} 个计划位置`).join("\n") +
        "\n载入请求的物理归属、选择、覆盖与故障。使用当前模型、设备、卡序、方向、放置、成本与策略。",
        () => replace({ nodes: draft.value.nodes, source }, "历史批次流 · " + record.name));
    } catch (failure) {
      ask("无法载入批次流", "「" + record.name + "」：" + errorText(failure));
    }
  }

  const busy = Boolean(activity);
  const running = activity !== undefined && activity !== "verifying";
  const blocked = editing || composing;
  const { source } = draft.value;
  return (
    <section ref={root} hidden={!p.visible} className="tensor-panel expert-panel balance-panel rebalance-panel"
      data-testid="rb-panel" aria-label="动态重平衡实验"
      onCompositionStartCapture={() => { composition.current = true; setComposing(true); }}
      onCompositionEndCapture={() => { composition.current = false; setComposing(false); }}
      onKeyDownCapture={event => {
        if ((composition.current || event.nativeEvent.isComposing || event.keyCode === 229) &&
          (event.key === "Escape" || event.key === "Enter")) {
          if (event.target instanceof HTMLButtonElement) event.preventDefault();
          event.stopPropagation();
        }
      }}
      onKeyDown={event => {
        if (event.key === "Escape" && !(event.target instanceof HTMLSelectElement) &&
          !confirmation && !root.current?.querySelector("dialog[open]")) {
          event.stopPropagation();
          p.onClose();
        }
      }}>
      <div className="tp-shell">
        <div className="tp-line tp-head">
          <h2>动态重平衡 · Simulation</h2>
          <span>场景 {p.scene} · {draft.origin}</span>
          <button type="button" data-testid="rb-balance-mode" onClick={p.onBalance}>返回复制与均衡</button>
          <button type="button" data-testid="rebalance-migration-mode" disabled={busy || blocked}
            onClick={() => attempt(() => p.onMigration({ nodes: draft.value.nodes, source: capture() }))}>专家权重迁移</button>
          <button type="button" data-testid="rb-close" onClick={p.onClose}>返回工作区</button>
        </div>
        <div className="tp-line tp-nav">
          <button type="button" data-testid="rb-editor" data-rb-view="editor" aria-pressed={tab === "editor"}
            onClick={() => show("editor", true)}>来源与批次</button>
          <button type="button" data-testid="rb-view-results" data-rb-view="results" aria-pressed={tab === "results"}
            onClick={() => show("results", true)}>四列比较</button>
          <button type="button" data-testid="rb-history" data-rb-view="history" aria-pressed={tab === "history"}
            onClick={() => show("history", true)}>配置与历史 ({archive.records.length})</button>
          <span role="status" className="tp-message" data-testid="rb-status">{status}</span>
        </div>
        {error && <p role="alert" className="tp-error" data-testid="rb-error">{error}</p>}
      </div>
      <div className="tp-body"
        onFocus={event => {
          if (event.target instanceof HTMLElement) viewFocus.current[view.current] = event.target;
        }}>
        <p className="tp-caption">
          离线模拟 · 初始表 {source.initial === "primary" ? "仅主份"
            : initialLabels[source.initial] + " · " + heatLabels[source.base.heat.kind]}
          {" · 批间零成本替换，未计权重搬运、双份峰值和停机。"}
        </p>
        <div className="tp-line rb-run-controls">
          <button type="button" className="tp-action" data-testid="rb-run" disabled={busy || blocked}
            onClick={() => run()}>全部执行</button>
          <button type="button" data-testid="rb-step" disabled={blocked || (busy && activity !== "paused")}
            onClick={() => activity === "paused" ? advance(true) : run(true)}>执行下一批</button>
          {running && <button type="button" data-testid="rb-pause" disabled={activity !== "running" || composing}
            onClick={pause}>暂停</button>}
          {activity === "paused" && <button type="button" data-testid="rb-resume" disabled={composing}
            onClick={() => advance(false)}>继续</button>}
          {busy && <button type="button" data-testid="rb-stop" onClick={stop}>
            {activity === "verifying" ? "取消复算" : "取消运行"}
          </button>}
        </div>

        <div hidden={tab !== "editor"}>
          <div className="tp-line rb-source-controls">
            <label>样例 <select data-testid="rb-fixture" value={fixture} disabled={busy}
              onChange={event => setFixture(event.target.value as RebalanceExample)}>
              {rebalanceExamples.map(id => <option key={id}>{id}</option>)}
            </select></label>
            <button type="button" data-testid="rb-preview" disabled={busy || composing}
              onClick={() => attempt(() => previewSource(rebalanceExample(fixture), fixture))}>预览样例</button>
            {deviceSources.map(({ id, label }) => (
              <button type="button" key={id} data-testid={"rb-from-" + id} disabled={busy || composing}
                onClick={() => attempt(() => copyDevices(id, label))}>{label}</button>
            ))}
            <label>复制 EP 主份 <select value={primary} disabled={busy}
              onChange={event => setPrimary(event.target.value as typeof primary)}>
              <option value="manual">手动</option>
              <option value="linear">连续</option>
              <option value="round-robin">轮转</option>
            </select></label>
          </div>
          <div className="tp-line rb-source-controls">
            <label>复制时的初始表 <select data-testid="rb-initial" value={initial} disabled={busy}
              onChange={event => setInitial(event.target.value as RebalanceSource["initial"])}>
              {Object.entries(initialLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select></label>
            <button type="button" data-testid="rb-from-current" disabled={busy || composing || !p.seed}
              onClick={() => attempt(() => copyBalance("current"))}>当前复制与均衡</button>
            <button type="button" data-testid="rb-from-stored" disabled={busy || composing}
              onClick={() => attempt(() => copyBalance("stored"))}>保留复制与均衡</button>
            <button type="button" data-testid="rb-setup" disabled={busy || blocked}
              onClick={() => attempt(retain)}>保留配置</button>
          </div>
          <div ref={editor}>
            <RebalanceEditor key={epoch} value={draft.value} onChange={edited}
              onEditing={markEditing} disabled={busy} />
          </div>
        </div>

        <div hidden={tab !== "results"}>
          {result ? <>
            <div className="tp-line rb-result-actions">
              <label>记录名称 <input data-testid="rb-name" value={name} maxLength={64}
                onChange={event => setName(event.target.value)} /></label>
              <button type="button" data-testid="rb-save-record" disabled={busy || blocked || !result.complete}
                onClick={() => attempt(saveRecord)}>收录完整比较</button>
            </div>
            <RebalanceResults comparison={result.comparison} onPoint={markPoint} />
          </> : <p className="tp-caption">{running ? "正在计算首批。" : "运行后可查看四列结果。"}</p>}
        </div>

        <section className="tp-history" hidden={tab !== "history"} aria-label="保留配置与比较记录">
          {archive.setups.length === 0 && archive.records.length === 0 && <p>暂无保留配置或比较记录。</p>}
          {archive.setups.map(item => (
            <div className="tp-line rb-history-actions" key={item.scene}>
              <span>场景 {item.scene} · {item.source.base.source.settings.modelId}</span>
              <button type="button" data-testid="rb-restore" disabled={busy || composing}
                onClick={() => attempt(() => previewSource(openRebalanceSetup(item),
                  "场景 " + item.scene + " 保留配置"))}>恢复配置</button>
              <button type="button" data-testid="rb-delete-setup" disabled={busy || blocked}
                onClick={() => attempt(() => persist({
                  ...archive, setups: archive.setups.filter(old => old !== item),
                }, "删除场景 " + item.scene + " 的保留配置？"))}>删除配置</button>
            </div>
          ))}
          {archive.records.map(record => (
            <article className="tp-entry" key={record.id}>
              <h3>{record.name}</h3>
              <p>场景 {record.scene} · {record.source.templates.length} 个模板 · {record.source.sequence.length} 批</p>
              <p>{record.expected.map(({ column, summary }) => columnLabels[column] + " " +
                (summary.total === null ? "不可排名" : numberText(summary.total) + " 步") +
                " · 换表 " + summary.switches + " 次").join("；")}</p>
              <p role="status" data-testid="rb-check">{checks.get(record) ?? "未复核"}</p>
              <div className="tp-line rb-history-actions">
                <button type="button" data-testid="rb-verify" disabled={busy || composing}
                  onClick={() => verify(record)}>独立复算</button>
                <button type="button" data-testid="rb-load" disabled={busy || blocked}
                  onClick={() => attempt(() => load(record))}>载入批次流</button>
                <button type="button" data-testid="rb-delete-record" disabled={busy || blocked}
                  onClick={() => attempt(() => persist({
                    ...archive, records: archive.records.filter(old => old !== record),
                  }, "删除比较「" + record.name + "」？"))}>删除记录</button>
              </div>
              <Evidence record={record} />
            </article>
          ))}
        </section>
      </div>
      {confirmation && (
        <dialog ref={dialog} aria-label={confirmation.title} onCancel={event => {
          event.preventDefault();
          dismiss();
        }}>
          <h2>{confirmation.title}</h2>
          <p data-testid="rb-preview-text" tabIndex={0}>{confirmation.text}</p>
          <div className="tp-line">
            <button type="button" data-testid="rb-cancel" onClick={() => dismiss()}>取消</button>
            <button type="button" data-testid="rb-confirm" disabled={!confirmation.apply || composing}
              onClick={() => dismiss(true)}>确认</button>
          </div>
        </dialog>
      )}
    </section>
  );
}
