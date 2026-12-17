import React, { useState } from "react";
import { type FrameworkDraft, previewFramework, referencePreflight, type ReferenceSelection } from "../src/framework-preflight.ts";
import { framework, isNewEngine } from "../src/inference-frameworks.ts";
import type { WorkspaceSnapshot } from "../src/workspace.ts";

const number = (value: number | null) => value === null ? "Unknown" : value.toLocaleString("en-US");
const bytes = (value: number | null) => value === null ? "Unknown" : number(value) + " B";
const fields: Record<string,string> = { gpuLayers:"GPU 层", precision:"权重精度", kvLayout:"K/V 布局", context:"上下文", parallel:"并发", sharedPrefixTokens:"公共前缀 Token 数", model:"模型", deployment:"部署配置" };
export function FrameworkPanel({ state, draft, locked, repair, locate, cancel, result, locateField }:{
  state:WorkspaceSnapshot; draft:FrameworkDraft; locked:boolean;
  result: ReturnType<typeof previewFramework>;
  locateField: (field:string)=>void;
  repair:(field:string,value:string)=>void; locate:(id:string,software:string)=>void; cancel:()=>void;
}) {
  const [sample,setSample]=useState<ReferenceSelection>("current");
  const candidate=framework(draft.engine);
  const baseline=state.deployment;
  const applied=baseline?.engine;
  const differences=baseline?Object.entries(draft).filter(([field,value])=>String(baseline[field as keyof FrameworkDraft]??(field==="sharedPrefixTokens"?0:""))!==value):[];
  if(result.kind==="reference"){
    const reference=result.reference.source.id==="deepinfer" ? referencePreflight(state,"deepinfer",draft,sample) : result.reference;
    return <section className="framework-preview" data-testid="framework-preflight" data-engine={draft.engine} data-reference={reference.reference}>
      <strong>{candidate.label} · 仅预检</strong>
      <p>已应用：{applied ? framework(applied).label : "无"}。{reference.final}，不可应用或运行。</p>
      {candidate.id==="deepinfer" && <label>预检证据<select name="frameworkReference" value={sample} onChange={e=>setSample(e.target.value as ReferenceSelection)}>
        <option value="current">当前部署草稿</option><option value="gpu">官方 GPU 参考</option><option value="npu">官方 NPU 参考</option></select></label>}
      <ul>{reference.rows.slice(0,3).map(row=><li key={row.title}><b>{row.title} · {row.verdict}</b>：{row.evidence}</li>)}</ul>
      <button type="button" onClick={cancel}>返回已应用框架</button>
      <details><summary>官方参考条件、原因与来源</summary><ul>{reference.rows.map(row=><li key={row.title}>{row.title}：{row.required}；{row.evidence}；{row.verdict}</li>)}</ul><small>{candidate.version} · {candidate.source}</small></details>
    </section>;
  }
  if(!isNewEngine(candidate.id) && candidate.id===applied && !differences.length) return null;
  const issue=result.binding?.ok===false?result.binding.issue:undefined;
  const os=issue?.reason==="software"?issue.device:undefined;
  const evidence=result.evidence;
  return <section className="framework-preview" data-testid="framework-preflight" data-engine={draft.engine}>
    <strong>{candidate.label} · {candidate.support==="single-gpu"?"单卡模拟":"原有模拟"} · {candidate.id===applied&&!differences.length?"已应用":"部署草稿"}</strong>
    <p>已应用：{applied ? framework(applied).label : "无"}。{result.issues.length ? "请先解决配置冲突。" : issue ? "尚不能启动。" : evidence.margin!==null&&evidence.margin<0 ? "超预算，仍可运行失败模拟。" : "真实兼容性：Unknown。"}</p>
    {result.issues.length>0&&<ul>{result.issues.map(i=><li key={i.field} data-conflict={i.field}>
      {fields[i.field]??i.field}：{i.actual===""?"空":i.actual} → {i.expected}（超出范围）
      {["precision","gpuLayers","kvLayout"].includes(i.field)&&<button type="button" disabled={locked} onClick={()=>repair(i.field,String(i.expected))}>{i.field==="gpuLayers"?"使用全部 "+i.expected+" 层":i.field==="precision"?"改用 FP16":"恢复 FP16 KV"}</button>}
      {["engine","model","context","parallel","sharedPrefixTokens"].includes(i.field)&&<button type="button" onClick={()=>locateField(i.field)}>定位输入</button>}
    </li>)}</ul>}
    {issue&&<div>{issue.hint}{issue.device&&<button type="button" onClick={()=>locate(issue.device!.id,os?candidate.id:"")}>{os?"定位登记操作系统":"定位相关设备"}</button>}</div>}
    {differences.length>0&&<details><summary>待应用的字段（{differences.length}）</summary><ul>{differences.map(([field,value])=><li key={field}>{fields[field]??field}：{field.endsWith("DeviceId")?"当前设备 → 草稿设备":String(baseline?.[field as keyof FrameworkDraft]??"无")+" → "+value}</li>)}</ul></details>}
    {candidate.id!==applied&&<button type="button" onClick={cancel}>取消框架候选</button>}
    {candidate.support==="single-gpu"&&<><p data-testid="framework-estimate" data-slots={evidence.slots??undefined} data-margin={evidence.margin??undefined}>槽位 {number(evidence.slots)} · GPU 需求 {bytes(evidence.required)}<br/>可用 {bytes(evidence.available)} · 预算差 {bytes(evidence.margin)}</p>
      {evidence.tokenBudget&&<p data-testid="framework-token-budget">可容纳槽位：{evidence.tokenBudget.status==="weights-exceed"?"权重已超限":number(evidence.tokenBudget.slots)}（非承诺分配）{evidence.slots!==null&&evidence.tokenBudget.slots!==null&&<>；{evidence.tokenBudget.slots<evidence.slots?"槽位缺口":"剩余槽位"} {number(Math.abs(evidence.tokenBudget.slots-evidence.slots))}</>}</p>}
      <details><summary>规则、配置变化与证据</summary><p>{candidate.rule} · {candidate.version} · {candidate.source}</p><p>逻辑上下文 {draft.context} · 并发 {draft.parallel} · 权重 {bytes(evidence.weights)} · K/V {bytes(evidence.kv)} · 逻辑 Token {number(evidence.logicalTokens)}{evidence.blocksPerSequence!==null&&<> · 每序列 {number(evidence.blocksPerSequence)} 块 · 填充 {bytes(evidence.paddingBytes)}</>}。当前预留及会实际命中的虚拟故障参与预算；未知量不作为硬件安全保证。</p>{result.note&&<p>{result.note}</p>}</details>
    </>}
  </section>;
}
