import {CardLedger,CardLedgerDiff} from "./gpu-sharding-panel.tsx";
import React from "react";
import { deviceLabels } from "../src/workspace-identity.ts";
import { Identity, caption, full, relation } from "./identity.tsx";
import {
  poolStatus,
  compareDiagnosis,
  diagnosisCommittedBytes,
  ledger,
  type Diagnosis,
} from "../src/deployment-diagnosis.ts";
import { resolveDeployment, type StartIssue } from "../src/deployment-binding.ts";
import type { Device, WorkspaceSnapshot } from "../src/workspace.ts";

const bytes = (n?: number | null) => (n == null ? "未知" : n.toLocaleString("en-US") + " B");
const signed = (n: number | null) => (n === null ? "不可比" : (n > 0 ? "+" : "") + bytes(n));
const labels: Record<string, string> = {
  GPU_MEMORY_EXCEEDED: "GPU 显存不足",
  SYSTEM_MEMORY_EXCEEDED: "RAM 内存不足",
  STORAGE_CAPACITY_EXCEEDED: "存储空间不足",
  GPU_DEVICE_UNAVAILABLE: "GPU 设备不可用",
  ENGINE_PROFILE_CONFLICT: "引擎版本冲突",
  MODEL_METADATA_MISSING: "模型元数据缺失",
  SIMULATED_SERVICE_READY: "模拟服务就绪",
};
export function diagnosisCaption(type: string) { return labels[type] ?? type; }
type Account = Diagnosis["accounts"][number];
export type Link = Pick<Diagnosis["events"][number], "ids" | "edges"> & { software?: string };
export function focusControl(selector: string) {
  const node = document.querySelector<HTMLElement>(selector);
  if (!node) return;
  const group = node.closest("details");
  if (group) group.open = true;
  node.focus({ preventScroll: true });
  node.scrollIntoView({ block: "center", inline: "nearest" });
}
export function CurrentLedger({
  snapshot,
  device,
}: {
  snapshot: WorkspaceSnapshot;
  device: Device;
}) {
  const tags = deviceLabels(snapshot.devices);
  const current = ledger(snapshot, device);
  return (
    <section className="ledger" data-ledger={device.id}>
      <b>当前账本 · {caption(tags, device.id)}</b>
      <div>
        容量 {bytes(device.capacityBytes)} · 预留 {bytes(current.reserved)}
      </div>
      <div>
        已分配 {bytes(current.allocated)} · 可用 {bytes(current.available)}
      </div>
      {current.entries.map((e) => (
        <div key={e.id} data-owner={e.ownerId}>
          {caption(tags, e.ownerId)} · {e.kind} {bytes(e.allocatedBytes)}
          <Identity title={"分配 " + e.kind}>
            ownerId {e.ownerId} ·{" "}
            {full(
              snapshot.devices.find((d) => d.id === e.ownerId),
              e.ownerId,
            )}{" "}
            · 设备 {full(device)}
          </Identity>
        </div>
      ))}
    </section>
  );
}
function bound(r: Diagnosis) {
  const b = r.binding;
  return [b.host, b.cpu, b.os, b.engine, b.modelDevice, b.ram, b.gpu, ...b.storage].filter(
    (d): d is Device => !!d,
  );
}
function provenance(r: Diagnosis) {
  return "历史运行 " + r.serial + (r.stale ? " · 绑定已失效，无法定位" : " · 绑定有效，仅展示快照");
}
function Bill({
  account: a,
  run: r,
  compact = false,
}: {
  account: Account;
  run: Diagnosis;
  compact?: boolean;
}) {
  const tag = a.device ? caption(r.labels, a.device.id) : "";
  const role = a.pool.toUpperCase();
  const item = (e: Account["commits"][number]) => (
    <div key={e.id} data-owner={e.ownerId}>
      {caption(r.labels, e.ownerId)} · {e.kind} {bytes(e.allocatedBytes)}
      <Identity title={"分配 " + e.kind}>
        {provenance(r)} · ownerId {e.ownerId} ·{" "}
        {full(
          bound(r).find((d) => d.id === e.ownerId),
          e.ownerId,
        )}{" "}
        · 设备 {full(a.device)}
      </Identity>
    </div>
  );
  return (
    <section data-account={a.pool} data-device={a.device?.id} className={compact ? "compact" : ""}>
      <b>
        {role}
        {tag && role !== tag.toUpperCase() ? " · " + tag : ""}
      </b>
      {a.device && (
        <Identity title={role + " " + tag}>
          {provenance(r)} · {full(a.device)}
        </Identity>
      )}
      {a.device && a.result && (
        <div>
          需求 {bytes(a.result.requiredBytes)} · 检查可用 {bytes(a.result.availableBytes)}
        </div>
      )}
      {!compact && (
        <>
          <div>
            {a.margin !== null && "预算差 " + signed(a.margin) + " · "}
            {poolStatus(a, r.storageUnknown)}
          </div>
          {a.device && (
            <div>
              容量 {bytes(a.device.capacityBytes)} · 预留 {bytes(a.prior?.reserved)} · 原占用{" "}
              {bytes(a.prior?.allocated)}
            </div>
          )}
          {a.prior?.entries.map(item)}
          {a.weights != null && (
            <div>
              权重 {bytes(a.weights)} · KV Cache {bytes(a.kv)}
            </div>
          )}
          <div>
            引擎新增 {bytes(a.added)}{" "}
            {a.device?.capacityBytes !== undefined && (
              <small>· 容量 {Number((a.device.capacityBytes / 2 ** 30).toFixed(3))} GiB</small>
            )}
          </div>
          {a.commits.map(item)}
        </>
      )}
    </section>
  );
}
function modelShort(id:string) {
  const parts=Array.from(id);
  return parts.length<=22?id:parts.slice(0,13).join("")+"…"+parts.slice(-6).join("");
}
function HistoricalModel({id}:{id:string}) {
  return <>{modelShort(id)}{modelShort(id)!==id&&<Identity title="历史模型">原始模型 ID {id}</Identity>}</>;
}
function HistoricalPrefix({run}:{run:Diagnosis}) {
  if (!run.frameworkEvidence) return null;
  const {prefix, slots, logicalTokens} = run.frameworkEvidence;
  const gpu = run.accounts.find(account=>account.pool==="gpu");
  const count = (n:number|null|undefined)=>n==null?"未知":n.toLocaleString("en-US");
  return <p data-testid="historical-prefix">
    公共前缀 {count(prefix?.declared ?? run.settings.sharedPrefixTokens ?? 0)} Token ·
    有效共享 {count(prefix?.eligible ?? (prefix===null && slots!==null && !run.settings.sharedPrefixTokens?0:null))} 槽 ·
    每槽 {bytes(run.frameworkEvidence.bytesPerSlot)} · 逻辑 {count(logicalTokens)} Token ·
    物理 {count(prefix?.physicalSlots ?? slots)} 槽 ·
    节省 {bytes(prefix?.savedKvBytes ?? (prefix===null && slots!==null && !run.settings.sharedPrefixTokens?0:null))} ·
    GPU 需求 {bytes(gpu?.result?.requiredBytes)} · 实际新增 {bytes(gpu?.added)}
  </p>;
}
function RecordView({ run: r }: { run: Diagnosis }) {
  const s = r.settings;
  return (
    <article data-history={r.serial}>
      <b>
        运行 {r.serial} · {r.status} · {r.framework}
      </b>
      {r.stale && <p>绑定已失效，仅展示历史快照</p>}
      {r.limited && <p>轨迹超限或缺失，仅展示已确认数据</p>}
      <div>
        {caption(r.labels, s.engineDeviceId)} → {caption(r.labels, s.modelDeviceId)} ·{" "}
        {r.binding.platform}
        <Identity title={"运行 " + r.serial}>
          {provenance(r)}
          {bound(r).map((d) => (
            <span key={d.id}>
              <br />
              {full(d)}
            </span>
          ))}
        </Identity>
      </div>
      <div>
        {s.engine} · <HistoricalModel id={s.model}/> · {s.precision} · 上下文 {s.context} · 并发 {s.parallel} · GPU 层{" "}
        {s.gpuLayers} · {r.layout ?? "默认布局"} · {r.rule ?? "默认规则"}
      </div>
      <HistoricalPrefix run={r}/>
      {r.stale&&r.lostEdges.length===0&&<p>无法核实是哪一条关系失效，历史跳转不可用。</p>}
      {r.lostEdges.map(id=>{
        const edge=r.binding.edges.find(e=>e.id===id);
        return <div key={id} data-lost-edge={id}>
          {edge?<>失效关系：{caption(r.labels,edge.from)} → {caption(r.labels,edge.to)} · {edge.kind}；原连接曾断开或改变，重接不会恢复旧跳转。
            <Identity title={"原连接 "+edge.kind}>{relation(edge,bound(r))}</Identity></>
            :<>失效关系的端点或类型无法核实。<Identity title="原连接 ID">{id}</Identity></>}
        </div>;
      })}
      {r.events.map((e) => (
        <div key={e.id}>
          #{e.id} {e.type} {e.fault?.id} {e.fault?.kind}{" "}
          {e.fault && "bytes" in e.fault && bytes(e.fault.bytes)} →{" "}
          {e.reason ?? e.ids.map((id) => caption(r.labels, id)).join(" / ")}
          <br />
          <small>{e.rule}</small>
        </div>
      ))}
      {r.binding.edges.map((e) => (
        <div key={e.id}>
          {caption(r.labels, e.from)} → {caption(r.labels, e.to)} · {e.kind}
          <Identity title={e.kind + " " + caption(r.labels, e.to)}>
            {provenance(r)} · {relation(e, bound(r))}
          </Identity>
        </div>
      ))}
      {r.accounts.map((a) => (
        <Bill key={a.pool} run={r} account={a} />
      ))}
    </article>
  );
}
export function DiagnosisPanel({
  snapshot,
  history,
  locate,
  inspect,
  connect,
  repairCapacity,
  compareRepair,
  showResourceRules,
}: {
  snapshot: WorkspaceSnapshot;
  history: Diagnosis[];
  locate: (l: Link, origin:HTMLElement) => void;
  inspect: (id: number, origin:HTMLElement) => void;
  connect: (m: NonNullable<StartIssue["missing"]>, origin: HTMLElement) => void;
  repairCapacity?: (origin: HTMLElement) => void;
  compareRepair?: () => void;
  showResourceRules: () => void;
}) {
  const [expanded, toggle] = React.useState(false);
  const plan = snapshot.deployment,
    binding = resolveDeployment(snapshot),
    issue = binding.ok ? null : binding.issue;
  const last = history.at(-1),
    live = plan?.status === "ready" || plan?.status === "failed";
  const run = live ? last : undefined;
  const end = run?.events.at(-1);
  const account = run?.accounts.find((a) => a.device?.id === end?.ids[0]);
  const diff = history.length === 2 ? compareDiagnosis(history[0], history[1]) : null;
  const tags = deviceLabels(snapshot.devices);
  const name = (id: string) => caption(tags, id);
  return (
    <section className="diagnosis" data-count={history.length} data-revision={snapshot.revision}>
      {issue && (
        <section id="preflight" tabIndex={-1}>
          <strong>{plan ? "启动检查 · INVALID" : "下一步"}</strong> {issue.hint}
          {issue.device && (
            <button
              onClick={(e) =>
                locate({
                  ids: [issue.device!.id],
                  edges: [],
                  software: issue.reason === "software" ? plan?.engine : undefined,
                },e.currentTarget)
              }
            >
              定位 {name(issue.device.id)} {issue.reason === "software" && "登记 " + plan?.engine}
            </button>
          )}
          {issue.missing && (
            <>
              <p>
                {name(issue.missing.from)} → {name(issue.missing.to)} · {issue.missing.kind}
                <Identity title={issue.missing.kind}>
                  {full(
                    snapshot.devices.find((d) => d.id === issue.missing!.from),
                    issue.missing.from,
                  )}{" "}
                  →{" "}
                  {full(
                    snapshot.devices.find((d) => d.id === issue.missing!.to),
                    issue.missing.to,
                  )}
                </Identity>
              </p>
              <button id="repair-link" onClick={e => connect(issue.missing!,e.currentTarget)}>
                预选连接端点
              </button>
            </>
          )}
        </section>
      )}
      {run && end && (
        <section
          key={run.serial}
          id="outcome"
          tabIndex={-1}
          className={run.status === "failed" ? "warn" : ""}
        >
          <strong>
            运行 {run.serial} · {diagnosisCaption(end.type)}
            {account?.margin != null && account.margin < 0 && "，还差 " + bytes(-account.margin)}
          </strong>
          <div>
            {run.check ? "检查 #" + run.check : "未执行资源检查"} · 终态 #{end.id}{run.frameworkEvidence&&" · "+run.framework}
          </div>
          {run.status === "failed" ? (
            <div>本次未新增分配（0 B）</div>
          ) : (
            <div data-run-committed-bytes={diagnosisCommittedBytes(run)}>实际新增分配 {bytes(diagnosisCommittedBytes(run))}</div>
          )}
          {end.reason ? (
            <p>无可确认的设备 · {end.reason}，请核实事件目标与运行绑定。</p>
          ) : (
            <button id="locate-failure" onClick={e => locate(end,e.currentTarget)}>
              定位 {account?.pool.toUpperCase() ?? "设备"}
            </button>
          )}
          {repairCapacity && (
            <button id="repair-capacity" onClick={e => repairCapacity(e.currentTarget)}>
              定位并修改容量
            </button>
          )}
          {compareRepair ? <button id="compare-repair" type="button" onClick={compareRepair}>比较修复方案</button> :
            run.status==="failed"&&!repairCapacity&&<p>没有可操作的当前容量缺口，保留原诊断入口。</p>}
          <button id="inspect-event" onClick={e => inspect(run.check ?? end.id,e.currentTarget)}>
            查看检查依据
          </button>
          {run.events
            .filter((e) => e.fault)
            .map((e) => (
              <div key={e.id}>
                <button
                  onClick={() => focusControl('[data-fault-id="' + e.fault!.id + '"] button')}
                >
                  查看故障 #{e.id} · 故障 ID {e.fault!.id} → {name(e.fault!.target)}
                </button>
                {e.fault && "bytes" in e.fault && (
                  <p>虚拟压力 {bytes(e.fault.bytes)} 已计入检查，最低扣至 0 B，不计入分配。</p>
                )}
                {e.fault && "field" in e.fault && e.fault.field}
                {e.fault && "version" in e.fault && e.fault.version}
              </div>
            ))}
          {!run.accounts[2].result && (
            <p>
              存储未验证 ·{" "}
              {!run.binding.storage.length
                ? "未挂载"
                : run.storageUnknown
                  ? "文件大小未知"
                  : "未执行检查"}
            </p>
          )}
          {account && <Bill compact run={run} account={account} />}
          <details id="check-bill">
            <summary>全部资源与提交依据</summary>
            终态 {end.type} · {run.checkRule}
            {run.frameworkEvidence&&<div>{run.framework} · {run.engineVersion} · {run.rule} · 逻辑 Token {run.frameworkEvidence.logicalTokens??"Unknown"} · 槽位 {run.frameworkEvidence.slots??"Unknown"} · 填充 {bytes(run.frameworkEvidence.paddingBytes)} · 每槽 {bytes(run.frameworkEvidence.bytesPerSlot)}{run.frameworkEvidence.prefix&&<> · 前缀 {run.frameworkEvidence.prefix.declared} Token · 可共享 {run.frameworkEvidence.prefix.eligible} · {run.frameworkEvidence.prefix.rule}</>}</div>}
              {run.modelEvidence.architecture && <div data-testid="diagnosis-architecture">{run.modelEvidence.id} · {run.modelEvidence.architecture.toUpperCase()}{run.modelEvidence.experts && <> · 活跃参数 {run.modelEvidence.experts.active.toLocaleString("en-US")} / {run.modelEvidence.experts.total.toLocaleString("en-US")}</>}{run.modelEvidence.architecture === "mla" && <> · 潜在向量 {bytes(run.modelEvidence.latentBytes)} · 位置键 {bytes(run.modelEvidence.ropeKeyBytes)}</>}</div>}
            {run.accounts.map((a) => (
              <Bill key={a.pool} run={run} account={a} />
            ))}
            <button onClick={showResourceRules}>
              资源规则与缺项
            </button>
          </details>
        </section>
      )}
      {last && !live && (
        <div id="prior">
          上次运行 {last.serial} · {last.status} ·{" "}
          {plan?.status === "running" || plan?.status === "paused"
            ? "本次尚未完成"
            : "当前配置待验证"}
        </div>
      )}
      {last && (
        <div id="comparison">
          <button
            aria-controls="history-list"
            aria-expanded={expanded}
            onClick={() => toggle(!expanded)}
          >
            {diff ? "上次 / 本次对照" : "查看运行记录"} · 只读
          </button>
          <div id="history-list" hidden={!expanded}>
            {diff && (
              <section id="changes">
                {diff.prefixOnly && <p>仅公共前缀设置变化：缓存需求差与本次实际新增分配分别核对。</p>}
                {diff.changes.map(([k, a, b]) => (
                  <div key={String(k)}>
                    {k} ·{" "}
                    {String(k).endsWith("DeviceId") ? caption(history[0].labels, String(a)) : k==="model"?<HistoricalModel id={String(a)}/>:k==="gpuPlacement"?JSON.stringify(a):String(a??"未设置")} →{" "}
                    {String(k).endsWith("DeviceId") ? caption(history[1].labels, String(b)) : k==="model"?<HistoricalModel id={String(b)}/>:k==="gpuPlacement"?JSON.stringify(b):String(b??"未设置")}
                  </div>
                ))}
                {history.map((r, i) => (
                  <div key={r.serial}>
                    {i ? "本次" : "上次"}运行 {r.serial} · {r.layout ?? "默认布局"} ·{" "}
                    {r.framework} · {r.engineVersion} · {r.rule ?? "默认规则"} · 命中故障{" "}
                    {r.events
                      .flatMap((e) => (e.fault ? [e.fault.id + " / " + e.fault.kind] : []))
                      .join("、") || "无"}
                    <CardLedger title={i ? "本次逐卡账单" : "上次逐卡账单"} rows={r.gpuShards}/>
                  </div>
                ))}
                <CardLedgerDiff before={history[0].gpuShards} after={history[1].gpuShards} beforeLabel="上次" afterLabel="本次"/>
                {diff.differences
                  .map((d, i) => ({
                    d,
                    i,
                    changed: Boolean(
                      d.capacityReason || d.deltaReason || d.capacity ||
                        d.delta ||
                        history[0].accounts[i].added !== history[1].accounts[i].added,
                    ),
                  }))
                  .sort((a, b) => Number(b.changed) - Number(a.changed))
                  .map(({ d, i, changed }) => (
                    <section key={d.pool}>
                      <b>{d.pool.toUpperCase()}</b>
                      <div>
                        容量变化 {signed(d.capacity)} {d.capacityReason}{" "}
                        {d.capacity != null && " (" + d.capacity / 2 ** 30 + " GiB)"}
                      </div>
                      <div>
                        预算差变化 {signed(d.delta)} {d.deltaReason}
                        {d.budgetComponents ? <div>可用预算 {signed(d.budgetComponents.available)} · 系统预留 {signed(d.budgetComponents.reserved)} · 其他占用 {signed(d.budgetComponents.occupied)} · 生效故障压力 {signed(d.budgetComponents.pressure)}</div> : <div>预算来源不可比：{d.budgetCause}</div>}
                          {d.cacheDelta!==null&&<div data-testid="diagnosis-cache-delta" data-bytes={d.cacheDelta}>缓存需求变化 {signed(d.cacheDelta)}</div>}
                        {d.demandDelta!==null&&<div>同池字节观察（含模拟规则变化）：需求 {signed(d.demandDelta)} · 预算差 {signed(d.budgetDelta)} · 新增 {signed(d.committedDelta)}</div>}
                      </div>
                      {(() => {const evidence=history.map((r, j) => (
                        <div key={r.serial} data-side={d.pool + j}>
                          {j ? "本次" : "上次"}运行 {r.serial} {r.status} · #{r.events.at(-1)?.id}{" "}
                          {r.events.at(-1)?.type}
                          <br />
                          {poolStatus(r.accounts[i], r.storageUnknown)} · 需求{" "}
                          {bytes(r.accounts[i].device ? r.accounts[i].result?.requiredBytes : null)}{" "}
                          · 可用{" "}
                          {bytes(
                            r.accounts[i].device ? r.accounts[i].result?.availableBytes : null,
                          )}{" "}
                          · 差额 {signed(r.accounts[i].margin)} · 新增 {bytes(r.accounts[i].added)}
                          {d.pool==="gpu"&&<HistoricalPrefix run={r}/>}
                        </div>
                      ));return changed?evidence:<details data-unchanged-pool={d.pool}><summary>展开相同且可比较的 {d.pool.toUpperCase()} 明细</summary>{evidence}</details>})()}
                    </section>
                  ))}
                <small>目标、模型、布局、规则有差异或证据不足时不可比。变化不表明唯一原因。</small>
              </section>
            )}
            {history.map((r) => (
              <RecordView key={r.serial} run={r} />
            ))}
          </div>
        </div>
      )}
      {binding.ok && plan && (
        <details>
          <summary>
            当前方案 · {plan.engine} / {modelShort(plan.model)} · {plan.context}
          </summary>
          模型 ID {plan.model} · 启动拓扑已确认 · {name(binding.engine.id)} → {name(binding.modelDevice.id)} ·{" "}
          {binding.platform} / {name(binding.os.id)} 已登记 {plan.engine}
        </details>
      )}
    </section>
  );
}
