import React, { useEffect, useRef, useState } from "react";
import { ADAPTER_LAYOUTS, parseAdapterInteger } from "../src/adapter-memory.ts";
import { ADAPTER_SEQUENCE_LIMIT, estimateAdapterSequence } from "../src/adapter-sequence.ts";
import { AdapterTransitionPanel, useAdapterTransition } from "./adapter-transition-panel.tsx";
import "./adapter-sequence.css";

type Source = Parameters<typeof estimateAdapterSequence>[0];
type Node = Parameters<typeof estimateAdapterSequence>[1][number];
type Unit = "B" | "MiB" | "GiB";
type Row = ReturnType<typeof estimateAdapterSequence>["rows"][number];
export type SequenceInput = {source: Source; nodes: readonly Node[]; label: string};
const keys = ["microBatch", "sequenceLength", "gradientAccumulation"] as const;
const names = ["微批 b", "序列长度 s", "梯度累积 g"];
const phaseKeys = ["forwardBackward", "update"] as const;
const phases = ["前反向 F", "更新 U"];
const states: Record<string,string> = {"within-budget":"预算内","exact-budget":"恰满","over-budget":"超预算","at-least-over-budget":"至少超预算","insufficient-evidence":"证据不足","forward-backward":"前反向",update:"更新",both:"两阶段并列"};
const componentLabels: Record<string,string> = {baseWeights:"冻结权重",adapterWeights:"适配器权重",gradients:"梯度",masterCopy:"主副本",optimizerStates:"优化器",resident:"驻留",activations:"保存激活",dequantization:"反量化",forwardWorkspace:"前反向额外工作区",updateWorkspace:"更新额外工作区",forwardWorkspaceMiB:"前反向额外工作区",updateWorkspaceMiB:"更新额外工作区",activation:"保存激活策略",forwardBackward:"前反向",update:"更新",peakBytes:"峰值",marginBytes:"预算差",effectiveBatch:"有效批量",nominalTokens:"标称 Token"};
const activationText = (n: Node["activation"]) => n === null ? "未知" : n === "layerwise" ? "逐层保存" : "每四层分段重计算";
const reasons = (values: readonly string[]) => values.map(value => componentLabels[value] ?? value).join("、");
const bytes = (n: number|null, unit: Unit, signed = false) => {
  if (n === null) return "未知";
  const sign = n < 0 ? "−" : signed && n > 0 ? "+" : "";
  const exact = sign + Math.abs(n).toLocaleString("en-US") + " B";
  return unit === "B" ? exact : sign + (Math.abs(n) / 2 ** (unit === "MiB" ? 20 : 30)).toFixed(6) + " " + unit + "（" + exact + "）";
};
type Draft = {id:number; microBatch:string; sequenceLength:string; gradientAccumulation:string; activation:Node["activation"]};
function draft(n:Node,id:number):Draft {
  return {id,microBatch:String(n.microBatch),sequenceLength:String(n.sequenceLength),gradientAccumulation:String(n.gradientAccumulation),activation:n.activation};
}

