import React, { useEffect, useRef, useState } from "react";
import { activeScene, encodeExperiment, type Experiment } from "../src/experiment.ts";
import { newClusterNode, openClusterSetup, exportNodeSetup, importNodeSetup } from "../src/cluster-setup.ts";
import { openPipelineSetup } from "../src/pipeline-record.ts";
import { captureHybrid } from "../src/hybrid-source.ts";
import { compareHybridAsync } from "../src/hybrid-scheduling.ts";
import {
  openHybridSetup, previewHybridRecord, type HybridPoint,
  captureHybridSetup,
  createHybridRecord,
  verifyHybridRecordAsync,
  type HybridArchive,
  type HybridRecord,
} from "../src/hybrid-record.ts";
import { hybridExample, hybridExamples, type HybridExample } from "../src/hybrid-examples.ts";
import type { HybridComparison, HybridSource, HybridColumn } from "../src/hybrid-types.ts";
import {
  HybridEditor,
  hybridDraftFromNodes,
  type HybridDraft,
} from "./hybrid-editor.tsx";
import { HybridResults } from "./hybrid-results.tsx";
import { openTensorSetup } from "../src/tensor-record.ts";
import { fromTensor, fromPipeline } from "../src/hybrid-import.ts";
import "./tensor-panel.css";
import "./hybrid-panel.css";

