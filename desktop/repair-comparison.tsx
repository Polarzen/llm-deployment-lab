import { useMemo, useState } from "react";
import {
  type RepairChange, type RepairEvidence, type RepairPreview, type RepairSession,
  minimumRepairCapacity, previewRepair, repairBound,
} from "../src/deployment-repair.ts";
import { GiB } from "../src/domain.ts";
import { focusControl } from "./diagnosis-panel.tsx";

const b = (value: number | null) => value === null ? "未知" :
  value.toLocaleString("en-US") + " B";
// Exact bytes drive every check; the secondary GiB label is display only.
const delta = (value: number) => (value > 0 ? "+" : "") + b(value);
const amount = (value: number | null) => value === null ? "未知" :
  b(value) + "（" + (value / GiB).toFixed(3) + " GiB）";
const name = { gpu:"GPU",ram:"RAM",storage:"存储" };
const range = { unmounted:"未挂载 · 不适用", unchecked:"未执行检查", unknown:"已挂载 · 文件证据未知", checked:"已检查" };
const kindLabel = { capacity:"扩容",context:"缩短上下文",parallel:"降低并发",kvLayout:"KV 布局",gpuLayers:"GPU 层数",precision:"权重精度" };
const effect = { capacity:"增加预算，需求不变",context:"更少上下文 Token",parallel:"更少并行请求；吞吐未知",kvLayout:"改变缓存表示；误差与速度未知",gpuLayers:"需求在 GPU 与 RAM 之间转移；不推测速度",precision:"理想 INT8；实际量化质量及支持未知" };
const judgment = (e: RepairEvidence) => e.status === "failed" ? "仍不足" :
  e.scope === "memory-only" ? "仅内存通过，存储未验证" : "预计已检查项通过";
const limits = (e: RepairEvidence) => e.rows.filter(r=>(r.margin??0)<0).map(r => name[r.pool]+" 缺 "+b(-(r.margin??0))).join("；");
function repairChangeValues(p: RepairPreview, reverse = false) {
  const from = reverse ? p.change.value : p.old;
  const to = reverse ? p.old : p.change.value;
  return p.change.kind === "capacity"
    ? b(Number(from)) + " → " + b(Number(to))
    : from + " → " + to;
}
export function repairChangeLabel(p: RepairPreview, reverse = false) {
  return kindLabel[p.change.kind] + (p.change.kind === "capacity" ? " · "+p.change.deviceId : "") +
    "：" + repairChangeValues(p, reverse);
}
function Evidence({ heading, evidence, baseline }: {
  heading: string; evidence: RepairEvidence; baseline?: RepairEvidence
}) {
  return <section className="repair-evidence">
    <strong>{heading}</strong>
    <div>权重 {b(evidence.weight)} · KV {b(evidence.kv)} · 槽位 {evidence.slots.toLocaleString("en-US")}</div>
    {baseline&&<div>槽位变化 {(evidence.slots>baseline.slots?"+":"")+(evidence.slots-baseline.slots).toLocaleString("en-US")}</div>}
    {(evidence.k!==null||evidence.v!==null)&&<div>K {b(evidence.k)} · V {b(evidence.v)}</div>}
    {evidence.latent!==null&&<div>潜变量 {b(evidence.latent)} · RoPE Key {b(evidence.rope)}</div>}
    <div>规则 {evidence.rule} · {evidence.cacheRule??"缓存未检查"}</div>
    <div>文件估算 {b(evidence.file.bytes)} · {evidence.file.rule}</div>
    {evidence.rows.map((row,index)=>{
      const base = baseline?.rows[index];
      return <div className="repair-pool" key={row.pool} data-repair-pool={row.pool}>
        <b>{name[row.pool]}{row.deviceId ? " · "+row.deviceId : ""}</b> · {range[row.range]}
        {row.capacity!==null&&<div>虚拟容量 {amount(row.capacity)} · 预留 {b(row.reserved ?? 0)} · 其他占用 {b(row.previous ?? 0)}</div>}
        {row.range==="checked"&&<>
          <div>需求 {b(row.required)} · 检查时可用 {b(row.available)}</div>
          <div>{row.margin===null?"余量未知":row.margin<0?"缺口 "+b(-row.margin):"余量 "+b(row.margin)} · 新增分配 {b(row.added)}</div>
          {row.pool!=="storage"&&<div>权重 {b(row.weights)} · KV {b(row.cache)}</div>}
          {base&&row.required!==null&&base.required!==null&&<div>需求变化 {delta(row.required-base.required)}{row.available!==null&&base.available!==null?" · 可用量变化 "+delta(row.available-base.available):""}</div>}
        </>}
      </div>;
    })}
  </section>;
}
type Option = { id: string; heading: string; result?: ReturnType<typeof previewRepair>; note?: string; adjacent?: string };
const canUse = (p: RepairPreview) => p.expected.status==="ready";