export function AdapterSequencePanel({initial, origin, example, unit, setUnit, onReturn}:{
  initial: SequenceInput; origin:SequenceInput|null; example:SequenceInput; unit:Unit; setUnit:(u:Unit)=>void; onReturn:()=>void;
}) {
  const root = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const next = useRef(initial.nodes.length + 1);
  const focus = useRef<number|null>(null);
  const [premise,setPremise] = useState(initial);
  const [rows,setRows] = useState(() => initial.nodes.map((n,i)=>draft(n,i+1)));
  const [selected,setSelected] = useState(1);
  const [failureAction,setFailureAction] = useState<"restore"|"example"|null>(null);
  useEffect(()=>{ heading.current?.focus(); },[]);
  useEffect(()=>{
    if (focus.current === null) return;
    root.current?.querySelector<HTMLButtonElement>('[data-sequence-id="'+focus.current+'"] [data-action="sequence-select"]')?.focus();
    focus.current=null;
  },[rows,selected]);
  const limits = [64,ADAPTER_LAYOUTS[premise.source.layoutId].maxSequenceLength,128];
  const errors = rows.map(r=>keys.map((k,i)=>{
    try {const v=parseAdapterInteger(r[k],k); if(v>=1&&v<=limits[i]) return null;} catch {}
    return names[i]+"须为 1–"+limits[i]+" 的整数";
  }));
  const source=premise.source;
  const drafts = rows.map((r,i)=>errors[i].some(Boolean)?null:({
    microBatch:Number(r.microBatch),sequenceLength:Number(r.sequenceLength),gradientAccumulation:Number(r.gradientAccumulation),activation:r.activation,
  }));
  const nodes = drafts.every((node)=>node!==null) ? drafts : null;
  const transition=useAdapterTransition(source,nodes);
  let result:ReturnType<typeof estimateAdapterSequence>|null=transition.result?.sequence??null;
  let error:string|null=null;
  if(!result&&nodes){
    try {result=estimateAdapterSequence(source,nodes);}
    catch(e){error=e instanceof Error?e.message:String(e);}
  }
  const index=rows.findIndex(r=>r.id===selected);
  const active=result?.rows[index];
  const budget = source.budget.capacityBytes-source.budget.reservedBytes-source.budget.otherBytes;
  const scale = Math.max(1,budget,...(result?.rows.flatMap(r=>[r.estimate.forwardBackward.lowerBoundBytes,r.estimate.update.lowerBoundBytes])??[]));
  const choose = (i:number, focusRow=true) => {
    const r=rows[i]; if(!r) return;
    setSelected(r.id);
    if(focusRow) root.current?.querySelector<HTMLButtonElement>('[data-sequence-id="'+r.id+'"] [data-action="sequence-select"]')?.focus();
  };
  const change=(id:number, patch:Partial<Draft>)=>setRows(old=>old.map(r=>r.id===id?{...r,...patch}:r));
  const add=(i:number)=>{
    if(rows.length>=ADAPTER_SEQUENCE_LIMIT) return;
    const row={...rows[i],id:next.current++};
    focus.current=row.id; setSelected(row.id); setRows([...rows.slice(0,i+1),row,...rows.slice(i+1)]);
  };
  const move=(by:number)=>{
    if(index+by<0||index+by>=rows.length) return;
    const updated=[...rows];
    [updated[index+by],updated[index]]=[updated[index],updated[index+by]];
    focus.current=selected; setRows(updated);
  };
  const remove=()=>{
    if(rows.length<=1) return;
    const updated=rows.filter(r=>r.id!==selected);
    const replacement=updated[Math.min(index,updated.length-1)];
    focus.current=replacement.id; setSelected(replacement.id); setRows(updated);
  };
  const replace=(value:SequenceInput)=>{
    const updated=value.nodes.map(n=>draft(n,next.current++));
    setPremise(value); setRows(updated); setSelected(updated[0].id); focus.current=updated[0].id; setFailureAction(null);
  };
  const first=result?.first;
  const firstText=first&&({
    "starts-over":"起始即超预算",
    "first-over":"第 "+first.firstOverIndex+" 个节点首次超预算",
    "first-uncertain":"第 "+first.firstOverIndex+" 个节点已确认超预算，第 "+first.firstUnknownIndex+" 个节点证据不足，首次位置未定",
    "insufficient-evidence":"尚不能确定是否超预算",
    "all-within":"所有已列节点均在预算内",
  })[first.kind];
  return <section className="ad-sequence" ref={root} data-adapter-sequence="" data-layout={source.layoutId} data-method={source.plan.method} data-budget-bytes={budget} aria-labelledby="adapter-sequence-title">
    <h3 id="adapter-sequence-title" ref={heading} tabIndex={-1}>配置序列 · 合成估算</h3>
    <div className="ad-actions">
      <button type="button" data-action="sequence-return" onClick={onReturn}>返回双方案</button>
      <button type="button" data-action="sequence-restore" disabled={!origin} title={!origin?"没有源方案；可重载独立示例":undefined} onClick={()=>setFailureAction("restore")}>恢复源配置</button>
      <button type="button" data-action="sequence-example" onClick={()=>setFailureAction("example")}>载入示例</button>
      <label className="ad-field">结果单位<select data-field="unit" value={unit} onChange={e=>setUnit(e.currentTarget.value as Unit)}><option>B</option><option>MiB</option><option>GiB</option></select></label>
    </div>
    <p>序列仅在此视图中暂存；返回即销毁。恢复或载入示例将替换当前临时序列，不改变左右方案。</p>
    {failureAction&&<div role="group" aria-label="确认替换序列">
      <p>确定{failureAction==="restore"?"恢复源配置":"载入独立默认预算示例"}并替换当前序列？</p>
      <button type="button" data-action="sequence-confirm" onClick={()=>{const value=failureAction==="restore"?origin:example;if(value)replace(value);}}>确认替换</button>{" "}
      <button type="button" onClick={()=>{const action=failureAction;setFailureAction(null);root.current?.querySelector<HTMLButtonElement>('[data-action="sequence-'+action+'"]')?.focus();}}>取消</button>
    </div>}
    <p data-sequence-source="">{premise.label} · {source.layoutId} · {source.plan.method==="lora"?"LoRA":"QLoRA"} · 层 {source.plan.firstLayer}–{source.plan.lastLayer} · {source.plan.targets.join("、")} · Rank {source.plan.rank} · 有效预算 {bytes(budget,unit)}</p>
    <details><summary>固定假设与排除项</summary>
      <p>适配器 / 梯度：{source.plan.adapterBytes} / {source.plan.gradientBytes} B/元素；独立 FP32 主副本：{source.plan.adapterBytes===2&&source.plan.fp32Master?"开启":"关闭"}；反量化：{source.plan.method==="lora"?"0 B":source.plan.dequantization===null?"未知":"最大单矩阵复用"}。</p>
      <p>前反向 / 更新额外工作区：{source.plan.forwardWorkspaceMiB??"未知"} / {source.plan.updateWorkspaceMiB??"未知"} MiB；容量 {bytes(source.budget.capacityBytes,unit)}，预留 {bytes(source.budget.reservedBytes,unit)}，预算内其他占用 {bytes(source.budget.otherBytes,unit)}。</p>
      <p>单虚拟 GPU、adapter-memory-v1；LoRA 按 2 B/元素，QLoRA 使用 synthetic-int4-row64-v1。每个节点是独立的稳定更新窗口，两阶段各含驻留，峰值取最大值。节点之间不累加或插值；{transition.enabled?"切换是独立的合成假设对照。":"关闭切换显存时只看稳态，不估计切换开销。"} 不估计真实性能或 OOM。</p>
    </details>
    {!result&&<p role="alert" data-sequence-invalid="">请修正草稿；完整路径和引用无效节点的分析已暂停。{error}</p>}
    {result&&first&&<div className="ad-seq-summary">
      <h4>原始稳定节点结论</h4>
      <p role="status" data-sequence-first="" data-kind={first.kind} data-first-over={first.firstOverIndex??""} data-first-unknown={first.firstUnknownIndex??""} data-excess={first.excessBytes??"unknown"} data-lower-bound={String(first.excessIsLowerBound)}>
        {firstText}{first.excessBytes!==null&&"；"+(first.excessIsLowerBound?"至少超出 ":"超出 ")+bytes(first.excessBytes,unit)}{" "}
        {first.firstOverIndex!==null&&<button type="button" data-action="sequence-jump-over" onClick={()=>choose(Number(first.firstOverIndex)-1)}>定位节点 {first.firstOverIndex}</button>}{" "}
        {first.firstUnknownIndex!==null&&<button type="button" data-action="sequence-jump-unknown" onClick={()=>choose(Number(first.firstUnknownIndex)-1)}>定位未知节点 {first.firstUnknownIndex}</button>}
      </p>
      <p data-sequence-maximum="" data-peak={result.maximum.peakBytes??"unknown"} data-indexes={result.maximum.peakIndexes.join(",")} data-lower-bound={result.maximum.lowerBoundBytes}>
        {result.maximum.peakBytes===null?`整体峰值与最小预算差未知；全序列下界 ${bytes(result.maximum.lowerBoundBytes,unit)}（节点 ${result.maximum.lowerBoundIndexes.join("、")}）`:`最大峰值 ${bytes(result.maximum.peakBytes,unit)}（节点 ${result.maximum.peakIndexes.join("、")}）；最小预算差 ${bytes(result.maximum.minimumMarginBytes,unit,true)}`}
        {" "}{(result.maximum.peakBytes===null?result.maximum.lowerBoundIndexes:result.maximum.peakIndexes).map(i=><button type="button" key={i} data-action="sequence-jump-maximum" onClick={()=>choose(i-1)}>定位节点 {i}</button>)}
      </p>
    </div>}
    <p>共 {rows.length}/{ADAPTER_SEQUENCE_LIMIT} 节点，已选第 {index+1} 个。</p>
    <div className="ad-actions" aria-label="节点编辑">
      <button type="button" data-action="sequence-append" disabled={rows.length>=ADAPTER_SEQUENCE_LIMIT} onClick={()=>add(rows.length-1)}>追加末行</button>
      <button type="button" data-action="sequence-copy" disabled={rows.length>=ADAPTER_SEQUENCE_LIMIT} onClick={()=>add(index)}>复制到下一行</button>
      <button type="button" data-action="sequence-up" disabled={index===0} onClick={()=>move(-1)}>上移</button>
      <button type="button" data-action="sequence-down" disabled={index===rows.length-1} onClick={()=>move(1)}>下移</button>
      <button type="button" data-action="sequence-delete" disabled={rows.length===1} onClick={remove}>删除选中节点</button>
    </div>
    <p className="ad-seq-hint">{rows.length>=ADAPTER_SEQUENCE_LIMIT?"已达 16 行，删除节点后可新增。":rows.length===1?"至少保留 1 行。":""} {index===0?"已在首行。":index===rows.length-1?"已在末行。":""}</p>
    {result&&<p>共同尺度 0–{bytes(scale,unit)}；标线为有效预算 {bytes(budget,unit)}。每对条形从同一零点起算。</p>}
    <div className="ad-seq-scroll" tabIndex={0} role="region" aria-label="有序节点与两阶段显存">
      <table><thead><tr>{["序号",...names,"激活策略",...(result?["有效批量 E","标称 Token T","两阶段显存","峰值 P","预算差 M","主导阶段","状态"]:[])].map(name=><th key={name} scope="col">{name}</th>)}</tr></thead>
      <tbody>{rows.map((r,i)=>{
        const e = result?.rows[i].estimate;
        const transition = result?.transitions.find(t=>t.toIndex===i+1);
        return <tr key={r.id} data-sequence-row={i+1} data-sequence-id={r.id} data-selected={String(selected===r.id)}>
          <th scope="row"><button type="button" data-action="sequence-select" aria-pressed={selected===r.id} aria-label={"选择节点 "+(i+1)} onClick={()=>setSelected(r.id)}>{i+1}{selected===r.id?" · 已选":""}</button></th>
          {keys.map((k,j)=>{
            const problem=errors[i][j], id="seq-problem-"+r.id+"-"+k;
            return <td key={k}><input inputMode="numeric" aria-label={"节点 "+(i+1)+" "+names[j]} data-field={k} aria-invalid={!!problem} aria-describedby={problem?id:undefined} value={r[k]} onChange={ev=>change(r.id,{[k]:ev.currentTarget.value})}/>{problem&&<small id={id} className="ad-error" data-error-field={k}>{problem}</small>}</td>;
          })}
          <td><select aria-label={"节点 "+(i+1)+" 激活策略"} data-field="activation" value={r.activation??"unknown"} onChange={ev=>change(r.id,{activation:ev.currentTarget.value==="unknown"?null:ev.currentTarget.value as Node["activation"]})}><option value="layerwise">逐层保存</option><option value="segment4">每四层分段重计算</option><option value="unknown">未知</option></select></td>
          {e&&<>
            <td data-output="effectiveBatch" data-value={e.effectiveBatch}>{e.effectiveBatch.toLocaleString("en-US")}</td>
            <td data-output="tokensPerUpdate" data-value={e.nominalTokens}>{e.nominalTokens.toLocaleString("en-US")}</td>
            <td className="ad-seq-phases">
              {phaseKeys.map((k,j)=>{
                const p=e[k];
                return <div key={k} data-sequence-phase={k}>
                  <span data-output={k==="update"?"updatePeakBytes":"forwardBackwardPeakBytes"} data-value={p.bytes??"unknown"}>{phases[j]}：{bytes(p.bytes,unit)}</span>
                  <div className="ad-seq-track" aria-hidden="true"><i className={p.bytes===null?"ad-seq-bound":undefined} style={{width:(p.lowerBoundBytes/scale*100)+"%"}}/><b data-budget-line="" style={{left:(budget/scale*100)+"%"}}/></div>
                  {p.bytes===null&&<small data-unknown-reason={p.unknowns.join(",")}>缺项：{reasons(p.unknowns)}；下界 {bytes(p.lowerBoundBytes,unit)}</small>}
                </div>;
              })}
              <small data-output="activationBytes" data-value={e.components.activations??"unknown"}>保存激活：{bytes(e.components.activations,unit)}</small>
            </td>
            <td data-output="peakBytes" data-value={e.peakBytes??"unknown"}>{bytes(e.peakBytes,unit)}{e.peakBytes===null&&<small data-output="lowerBoundBytes" data-value={e.lowerBoundBytes}>下界 {bytes(e.lowerBoundBytes,unit)}</small>}{e.peakBytes!==null&&<span hidden data-output="lowerBoundBytes" data-value={e.lowerBoundBytes}/>}</td>
            <td data-output="marginBytes" data-value={e.marginBytes??"unknown"}>{bytes(e.marginBytes,unit,true)}</td>
            <td data-output="dominantStage" data-value={e.dominantStage??"unknown"}>{e.dominantStage===null?"未知":states[e.dominantStage]}</td>
            <td data-output="status" data-value={e.status}>{states[e.status]}{e.minimumExcessBytes!==null&&e.status==="at-least-over-budget"&&<small data-output="minimumExcessBytes" data-value={e.minimumExcessBytes}>至少超出 {bytes(e.minimumExcessBytes,unit)}</small>}{transition&&<small data-transition={transition.kind} data-transition-from={transition.fromIndex} data-transition-to={transition.toIndex}>{transition.kind==="recovered"?"恢复到预算内":"由预算内进入超预算"}</small>}</td>
          </>}
        </tr>;
      })}</tbody></table>
    </div>
    {active&&<SequenceDetails row={active} previous={result?.rows[index-1]} unit={unit}/>}
    <AdapterTransitionPanel controller={transition} source={source} nodes={drafts} sequenceKey={rows.map(row=>row.id).join(',')} selectedIndex={index+1}
      onSelect={(p,focusRow)=>choose(p.kind==="node"?p.index-1:p.toIndex-1,focusRow)} format={(value,signed)=>bytes(value,unit,signed)}/>
  </section>;
}

