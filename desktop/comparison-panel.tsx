import {CardLedger} from "./gpu-sharding-panel.tsx";
import React, { useState } from "react";
import { GiB } from "../src/domain.ts";
import { activeScene, compareScenarios, previewGpuResize, type Experiment } from "../src/experiment.ts";

const word = (value:unknown) => value===null || value===undefined ? "Unknown" : String(value);
const bytes = (value:number|null|undefined) => value===null || value===undefined
  ? "Unknown" : [value,"B", "("+(value/GiB).toFixed(3)+" GiB)"].join(" ");
type Compared = NonNullable<ReturnType<typeof compareScenarios>>["a"];
function bound(x:Compared){
  const v=x.upperContext;
  if(!v)return "Unknown · "+x.capacityNote;
  if(v.status==="indeterminate")return "Unknown · "+v.reason+" · "+v.detail;
  if(v.status==="no-feasible-context")return "无可行值 · "+v.first.limitingPools.join(", ");
  return v.max.context+" tokens · "+v.limitedBy.join(", ")+" · "+(v.scope==="memory-only"?"仅内存；存储 Unknown":"已建模资源池");
}
export function ComparisonPanel({project}: {project:Experiment}) {
  const [size,setSize] = useState("12");
  const [notice,setNotice] = useState("");
  const [preview,setPreview] = useState<ReturnType<typeof previewGpuResize>>();
  const active = activeScene(project);
  const snapshot = active.workspace.snapshot;
  const comparison = compareScenarios(project);
  const multi = (snapshot.deployment?.gpuPlacement?.shards.length??0)>1;
  const edit = !multi && project.active==="B" && snapshot.deployment && ["idle","failed"].includes(snapshot.deployment.status);
  const reset = () => { setNotice("");setPreview(undefined); };
  const stale = preview?.revision!==snapshot.revision;
  function proposed() {
    reset();
    try{setPreview(previewGpuResize(active,Number(size)*GiB));}
    catch(error){setNotice(error instanceof Error?error.message:"显存预览失败");}
  }
  function apply() {
    if(!edit||!preview||stale)return;
    const outcome=active.workspace.dispatch({id:crypto.randomUUID(),source:"GUI",type:"UPDATE_DEVICE",target:preview.target,
      patch:{capacityBytes:preview.capacityBytes},expectedRevision:preview.revision});
    setPreview(undefined);
    setNotice(outcome.ok?"B 的虚拟显存已调整，未启动模拟":outcome.message);
  }
  return <details className="fields divider" data-testid="ab-comparison">
    <summary>A/B 对照 · Simulation</summary>
    {!comparison?<small>复制停止的 A 来建立独立的 B。</small>:<>
      <div className="row"><small>变化的输入：{comparison.inputChanges.join("、")||"无"}</small></div>
      <table className="compare-table"><thead><tr><th>指标</th><th>A</th><th>B</th></tr></thead><tbody>
        {(["model","modelSource","engine","engineVersion","context","parallel","gpuLayers","precision","kvRule","kvLayout","status"] as const).map(key=>
          <tr key={key}><th>{key}</th><td>{word(comparison.a[key])}</td><td>{word(comparison.b[key])}</td></tr>)}
        {(["gpu","ram","storage"] as const).map(key=>
          <tr key={key}><th>{key} 容量／保留</th><td>{bytes(comparison.a.pools[key].capacity)}<br/>{bytes(comparison.a.pools[key].reserved)}</td><td>{bytes(comparison.b.pools[key].capacity)}<br/>{bytes(comparison.b.pools[key].reserved)}</td></tr>)}
        {(["weights","k","v","kv","gpu","ram","storage"] as const).map(key=>
          <tr key={key}><th>{key} 需求<br/>B−A: {bytes(comparison.byteDelta[key])}</th><td>{bytes(comparison.a.exact[key])}</td><td>{bytes(comparison.b.exact[key])}</td></tr>)}
        <tr><th>最大上下文<br/>B−A: {comparison.tokenDelta===null?"Unknown · 查询缺失或范围不同":comparison.tokenDelta+" tokens"}</th><td>{bound(comparison.a)}</td><td>{bound(comparison.b)}</td></tr>
        <tr><th>模型文件</th><td>{bytes(comparison.a.storedFileBytes)}</td><td>{bytes(comparison.b.storedFileBytes)}</td></tr>
        <tr><th>终态诊断</th><td>{word(comparison.a.terminal?.type)}<br/><small>{comparison.a.terminal?.rule}</small></td><td>{word(comparison.b.terminal?.type)}<br/><small>{comparison.b.terminal?.rule}</small></td></tr>
      </tbody></table>
      <CardLedger title="A · 历史逐卡账单" rows={comparison.a.gpuShards}/>
      <CardLedger title="B · 历史逐卡账单" rows={comparison.b.gpuShards}/>
      {(comparison.a.gpuShards.length>0||comparison.b.gpuShards.length>0)&&<ul aria-label="逐卡差值（按设备 ID）">
        {[...new Set([...comparison.a.gpuShards,...comparison.b.gpuShards].map(r=>r.deviceId))].map(id=>{
          const a=comparison.a.gpuShards.find(r=>r.deviceId===id), b=comparison.b.gpuShards.find(r=>r.deviceId===id);
          return <li key={id} title={id}>{(b??a)?.name} [{id}] · {a&&b?"需求 B−A "+bytes(b.requiredBytes-a.requiredBytes)+" · 余量 B−A "+bytes(a.marginBytes===null||b.marginBytes===null?null:b.marginBytes-a.marginBytes):"无同一设备的两侧证据，不可比"}</li>;
        })}
      </ul>}
      {multi&&<p>多卡请在拓扑中调整指定设备；这里不提供单池扩容。</p>}
      {comparison.inputChanges.length>1&&<small>多项输入同时变化；此比较不能归因于单个字段。</small>}
      <small>首个不同事件：{comparison.difference?[comparison.difference.step,word(comparison.difference.a),word(comparison.difference.b)].join(" / "):"未发现"}。无观测证据的结果显示 Unknown。</small>
      {edit&&<div className="fields divider">
        <label>B 的虚拟显存 (GiB)<input name="previewVram" type="number" min="0" step="any" value={size} onChange={event=>{setSize(event.target.value);reset();}}/></label>
        <button disabled={!size} onClick={proposed}>预览 B 的显存调整</button>
        {preview&&<div data-testid="vram-preview">
          <small>{bytes(preview.beforeBytes)} → {bytes(preview.capacityBytes)}；{preview.before.status} → {preview.after.status}</small>
          <pre className="details">{JSON.stringify({before:preview.before,after:preview.after},null,2)}</pre>
          <div className="row"><button disabled={stale} onClick={apply}>确认调整 B</button><button onClick={reset}>取消显存预览</button></div>
        </div>}
        <small role="status">{stale&&preview?"工作区已变化，请重新预览。":notice}</small>
      </div>}
    </>}
  </details>;
}
