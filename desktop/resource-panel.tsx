import React, { useState } from "react";
import { framework, isNewEngine } from "../src/inference-frameworks.ts";
import { referenceModels } from "../src/model-registry.ts";
import { type ByteEvidence, manifestExercise, type ManifestExercise, manifestExerciseOptions, resourceRules, virtualModelFileEvidence } from "../src/resource-evidence.ts";
import type { WorkspaceSnapshot } from "../src/workspace.ts";

const size=(value:number|null|undefined)=>value==null?"Unknown":value<2**20?`${value} B`:value<2**30?`${value} B (${(value/2**20).toFixed(2)} MiB)`:`${value} B (${(value/2**30).toFixed(3)} GiB)`;
function Evidence({label,record}:{label:string;record:ByteEvidence}){
  return <li><strong>{label}</strong>: {size(record.bytes)} · {record.confidence}
    <br/><small>{record.rule} · {record.source}</small>
    <br/><small>{record.confidence==="Unknown"?record.missing:record.assumptions.join(" ")}</small>
  </li>;
}
export function ResourcePanel({snapshot}:{snapshot:WorkspaceSnapshot}){
  const [exercise,setExercise]=useState<ManifestExercise>("Q4_0");
  const sample=manifestExercise(exercise);
  const plan=snapshot.deployment;
  const events=plan?.events??[];
  const model=events.find(e=>e.type==="MODEL_METADATA_RESOLVED")?.after.model;
  const weights=events.find(e=>e.type==="WEIGHTS_MEMORY_ESTIMATED");
  const kv=events.find(e=>e.type==="KV_CACHE_ESTIMATED");
  const check=events.find(e=>e.type==="RESOURCE_CHECK_COMPLETED");
  const file=model&&plan?virtualModelFileEvidence(model.id,model.parameters,plan.precision):null;
  const catalog=referenceModels.find(item=>item.id===model?.id);
  const synthetic=Boolean(model && ["dense","gqa","synthetic-mqa","lab:moe-gqa-4b","lab:moe-mla-4b"].includes(model.id));
  return <details className="fields divider" data-testid="resource-evidence">
    <summary>资源估算与依据 · Simulation</summary>
    <small>{isNewEngine(plan?.engine)?framework(plan.engine).rule:resourceRules} · 本地解析与公式推导，无实测标定</small>
    {!model&&<p>模型结构和资源：Unknown。等待本次模拟解析元数据。</p>}
    {model&&<ul>
      <li><strong>模型元数据</strong>：{model.id} · {synthetic?"Exact Metadata · Synthetic":"已登记元数据"}<br/>
        {model.parameters} 参数；{model.layers} 层，{model.architecture === "mla" ? "不适用" : model.kvHeads} 个 KV 头，头维 {model.architecture === "mla" ? "不适用" : model.headDim}<br/>
        {model.architecture === "mla" && <span>MLA：潜在向量 {model.kvLatentDim} 维 · 位置键 {model.ropeKeyDim} 维<br/></span>}
        <small>{catalog?`${catalog.source} · ${catalog.parameterBasis}`:synthetic?"内置合成目录；不代表真实检查点":"用户提供的项目元数据；未验证外部来源"}</small></li>
      {file&&<><Evidence label="编码张量载荷" record={file.encodedTensors}/><Evidence label="容器文件大小" record={file.containerFile}/></>}
      <li><strong>常驻权重估算</strong>：{size(weights?.after.weightBytes)} · {weights?.diagnostic.category??"Unknown"}<br/>
        <small>{weights?.diagnostic.rule} {weights?.diagnostic.assumptions?.join(" ")}</small></li>
      <li><strong>KV Cache</strong>：{size(kv?.after.kvBytes)} · {kv?.diagnostic.category??"Unknown"}<br/>
        <small>{kv?.diagnostic.rule} {kv?.diagnostic.assumptions?.join(" ")}</small></li>
    </ul>}
    <ul>
      {(["gpu","ram","storage"] as const).map(kind=>{
        const result=check?.after.capacity?.[kind];
        return <li key={kind}>{kind.toUpperCase()}：需求 {size(result?.requiredBytes)}；检查时可用 {size(result?.availableBytes)}
          {result?`；缺口 ${size(Math.max(0,result.requiredBytes-result.availableBytes))}`:"；未验证"}</li>;
      })}
    </ul>
    <small>可用量取自虚拟容量、保留量、其他占用和已触发故障。驱动、碎片、工作区、吞吐及真实兼容性：Unknown。</small>
    <details data-testid="manifest-exercise">
      <summary>块量化纯数字练习 · Synthetic</summary>
      <label>布局<select aria-label="块量化布局" value={exercise} onChange={e=>setExercise(e.target.value as ManifestExercise)}>
        {manifestExerciseOptions.map(option=><option key={option}>{option}</option>)}
      </select></label>
      <small>同一 64 × 3 矩阵与 3 × 2 FP16 张量，合成头 77 B，32 B 对齐。练习不改变当前部署或账本。</small>
      <ul><Evidence label="练习编码载荷" record={sample.evidence.encodedTensors}/><Evidence label="练习容器文件" record={sample.evidence.containerFile}/></ul>
    </details>
  </details>;
}
