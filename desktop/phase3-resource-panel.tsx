import React, { useState } from "react";
import { framework, isNewEngine } from "../src/inference-frameworks.ts";
import type { CapacityPoint } from "../src/context-capacity.ts";
import { isKvLayout, type KvLayout, kvLayouts } from "../src/kv-layout.ts";
import { applyContext, applyLayout, previewContext, previewLayout } from "../src/resource-actions.ts";
import type { CapacityCheck } from "../src/resource-check.ts";
import { resourceRules } from "../src/resource-evidence.ts";
import type { Workspace, WorkspaceSnapshot } from "../src/workspace.ts";

const size = (n: unknown) => typeof n === "number" ? n + " B" : "Unknown";
function Pools({ value }: { value: CapacityCheck | null | undefined }) {
  return <ul>{(["gpu", "ram", "storage"] as const).map((name) => {
    const p = value?.[name];
    return <li key={name}>{name.toUpperCase()}: {p ? <>可用 {size(p.availableBytes)}；需求 {size(p.requiredBytes)}；余量 {size(Math.max(0, p.availableBytes-p.requiredBytes))}；缺口 {size(Math.max(0,p.requiredBytes-p.availableBytes))}</> : "Unknown"}</li>;
  })}</ul>;
}
function Probe({ title, point }: { title: string; point: CapacityPoint }) {
  return <div><strong>{title} {point.context} tokens</strong>  ·  K/V {size(point.kvBytes)}<Pools value={point.capacity}/></div>;
}
export function Phase3ResourcePanel({ workspace, snapshot, busy }: { workspace: Workspace; snapshot: WorkspaceSnapshot; busy: boolean }) {
  const [layout, setLayout] = useState<KvLayout>(snapshot.resourceProfile?.kvLayout ?? "f16-f16");
  const [staged, setStaged] = useState<ReturnType<typeof previewLayout>>();
  const [query, setQuery] = useState<ReturnType<typeof previewContext>>();
  const [message, setMessage] = useState("");
  const idle = snapshot.deployment?.status === "idle";
  const current = snapshot.resourceProfile;
  const engine = snapshot.deployment?.engine;
  const frameworkRule = isNewEngine(engine)?framework(engine).rule:null;
  const estimate = snapshot.deployment?.events.find(e=>e.type === "KV_CACHE_ESTIMATED");
  const check = snapshot.deployment?.events.find(e=>e.type === "RESOURCE_CHECK_COMPLETED");
  const input = estimate?.diagnostic.inputs as { kBytes?: unknown; vBytes?: unknown } | undefined;
  const cache = estimate?.after.kvBytes;
  const legacyHalf = !current && typeof cache === "number" && cache % 2 === 0 ? cache / 2 : undefined;
  const attempt = (fn:()=>void) => {
    setMessage("");
    try { fn(); } catch (e) { setMessage(e instanceof Error ? e.message : String(e)); }
  };
  const result = query?.result;
  const stale = (p: {revision:number}) => p.revision !== snapshot.revision;
  return <details className="fields divider" data-testid="phase3-resources">
    <summary>Phase 3 · K/V Cache 与上下文容量</summary>
    <small data-testid="phase3-profile">{current ? (frameworkRule??current.rule) + " · " + current.kvLayout + " · " + current.source + " · " + current.location : frameworkRule ? frameworkRule+" · f16-f16 · 隐式布局" : resourceRules + " · f16-f16 · 历史规则（未切换）"}</small>
    <p>数值来自离线模拟公式。真实运行时、驱动与兼容性：Unknown。切换规则不会启动模拟。</p>
    <p data-testid="phase3-kv-result">K: {size(input?.kBytes ?? legacyHalf)} · V: {size(input?.vBytes ?? legacyHalf)} · 合计: {size(cache)}</p>
    <Pools value={check?.after.capacity}/>
    <details data-testid="phase3-pool-ledger">
      <summary>虚拟账本：容量、保留、占用与实分配</summary>
      <ul>{(["gpu","ram","storage"] as const).map(kind=>{
        const host=snapshot.devices.find(d=>d.kind==="host"&&d.enabled);
        const attached=snapshot.devices.find(d=>d.kind===kind&&d.enabled&&snapshot.connections.some(e=>e.kind==="CONTAINS"&&e.from===host?.id&&e.to===d.id));
        const entries=attached?snapshot.allocations.filter(a=>a.deviceId===attached.id):[];
        const owner=snapshot.deployment?.engineDeviceId;
        const other=entries.filter(a=>a.ownerId!==owner).reduce((sum,a)=>sum+a.allocatedBytes,0);
        const currentBytes=entries.filter(a=>a.ownerId===owner).reduce((sum,a)=>sum+a.allocatedBytes,0);
        return <li key={kind}>{kind.toUpperCase()}：容量 {size(attached?.capacityBytes)}；保留 {size(attached?attached.reservedBytes??0:null)}；其他已分配 {size(attached?other:null)}；当前服务实分配 {size(attached?currentBytes:null)}</li>;
      })}</ul>
      <small>压力故障已计入检查时可用量，不会伪造账本分配。实际运行时额外缓冲、分页与后端开销：Unknown。</small>
    </details>
    <label>K/V 布局<select aria-label="K/V 布局" value={layout} onChange={e=>{
      const value=e.target.value;
      if(isKvLayout(value)){setLayout(value); setStaged(undefined);}
    }}>{kvLayouts.map(value=><option key={value}>{value}</option>)}</select></label>
    <div className="row">
      <button disabled={!idle||busy} onClick={()=>attempt(()=>setStaged(previewLayout(workspace,layout,"GUI")))}>预览布局切换</button>
      <button disabled={!idle} onClick={()=>attempt(()=>setQuery(previewContext(workspace)))}>查询容量上限</button>
    </div>
    {staged&&<div data-testid="phase3-layout-preview">
      <p>{staged.before.rule} · {staged.before.layout} → {staged.profile.rule} · {staged.profile.kvLayout}</p>
      <p>K/V {size(staged.before.cache)} → {size(staged.after.cache)} · {staged.before.status} → {staged.after.status}</p>
      <div>当前布局<Pools value={staged.before.capacity}/></div>
      <div>候选布局<Pools value={staged.after.capacity}/></div>
      {stale(staged)&&<small>工作区已变化，请重新预览。</small>}
      <div className="row"><button disabled={busy||!idle||stale(staged)} onClick={()=>attempt(()=>{applyLayout(workspace,staged,"GUI");setStaged(undefined);setMessage("布局已保存；请手动运行模拟。");})}>确认布局</button><button onClick={()=>setStaged(undefined)}>取消布局预览</button></div>
    </div>}
    {query&&result&&<div data-testid="phase3-context-preview">
      <p>当前 {query.context} tokens · {result.status === "indeterminate" ? "Unknown" : result.scope === "memory-only" ? "仅内存；存储 Unknown" : "已建模资源池"}</p>
      {result.status === "indeterminate" ? <p>{result.reason}: {result.detail}</p> :
      result.status === "no-feasible-context" ? <Probe title="没有可行上下文；最小点" point={result.first}/> :
      <><p>限制项：{result.limitedBy.join(", ")}</p><Probe title="N =" point={result.max}/>{result.next ? <Probe title="N+1 =" point={result.next}/> : <p>N+1 超出模型登记上限。</p>}</>}
      {stale(query)&&<small>工作区已变化，请重新查询。</small>}
      <div className="row"><button disabled={!idle||busy||stale(query)||result.status!=="bounded"} onClick={()=>attempt(()=>{applyContext(workspace,query,"GUI");setQuery(undefined);setMessage("上下文已保存；请手动运行模拟。");})}>确认应用容量上限</button><button onClick={()=>setQuery(undefined)}>关闭容量预览</button></div>
    </div>}
    <small role="status">{message}</small>
  </details>;
}
