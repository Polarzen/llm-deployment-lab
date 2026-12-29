import React, { useLayoutEffect, useRef, useState } from "react";
import { exportNodeSetup, importNodeSetup } from "../src/cluster-setup.ts";
import { compareMigrationAsync } from "../src/expert-migration.ts";
import { migrationExample, migrationExamples, type MigrationExample } from "../src/expert-migration-examples.ts";
import {
  captureMigrationSetup, createMigrationRecord, openMigrationSetup, verifyMigrationRecordAsync,
  type MigrationArchive, type MigrationRecord,
} from "../src/expert-migration-record.ts";
import { initialMigration, loadMigrationFlow, readMigrationSource } from "../src/expert-migration-source.ts";
import type { MigrationComparison, MigrationPoint, MigrationSource } from "../src/expert-migration-types.ts";
import { openRebalanceSetup } from "../src/expert-rebalance-record.ts";
import { captureExpert } from "../src/expert-source.ts";
import { encodeExperiment, type Experiment } from "../src/experiment.ts";
import { projectLimit } from "../src/project-file.ts";
import { MigrationEditor, migrationNodesFromHistory, type MigrationConfig } from "./migration-editor.tsx";
import { MigrationResults } from "./migration-results.tsx";
import "./migration-panel.css";

export type MigrationSeed = ReturnType<typeof openRebalanceSetup>;
type Props = {
  visible: boolean;
  project: Experiment;
  includeTrace: boolean;
  seed?: MigrationSeed;
  update: (archive: MigrationArchive | undefined) => void;
  onBack: () => void;
  onDraftDirty: (dirty: boolean) => void;
  onClose: () => void;
  backLabel: string;
};
type View = "editor" | "results" | "history";
type Activity = "running" | "paused" | "verifying" | "rebuilding";
type Result = { comparison: MigrationComparison; point: MigrationPoint; revision: number; name?: string };
type Job = {
  kind: Exclude<Activity, "paused">;
  project: Experiment;
  back: View;
  pause: boolean;
  point?: MigrationPoint;
  release?: () => void;
};
type Confirmation = {
  title: string;
  text: string;
  trigger: HTMLElement | null;
  project: Experiment;
  apply?: () => void;
};

const emptyArchive: MigrationArchive = { version: 1, setups: [], records: [] };
const firstPoint: MigrationPoint = { column: "static", batch: 1, phase: "forward", transfer: 1, packet: "1" };
const number = (value: number) => value.toLocaleString("en-US");
const errorText = (failure: unknown) => failure instanceof Error ? failure.message : String(failure);
const defaultName = "专家权重迁移比较";

function initialDraft(project: Experiment) {
  const setup = project.migration?.setups.find(item => item.scene === project.active);
  return setup
    ? { value: openMigrationSetup(setup), origin: "本场景保留配置" }
    : { value: migrationExample("WM01"), origin: "WM01" };
}

function describeFlow(source: MigrationSource) {
  const { templates, sequence } = source.flow;
  return [
    `${templates.length} 个模板，${sequence.length} 批：${sequence.map((id, index) => `${index + 1}. ${id}`).join("；")}`,
    ...templates.flatMap(template => [
      `模板 ${template.id}`,
      ...template.requests.map(row =>
        `  ${row.id} · ${row.home.node}/${row.home.gpu} · 到达 ${row.arrivalStep} · 输入 ${row.inputTokens} / 输出 ${row.outputTokens} · ${row.choices.map(choice => `E${choice.expert}@${choice.weight}`).join("、")}`),
      ...template.overrides.map(row =>
        `  覆盖 ${row.request}/${row.token}/L${row.layer} · ${row.choices.map(choice => `E${choice.expert}@${choice.weight}`).join("、")}`),
      ...template.offline.map(row => `  离线 ${row.node}/${row.gpu ?? "整机"} · ${row.step} 步`),
    ]),
  ].join("\n");
}