function SequenceDetails({row,previous,unit}:{row:Row;previous:Row|undefined;unit:Unit}) {
  const now=row.estimate;
  const before=previous?.estimate;
  const explain=(e:Row["estimate"], field:string)=>{
    const phase=field==="forwardBackward"?e.forwardBackward:field==="update"?e.update:field==="peakBytes"||field==="marginBytes"?e:null;
    if(phase)return `缺项：${reasons(phase.unknowns)}；${field==="marginBytes"?"峰值下界":"已知下界"} ${bytes(phase.lowerBoundBytes,unit)}`;
    const component=e.componentEvidence.find(item=>item.field===field);
    if(component?.confidence!=="Unknown")return "分项缺少独立证据";
    const associated=field==="updateWorkspace"?e.update:e.forwardBackward;
    return `${component.missing}；分项无独立下界；${field==="updateWorkspace"?"更新":"前反向"}阶段下界 ${bytes(associated.lowerBoundBytes,unit)}`;
  };
  return <section aria-label={"节点 "+row.index+" 明细"} data-sequence-details={row.index} data-previous-index={row.previous?.index}>
    <h4>节点 {row.index} · 当前分项</h4>
    <dl className="ad-seq-components">{Object.entries(now.components).map(([field,value])=>
      <div key={field}><dt>{componentLabels[field]??field}</dt><dd data-output={field} data-value={value??"unknown"}>{bytes(value,unit)}{value===null&&<small>{explain(now,field)}</small>}</dd></div>
    )}</dl>
    <h4>相邻变化 · 当前减前一</h4>
    {!before||!row.previous?<p>无前一节点。</p>:<>
      <p>第 {row.index-1} → {row.index} 个节点。预算状态：{states[before.status]} → {states[now.status]}；主导阶段：{before.dominantStage===null?"未知":states[before.dominantStage]} → {now.dominantStage===null?"未知":states[now.dominantStage]}。</p>
      <p>有效批量 {before.effectiveBatch.toLocaleString("en-US")} → {now.effectiveBatch.toLocaleString("en-US")}（Δ <span data-difference="effectiveBatch" data-before={before.effectiveBatch} data-after={now.effectiveBatch} data-value={row.previous.effectiveBatch.delta}>{row.previous.effectiveBatch.delta}</span>）；标称 Token {before.nominalTokens.toLocaleString("en-US")} → {now.nominalTokens.toLocaleString("en-US")}（Δ <span data-difference="nominalTokens" data-before={before.nominalTokens} data-after={now.nominalTokens} data-value={row.previous.nominalTokens.delta}>{row.previous.nominalTokens.delta}</span>）。</p>
      <p>{row.previous.inputChanges.length===0?"无输入变化。":"发生变化："+row.previous.inputChanges.map(part=>part.field==="activation"?"激活策略":names[keys.indexOf(part.field)]).join("、")+"。"}</p>
      <ul className="ad-seq-input-changes">{keys.map((key,i)=><li key={key}>{names[i]}：{previous.node[key]} → {row.node[key]}</li>)}<li>激活策略：{activationText(previous.node.activation)} → {activationText(row.node.activation)}</li></ul>
      <p>有效批量 = b × g；标称 Token = 有效批量 × s；保存激活 = 槽位 × b × s × 隐藏宽 × 2 B。累积不乘入激活或驻留。先分别取各节点两阶段最大值，再比较峰值。峰值差为正表示显存需求增加；预算差变化为正表示空间增加。</p>
      {before.dominantStage==="forward-backward"&&now.dominantStage==="update"&&before.components.activations!==null&&now.components.activations!==null&&now.components.activations<before.components.activations&&<p>保存激活减少，但峰值改由更新阶段决定，峰值降幅不等于激活降幅。</p>}
      <div className="ad-seq-scroll" role="region" aria-label="当前减前一分项表" tabIndex={0}>
        <table><thead><tr><th scope="col">分项</th><th scope="col">前一</th><th scope="col">当前</th><th scope="col">差值</th></tr></thead>
          <tbody>{row.previous.comparison.filter(part=>!["trainableParameters","totalParameters","matrixCount"].includes(part.field)).map(part=>
            <tr key={part.field} data-difference={part.field} data-before={part.left??"unknown"} data-after={part.right??"unknown"} data-value={part.delta??"unknown"}>
              <th scope="row">{componentLabels[part.field]??part.field}</th>
              <td>{bytes(part.left,unit)}{part.left===null&&<small>节点 {row.index-1}：{explain(before,part.field)}</small>}</td>
              <td>{bytes(part.right,unit)}{part.right===null&&<small>节点 {row.index}：{explain(now,part.field)}</small>}</td>
              <td>{bytes(part.delta,unit,true)}</td>
            </tr>)}
          </tbody></table>
      </div>
    </>}
  </section>;
}
