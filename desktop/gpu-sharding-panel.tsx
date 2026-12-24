import React, {useState} from "react";
import {type ContextCapacity} from "../src/context-capacity.ts";
import {equalShardLayers, type GpuPlacement, gpuPlacementRule, type ShardCapacity} from "../src/gpu-sharding.ts";
import type {WorkspaceSnapshot} from "../src/workspace.ts";

type Row = {deviceId: string; layers: string};
const B = (n:number|null|undefined) => n == null ? "未知" : n.toLocaleString("en-US")+" B";
const short = (id:string) => id.length>14 ? id.slice(0,8)+"…"+id.slice(-4) : id;
export function CardLedger({rows, choose, selected, title, event, resource}: {
  rows: (ShardCapacity & {addedBytes?:number})[]; choose?: (id:string,origin?:HTMLElement)=>void; selected?: string; title:string; event?: ()=>void; resource?: (id:string,origin:HTMLElement)=>void;
}) {
  if (!rows.length) return null;
  const failed=rows.filter(r=>r.unavailable||!r.fits).sort((a,b)=>Number(b.unavailable)-Number(a.unavailable));
  return <section className="gpu-card-ledger" aria-label={title}>
    <h4>{title}</h4>
    {failed.length>0&&<p>受限：{failed.map(r=>short(r.deviceId)+" "+(r.unavailable?"不可用":"缺 "+B(-(r.marginBytes??0)))).join("；")}</p>}
    {rows.map(r=><details key={r.deviceId} data-card-ledger={r.deviceId} open={selected===r.deviceId || undefined}>
      <summary title={r.deviceId}>{r.name} [{short(r.deviceId)}] · 层 {r.firstLayer}–{r.lastLayer} · {r.unavailable?"不可用":r.fits?"余 "+B(r.marginBytes):"缺 "+B(-(r.marginBytes??0))}</summary>
      <div>权重 {B(r.weightBytes)} · KV {B(r.kvBytes)} · 需求 {B(r.requiredBytes)} · 可用 {B(r.availableBytes)}</div>
      <div>总量 {B(r.capacityBytes)} · 预留 {B(r.reservedBytes)} · 其他占用 {B(r.otherBytes)} · 压力 {r.pressureBytes} B</div>
      {(r.kBytes!==null||r.vBytes!==null)&&<div>K {B(r.kBytes)} · V {B(r.vBytes)}</div>}
      {(r.latentBytes!==null||r.ropeKeyBytes!==null)&&<div>潜在向量 {B(r.latentBytes)} · 位置键 {B(r.ropeKeyBytes)}</div>}
      <div>完整 ID：{r.deviceId}{r.faultIds.length?" · 故障 "+r.faultIds.join("、"):""}</div>
      {r.addedBytes!==undefined&&<div>实际新增 {B(r.addedBytes)}</div>}
      {choose&&<button type="button" onClick={e=>choose(r.deviceId,e.currentTarget)}>定位 {short(r.deviceId)}</button>}
      {resource&&<button type="button" data-card-resource onClick={e=>resource(r.deviceId,e.currentTarget)}>查看 {short(r.deviceId)} 资源账本</button>}
      {event&&<button type="button" onClick={event}>查看资源检查事件</button>}
    </details>)}
  </section>;
}
export function CardLedgerDiff({before,after,beforeLabel,afterLabel}:{
  before: ShardCapacity[]; after: ShardCapacity[]; beforeLabel: string; afterLabel: string;
}) {
  const previous=new Map(before.map(row=>[row.deviceId,row]));
  const current=new Map(after.map(row=>[row.deviceId,row]));
  const ids=[...new Set([...previous.keys(),...current.keys()])];
  const delta=(n:number|null, m:number|null)=>n===null||m===null?"不可比":(m>n?"+":"")+B(m-n);
  return ids.length ? <ul aria-label="逐卡差值（按设备 ID）">
    {ids.map(id=>{
      const a=previous.get(id), b=current.get(id);
      return <li key={id} title={id} data-card-diff={id}>
        {(b??a)?.name} [{short(id)}] · {a&&b
          ? <>层 {a.firstLayer}–{a.lastLayer} → {b.firstLayer}–{b.lastLayer} · 需求 {delta(a.requiredBytes,b.requiredBytes)} · 预算差 {delta(a.marginBytes,b.marginBytes)}</>
          : <>{a?afterLabel:beforeLabel}未参与或缺少该卡逐卡证据，不可比</>}
      </li>;
    })}
  </ul>:null;
}
export function GpuShardingPanel({state, placement, total, modelLayers, locked, rows, inverse, selected, choose, onDraft, useContext}:{
  state:WorkspaceSnapshot; placement?:GpuPlacement; total?:string; modelLayers?:number;
  locked:boolean; rows:ShardCapacity[]; inverse?: ContextCapacity|string; selected?:string;
  choose:(id:string)=>void; onDraft:(value:string)=>void; useContext:(context:number)=>void;
}) {
  const [draft,setDraft]=useState<Row[]>(()=>placement?.shards.map(r=>({...r,layers:String(r.layers)}))??[]);
  const [reveal,setReveal]=useState(false);
  const [note,setNote]=useState("");
  const host=state.devices.find(d=>d.kind==="host"&&d.enabled);
  const candidates=state.devices.filter(d=>d.kind==="gpu");
  const connected=(id:string)=>state.connections.some(e=>e.kind==="CONTAINS"&&e.from===host?.id&&e.to===id);
  const parseLayers=(s:string)=>/^\d+$/.test(s)&&Number.isSafeInteger(Number(s))?Number(s):null;
  const sum=draft.reduce((n,r)=>n+(parseLayers(r.layers)??0),0);
  const target=parseLayers(total??"");
  const encode=(rows:Row[])=>rows.length?JSON.stringify({
    rule:gpuPlacementRule,shards:rows.map(({deviceId,layers})=>({deviceId,layers:parseLayers(layers)})),
  }):"";
  const update=(next:Row[])=>{
    setDraft(next);setNote("");setReveal(false);onDraft(encode(next));
  };
  const swap=(at:number,offset:number)=>{
    const next=[...draft], to=at+offset;
    if(to<0||to>=draft.length)return;
    [next[at],next[to]]=[next[to],next[at]];update(next);
  };
  return <>
    <input type="hidden" name="gpuPlacement" value={encode(draft)} readOnly/>
    {(candidates.length>1||draft.length>0)&&<section className="gpu-sharding-panel" id="gpu-sharding" tabIndex={-1} aria-label="GPU 分片">
      <h3>GPU 分片</h3>
      <p>已应用：{placement?.shards.map(r=>short(r.deviceId)+" / "+r.layers+" 层").join("、")??"未使用显式分片"}</p>
      <p>草稿：总层 {modelLayers??"未知"} · GPU {target??"未知"} · RAM {modelLayers!==undefined&&target!==null?Math.max(0,modelLayers-target):"未知"} · 已分配 {sum} · {target===null?"差额未知":sum>target?"超出 "+(sum-target):"剩余 "+(target-sum)} 层</p>
      <fieldset disabled={locked}><legend>选择 GPU</legend>{candidates.map(card=>{
        const used=draft.some(r=>r.deviceId===card.id);
        const online=card.enabled&&connected(card.id);
        const other=state.allocations.filter(r=>r.deviceId===card.id&&r.ownerId!==state.deployment?.engineDeviceId).reduce((n,r)=>n+r.allocatedBytes,0);
        return <label key={card.id} title={card.id}><input type="checkbox" checked={used} disabled={!used&&(!online||target===0)} onChange={()=>update(used?draft.filter(r=>r.deviceId!==card.id):[...draft,{deviceId:card.id,layers:""}])}/>{card.name} [{short(card.id)}] · {!card.enabled?"停用":!connected(card.id)?"未连接":"已连接"} · 总量 {B(card.capacityBytes)} / 预留 {B(card.reservedBytes??0)} / 其他占用 {B(other)}</label>;
      })}</fieldset>
      {draft.map((r,i)=>{
        const size=parseLayers(r.layers);
        const before=draft.slice(0,i).reduce((n,x)=>n+(parseLayers(x.layers)??0),0);
        return <div className="row" data-shard-device={r.deviceId} data-selected={selected===r.deviceId} key={r.deviceId}>
          <button type="button" title={r.deviceId} onClick={()=>choose(r.deviceId)}>{candidates.find(d=>d.id===r.deviceId)?.name??"已移除"} [{short(r.deviceId)}]</button>
          <label>层数 <input aria-label={"分片层数 "+short(r.deviceId)} type="text" inputMode="numeric" value={r.layers} aria-invalid={size===null||size===0} disabled={locked} onChange={e=>update(draft.map((x,j)=>i===j?{...x,layers:e.target.value}:x))}/></label>
          <span>{size?"层 "+(before+1)+"–"+(before+size):"需要正整数"}</span>
          <button type="button" aria-label={"上移 "+short(r.deviceId)} disabled={locked||!i} onClick={()=>swap(i,-1)}>上移</button>
          <button type="button" aria-label={"下移 "+short(r.deviceId)} disabled={locked||i===draft.length-1} onClick={()=>swap(i,1)}>下移</button>
        </div>;
      })}
      <button type="button" disabled={locked||!draft.length} onClick={()=>{try{const layers=equalShardLayers(target??0,draft.length);update(draft.map((r,i)=>({...r,layers:String(layers[i])})));}catch(e){setNote(e instanceof Error?e.message:"无法均分");}}}>均分层数</button>
      <button type="button" disabled={locked||!draft.length} onClick={()=>update([])}>{candidates.length===1?"切回传统单卡":"清空分片草稿"}</button>
      <p>均分只按层数，异构卡可能仍需手动调整。只模拟层驻留，不计算通信、真实峰值或性能。</p>
      {note&&<p role="alert">{note}</p>}
      <CardLedger title="分片草稿 · 模拟预览" rows={rows} selected={selected} choose={choose}/>
      {rows.length>0&&<button type="button" onClick={()=>setReveal(!reveal)} aria-expanded={reveal}>固定分片反查最大上下文</button>}
      {reveal&&inverse&&<div role="status">{typeof inverse==="string"?inverse:inverse.status==="indeterminate"?inverse.detail:inverse.status==="no-feasible-context"?<>无可行上下文<CardLedger title="最小合法上下文" rows={inverse.first.capacity.gpuShards??[]}/></>:<>
        <div>最大可行上下文 {inverse.max.context} · {inverse.scope==="memory-only"?"仅内存，存储未验证":"已建模资源"}{inverse.next===null?" · 已达模型上限":""}</div>
        <button type="button" disabled={locked} onClick={()=>{useContext(inverse.max.context);setReveal(false);}}>将最大值填入草稿</button>
        <CardLedger title="最大可行点" rows={inverse.max.capacity.gpuShards??[]}/>
        {inverse.next&&<CardLedger title={"下一点 "+inverse.next.context} rows={inverse.next.capacity.gpuShards??[]}/>}
      </>}</div>}
    </section>}
  </>;
}