type Props = {
  visible: boolean;
  scene: "A" | "B";
  session: number;
  project: Experiment;
  draftPending: boolean;
  includeTrace: boolean;
  update: (archive: HybridArchive | undefined) => void;
  onClose: () => void;
};
type Tab = "editor" | "results" | "history";
const titles: Record<HybridExample, string> = {
 HP01:"先分层再分头", HP02:"两份激活", HP03:"两机四卡 · 同源对照", HP04:"层数失衡",
 HP05:"显存差 1 B", HP06:"方向争用", HP07:"反馈优先级", HP08:"非均匀层界",
 HP09:"归约中断", HP10:"最终反馈保护", HP11:"保存与复算", HP12:"长时钟",
 "HP03-window1":"窗口为 1","HP03-shifted":"平移到达",
 "HP04-slow-card":"慢卡","HP04-slow-link":"慢方向",
 "HP05-exact-two":"两条恰好放下","HP05-exact-one":"一条恰好放下","HP05-rejected":"永久拒绝",
 "HP05-vllm-rejected":"对齐后拒绝","HP05-vllm-fit":"对齐后放下","HP05-local-fit":"同机驻留","HP05-local-blocked":"同机驻留受阻",
 "HP06-grouped":"同机成组","HP07-simultaneous":"同时就绪","HP07-earlier":"更早就绪","HP07-queue":"反馈排队",
 "HP08-ffn":"F 不整除","HP08-odd-kv":"奇数 KV 头","HP08-disabled":"方向禁用","HP08-missing":"缺方向","HP08-residency":"驻留不足",
 "HP09-delay-end":"延迟结束","HP09-forward-ready":"交接前离线","HP09-forward-first":"首份到达","HP09-forward-partial":"部分交接","HP09-forward-last":"交接完成",
 "HP10-late-arrival":"离线后到达","HP10-unfinished":"非末轮反馈","HP10-final-feedback":"末轮反馈","HP10-delivery":"交付时离线",
 "HP12-fast":"长时钟 · 快方向","HP12-grid":"四机十六卡","HP12-grid-256":"十六卡 · 256 层",
};
function label(column: HybridColumn, window: number) {
 return column==="tp-only"?"纯 TP4":column==="pp-only"?"纯 PP4":column==="hybrid-serial"?"混合串行":"混合 P="+window;
}
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
function fromCaptured({
  nodes,
  source,
}: {
  nodes: HybridDraft["nodes"];
  source: HybridSource;
}): HybridDraft {
  return { nodes, settings: structuredClone(source.settings) };
}
export function HybridPanel(p: Props) {
  const archive: HybridArchive = p.project.hybrid ?? { version: 1, setups: [], records: [] };
  const setup = archive.setups.find((s) => s.scene === p.scene);
  const cluster = p.project.cluster?.setups.find((s) => s.scene === p.scene);
  const pipeline = p.project.pipeline?.setups.find((s) => s.scene === p.scene);
  const tensor = p.project.tensor?.setups.find((s) => s.scene === p.scene);
  const scene = activeScene(p.project);
  const workspaceRevision = scene.workspace.snapshot.revision;
  const [draft, setDraft] = useState<HybridDraft>(() =>
    fromCaptured(setup ? openHybridSetup(setup) : hybridExample("HP03")),
  );
  const [fixture, setFixture] = useState<HybridExample | "">(setup ? "" : "HP03");
  const [origin, setOrigin] = useState(setup ? "保留配置" : "HP03");
  const [epoch, setEpoch] = useState(0);
  const [tab, setTab] = useState<Tab>("editor");
  const [status, setStatus] = useState(
    setup ? "已载入当前配置，尚未运行。" : "先运行两机四卡示例，或复制当前工程的设备。",
  );
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [comparison, setComparison] = useState<HybridComparison>();
  const [point, setPoint] = useState<HybridPoint | null>(null);
  const [name, setName] = useState("混合并行对照");
  const [checks, setChecks] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState<{
    text: string;
    apply: () => void;
    trigger: HTMLElement | null;
  }>();
  const editor = useRef<HTMLDivElement>(null),
    panel = useRef<HTMLElement>(null),
    dialog = useRef<HTMLDialogElement>(null);
  const ticket = useRef(0),
    revision = useRef(0);
  const current = useRef({ workspaceRevision, archive: p.project.hybrid, visible: p.visible });
  current.current = { workspaceRevision, archive: p.project.hybrid, visible: p.visible };
  const invalidate = () => {
    ticket.current++;
    setPending(false);
    setVerifying(false);
    setComparison(undefined);
    setPoint(null);
    setConfirm(undefined);
  };
  useEffect(() => {
    if (!p.visible) {
      setPoint(null);
      ticket.current++;
      setPending(false);
      setVerifying(false);
      setConfirm(undefined);
    }
    return () => {
      ticket.current++;
    };
  }, [p.visible]);
  const previous = useRef(workspaceRevision);
  useEffect(() => {
    if (previous.current !== workspaceRevision) {
      previous.current = workspaceRevision;
      invalidate();
      setStatus("来源已变化，请重新核对设备并运行。");
    }
  }, [workspaceRevision]);
  useEffect(() => {
    if (confirm) dialog.current?.showModal();
  }, [confirm]);
  function show(next: Tab) {
    if (next !== "results") setPoint(null);
    setTab(next);
    if (panel.current) panel.current.scrollTop = 0;
  }
  function attempt(fn: () => void) {
    try {
      setError("");
      fn();
    } catch (e) {
      setError(errorText(e));
    }
  }
  function ask(text: string, apply: () => void) {
    const source = current.current;
    const draftRevision = revision.current;
    setConfirm({
      text,
      trigger: document.activeElement as HTMLElement,
      apply: () => {
        if (
          draftRevision !== revision.current ||
          !current.current.visible ||
          current.current.workspaceRevision !== source.workspaceRevision ||
          current.current.archive !== source.archive
        )
          throw Error("工程已变化，请重新预览。");
        apply();
      },
    });
  }
  function dismiss(yes = false) {
    const saved = confirm;
    dialog.current?.close();
    setConfirm(undefined);
    if (yes && saved) attempt(saved.apply);
    else saved?.trigger?.focus();
  }
  function change(d: HybridDraft) {
    invalidate();
    revision.current++;
    setDraft(d);
    setFixture("");
    setError("");
    setStatus("配置已编辑，重新运行后可收录。");
  }
  function replace(d: HybridDraft, message: string, sample: HybridExample | "" = "") {
    change(d);
    setEpoch((i) => i + 1);
    setFixture(sample);
    setOrigin(sample || message.split("。")[0]);
    setStatus(message);
    show("editor");
  }
  function pick(example: HybridExample) {
    replace(
      fromCaptured(hybridExample(example)),
      "已载入 " + example + " · " + titles[example] + "，只替换当前草稿。",
      example,
    );
  }
  function capture() {
    const invalid = editor.current?.querySelector<HTMLElement>(":invalid,[aria-invalid=true]");
    if (invalid) {
      show("editor");
      requestAnimationFrame(() => {
        let el = invalid.parentElement;
        while (el && el !== editor.current) {
          if (el instanceof HTMLDetailsElement) el.open = true;
          el = el.parentElement;
        }
        invalid.focus();
        invalid.scrollIntoView({ block: "center" });
      });
      throw Error("请先修正标记的输入，再继续。");
    }
    return captureHybrid(draft.nodes, draft.settings);
  }
  async function run() {
    const key = ++ticket.current;
    setError("");
    const stale = () =>
      key !== ticket.current ||
      !current.current.visible ||
      current.current.workspaceRevision !== workspaceRevision;
    try {
      const source = capture();
      setPending(true);
      setStatus("正在按同一份硬件和请求对照各列…");
      const result = await compareHybridAsync(source, stale);
      if (stale() || !result) return;
      setPoint(null);
      setComparison(result);
      show("results");
      setStatus(
        "比较完成。" +
          result.runs
            .map((r) => label(r.plan.column,r.plan.window) + " " + (r.end === null ? "受阻" : r.end + " 步"))
            .join("　"),
      );
    } catch (e) {
      if (!stale()) {
        setError(errorText(e));
        setStatus("无法完成比较。");
      }
    } finally {
      if (!stale()) setPending(false);
    }
  }
  function write(next: HybridArchive, message: string, review?: string, done?: () => void) {
    const hybrid = next.records.length || next.setups.length ? next : undefined;
    const bytes = new TextEncoder().encode(encodeExperiment({ ...p.project, hybrid }, p.includeTrace)).length;
    const size = "工程 " + bytes.toLocaleString("en-US") + " / 1,048,576 B";
    const apply = () => {
      p.update(hybrid);
      setStatus(message + "　" + size + "。请从工程菜单保存。");
      done?.();
    };
    if (!review) return apply();
    const tip = !p.project.hybrid ? "\n首次保存为 v14，旧客户端无法打开。可从工程菜单另存副本。" : "";
    ask(review+"\n"+size+tip,apply);
  }
  function retain() {
    const item = captureHybridSetup(p.scene, draft.nodes, capture());
    write({ ...archive, setups: [...archive.setups.filter((s) => s.scene !== p.scene), item] },
      "已保留场景 " + p.scene + " 的当前配置。",
      (setup?"覆盖":"保留")+"场景 "+p.scene+" 的混合并行配置？已收录历史保持不变。");
  }
  function record() {
    if (!comparison || pending) throw Error("请先完成当前比较。");
    if (!name.trim()) throw Error("请输入记录名称。");
    if (archive.records.length >= 2) throw Error("本工程已有两条混合记录。请先另存或删除一条。");
    const r = createHybridRecord(crypto.randomUUID(), name.trim(), p.scene, comparison, point, {
      session: p.session, sourceRevision: workspaceRevision, draftRevision: revision.current,
    });
    write({ ...archive, records: [...archive.records, r] }, "已收录「" + r.name + "」。",
      "收录「"+r.name+"」及本次全部对照结果？", () => show("history"));
  }
  async function verify(r: HybridRecord) {
    if (pending) return;
    const key = ++ticket.current;
    setError("");
    setPending(true);
    setVerifying(true);
    setStatus("正在用记录中的条件独立复算…");
    const stale = () => key !== ticket.current || !current.current.visible || current.current.archive !== p.project.hybrid;
    try {
      const check = await verifyHybridRecordAsync(r, stale);
      if (stale()) return;
      const message =
        check.status === "unavailable"
          ? "无法复核　" + check.reason
          : check.status === "consistent"
            ? "复算一致"
            : "复算发现 " +
              check.differences.length +
              " 处差异。首个差异　" +
              JSON.stringify(check.firstDifference);
      setChecks((prev) => ({ ...prev, [r.id]: message }));
      setStatus(
        check.status === "consistent"
          ? "复算一致。未保存的时间区间按规则重建。"
          : "请查看记录下的复算详情。",
      );
    } catch (e) {
      if (!stale()) setError(errorText(e));
    } finally {
      if (!stale()) {
        setPending(false);
        setVerifying(false);
      }
    }
  }
  function preview(r: HybridRecord) {
    if (editor.current?.querySelector(":invalid,[aria-invalid=true]")) throw Error("请先完成草稿编辑，核对标记的输入。");
    const candidate = previewHybridRecord(draft.nodes, draft.settings, r);
    const { settings, differences } = candidate;
    const changes = differences.map(d => d.path+"　"+JSON.stringify(d.expected)+" → "+JSON.stringify(d.actual)).join("\n");
    ask(
      "仅替换 " + settings.requests.length + " 条请求和 " + settings.offline.length +
      " 项离线事件。保留当前设备、卡序、倍率与链路。\n"+settings.modelId+" · FP16 · "+settings.engine+
      " · PP "+settings.layers.join("/")+" · TP "+settings.degree+" · P="+settings.window+
      "\n历史 → 当前，共 "+differences.length+" 处差异\n"+changes,
      () => replace({ ...draft, settings }, "已载入原请求与故障。请按当前条件重新运行。"),
    );
  }
  function source(kind: "blank"|"workspace"|"cluster"|"pipeline"|"tensor") {
    let next: HybridDraft;
    let title = "";
    let note = "";
    if (kind==="blank") {
      next = hybridDraftFromNodes([newClusterNode("H1","虚拟主机")]);
      title="空白节点";
    } else if (kind === "workspace") {
      const n = importNodeSetup(exportNodeSetup({
        id:"H1", name:"当前单机", workspace:scene.workspace, positions:scene.positions, instances:[],
      }));
      next = hybridDraftFromNodes([n]);
      title="当前单机";
    } else if (kind==="cluster" && cluster) {
      const c = openClusterSetup(cluster);
      next = hybridDraftFromNodes(c.nodes, c.links);
      title="已保留集群";
    } else if (kind==="pipeline" && pipeline) {
      const { nodes, source } = openPipelineSetup(pipeline);
      next = {nodes,settings:fromPipeline(source)};
      title="已保留流水线";
      note="原段内层数仅作提示，缺卡请补齐。\n"+source.stages.map((s,i)=>"段 "+i+" · "+s.node+"　"+s.shards.map(x=>x.deviceId+"（"+x.layers+" 层）").join("、")).join("\n");
    } else if (kind==="tensor" && tensor) {
      const { nodes, source } = openTensorSetup(tensor);
      next = {nodes,settings:fromTensor(source,draft.settings.layers.length,draft.settings.degree)};
      title="已保留张量并行";
      note="按编辑器中选择的 PP 段数和 TP 度分行。缺卡请补齐。";
    } else throw Error("本场景尚未保留对应配置。");
    const {layers,members,degree,modelId}=next.settings;
    const layout=layers.map((n,i)=>"段 "+i+" · "+n+" 层　"+members.slice(i*degree,(i+1)*degree).map(m=>m.gpu?m.node+"/"+m.gpu:"空位").join("、")).join("\n");
    ask("从"+title+"复制到当前草稿？原配置不变，未保留的编辑会被替换。\n"+modelId+" · PP "+layers.length+" × TP "+degree+"\n"+layout+"\n"+note,
      ()=>replace(next,title+"。请核对模型、成员与通信方向。"));
  }
  const compact = tab === "results" && comparison;
  return (
    <section
      ref={panel}
      className="tensor-panel hybrid-panel"
      hidden={!p.visible}
      data-testid="hybrid-panel"
      aria-label="混合并行实验"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) {
          event.stopPropagation();
          return;
        }
      }}
    >
      <div className="tp-shell">
        <div className="tp-line tp-head">
          <h2>混合并行</h2>
          <span className="tp-scene">场景 {p.scene} · 离线解码 · Simulation</span>
          <label>
            参考输入{" "}
            <select
              data-testid="hybrid-example"
              value={fixture}
              onChange={(e) => attempt(() => pick(e.target.value as HybridExample))}
            >
              <option disabled value="">
                当前草稿
              </option>
              {hybridExamples.map((id) => (
                <option key={id} value={id}>
                  {id}　{titles[id]}
                </option>
              ))}
            </select>
          </label>
          <button className="tp-action" data-testid="hybrid-run" disabled={pending} onClick={run}>
            运行对照
          </button>
          {pending && (
            <button
              data-testid="hybrid-stop"
              onClick={() => {
                if (verifying) {
                  ticket.current++;
                  setPending(false);
                  setVerifying(false);
                  setStatus("已取消复算。");
                } else {
                  ticket.current++;
                  setPending(false);
                  setStatus("已取消，不保留部分结果。");
                }
              }}
            >
              {verifying ? "取消复算" : "取消计算"}
            </button>
          )}
          <button data-testid="hybrid-close" onClick={p.onClose}>
            返回工作区
          </button>
        </div>
        <div className="tp-line tp-nav" role="group" aria-label="混合并行视图">
          {(["editor", "results", "history"] as const).map((key, i) => (
            <button
              key={key}
              aria-pressed={tab === key}
              data-testid={"hybrid-view-" + key}
              onClick={() => show(key)}
            >
              {
                [
                  "布置与资源",
                  "结果对照",
                  "配置与历史 (" + archive.records.length + ")",
                ][i]
              }
            </button>
          ))}
          <span className="tp-message" role="status" data-testid="hybrid-status">
            {status}
          </span>
        </div>
        {error && (
          <div className="tp-error" role="alert">
            {error}
          </div>
        )}
      </div>
      <div className="tp-body">
        <div hidden={tab !== "editor"}>
          <div className="tp-line tp-sources">
            <strong>复制来源</strong>
            <button data-testid="hybrid-from-blank" onClick={() => attempt(() => source("blank"))}>空白节点</button>
            <button data-testid="hybrid-from-workspace" onClick={() => attempt(() => source("workspace"))}>当前单机</button>
            <button data-testid="hybrid-from-cluster" disabled={!cluster} onClick={() => attempt(() => source("cluster"))}>
              已保留集群
            </button>
            <button data-testid="hybrid-from-pipeline" disabled={!pipeline} onClick={() => attempt(() => source("pipeline"))}>
              已保留流水线
            </button>
            <button data-testid="hybrid-from-tensor" disabled={!tensor} onClick={() => attempt(() => source("tensor"))}>已保留张量并行</button>
            <button data-testid="hybrid-setup" disabled={pending} onClick={() => attempt(retain)}>
              保留当前配置
            </button>
            {setup && (
              <button
                onClick={() =>
                  attempt(() => replace(fromCaptured(openHybridSetup(setup)), "已恢复保留的配置。"))
                }
              >
                恢复配置
              </button>
            )}
          </div>
          <p className="tp-caption">
            来源 {origin} · 工作区修订 {workspaceRevision} · 草稿 {revision.current}　每行一个 PP 阶段，每列一个段内 Rank。先分层，再分头与通道。
            {p.draftPending ? "当前单机有未应用的编辑，复制时只读取已应用配置。" : ""}
          </p>
          <div
            ref={editor}
            onChange={() => {
              if (pending || comparison) {
                invalidate();
                setStatus("输入已编辑，请核对后重新运行。");
              }
            }}
          >
            <HybridEditor key={epoch} draft={draft} onChange={change} />
          </div>
        </div>
        {tab === "results" && !comparison && (
          <p>选择设备和模型后运行对照。两列混合共用同一张卡表。四卡时可同时查看纯 TP 和纯 PP。</p>
        )}
        {comparison && (
          <div hidden={!compact}>
            <div className="tp-line tp-save">
              <label>
                记录名称{" "}
                <input
                  data-testid="hybrid-record-name"
                  value={name}
                  maxLength={64}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <button
                data-testid="hybrid-record"
                disabled={pending}
                onClick={() => attempt(record)}
              >
                收录完整比较
              </button>
              <span>仅估算解码逻辑步与整数 B，未模拟预填充和真实硬件。</span>
            </div>
            {p.visible && compact && !pending && <HybridResults comparison={comparison} onSelect={setPoint} />}
          </div>
        )}
        <div hidden={tab !== "history"} className="tp-history">
          <h2>保留的配置与运行记录</h2>
          <p>
            保留配置用于继续编辑，收录比较用于按原条件复算。变更后请从「工程」另存为
            v14，旧版本客户端无法打开。
          </p>
          {setup && (
            <div className="tp-line">
              <strong>
                场景 {p.scene} · {setup.source.settings.modelId} ·{" "}
                {setup.source.settings.members.length} 张卡
              </strong>
              <button
                onClick={() =>
                  attempt(() => replace(fromCaptured(openHybridSetup(setup)), "已恢复保留的配置。"))
                }
              >
                恢复到编辑器
              </button>
              <button
                disabled={pending}
                onClick={() =>
                  ask("删除本场景保留的配置？不会删除历史记录。", () =>
                    write(
                      { ...archive, setups: archive.setups.filter((x) => x !== setup) },
                      "已移除配置。",
                    ),
                  )
                }
              >
                删除配置
              </button>
            </div>
          )}
          {!archive.records.length && (
            <p>还没有运行记录。可在结果对照中选择一个观察步，再收录完整比较。</p>
          )}
          {archive.records.map((r) => (
            <section key={r.id} className="tp-entry">
              <div className="tp-line">
                <h3>{r.name}</h3>
                <span>
                  场景 {r.scene} · {r.source.settings.modelId} · PP {r.source.settings.layers.join("/")} × TP {r.source.settings.degree} · F={r.source.settings.ffn}
                </span>
                <button data-testid="hybrid-verify" disabled={pending} onClick={() => verify(r)}>
                  独立复算
                </button>
                <button data-testid="hybrid-load" disabled={pending} onClick={() => attempt(() => preview(r))}>
                  载入请求与故障
                </button>
                <button
                  disabled={pending}
                  onClick={() =>
                    ask("确认删除「" + r.name + "」？", () =>
                      write(
                        { ...archive, records: archive.records.filter((x) => x !== r) },
                        "已删除记录。",
                      ),
                    )
                  }
                >
                  删除
                </button>
              </div>
              <p>
                {r.source.settings.members.map((m) => m.node + "/" + m.gpu).join(" → ")}　
                {r.source.settings.requests.length} 条请求
              </p>
              <p>
                {r.expected
                  .map(
                    (col) =>
                      label(col.column,col.window) + "　" + (col.end === null ? "受阻" : col.end + " 步"),
                  )
                  .join("　　")}
              </p>
              <strong role="status">{Object.hasOwn(checks, r.id) ? checks[r.id] : "未复核"}</strong>
              <details>
                <summary>原始条件与紧凑证据</summary>
                <pre>
                  {JSON.stringify(
                    {
                      origin: r.origin,
                      source: r.source,
                      selected: r.selected,
                      expected: r.expected,
                    },
                    null,
                    2,
                  )}
                </pre>
              </details>
            </section>
          ))}
        </div>
      </div>
      {confirm && (
        <dialog
          role="dialog"
          ref={dialog}
          aria-label="确认修改"
          onCancel={(e) => {
            e.preventDefault();
            dismiss();
          }}
        >
          <h2>确认修改</h2>
          <p>{confirm.text}</p>
          <div className="tp-line">
            <button data-testid="hybrid-cancel" onClick={() => dismiss()}>
              取消
            </button>
            <button
              className="tp-action"
              data-testid="hybrid-confirm"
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