export function RepairComparison({ session, scene, stale, conflict, close, submit }: {
  session: RepairSession; scene: string; stale: boolean; conflict: (change: RepairChange) => string | null;
  close: () => void; submit: (preview: RepairPreview) => string | null;
}) {
  const [selected, select] = useState("");
  const [confirming, setConfirm] = useState(false);
  const [feedback, setFeedback] = useState("");
  const targets = useMemo(() => session.original.rows.flatMap(row => {
    const { deviceId, margin } = row;
    if (deviceId === null || margin === null || margin >= 0) return [];
    const device = session.state.devices.find(d => d.id === deviceId);
    return [{
      row, deviceId, deviceName: device?.name ?? "未确认设备", shortfall: -margin,
      minimum: minimumRepairCapacity(session, deviceId),
    }];
  }), [session]);
  const [deviceId, setDeviceId] = useState(targets[0]?.deviceId ?? "");
  const [gib, setGib] = useState("");
  const [layers, setLayers] = useState("");
  const capacityHint = targets.flatMap(({ deviceId, row, minimum }) =>
    minimum ? [deviceId + " · " + b(row.capacity) + " → 至少 " + b(minimum.total)] : []).join("；");
  const bounds = useMemo(()=>[repairBound(session,"context"),repairBound(session,"parallel")], [session]);
  const options: Option[] = [
    { id:"capacity", heading:"扩容", ...(gib.trim() ? { result:previewRepair(session,{kind:"capacity",deviceId,value:Math.round(Number(gib)*GiB)}) } : {note:capacityHint || "输入更大的虚拟容量（GiB）"}) },
    ...(["context","parallel"] as const).map((key,i) => {
      const value=bounds[i];
      return { id:key,heading:kindLabel[key],...(value.kind==="bound"
        ? {result:value.best,adjacent:"相邻失败值 "+value.nextValue+" · "+limits(value.next)}
        : {note:value.reason + ("first" in value ? " · "+limits(value.first) : "")}) };
    }),
    ...(["q8_0-f16","q8_0-q8_0"] as const).map(value=>({id:value,heading:"KV · "+value,result:previewRepair(session,{kind:"kvLayout",value})})),
    { id:"gpuLayers", heading:"调整 GPU 层数", ...(layers.trim() ? { result:previewRepair(session,{kind:"gpuLayers",value:Number(layers)}) } : {note:"输入 0 至模型总层数的整数；原值 "+session.plan.gpuLayers}) },
    { id:"precision", heading:"理想 INT8 权重",result:previewRepair(session,{kind:"precision",value:"int8"}) },
  ];
  const active = options.find(o=>o.id===selected);
  const candidate = active?.result?.kind==="preview" ? active.result : null;
  const blocked = candidate ? conflict(candidate.change) : null;
  const changeChoice = (id:string) => {select(id);setConfirm(false);setFeedback("");};
  return <section className="diagnosis divider phase24" aria-labelledby="repair-title" id="repair-comparison">
    <h3 id="repair-title" tabIndex={-1}>比较修复方案 · Simulation</h3>
    <div id="repair-original-summary">
      <strong>原失败摘要</strong>
      <p>场景 {scene} · 原运行 {session.serial} · {session.original.terminal} · 检查 #{session.original.check}</p>
      <p>{session.plan.model} · {session.diagnosis.framework} {session.diagnosis.engineVersion}</p>
      <p>原始上下文 {session.plan.context} Token · 并发 {session.plan.parallel} · 固定公共前缀 {session.plan.sharedPrefixTokens??0} Token</p>
      {session.diagnosis.events.filter(e=>e.fault).map(e=><div key={e.id}>虚拟故障 {e.fault!.id} · {e.fault!.target}{"bytes" in e.fault! ? " · "+b(e.fault!.bytes) : ""}</div>)}
      {targets.map(({ row, deviceId, deviceName, shortfall, minimum }) => (
        <div className="repair-pool" key={row.pool} data-repair-shortfall={row.pool}>
          <b>{name[row.pool]} · {deviceName} · ID {deviceId}</b>
          <div>虚拟容量 {amount(row.capacity)} · 预留 {b(row.reserved ?? 0)} · 其他占用 {b(row.previous)}</div>
          <div>检查时可用 {b(row.available)} · 需求 {b(row.required)} · 缺口 {b(shortfall)}</div>
          <div>{minimum
            ? <>该池恰满所需最小新增容量 {amount(minimum.increase)} · 总容量 {amount(minimum.total)}</>
            : "该池恰满所需容量无法以安全整数字节表示"}</div>
        </div>
      ))}
    </div>
    <button type="button" onClick={close}>返回原诊断</button>
    {stale ? <p role="status">预览已失效：场景、工作区配置或运行已改变。请返回最新诊断。</p> : <>
      <div className="repair-options">
        {options.map(o=>{
          const p=o.result;
          return <button type="button" key={o.id} data-repair-option={o.id} aria-pressed={selected===o.id} onClick={()=>changeChoice(o.id)}>
            <b>{o.heading}</b>
            {p?.kind==="preview" ? <>
              {" · "}{p.change.kind==="capacity" && p.change.deviceId+" · "}{repairChangeValues(p)} · {judgment(p.expected)}
              <span> · {effect[p.change.kind]}{p.change.kind==="capacity"?"":" · 保持硬件不变"}{limits(p.expected)&&" · "+limits(p.expected)}</span>
            </> : " · "+(p?.reason ?? o.note)}
          </button>;
        })}
      </div>
      {selected==="capacity"&&<div className="row">
        <label>目标设备<select value={deviceId} onChange={e=>{setDeviceId(e.currentTarget.value);setConfirm(false);}}>{targets.map(({ row, deviceId })=><option key={deviceId} value={deviceId}>{name[row.pool]} · {deviceId}</option>)}</select></label>
        <label>容量 (GiB)<input id="repair-gib" type="number" min="0" step="any" value={gib} onChange={e=>{setGib(e.currentTarget.value);setConfirm(false);}}/></label>
      </div>}
      {selected==="gpuLayers"&&<label>GPU 层数<input id="repair-layers" type="number" min="0" step="1" value={layers} onChange={e=>{setLayers(e.currentTarget.value);setConfirm(false);}}/></label>}
      {active?.adjacent&&<p>{active.adjacent}</p>}
      {candidate&&<>
        <p>{repairChangeLabel(candidate)} · {effect[candidate.change.kind]}
          {(candidate.change.kind==="context"||candidate.change.kind==="parallel")&&" · 减少 "+(Number(candidate.old)-candidate.change.value)+(candidate.change.kind==="context"?" Token":" 条并发序列")}
        </p>
        <div className="repair-compare">
          <Evidence heading="原失败" evidence={session.original}/>
          <Evidence heading={"候选预计 · "+judgment(candidate.expected)} evidence={candidate.expected} baseline={session.original}/>
        </div>
        {blocked&&<p role="status">{blocked}</p>}
        {canUse(candidate)&&!confirming&&<button type="button" id="repair-review" disabled={Boolean(blocked)} onClick={()=>{setConfirm(true);setFeedback("");requestAnimationFrame(()=>focusControl("#repair-confirm"));}}>核对并确认</button>}
        {confirming&&canUse(candidate)&&<div className="repair-evidence">
          <p>场景 {scene} · 只提交 {repairChangeLabel(candidate)}，然后运行一次。{judgment(candidate.expected)}。</p>
          <button type="button" id="repair-confirm" disabled={Boolean(blocked)} onClick={()=>{const reason=submit(candidate);if(reason)setFeedback(reason);}}>应用此方案并重新部署</button>{" "}
          <button type="button" onClick={()=>{setConfirm(false);requestAnimationFrame(()=>focusControl("#repair-review"));}}>取消确认</button>
        </div>}
        {feedback&&<p role="alert">{feedback}</p>}
      </>}
    </>}
  </section>;
}
