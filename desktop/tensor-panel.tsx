import React, { useEffect, useRef, useState } from "react";
import { activeScene, encodeExperiment, type Experiment } from "../src/experiment.ts";
import { openClusterSetup, exportNodeSetup, importNodeSetup } from "../src/cluster-setup.ts";
import { openPipelineSetup } from "../src/pipeline-record.ts";
import { captureTensor } from "../src/tensor-source.ts";
import { compareTensorAsync } from "../src/tensor-scheduling.ts";
import {
  openTensorSetup,
  captureTensorSetup,
  createTensorRecord,
  verifyTensorRecordAsync,
  type TensorArchive,
  type TensorRecord,
} from "../src/tensor-record.ts";
import { tensorExample, type TensorExample } from "../src/tensor-examples.ts";
import type { TensorComparison, TensorPoint, TensorSource } from "../src/tensor-types.ts";
import {
  defaultFfn,
  TensorEditor,
  tensorDraftFromNodes,
  type TensorDraft,
} from "./tensor-editor.tsx";
import { TensorResults } from "./tensor-results.tsx";
import { TensorDemo } from "./tensor-demo.tsx";
import "./tensor-panel.css";

type Props = {
  visible: boolean;
  scene: "A" | "B";
  session: number;
  project: Experiment;
  draftPending: boolean;
  includeTrace: boolean;
  update: (archive: TensorArchive | undefined) => void;
  onClose: () => void;
};
type Tab = "editor" | "results" | "history" | "demo";
const titles: Record<TensorExample, string> = {
  TP01: "头与通道切分",
  TP02: "分块求和",
  TP03: "同机四卡",
  TP04: "慢卡同步",
  TP05: "跨机交错卡序",
  TP06: "双卡 4 GiB",
  TP07: "部分可用",
  TP08: "归约中断",
  TP09: "历史复核",
  TP10: "长时间轴",
  MAX: "四节点 · 16 行",
};
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
function fromCaptured({
  nodes,
  source,
}: {
  nodes: TensorDraft["nodes"];
  source: TensorSource;
}): TensorDraft {
  return { nodes, settings: structuredClone(source.settings) };
}
function compareFacts(old: TensorSource, now: TensorSource) {
  const summary = (s: TensorSource) => {
    const { modelId, members, ffn, attention, feedForward, context, engine, links, bindings } =
      s.settings;
    return {
      模型与精度: modelId + " · " + s.model.revision + " · FP16",
      引擎与上下文: engine + " · " + context,
      "F / 注意力步 / 前馈步": [ffn, attention, feedForward].join(" / "),
      卡序与倍率: members.map((m) => m.node + "/" + m.gpu + " ×" + m.multiplier).join(" → "),
      绑定: bindings.map((m) => m.node + " " + m.engineDeviceId + "/" + m.modelDeviceId).join("，"),
      "方向（带宽 B/步，延迟步）": links
        .map(
          (l) =>
            [l.from, l.fromGpu].filter(Boolean).join("/") +
            " → " +
            [l.to, l.toGpu].filter(Boolean).join("/") +
            " " +
            (l.enabled ? l.bandwidth + "，" + l.latency : "禁用"),
        )
        .join(" ｜ "),
      "资源、占用与压力": JSON.stringify(s.nodes),
    };
  };
  const a = summary(old),
    b = summary(now);
  return (Object.keys(a) as (keyof typeof a)[])
    .map((key) =>
      a[key] === b[key]
        ? key === "模型与精度"
          ? a[key]
          : ""
        : key + "\n记录　" + a[key] + "\n当前　" + b[key],
    )
    .filter(Boolean)
    .join("\n");
}
export function TensorPanel(p: Props) {
  const archive: TensorArchive = p.project.tensor ?? { version: 1, setups: [], records: [] };
  const setup = archive.setups.find((s) => s.scene === p.scene);
  const cluster = p.project.cluster?.setups.find((s) => s.scene === p.scene);
  const pipeline = p.project.pipeline?.setups.find((s) => s.scene === p.scene);
  const scene = activeScene(p.project);
  const workspaceRevision = scene.workspace.snapshot.revision;
  const [draft, setDraft] = useState<TensorDraft>(() =>
    fromCaptured(setup ? openTensorSetup(setup) : tensorExample("TP03")),
  );
  const [fixture, setFixture] = useState<TensorExample | "">(setup ? "" : "TP03");
  const [epoch, setEpoch] = useState(0);
  const [tab, setTab] = useState<Tab>("editor");
  const [status, setStatus] = useState(
    setup ? "已载入当前配置，尚未运行。" : "先运行同机四卡示例，或复制当前工程的设备。",
  );
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [comparison, setComparison] = useState<TensorComparison>();
  const [point, setPoint] = useState<TensorPoint | null>(null);
  const [name, setName] = useState("张量并行对照");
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
  const current = useRef({ workspaceRevision, archive: p.project.tensor, visible: p.visible });
  current.current = { workspaceRevision, archive: p.project.tensor, visible: p.visible };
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
  function change(d: TensorDraft) {
    invalidate();
    revision.current++;
    setDraft(d);
    setFixture("");
    setError("");
    setStatus("配置已编辑，重新运行后可收录。");
  }
  function replace(d: TensorDraft, message: string, sample: TensorExample | "" = "") {
    change(d);
    setEpoch((i) => i + 1);
    setFixture(sample);
    setStatus(message);
    show("editor");
  }
  function pick(example: TensorExample) {
    replace(
      fromCaptured(tensorExample(example)),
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
    return captureTensor(draft.nodes, draft.settings);
  }
  async function run() {
    const key = ++ticket.current;
    setError("");
    setPoint(null);
    setComparison(undefined);
    const stale = () =>
      key !== ticket.current ||
      !current.current.visible ||
      current.current.workspaceRevision !== workspaceRevision;
    try {
      const source = capture();
      setPending(true);
      setStatus("正在按相同输入比较各组…");
      const result = await compareTensorAsync(source, stale);
      if (stale()) return;
      setComparison(result);
      show("results");
      setStatus(
        "比较完成。" +
          result.runs
            .map((r) => "TP=" + r.degree + " " + (r.end === null ? "受阻" : r.end + " 步"))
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
  function write(next: TensorArchive, message: string) {
    const tensor = next.records.length || next.setups.length ? next : undefined;
    const bytes = new TextEncoder().encode(
      encodeExperiment({ ...p.project, tensor }, p.includeTrace),
    ).length;
    p.update(tensor);
    setStatus(
      message + "　工程 " + bytes.toLocaleString("en-US") + " / 1,048,576 B。请从工程菜单保存。",
    );
  }
  function retain() {
    const source = capture();
    const item = captureTensorSetup(p.scene, draft.nodes, source);
    const apply = () =>
      write(
        { ...archive, setups: [...archive.setups.filter((s) => s.scene !== p.scene), item] },
        "已保留场景 " + p.scene + " 的当前配置。",
      );
    if (setup) ask("覆盖场景 " + p.scene + " 已保留的 TP 配置？已收录历史保持不变。", apply);
    else apply();
  }
  function record() {
    if (!comparison || pending) throw Error("请先完成当前比较。");
    if (!name.trim()) throw Error("请输入记录名称。");
    if (archive.records.length >= 2) throw Error("本工程已有两条 TP 记录。请先另存或删除一条。");
    const r = createTensorRecord(crypto.randomUUID(), name.trim(), p.scene, comparison, point, {
      session: p.session,
      sourceRevision: workspaceRevision,
      draftRevision: revision.current,
    });
    write({ ...archive, records: [...archive.records, r] }, "已收录「" + r.name + "」。");
    show("history");
  }
  async function verify(r: TensorRecord) {
    if (pending) return;
    const key = ++ticket.current;
    setError("");
    setPending(true);
    setVerifying(true);
    setStatus("正在用记录中的条件独立复算…");
    const stale = () => key !== ticket.current || !current.current.visible;
    try {
      const check = await verifyTensorRecordAsync(r, stale);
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
  function preview(r: TensorRecord) {
    const candidate = {
      ...draft.settings,
      requests: structuredClone(r.source.settings.requests),
      offline: structuredClone(r.source.settings.offline),
    };
    const rebuilt = captureTensor(draft.nodes, candidate);
    if (JSON.stringify(rebuilt.model) !== JSON.stringify(r.source.model))
      throw Error("当前模型定义或修订与历史不一致，请先恢复对应模型。");
    ask(
      "仅替换 " +
        candidate.requests.length +
        " 条请求和 " +
        candidate.offline.length +
        " 项离线事件。保留当前设备、卡序、倍率与链路。\n" +
        compareFacts(r.source, rebuilt),
      () =>
        replace({ ...draft, settings: candidate }, "已载入原请求与故障。请按当前条件重新运行。"),
    );
  }
  function source(kind: "workspace" | "cluster" | "pipeline") {
    let next: TensorDraft;
    if (kind === "workspace") {
      const n = importNodeSetup(
        exportNodeSetup({
          id: "H1",
          name: "当前单机",
          workspace: scene.workspace,
          positions: scene.positions,
          instances: [],
        }),
      );
      next = tensorDraftFromNodes([n]);
    } else if (kind === "cluster" && cluster) {
      const c = openClusterSetup(cluster);
      next = tensorDraftFromNodes(c.nodes, c.links);
    } else if (kind === "pipeline" && pipeline) {
      const { nodes, source } = openPipelineSetup(pipeline);
      next = tensorDraftFromNodes(nodes, source.links);
      next.settings = {
        ...next.settings,
        modelId: source.model.definition.id,
        ffn: defaultFfn(source.model.definition.id),
        context: source.context,
        engine: source.engine,
        bindings: source.stages.map(({ node, engineDeviceId, modelDeviceId }) => ({
          node,
          engineDeviceId,
          modelDeviceId,
        })),
      };
    } else throw Error("本场景尚未保留对应配置。");
    replace(next, "已复制独立节点。请核对可用模型、卡组及通信方向，原配置不变。");
  }
  const compact = tab === "results" && comparison;
  return (
    <section
      ref={panel}
      className="tensor-panel"
      hidden={!p.visible}
      data-testid="tensor-panel"
      aria-label="张量并行实验"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) {
          event.stopPropagation();
          return;
        }
      }}
    >
      <div className="tp-shell">
        <div className="tp-line tp-head">
          <h2>张量并行</h2>
          <span className="tp-scene">场景 {p.scene} · 离线解码</span>
          <label>
            参考输入{" "}
            <select
              data-testid="tensor-example"
              value={fixture}
              onChange={(e) => attempt(() => pick(e.target.value as TensorExample))}
            >
              <option disabled value="">
                当前草稿
              </option>
              {Object.entries(titles).map(([id, title]) => (
                <option key={id} value={id}>
                  {id}　{title}
                </option>
              ))}
            </select>
          </label>
          <button className="tp-action" data-testid="tensor-run" disabled={pending} onClick={run}>
            运行对照
          </button>
          {pending && (
            <button
              data-testid="tensor-stop"
              onClick={() => {
                if (verifying) {
                  ticket.current++;
                  setPending(false);
                  setVerifying(false);
                  setStatus("已取消复算。");
                } else {
                  invalidate();
                  setStatus("已取消，不保留部分结果。");
                }
              }}
            >
              {verifying ? "取消复算" : "取消计算"}
            </button>
          )}
          <button data-testid="tensor-close" onClick={p.onClose}>
            返回工作区
          </button>
        </div>
        <div className="tp-line tp-nav" role="group" aria-label="张量并行视图">
          {(["editor", "demo", "results", "history"] as const).map((key, i) => (
            <button
              key={key}
              aria-pressed={tab === key}
              data-testid={key === "demo" ? "tensor-demo" : "tensor-view-" + key}
              onClick={() => show(key)}
            >
              {
                [
                  "设备与切分",
                  "集合通信演示",
                  "结果对照",
                  "配置与历史 (" + archive.records.length + ")",
                ][i]
              }
            </button>
          ))}
          <span className="tp-message" role="status" data-testid="tensor-status">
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
            <button onClick={() => attempt(() => source("workspace"))}>当前单机</button>
            <button disabled={!cluster} onClick={() => attempt(() => source("cluster"))}>
              已保留集群
            </button>
            <button disabled={!pipeline} onClick={() => attempt(() => source("pipeline"))}>
              已保留流水线
            </button>
            <button data-testid="tensor-setup" onClick={() => attempt(retain)}>
              保留当前配置
            </button>
            {setup && (
              <button
                onClick={() =>
                  attempt(() => replace(fromCaptured(openTensorSetup(setup)), "已恢复保留的配置。"))
                }
              >
                恢复配置
              </button>
            )}
          </div>
          <p className="tp-caption">
            每张卡都参与每一层。先按卡序取前 1、2 或 4 张卡，再分别检查头数、通道和资源。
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
            <TensorEditor key={epoch} draft={draft} onChange={change} />
          </div>
        </div>
        <div hidden={tab !== "demo"}>
          <TensorDemo />
        </div>
        {tab === "results" && !comparison && (
          <p>选择设备和模型后运行对照。每列会分别检查能否驻留，单卡容量不足时仍可查看多卡结果。</p>
        )}
        {comparison && (
          <div hidden={!compact}>
            <div className="tp-line tp-save">
              <label>
                记录名称{" "}
                <input
                  data-testid="tensor-record-name"
                  value={name}
                  maxLength={64}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <button
                data-testid="tensor-record"
                disabled={pending}
                onClick={() => attempt(record)}
              >
                收录完整比较
              </button>
              <span>仅估算解码逻辑步与整数 B，未模拟预填充和真实硬件。</span>
            </div>
            <TensorResults comparison={comparison} selected={point} onSelect={setPoint} />
          </div>
        )}
        <div hidden={tab !== "history"} className="tp-history">
          <h2>保留的配置与运行记录</h2>
          <p>
            保留配置用于继续编辑，收录比较用于按原条件复算。变更后请从「工程」另存为
            v13，旧版本客户端无法打开。
          </p>
          {setup && (
            <div className="tp-line">
              <strong>
                场景 {p.scene} · {setup.source.settings.modelId} ·{" "}
                {setup.source.settings.members.length} 张卡
              </strong>
              <button
                onClick={() =>
                  attempt(() => replace(fromCaptured(openTensorSetup(setup)), "已恢复保留的配置。"))
                }
              >
                恢复到编辑器
              </button>
              <button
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
            <p>还没有运行记录。可在结果对照中选择一轮通信，再收录完整比较。</p>
          )}
          {archive.records.map((r) => (
            <section key={r.id} className="tp-entry">
              <div className="tp-line">
                <h3>{r.name}</h3>
                <span>
                  场景 {r.scene} · {r.source.settings.modelId} · F={r.source.settings.ffn}
                </span>
                <button data-testid="tensor-verify" disabled={pending} onClick={() => verify(r)}>
                  独立复算
                </button>
                <button data-testid="tensor-load" onClick={() => attempt(() => preview(r))}>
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
                      "TP=" + col.degree + "　" + (col.end === null ? "受阻" : col.end + " 步"),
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
            <button data-testid="tensor-cancel" onClick={() => dismiss()}>
              取消
            </button>
            <button
              className="tp-action"
              data-testid="tensor-confirm"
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