function describeSource({source}: MigrationConfig) {
  const { settings, model } = source.flow.base.source;
  return [
    `${model.definition.id} · ${model.revision ?? "自定义修订"} · ${source.rule}`,
    `卡序 ${settings.members.map(({node, gpu}, rank) => `R${rank} ${node}/${gpu}`).join("、")}`,
    `额外预算 ${source.flow.base.budget}，已有 ${source.flow.base.copies.length} 份 · ${settings.links.length} 条有向配置`,
    `包上限 ${number(source.packet)} B · 提交 ${source.commit} 步 · 恢复收尾 ${source.rollback} 步 · 预计持续 ${source.horizon} 批`,
    `中断边界 ${source.faults.map(fault => fault.boundary).join("、") || "无"}`,
    describeFlow(source),
  ].join("\n");
}

function Evidence({ record }: { record: MigrationRecord }) {
  const [open, setOpen] = useState(false);
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>冻结输入与证据</summary>
    {open && <pre tabIndex={0}>{JSON.stringify(record, null, 2)}</pre>}
  </details>;
}

export function MigrationPanel(p: Props) {
  const archive = p.project.migration ?? emptyArchive;
  const scene = p.project.active;
  const [draft, setDraft] = useState(() => initialDraft(p.project));
  const [fixture, setFixture] = useState<MigrationExample>("WM01");
  const [view, setView] = useState<View>("editor");
  const [epoch, setEpoch] = useState(0);
  const [revision, setRevision] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [name, setName] = useState(defaultName);
  const [nameDirty, setNameDirty] = useState(false);
  const [editing, setEditing] = useState(false);
  const [composing, setComposing] = useState(false);
  const [activity, setActivity] = useState<Activity>();
  const [status, setStatus] = useState("草稿已就绪。");
  const [error, setError] = useState("");
  const [complete, setComplete] = useState<Result>();
  const [partial, setPartial] = useState<Result>();
  const [checks, setChecks] = useState(new Map<MigrationRecord, string>());
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const root = useRef<HTMLElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const composition = useRef(false);
  const job = useRef<Job>();
  const live = useRef(p);
  live.current = p;
  const scroll = useRef<Partial<Record<View, number>>>({});
  const focus = useRef<Partial<Record<View, HTMLElement>>>({});
  const currentView = useRef(view);
  const pending = Boolean(activity);
  const blocked = editing || composing;
  const displayed = activity === "running" || activity === "paused" ? partial : complete;
  const current = displayed && displayed.revision === revision && !displayed.name && !editing;

  function show(next: View, restore = false) {
    const old = currentView.current;
    if (old === next) return;
    scroll.current[old] = root.current?.scrollTop;
    currentView.current = next;
    setView(next);
    requestAnimationFrame(() => {
      if (!live.current.visible || !root.current || currentView.current !== next) return;
      root.current.scrollTop = scroll.current[next] ?? 0;
      const target = focus.current[next];
      if (restore && target?.isConnected && target.getClientRects().length) target.focus({ preventScroll: true });
    });
  }

  function detach() {
    const work = job.current;
    job.current = undefined;
    work?.release?.();
    return work;
  }

  function stale(work: Job) {
    return job.current !== work || !live.current.visible || live.current.project !== work.project;
  }

  useLayoutEffect(() => {
    if (!p.visible) return;
    root.current?.querySelector<HTMLElement>("[data-testid=wm-editor]")?.focus({ preventScroll: true });
  }, [p.visible]);

  useLayoutEffect(() => {
    if (job.current && stale(job.current)) {
      detach();
      setPartial(undefined);
      setActivity(undefined);
      setStatus("会话已改变，计算已取消。");
    }
    if (!p.visible) {
      setConfirmation(undefined);
      composition.current = false;
      setComposing(false);
    }
  }, [p.visible, p.project]);

  useLayoutEffect(() => () => { detach(); }, []);
  useLayoutEffect(() => p.onDraftDirty(dirty || editing || nameDirty), [dirty, editing, nameDirty, p.onDraftDirty]);

  useLayoutEffect(() => {
    if (confirmation && dialog.current && !dialog.current.open) {
      dialog.current.showModal();
      dialog.current.querySelector<HTMLElement>("[data-testid=wm-cancel]")?.focus();
    }
  }, [confirmation]);

  function attempt(action: () => void) {
    if (composition.current) return;
    setError("");
    try { action(); }
    catch (failure) { setError(errorText(failure)); }
  }

  function ask(title: string, text: string, apply?: () => void) {
    setConfirmation({ title, text, apply, project: p.project,
      trigger: document.activeElement instanceof HTMLElement ? document.activeElement : null });
  }

  function dismiss(accepted = false) {
    if (!confirmation || composition.current) return;
    const modal = confirmation;
    dialog.current?.close();
    setConfirmation(undefined);
    if (accepted && modal.apply) attempt(() => {
      if (modal.project !== live.current.project) throw Error("工程已改变，请重新预览。");
      modal.apply?.();
    });
    requestAnimationFrame(() => {
      if (!live.current.visible) return;
      if (modal.trigger?.isConnected && !modal.trigger.closest("[hidden]") && !modal.trigger.matches(":disabled"))
        modal.trigger.focus({ preventScroll: true });
      else root.current?.querySelector<HTMLElement>(`[data-wm-view=${currentView.current}]`)?.focus({ preventScroll: true });
    });
  }

  function edited(value: MigrationConfig) {
    setDraft(old => ({ ...old, value }));
    setRevision(old => old + 1);
    setDirty(true);
    setStatus(complete ? "草稿已更新。上次比较已过期。" : "草稿已更新。");
    setError("");
  }

  function capture() {
    const invalid = editor.current?.querySelector<HTMLElement>("input:invalid, textarea:invalid, select:invalid, [aria-invalid=true]");
    if (editing || invalid) {
      show("editor");
      if (invalid) requestAnimationFrame(() => {
        for (let parent = invalid.parentElement; parent && parent !== editor.current; parent = parent.parentElement)
          if (parent instanceof HTMLDetailsElement) parent.open = true;
        invalid.focus();
        invalid.scrollIntoView({ block: "center" });
      });
      throw Error("请修复标记的草稿字段。");
    }
    const { nodes, source } = draft.value;
    const { flow } = source;
    return readMigrationSource({ ...source, flow: { ...flow, base: {
      ...flow.base, source: captureExpert(nodes, flow.base.source.settings),
    } } });
  }

  function replace(value: MigrationConfig, origin: string) {
    setDraft({ value, origin });
    setRevision(old => old + 1);
    setDirty(true);
    setEpoch(old => old + 1);
    setEditing(false);
    show("editor");
    setStatus(`已载入 ${origin}。${complete ? "上次比较已过期。" : ""}`);
  }

  function preview(value: MigrationConfig, title: string, retained = false) {
    ask("预览来源", `场景 ${scene} · ${title}\n${dirty || editing ? "确认后替换当前未保留的草稿。\n" : ""}${describeSource(value)}`,
      () => {
        replace(value, title);
        if (retained) setDirty(false);
      });
  }

  function copyRebalance(from: "current" | "stored") {
    const stored = p.project.rebalance?.setups.find(item => item.scene === scene);
    const value = from === "current" ? p.seed : stored && openRebalanceSetup(stored);
    if (!value) throw Error("当前场景没有可复制的动态重平衡配置。");
    preview({ nodes: value.nodes.map(node => importNodeSetup(exportNodeSetup(node))),
      source: initialMigration(value.source) }, from === "current" ? "当前动态重平衡" : "保留的动态重平衡");
  }

  async function compare(step = false, record?: MigrationRecord) {
    if (job.current || composition.current) return;
    setError("");
    let source: MigrationSource;
    try { source = record ? record.source : capture(); }
    catch (failure) { setError(errorText(failure)); return; }

    const kind = record ? "rebuilding" : "running";
    const work: Job = { kind, project: p.project, pause: step, back: view };
    job.current = work;
    setPartial(undefined);
    setActivity(kind);
    setStatus(record ? `正在从冻结输入重建「${record.name}」…` : "正在结算首批四列…");
    if (!record) show("results");
    const point = record?.selected ?? firstPoint;
    try {
      const comparison = await compareMigrationAsync(source, () => stale(work), record ? undefined : async prefix => {
        if (stale(work)) return;
        const completed = prefix.runs[0]?.batches.length ?? 0;
        setPartial({ comparison: prefix, revision, point: work.point ?? firstPoint });
        if (completed < source.flow.sequence.length && work.pause) {
          setActivity("paused");
          setStatus(`已暂停。已结算 ${completed} / ${source.flow.sequence.length} 批。`);
          await new Promise<void>(resolve => { work.release = resolve; });
        } else setStatus(`已结算 ${completed} / ${source.flow.sequence.length} 批。`);
      });
      if (!comparison || stale(work)) return;
      setComplete({ comparison, revision, point: work.point ?? point, name: record?.name });
      setStatus(record ? `已重建「${record.name}」。` : `比较完成。已结算 ${source.flow.sequence.length} 批四列。`);
      if (record) show("results");
    } catch (failure) {
      if (stale(work)) return;
      setError(errorText(failure));
      setStatus(record ? "重建失败。" : "比较失败。");
    } finally {
      if (!stale(work)) {
        detach();
        setPartial(undefined);
        setActivity(undefined);
      }
    }
  }

  function advance(step: boolean) {
    const work = job.current;
    if (!work?.release || composition.current) return;
    const release = work.release;
    work.release = undefined;
    work.pause = step;
    setActivity("running");
    setStatus("正在结算下一批…");
    release();
  }

  function cancel() {
    const work = detach();
    if (!work) return;
    setPartial(undefined);
    setActivity(undefined);
    setStatus(work.kind === "verifying" ? "复算已取消。" : work.kind === "rebuilding" ? "重建已取消。" : "比较已取消。");
    if (work.kind === "running" && work.back !== "results") show(work.back, true);
  }

  async function verify(record: MigrationRecord) {
    if (job.current || composition.current) return;
    const work: Job = { kind: "verifying", project: p.project, back: view, pause: false };
    job.current = work;
    setActivity("verifying");
    setError("");
    setStatus(`正在从冻结输入独立复算「${record.name}」…`);
    try {
      const checked = await verifyMigrationRecordAsync(record, () => stale(work));
      if (stale(work)) return;
      const mark = checked.status === "consistent" ? "复算一致"
        : checked.status === "different"
          ? `存在差异（${checked.differenceCount} 项）。首差 ${JSON.stringify(checked.firstDifference)}`
          : "无法复核：" + checked.reason;
      setChecks(old => new Map(old).set(record, mark));
      setStatus("复算完成。");
    } catch (failure) {
      if (!stale(work)) setError(errorText(failure));
    } finally {
      if (!stale(work)) {
        detach();
        setActivity(undefined);
      }
    }
  }

  function persist(next: MigrationArchive, question: string, done?: () => void) {
    const migration = next.setups.length || next.records.length ? next : undefined;
    try {
      const encoded = encodeExperiment({ ...p.project, migration }, p.includeTrace);
      const bytes = new TextEncoder().encode(encoded).length;
      const version = JSON.parse(encoded).schemaVersion;
      ask("确认修改", `${question}\n预计 ${number(bytes)} / ${number(projectLimit)} UTF-8 B · v${version}`, () => {
        p.update(migration);
        setStatus("工程内配置与历史已更新。请从工程菜单保存。");
        done?.();
      });
    } catch (failure) {
      const size = errorText(failure).match(/(\d+)\s*\/\s*(\d+)\s*UTF-8 B/i);
      if (!size || Number(size[2]) !== projectLimit) throw failure;
      const used = Number(size[1]);
      const deletable = [...archive.setups.map(item => `场景 ${item.scene} 的配置`),
        ...archive.records.map(item => `「${item.name}」`)];
      ask("工程超出容量", `预计 ${number(used)} / ${number(projectLimit)} UTF-8 B，超出 ${number(used - projectLimit)} B。\n` +
        `可删除内容：${deletable.join("、") || "请检查工程内其他实验记录。"}`);
    }
  }

  function retain() {
    const setup = captureMigrationSetup(scene, draft.value.nodes, capture());
    persist({ ...archive, setups: [...archive.setups.filter(old => old.scene !== scene), setup] },
      `保留场景 ${scene} 的独立配置？`, () => setDirty(false));
  }

  function saveRecord() {
    if (!complete || !current || pending || blocked) throw Error("请先完成当前草稿的四列比较。");
    if (archive.records.length >= 2) throw Error("工程已有两条比较，请先删除一条记录。");
    const { comparison, point } = complete;
    const batch = comparison.runs.find(run => run.column === point.column)?.batches[point.batch - 1];
    const transfer = batch?.action[point.phase].transfers[point.transfer - 1];
    const selected = transfer && /^[1-9][0-9]*$/.test(point.packet) && BigInt(point.packet) <= transfer.packets
      ? point : null;
    const record = createMigrationRecord(crypto.randomUUID(), name, scene, comparison, selected);
    persist({ ...archive, records: [...archive.records, record] }, `收录完整比较「${record.name}」？名称随记录保存。`,
      () => { setDirty(false); setNameDirty(false); show("history"); });
  }

  function load(record: MigrationRecord) {
    try {
      const source = loadMigrationFlow(capture(), record.source);
      ask("预览载入流量", `来自「${record.name}」（场景 ${record.scene}）\n${describeFlow(source)}\n` +
        "载入模板、批次顺序、物理归属、到达、选择、覆盖和服务故障。使用当前硬件、方向、初始表、策略、成本和中断脚本。",
        () => replace({ nodes: draft.value.nodes, source }, `历史流量 · ${record.name}`));
    } catch (failure) {
      ask("无法载入流量", `「${record.name}」：${errorText(failure)}`);
    }
  }

  function changePoint(next: MigrationPoint) {
    const update = (value: Result | undefined) => value && { ...value, point: next };
    if (job.current?.kind === "running") {
      job.current.point = next;
      setPartial(update);
    } else setComplete(update);
  }

  return <section ref={root} hidden={!p.visible} className="tensor-panel expert-panel migration-panel"
    aria-label="专家权重迁移实验" data-testid="wm-panel" data-wm-dirty={dirty || editing || nameDirty}
    onCompositionStartCapture={() => { composition.current = true; setComposing(true); }}
    onCompositionEndCapture={() => { composition.current = false; setComposing(false); }}
    onKeyDownCapture={event => {
      if ((composition.current || event.nativeEvent.isComposing || event.keyCode === 229) &&
        (event.key === "Enter" || event.key === "Escape")) {
        if (event.target instanceof HTMLButtonElement) event.preventDefault();
        event.stopPropagation();
      }
    }}
    onKeyDown={event => {
      if (event.key === "Escape" && !event.defaultPrevented && !(event.target instanceof HTMLSelectElement) &&
        !root.current?.querySelector("dialog[open]")) {
        event.stopPropagation();
        p.onClose();
      }
    }}>
    <div className="tp-shell">
      <div className="tp-line tp-head">
        <h2>专家权重迁移 · Simulation</h2>
        <span className="tp-scene">场景 {scene} · {draft.origin}{dirty ? " · 未保留草稿" : ""}</span>
        <button type="button" data-testid="wm-parent" disabled={composing} onClick={p.onBack}>{p.backLabel}</button>
        <button type="button" data-testid="wm-close" disabled={composing} onClick={p.onClose}>返回工作区</button>
      </div>
      <div className="tp-line tp-nav">
        <button type="button" data-testid="wm-editor" data-wm-view="editor" aria-pressed={view === "editor"}
          onClick={() => show("editor", true)}>来源与批次</button>
        <button type="button" data-testid="wm-view-results" data-wm-view="results" aria-pressed={view === "results"}
          onClick={() => show("results", true)}>四列比较</button>
        <button type="button" data-testid="wm-history" data-wm-view="history" aria-pressed={view === "history"}
          onClick={() => show("history", true)}>配置与历史 ({archive.records.length})</button>
        <span role="status" className="tp-message" data-testid="wm-status">{status}</span>
      </div>
      {error && <p role="alert" className="tp-error" data-testid="wm-error">{error}</p>}
    </div>
    <div className="tp-body" onFocus={event => { focus.current[currentView.current] = event.target; }}>
      <p className="tp-caption">离线模拟 · 步为逻辑时间单位，B 为字节，100 基点 = 1%。局部步从批次或传输阶段开始计时，全程步从首批开始。批间服务暂停，主份固定。</p>
      <div className="tp-line wm-controls">
        <button type="button" className="tp-action" data-testid="wm-run" disabled={pending || blocked}
          onClick={() => compare()}>全部执行</button>
        <button type="button" data-testid="wm-step" disabled={blocked || (pending && activity !== "paused")}
          onClick={() => activity === "paused" ? advance(true) : compare(true)}>执行下一批</button>
        {activity === "running" && <button type="button" data-testid="wm-pause"
          onClick={() => { if (job.current) job.current.pause = true; setStatus("将在本批四列结算后暂停。"); }}>暂停</button>}
        {activity === "paused" && <button type="button" data-testid="wm-resume"
          onClick={() => advance(false)}>继续</button>}
        {pending && <button type="button" data-testid="wm-stop" disabled={composing} onClick={cancel}>
          {activity === "verifying" ? "取消复算" : activity === "rebuilding" ? "取消重建" : "取消运行"}
        </button>}
      </div>

      <div hidden={view !== "editor"}>
        <div className="tp-line wm-controls">
          <label>样例 <select data-testid="wm-fixture" disabled={pending} value={fixture}
            onChange={event => setFixture(event.currentTarget.value as MigrationExample)}>
            {migrationExamples.map(id => <option key={id} value={id}>{id}</option>)}
          </select></label>
          <button type="button" data-testid="wm-preview" disabled={pending || composing}
            onClick={() => attempt(() => preview(migrationExample(fixture), fixture))}>预览样例</button>
          <button type="button" data-testid="wm-from-current" disabled={pending || composing || !p.seed}
            onClick={() => attempt(() => copyRebalance("current"))}>复制当前动态重平衡</button>
          <button type="button" data-testid="wm-from-stored" disabled={pending || composing ||
            !p.project.rebalance?.setups.some(item => item.scene === scene)}
            onClick={() => attempt(() => copyRebalance("stored"))}>复制保留的动态重平衡</button>
          <button type="button" data-testid="wm-setup" disabled={pending || blocked} onClick={() => attempt(retain)}>保留配置</button>
        </div>
        <div ref={editor}>
          <MigrationEditor key={epoch} value={draft.value} disabled={pending} onChange={edited} onEditing={setEditing} />
        </div>
      </div>

      <div hidden={view !== "results"}>
        {displayed ? <>
          <div className="tp-line wm-controls wm-result-actions">
            {displayed.name ? <p role="status">冻结历史 · {displayed.name}</p> : <>
              {!current && <strong role="status" data-testid="wm-stale">上次比较已过期，请重新运行当前草稿。</strong>}
              <label>记录名称 <input data-testid="wm-name" maxLength={64} value={name}
                onChange={event => { setName(event.currentTarget.value); setNameDirty(true); }} /></label>
              <button type="button" data-testid="wm-save-record" disabled={!current || pending || blocked}
                onClick={() => attempt(saveRecord)}>收录完整比较</button>
            </>}
          </div>
          <MigrationResults comparison={displayed.comparison} point={displayed.point} onPoint={changePoint} />
        </> : <p className="tp-caption">{pending ? "正在计算首批。" : "运行后可查看四列结果。"}</p>}
      </div>

      <section className="tp-history" hidden={view !== "history"} aria-label="保留配置与比较记录">
        <p>比较 {archive.records.length}/2 · 工程容量 {number(projectLimit)} UTF-8 B · expert-migration-v1</p>
        {archive.setups.length === 0 && archive.records.length === 0 && <p>暂无保留配置或比较记录。</p>}
        {archive.setups.map(item => <div className="tp-line wm-controls" key={item.scene}>
          <span>场景 {item.scene} · {item.source.flow.base.source.settings.modelId}</span>
          <button type="button" data-testid="wm-restore" disabled={pending || composing}
            onClick={() => attempt(() => preview(openMigrationSetup(item), `场景 ${item.scene} 保留配置`, item.scene === scene))}>恢复配置</button>
          <button type="button" data-testid="wm-delete-setup" disabled={pending || composing}
            onClick={() => attempt(() => persist({ ...archive, setups: archive.setups.filter(old => old !== item) },
              `删除场景 ${item.scene} 的保留配置？`))}>删除配置</button>
        </div>)}
        {p.project.rebalance?.records.length ? <details>
          <summary>从动态重平衡历史复制</summary>
          {p.project.rebalance.records.map(record => <div key={record.id} className="tp-line wm-controls">
            <span>{record.name} · 场景 {record.scene}</span>
            <button type="button" data-testid="wm-copy-rb-record" disabled={pending || composing} onClick={() => attempt(() =>
              preview({ nodes: migrationNodesFromHistory(record.source), source: initialMigration(record.source) }, record.name))}>复制冻结来源</button>
          </div>)}
        </details> : null}
        {archive.records.map(record => <article className="tp-entry" key={record.id}>
          <h3>{record.name}</h3>
          <p>场景 {record.scene} · {record.source.flow.templates.length} 个模板 · {record.source.flow.sequence.length} 批</p>
          <p role="status" data-testid="wm-check">{checks.get(record) ?? "未复核"}</p>
          <div className="tp-line wm-controls">
            <button type="button" data-testid="wm-verify" disabled={pending || composing} onClick={() => verify(record)}>独立复算</button>
            <button type="button" data-testid="wm-rebuild" disabled={pending || composing}
              onClick={() => compare(false, record)}>重建结果</button>
            <button type="button" data-testid="wm-copy-record" disabled={pending || composing} onClick={() => attempt(() =>
              preview({ nodes: migrationNodesFromHistory(record.source.flow), source: readMigrationSource(record.source) }, `冻结来源 · ${record.name}`))}>复制冻结来源</button>
            <button type="button" data-testid="wm-load" disabled={pending || blocked}
              onClick={() => attempt(() => load(record))}>仅载入流量</button>
            <button type="button" data-testid="wm-delete-record" disabled={pending || composing}
              onClick={() => attempt(() => persist({ ...archive, records: archive.records.filter(old => old !== record) },
                `删除比较「${record.name}」？`))}>删除记录</button>
          </div>
          <Evidence record={record} />
        </article>)}
      </section>
    </div>
    {confirmation && <dialog ref={dialog} aria-label={confirmation.title} onCancel={event => {
      event.preventDefault();
      if (!composition.current) dismiss();
    }}>
      <h2>{confirmation.title}</h2>
      <p data-testid="wm-preview-text" tabIndex={0}>{confirmation.text}</p>
      <div className="tp-line">
        <button type="button" data-testid="wm-cancel" onClick={() => dismiss()}>取消</button>
        <button type="button" data-testid="wm-confirm" disabled={!confirmation.apply || composing}
          onClick={() => dismiss(true)}>确认</button>
      </div>
    </dialog>}
  </section>;
}
