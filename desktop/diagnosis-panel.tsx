import React from "react";
import { compareDiagnosis, ledger, type Diagnosis } from "../src/deployment-diagnosis.ts";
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
type Account = Diagnosis["accounts"][number];
export type Link = Pick<Diagnosis["events"][number], "ids" | "edges">;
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
  const current = ledger(snapshot, device);
  return (
    <section className="ledger" data-ledger={device.id}>
      <b>当前账本 · {device.name}</b>
      <div>
        容量 {bytes(device.capacityBytes)} · 预留 {bytes(current.reserved)}
      </div>
      <div>
        已分配 {bytes(current.allocated)} · 可用 {bytes(current.available)}
      </div>
      {current.entries.map((e) => (
        <div key={e.id} data-owner={e.ownerId}>
          {e.ownerId} · {e.kind} {bytes(e.allocatedBytes)}
        </div>
      ))}
    </section>
  );
}
function Bill({ account: a }: { account: Account }) {
  return (
    <section data-account={a.pool} data-device={a.device?.id}>
      <b>
        {a.pool.toUpperCase()} · {a.device?.name ?? "未挂载"} {a.device?.id}
      </b>
      {a.device && (
        <div>
          容量 {bytes(a.device.capacityBytes)} · 预留 {bytes(a.prior?.reserved)} · 原占用{" "}
          {bytes(a.prior?.allocated)}
        </div>
      )}
      {a.prior?.entries.map((e) => (
        <small key={e.id}>
          {e.ownerId} · {e.kind} {bytes(e.allocatedBytes)}
        </small>
      ))}
      {a.result ? (
        <>
          <div>
            需求 {bytes(a.result.requiredBytes)} · 检查可用 {bytes(a.result.availableBytes)}
          </div>
          <div>
            {a.unavailable ? (
              "设备不可用，无法比较预算"
            ) : (
              <>
                预算差 {signed(a.margin)} ·{" "}
                {a.margin === 0 ? "恰满" : a.result.fits ? "满足" : "不足"}
              </>
            )}
          </div>
          {a.weights != null && (
            <div>
              权重 {bytes(a.weights)} · KV Cache {bytes(a.kv)}
            </div>
          )}
        </>
      ) : (
        <div>未检查</div>
      )}
      <div>
        引擎新增 {bytes(a.added)}{" "}
        {a.device?.capacityBytes !== undefined && (
          <small>· 容量 {Number((a.device.capacityBytes / 2 ** 30).toFixed(3))} GiB</small>
        )}
      </div>
      {a.commits.map((c) => (
        <div key={c.id} data-owner={c.ownerId}>
          {c.ownerId} · {c.kind} {bytes(c.allocatedBytes)}
        </div>
      ))}
    </section>
  );
}
function RecordView({ run: r }: { run: Diagnosis }) {
  const s = r.settings;
  return (
    <article data-history={r.serial}>
      <b>
        运行 {r.serial} · {r.status}
      </b>
      {r.stale && <p>绑定已失效，仅展示历史快照</p>}
      {r.limited && <p>轨迹超限或缺失，仅展示已确认数据</p>}
      <div>
        {r.binding.engine.name} [{s.engineDeviceId}] → {r.binding.modelDevice.name} [
        {s.modelDeviceId}] · {r.binding.platform}
      </div>
      <div>
        {s.engine} · {s.model} · {s.precision} · 上下文 {s.context} · 并发 {s.parallel} · GPU 层{" "}
        {s.gpuLayers} · {r.layout ?? "默认布局"} · {r.rule ?? "默认规则"}
      </div>
      {r.events.map((e) => (
        <div key={e.id}>
          #{e.id} {e.type} {e.fault?.id} {e.fault?.kind}{" "}
          {e.fault && "bytes" in e.fault && bytes(e.fault.bytes)} → {e.reason ?? e.ids.join(" / ")}
          <br />
          <small>{e.rule}</small>
        </div>
      ))}
      {r.binding.edges.map((e) => (
        <div key={e.id}>
          {e.from} → {e.to} · {e.kind} [{e.id}]
        </div>
      ))}
      {r.accounts.map((a) => (
        <Bill key={a.pool} account={a} />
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
}: {
  snapshot: WorkspaceSnapshot;
  history: Diagnosis[];
  locate: (l: Link) => void;
  inspect: (id: number) => void;
  connect: (m: NonNullable<StartIssue["missing"]>) => void;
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
  const name = (id: string) => snapshot.devices.find((d) => d.id === id)?.name + " [" + id + "]";
  return (
    <section className="diagnosis" data-count={history.length} data-revision={snapshot.revision}>
      {issue && (
        <section id="preflight" tabIndex={-1}>
          <strong>{plan ? "启动检查 · INVALID" : "下一步"}</strong> {issue.hint}
          {issue.device && (
            <button onClick={() => locate({ ids: [issue.device!.id], edges: [] })}>
              定位 {name(issue.device.id)}
            </button>
          )}
          {issue.missing && (
            <>
              <p>
                {name(issue.missing.from)} → {name(issue.missing.to)} · {issue.missing.kind}
              </p>
              <button id="repair-link" onClick={() => connect(issue.missing!)}>
                预选连接端点
              </button>
            </>
          )}
        </section>
      )}
      {run && end && (
        <section id="outcome" tabIndex={-1} className={run.status === "failed" ? "warn" : ""}>
          <strong>
            运行 {run.serial} · {labels[end.type] ?? end.type}
            {account?.margin != null && account.margin < 0 && "，还差 " + bytes(-account.margin)}
          </strong>
          <div>
            {run.check ? "检查 #" + run.check : "未执行资源检查"} · 终态 #{end.id} · {end.type}
          </div>
          {run.status === "failed" && <div>部署未通过，原子提交取消。本次未新增分配（0 B）。</div>}
          {end.reason ? (
            <p>无可确认的设备 · {end.reason}，请核实事件目标与运行绑定。</p>
          ) : (
            <button id="locate-failure" onClick={() => locate(end)}>
              定位 {account?.pool.toUpperCase() ?? "设备"}
            </button>
          )}
          <button id="inspect-event" onClick={() => inspect(run.check ?? end.id)}>
            查看检查依据
          </button>
          {run.events
            .filter((e) => e.fault)
            .map((e) => (
              <div key={e.id}>
                <button
                  onClick={() => focusControl('[data-fault-id="' + e.fault!.id + '"] button')}
                >
                  查看故障 #{e.id} · {e.fault?.id} → {e.fault?.target}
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
          {account && <Bill account={account} />}
          <details id="check-bill">
            <summary>全部资源与提交依据</summary>
            {run.checkRule}
            {run.accounts.map((a) => (
              <Bill key={a.pool} account={a} />
            ))}
            <button onClick={() => focusControl("[data-testid=resource-evidence] summary")}>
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
          <button aria-expanded={expanded} onClick={() => toggle(!expanded)}>
            {diff ? "上次 / 本次对照" : "查看运行记录"} · 只读
          </button>
          <div hidden={!expanded}>
            {diff && (
              <section id="changes">
                {diff.changes.map(([k, a, b]) => (
                  <div key={String(k)}>
                    {k} · {a} → {b}
                  </div>
                ))}
                {history.map((r, i) => (
                  <div key={r.serial}>
                    {i ? "本次" : "上次"} · {r.layout ?? "默认布局"} · {r.rule ?? "默认规则"} ·
                    命中故障{" "}
                    {r.events
                      .flatMap((e) => (e.fault ? [e.fault.id + " / " + e.fault.kind] : []))
                      .join("、") || "无"}
                  </div>
                ))}
                {diff.differences.map((d, i) => (
                  <section key={d.pool}>
                    <b>{d.pool.toUpperCase()}</b>
                    <div>
                      容量变化 {signed(d.capacity)}{" "}
                      {d.capacity != null && " (" + d.capacity / 2 ** 30 + " GiB)"}
                    </div>
                    <div>预算差变化 {signed(d.delta)}</div>
                    {history.map((r, j) => (
                      <div key={r.serial} data-side={d.pool + j}>
                        {j ? "本次" : "上次"} {r.status} · #{r.events.at(-1)?.id}{" "}
                        {r.events.at(-1)?.type}
                        <br />
                        需求 {bytes(r.accounts[i].result?.requiredBytes)} · 可用{" "}
                        {bytes(r.accounts[i].result?.availableBytes)} · 差额{" "}
                        {signed(r.accounts[i].margin)} · 新增 {bytes(r.accounts[i].added)}
                      </div>
                    ))}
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
            当前方案 · {plan.engine} / {plan.model} · {plan.context}
          </summary>
          启动拓扑已确认 · {name(binding.engine.id)} → {name(binding.modelDevice.id)} ·{" "}
          {binding.platform} / {name(binding.os.id)} 已登记 {plan.engine}
        </details>
      )}
    </section>
  );
}
