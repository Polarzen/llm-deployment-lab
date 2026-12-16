import {parameterScale} from "../src/workspace-identity.ts";
import React, { useEffect, useRef, useState } from "react";
import { ADAPTER_LAYOUTS, AdapterInputError, DEFAULT_ADAPTER_BUDGET, TARGET_IDS, compareAdapterMemory, defaultAdapterPlan, estimateAdapterMemory, findMaxMicroBatch, inspectAdapterLayout, parseAdapterInteger, type AdapterLayoutIssue } from "../src/adapter-memory.ts";
import { adapterSequenceNodeFromPlan, createAdapterSequenceSource, defaultAdapterSequence } from "../src/adapter-sequence.ts";
import { AdapterSequencePanel, type SequenceInput } from "./adapter-sequence-panel.tsx";
import "./adapter-panel.css";

type Layout = Parameters<typeof defaultAdapterPlan>[0];
type Plan = ReturnType<typeof defaultAdapterPlan>;
type Estimate = ReturnType<typeof estimateAdapterMemory>;
type Boundary = ReturnType<typeof findMaxMicroBatch>;
type Unit = "B" | "MiB" | "GiB";
const mib = 2 ** 20;
const gib = 2 ** 30;
const initialLayout = "wide-gqa-v1";
const numericPlan = ["firstLayer", "lastLayer", "rank", "microBatch", "sequenceLength", "gradientAccumulation", "forwardWorkspaceMiB", "updateWorkspaceMiB"] as const;
type NumericPlan = typeof numericPlan[number];
type Draft = Omit<Plan, NumericPlan> & Record<NumericPlan, string | null> & {
  workspaceDraft?: Partial<Record<"forwardWorkspaceMiB" | "updateWorkspaceMiB", string>>;
};
const budgetKeys = ["capacityBytes", "reservedBytes", "otherBytes"] as const;
type BudgetKey = typeof budgetKeys[number];
const labels: Record<string,string> = {
  capacityBytes:"容量 (B)",reservedBytes:"系统预留 (B)",otherBytes:"预算内其他占用 (B)",budgetBytes:"有效预算",
  method:"方法",targets:"目标矩阵",firstLayer:"起始层",lastLayer:"终止层",rank:"秩 Rank",microBatch:"微批量",sequenceLength:"序列长度",gradientAccumulation:"梯度累积",
  adapterBytes:"适配器权重 (B/元素)",gradientBytes:"梯度 (B/元素)",fp32Master:"独立 FP32 主副本",activation:"保存激活",dequantization:"反量化缓冲",blocks:"四位块数",paddingSlots:"尾块补齐槽位",payloadBytes:"四位编码",metadataBytes:"量化元数据",
  forwardWorkspaceMiB:"前反向额外工作区 (MiB)",updateWorkspaceMiB:"更新额外工作区 (MiB)",
  trainableParameters:"可训练参数",trainablePercent:"可训练参数占比",totalParameters:"含适配器总参数",matrixCount:"选中矩阵数",effectiveBatch:"有效样本/更新",nominalTokens:"标称 Token/更新",activationSlots:"激活槽位",
  baseWeights:"冻结权重",adapterWeights:"适配器权重 W",gradients:"梯度 G",masterCopy:"主副本 M",optimizerStates:"优化器 O",resident:"驻留 R",activations:"已建模激活 A",forwardWorkspace:"前反向额外工作区",updateWorkspace:"更新额外工作区",
  forwardBackward:"前反向阶段",update:"更新阶段",peakBytes:"条件峰值",marginBytes:"预算差额",lowerBoundBytes:"已知下界",minimumExcessBytes:"至少超出",dominantStage:"主导阶段",
  q_proj:"Q 查询",k_proj:"K 键",v_proj:"V 值",o_proj:"O 注意力输出",gate_proj:"Gate 门控",up_proj:"Up 升维",down_proj:"Down 降维",
  "within-budget":"预算内","exact-budget":"恰好达到预算","over-budget":"超预算","at-least-over-budget":"至少超预算","insufficient-evidence":"证据不足",
  "forward-backward":"前反向",both:"前反向与更新共同达峰",bounded:"已找到相邻边界","range-limit":"验证范围上限 64 仍满足，不推断 65 或更大",none:"从 b=1 起已无可行值",unknown:"证据不足，无法确定最大微批量",
};
const formulas: Record<string,string> = {
  baseWeights:"LoRA: 2 × Nbase；QLoRA: payload + metadata + 2 × Nother",
  adapterWeights:"Ntrain × 适配器字节宽度", gradients:"Ntrain × 梯度字节宽度",
  masterCopy:"仅启用独立主副本时 Ntrain × 4", optimizerStates:"Ntrain × (4 + 4)，两份 FP32",
  activations:"slots × b × s × H × 2", dequantization:"QLoRA: 2 × 全部冻结线性矩阵中的最大元素数；LoRA: 0",
  forwardWorkspace:"用户填写，MiB × 2²⁰", updateWorkspace:"用户填写，MiB × 2²⁰",
};
const segs = ["baseWeights","adapterWeights","gradients","masterCopy","optimizerStates","activations","dequantization","forwardWorkspace","updateWorkspace"] as const;
const colors = ["#82c1f6","#47d7ec","#c2a6ff","#77dfad","#ffc967","#ffac64","#ef99cc","#b9cee5","#c4da79"];
const layoutCounts=Object.fromEntries((Object.keys(ADAPTER_LAYOUTS) as Layout[]).map(id=>[id,estimateAdapterMemory(id,defaultAdapterPlan(id,"lora"),DEFAULT_ADAPTER_BUDGET).base.baseParameters]));
const count = (n:number) => n.toLocaleString("en-US", {maximumFractionDigits:0});
const label = (key:string) => labels[key] ?? key;
const reason = (items: readonly string[]) => items.map(label).join("、");
const format = (n:number|null, unit:Unit, signed=false) => n===null ? "Unknown" : `${n<0?"−":signed&&n>0?"+":""}${unit==="B"?count(Math.abs(n)):(Math.abs(n)/(unit==="MiB"?mib:gib)).toFixed(6)} ${unit}`;
const makeBudget = () => Object.fromEntries(budgetKeys.map(key=>[key,String(DEFAULT_ADAPTER_BUDGET[key])])) as Record<BudgetKey,string>;
function draft(layout:Layout,method:Plan["method"]):Draft {
  const plan=defaultAdapterPlan(layout,method);
  return {...plan,...Object.fromEntries(numericPlan.map(key=>[key,plan[key]===null?null:String(plan[key])]))} as Draft;
}
function parse({workspaceDraft: _workspaceDraft, ...plan}:Draft):Plan {
  return {...plan,...Object.fromEntries(numericPlan.map(key=>[key,plan[key]===null?null:parseAdapterInteger(plan[key],key)]))} as Plan;
}
function tryInput<T>(read:()=>T):{value:T;error:null}|{value:null;error:{field:string;message:string}} {
  try {return {value:read(),error:null};}
  catch(e){return {value:null,error:{field:e instanceof AdapterInputError?e.field:"",message:e instanceof Error?e.message:String(e)}};}
}
function NumberField({field,value,onChange,invalid=false,errorId="adapter-errors"}:{field:string;value:string;onChange:(s:string)=>void;invalid?:boolean;errorId?:string}){
  return <label className="ad-field">{label(field)}<input inputMode="numeric" data-field={field} aria-invalid={invalid} aria-describedby={invalid?errorId:undefined} value={value} onChange={e=>onChange(e.currentTarget.value)}/></label>;
}
function Metric({field,value,display,description}:{field:string;value:number|string|null;display?:string;description?:string}){
  return <div><dt>{description??label(field)}</dt><dd data-output={field} data-value={value??"unknown"}>{display??(typeof value==="number"?count(value):value===null?"Unknown":label(value))}</dd></div>;
}
function errorMessage(error:{field:string;message:string}) {
  return <p className="ad-error" role="alert" data-error-field={error.field}>{error.field?label(error.field)+": ":""}{error.message}</p>;
}
function Charts({estimate,scale,unit}:{estimate:Estimate;scale:number;unit:Unit}) {
  return <><p>共同尺度 0–{format(scale,unit)}；标线：有效预算 {format(estimate.budgetBytes,unit)}。</p>
    {(["forward-backward","update"] as const).map(key=>{
      const fwd=key==="forward-backward", phase=fwd?estimate.forwardBackward:estimate.update;
      const parts=segs.filter((_,i)=>i<5||(fwd?i<8:i===8));
      return <div data-phase={key} key={key}>
        <strong>{label(key)}：<span data-output={fwd?"forwardBackward":"update"} data-value={phase.bytes??"unknown"}>{format(phase.bytes,unit)}</span></strong>
        <div className="ad-bar" aria-hidden="true">{parts.map(part=>{
          const n=estimate.components[part];
          return n===null?null:<i key={part} data-component={part} title={label(part)+" "+format(n,"B")} style={{width:(n/scale*100)+"%",background:colors[segs.indexOf(part)]}}/>;
        })}<i data-budget-line="" data-value={estimate.budgetBytes} style={{left:(estimate.budgetBytes/scale*100)+"%"}}/></div>
        {phase.bytes===null&&<p className="ad-unknown">Unknown：{reason(phase.unknowns)}；已知下界 {format(phase.lowerBoundBytes,unit)}。</p>}
        <details><summary>{label(key)}分项及来源</summary><div className="ad-scroll" tabIndex={0} role="region" aria-label={label(key)+"分项表"}><table><thead><tr><th>分项</th><th>精确 B / 换算值</th><th>来源及公式</th></tr></thead><tbody>{parts.map(part=>{
          const n=estimate.components[part];
          return <tr key={part}><th scope="row"><span aria-hidden="true" style={{color:colors[segs.indexOf(part)]}}>■ </span>{label(part)}</th><td data-output={part} data-value={n??"unknown"}>{format(n,"B")} / {format(n,unit==="GiB"?"GiB":"MiB")}</td><td>合成规则 v1：{formulas[part]}{n===null?"；输入未指定":""}</td></tr>;
        })}</tbody></table></div></details>
      </div>;
    })}
  </>;
}
const sides = ["left", "right"] as const;
type Side = typeof sides[number];
type Check = ReturnType<typeof inspectAdapterLayout>;
const sideLabel = (side:Side) => side==="left"?"左侧":"右侧";
const issueKey = (issue:AdapterLayoutIssue) => issue.field+":"+issue.kind;
function issueText(issue:AdapterLayoutIssue, check:Check) {
  const raw=issue.raw===null||issue.raw===""?"空值":issue.raw;
  const prefix=label(issue.field)+"："+raw;
  if(issue.kind==="above"){
    const matrices=issue.field==="rank"&&check.limits.rankTargets.length?"（"+check.limits.rankTargets.map(label).join("、")+"）":"";
    return prefix+"，目标上限 "+issue.max+matrices;
  }
  if(issue.kind==="inverted")return prefix+"，不能小于起始层 "+check.values.firstLayer;
  if(issue.kind==="below")return prefix+"，最小值为 1";
  if(issue.kind==="targets")return "选择有效且不重复的目标矩阵后才能确认 Rank 上限";
  return prefix+"，请输入安全范围内的十进制整数";
}
function focusDraft(side:Side, field:AdapterLayoutIssue["field"]){
  const selector=field==="targets"?"input[data-target]":'input[data-field="'+field+'"]';
  const input=document.querySelector<HTMLInputElement>('[data-adapter-side="'+side+'"] '+selector);
  input?.focus();
}
function LayoutPreflight({layout,checks,alternate,preview}:{layout:Layout;checks:Record<Side,Check>;alternate:Layout;preview:Record<Side,Check>}){
  const newIssues=(side:Side)=>preview[side].issues.filter(i=>!checks[side].issues.some(j=>issueKey(i)===issueKey(j)));
  const repaired=(side:Side)=>checks[side].issues.filter(i=>!preview[side].issues.some(j=>issueKey(i)===issueKey(j)));
  const countFields=(issues:AdapterLayoutIssue[])=>new Set(issues.map(i=>i.field)).size;
  const summary=sides.map(side=>{
    const n=countFields(newIssues(side)), prior=countFields(checks[side].issues);
    const sole=newIssues(side)[0];
    return sideLabel(side)+"："+(n ? (n===1&&sole?issueText(sole,preview[side]):n+" 个字段新增冲突") : preview[side].issues.length?"无新增冲突":"符合目标布局")+(prior?"；当前有 "+prior+" 个问题":"");
  });
  return <section className="ad-preflight" data-layout-preflight={alternate} aria-label="切换布局前预检">
    <p>当前 {layout}。切到 <strong>{alternate} · {parameterScale(layoutCounts[alternate])}</strong> 会保留原值。</p>
    <p role="status">{summary.join("；")}</p>
    <details><summary>查看两侧预检、原值及定位</summary>
      <p>仅检查结构；预算与实际计算状态另行显示。</p>
      {sides.map(side=><div key={side} data-preview-side={side}>
        <strong>{sideLabel(side)} · {countFields(newIssues(side))} 个新增冲突</strong>
        <p>目标：1–{preview[side].limits.layers} 层；序列长度 ≤ {preview[side].limits.sequenceLength}；Rank 上限 {preview[side].limits.rank??"待确认"}。</p>
        {!!preview[side].issues.length&&<ul>{preview[side].issues.map(issue=><li key={issueKey(issue)} data-preview-field={issue.field}>
          {checks[side].issues.some(i=>issueKey(i)===issueKey(issue))?"当前也有问题：":"切换新增："}
          {issueText(issue,preview[side])} <button type="button" onClick={()=>focusDraft(side,issue.field)}>定位{sideLabel(side)}{label(issue.field)}</button>
        </li>)}</ul>}
        {!!repaired(side).length&&<p>切换后兼容：{repaired(side).map(i=>label(i.field)).join("、")}。当前仍需按当前布局判定。</p>}
      </div>)}
    </details>
  </section>;
}
function PlanView({side,plan,layout,change,result,scale,unit,lookup,check}:{side:Side;plan:Draft;layout:Layout;check:Check;change:(p:Draft)=>void;result:ReturnType<typeof tryInput<Estimate>>;scale:number;unit:Unit;lookup:()=>Boundary}){
  const [matrix,setMatrix]=useState<Plan["targets"][number]|null>(null);
  const [searched,setSearched]=useState(false);
  const estimate=result.value;
  const selected=estimate?.targets.find(row=>row.id===matrix);
  const boundary=estimate&&searched?lookup():null;
  const put=<K extends keyof Draft,>(key:K,value:Draft[K])=>change({...plan,[key]:value});
  const invalid=(key:string)=>result.error?.field===key||check.issues.some(i=>i.field===key);
  const allLayers=()=>change({...plan,firstLayer:"1",lastLayer:String(check.limits.layers)});
  const first=check.values.firstLayer, last=check.values.lastLayer;
  const validRange=first!==null&&last!==null&&!check.issues.some(i=>i.field==="firstLayer"||i.field==="lastLayer");
  const numberField=(key:NumericPlan)=> <NumberField key={key} field={key} value={plan[key]??""} onChange={v=>put(key,v)} invalid={invalid(key)} errorId={side+"-adapter-errors"}/>;
  return <section className="ad-plan" data-adapter-side={side} aria-label={side==="left"?"左侧方案":"右侧方案"}>
    <h3>{side==="left"?"左侧":"右侧"} · {plan.method==="lora"?"LoRA":"QLoRA · 合成 4-bit"}</h3>
    <div id={side+"-adapter-errors"}>
    {result.error&&errorMessage(result.error)}
    {!!check.issues.length&&<div className="ad-error ad-current-issues" aria-label="当前布局问题">
      <p>当前布局有 {new Set(check.issues.map(i=>i.field)).size} 个字段需检查。</p>
      <ul>{check.issues.map(issue=>{
        const bound=issue.field==="rank"?check.limits.rank:issue.field==="sequenceLength"?check.limits.sequenceLength:null;
        return <li key={issueKey(issue)} data-current-field={issue.field}>
          {issueText(issue,check)} <button type="button" onClick={()=>focusDraft(side,issue.field)}>定位{sideLabel(side)}{label(issue.field)}</button>
          {issue.kind==="above"&&bound!==null&&(issue.field==="rank"||issue.field==="sequenceLength")&&
            <button type="button" data-repair={issue.field} onClick={()=>{
              const latest=inspectAdapterLayout(layout,plan);
              const max=issue.field==="rank"?latest.limits.rank:latest.limits.sequenceLength;
              if(max!==null&&latest.issues.some(i=>i.field===issue.field&&i.kind==="above")){
                focusDraft(side,issue.field);
                if(issue.field==="rank"||issue.field==="sequenceLength")put(issue.field,String(max));
              }
            }}>将{label(issue.field)}改为 {bound}</button>}
        </li>;
      })}</ul>
    </div>}
    </div>
    {validRange&&<p data-layer-selection={last!-first!+1}>已选 {last!-first!+1} / {check.limits.layers} 层（{first}–{last}）。</p>}
    {estimate&&<><dl className="ad-metrics">
      <Metric field="trainableParameters" value={estimate.trainableParameters}/><Metric field="baseWeights" value={estimate.components.baseWeights} display={format(estimate.components.baseWeights,unit)}/>
      <Metric field="peakBytes" value={estimate.peakBytes} display={format(estimate.peakBytes,unit)}/><Metric field="budgetBytes" value={estimate.budgetBytes} display={format(estimate.budgetBytes,unit)}/>
      <Metric field="marginBytes" value={estimate.marginBytes} display={format(estimate.marginBytes,unit,true)}/><Metric field="dominantStage" value={estimate.dominantStage}/>
    </dl><p role="status" data-output="status" data-value={estimate.status}>{label(estimate.status)}
      {estimate.peakBytes===null&&<>；已知下界 <span data-output="lowerBoundBytes" data-value={estimate.lowerBoundBytes}>{format(estimate.lowerBoundBytes,unit)}</span>；缺项：{reason(estimate.unknowns)}</>}
      {estimate.minimumExcessBytes!==null&&estimate.status==="at-least-over-budget"&&<>；至少超出 <span data-output="minimumExcessBytes" data-value={estimate.minimumExcessBytes}>{format(estimate.minimumExcessBytes,unit)}</span></>}
    </p></>}
    <div className="ad-fields">
      <label className="ad-field">方法<select data-field="method" value={plan.method} onChange={e=>put("method",e.currentTarget.value==="lora"?"lora":"qlora")}><option value="lora">LoRA</option><option value="qlora">QLoRA (4-bit)</option></select></label>
      {(["rank","firstLayer","lastLayer","microBatch","sequenceLength"] as const).map(numberField)}
      <label className="ad-field">保存激活<select data-field="activation" value={plan.activation??"unknown"} onChange={e=>put("activation",e.currentTarget.value==="unknown"?null:e.currentTarget.value as Plan["activation"])}><option value="layerwise">逐层保存</option><option value="segment4">每四层分段重计算</option><option value="unknown">未知</option></select></label>
    </div>
    <div className="ad-actions" aria-label="常用秩">{[4,8,16,32,64].map(r=><button type="button" key={r} onClick={()=>put("rank",String(r))}>r={r}</button>)}
    <button type="button" data-action="all-layers" aria-describedby={side+"-all-layers-limit"} onClick={allLayers}>选择全部层</button><small id={side+"-all-layers-limit"}>将本侧范围改为 1–{check.limits.layers}。</small></div>
    <fieldset><legend>目标矩阵（支持手动选择）</legend>
      <div className="ad-actions"><button type="button" onClick={()=>put("targets",["q_proj","v_proj"])}>Q+V</button><button type="button" onClick={()=>put("targets",["q_proj","k_proj","v_proj","o_proj"])}>全部注意力</button><button type="button" onClick={()=>put("targets",[...TARGET_IDS])}>全部七项</button></div>
      <div className="ad-targets">{TARGET_IDS.map(id=><label key={id}><input type="checkbox" data-target={id} aria-describedby={invalid("targets")?side+"-adapter-errors":undefined} checked={plan.targets.includes(id)} aria-invalid={invalid("targets")} onChange={e=>put("targets",e.currentTarget.checked?[...plan.targets,id]:plan.targets.filter(target=>target!==id))}/>{label(id)}</label>)}</div>
    </fieldset>
    <details data-advanced=""><summary>高级设置 · 累积与字节假设</summary>
      <div className="ad-fields">{numberField("gradientAccumulation")}
        {(["adapterBytes","gradientBytes"] as const).map(key=><label className="ad-field" key={key}>{label(key)}<select data-field={key} value={plan[key]} onChange={e=>put(key,e.currentTarget.value==="2"?2:4)}><option value={2}>2 B</option><option value={4}>4 B</option></select></label>)}
        <label><input type="checkbox" data-field="fp32Master" checked={plan.adapterBytes===2&&plan.fp32Master} disabled={plan.adapterBytes===4} onChange={e=>put("fp32Master",e.currentTarget.checked)}/>独立 FP32 主副本 {plan.adapterBytes===4?"（4 B 权重已是主副本）":""}</label>
        <label className="ad-field">反量化缓冲<select data-field="dequantization" value={plan.method==="lora"?"none":plan.dequantization??"unknown"} disabled={plan.method==="lora"} onChange={e=>put("dequantization",e.currentTarget.value==="unknown"?null:"single-matrix")}><option value="none" hidden>LoRA：已知 0 B</option><option value="single-matrix">最大单矩阵复用 · 2 B/元素</option><option value="unknown">未知</option></select></label>
        {(["forwardWorkspaceMiB","updateWorkspaceMiB"] as const).map(key=><div key={key}>{plan[key]!==null&&numberField(key)}<label><input type="checkbox" data-field={key+"Unknown"} checked={plan[key]===null} onChange={e=>{
          if(e.currentTarget.checked){
            const value=plan[key];
            if(value!==null) change({...plan,[key]:null,workspaceDraft:{...plan.workspaceDraft,[key]:value}});
          } else put(key,plan.workspaceDraft?.[key]??String(defaultAdapterPlan(layout,plan.method)[key]));
        }}/>{label(key)}未知</label></div>)}
      </div><p>AdamW 型假设：训练参数各保留两份 FP32 状态。冻结参数没有梯度或优化器状态。</p>
    </details>
    {estimate&&<>
      <dl className="ad-metrics"><Metric field="matrixCount" value={estimate.matrixCount}/><Metric field="totalParameters" value={estimate.totalParameters}/><Metric field="trainablePercent" value={estimate.trainablePercent} display={estimate.trainablePercent.toFixed(6)+"%（占含适配器总参数）"}/><Metric field="effectiveBatch" value={estimate.effectiveBatch}/><Metric field="nominalTokens" value={estimate.nominalTokens}/><Metric field="activationSlots" value={estimate.activationSlots}/></dl>
      <p>单卡等长完整累积窗口，不计填充、掩码、打包及末批。累积步数不乘入驻留或激活。</p>
      <h4>所选矩阵细节</h4><div className="ad-actions">{estimate.targets.map(row=><button type="button" data-matrix={row.id} aria-pressed={matrix===row.id} key={row.id} onClick={()=>setMatrix(matrix===row.id?null:row.id)}>{label(row.id)}</button>)}</div>
      {selected&&<div data-matrix-detail={selected.id}><p className="ad-matrix"><span>W [{selected.output}, {selected.input}]</span><span>A [{selected.rank}, {selected.input}]</span><span>B [{selected.output}, {selected.rank}]</span></p><p>ΔW = (α/r) BA；输入宽 {selected.input}，输出宽 <strong data-output="matrixOutput" data-value={selected.output}>{count(selected.output)}</strong>。</p>
      <table><thead><tr><th>A 参数/层</th><th>B 参数/层</th><th>每层小计</th><th>层数</th><th>总参数</th></tr></thead><tbody><tr><td>{count(selected.aParameters)}</td><td>{count(selected.bParameters)}</td><td>{count(selected.perLayerParameters)}</td><td>{selected.layerCount}</td><td>{count(selected.totalParameters)}</td></tr></tbody></table></div>}
      <details data-base=""><summary>冻结权重：布局、逐行分块与元数据</summary>
        <p>全部层七类线性矩阵 {count(estimate.base.linearElements)} 元素；其余 {count(estimate.base.otherElements)} 元素（共享词嵌入与输出头仅一次，另含归一化向量）。合计 {count(estimate.base.baseParameters)} 参数。</p>
        {plan.method==="qlora"?<><p>synthetic-int4-row64-v1：逐行 ceil(i/64)，每块 32 B payload + 4 B 元数据；payload 已含尾块，不重复相加。其余按 2 B/元素。非 NF4；不含双重量化、分页、容器开销。</p>
        <dl className="ad-metrics"><Metric field="blocks" value={estimate.base.blocks}/><Metric field="paddingSlots" value={estimate.base.paddingSlots}/><Metric field="payloadBytes" value={estimate.base.payloadBytes} display={format(estimate.base.payloadBytes,unit)}/><Metric field="metadataBytes" value={estimate.base.metadataBytes} display={format(estimate.base.metadataBytes,unit)}/><Metric field="otherBytes" description="未量化的嵌入与归一化" value={estimate.base.otherBytes} display={format(estimate.base.otherBytes,unit)}/></dl></>:<p>所有基础元素按 2 B/元素存储。冻结权重不随目标范围变化。</p>}
      </details>
      <h4>阶段峰值图</h4><Charts estimate={estimate} scale={scale} unit={unit}/>
    </>}
    <p><button type="button" data-action="boundary" disabled={!estimate} onClick={()=>setSearched(true)}>查找最大微批量</button></p>
    {boundary&&<div aria-live="polite" data-boundary-kind={boundary.kind}>
      <p>{label(boundary.kind)}{boundary.maxMicroBatch!==null&&<>；最大 b=<strong data-output="maxMicroBatch" data-value={boundary.maxMicroBatch}>{boundary.maxMicroBatch}</strong></>}</p>
      {(["passing","failing"] as const).map(key=>{const point=boundary[key];return point&&<p data-boundary={key} data-value={point.microBatch} data-peak-bytes={point.peakBytes??"unknown"} data-margin-bytes={point.marginBytes??"unknown"} key={key}>{key==="passing"?"满足":"失败"} b={point.microBatch}；{point.peakBytes===null?`已知下界 ${format(point.lowerBoundBytes,unit)}；至少超出 ${format(point.minimumExcessBytes,unit)}`:`峰值 ${format(point.peakBytes,unit)}；差额 ${format(point.marginBytes,unit,true)}；主导 ${point.dominantStage===null?"Unknown":label(point.dominantStage)}`}</p>;})}
      {boundary.unknowns.length>0&&<p>缺项：{reason(boundary.unknowns)}</p>}
    </div>}
  </section>;
}

export function AdapterPanel({onClose}:{onClose:()=>void}){
  const close=useRef<HTMLButtonElement>(null);
  useEffect(()=>{close.current?.focus();},[]);
  const [layout,setLayout]=useState<Layout>(initialLayout);
  const geometry=ADAPTER_LAYOUTS[layout];
  const [plans,setPlans]=useState(()=>({left:draft(initialLayout,"lora"),right:draft(initialLayout,"qlora")}));
  const [budgetDraft,setBudgetDraft]=useState(makeBudget);
  const alternate:Layout=layout==="wide-gqa-v1"?"small-mha-v1":"wide-gqa-v1";
  const current={left:inspectAdapterLayout(layout,plans.left),right:inspectAdapterLayout(layout,plans.right)};
  const preview={left:inspectAdapterLayout(alternate,plans.left),right:inspectAdapterLayout(alternate,plans.right)};
  const [unit,setUnit]=useState<Unit>("B");
  const [epoch,setEpoch]=useState(0);
  const [sequence,setSequence]=useState<SequenceInput|null>(null);
  const [sequenceOrigin,setSequenceOrigin]=useState<SequenceInput|null>(null);
  const [sequenceUnit,setSequenceUnit]=useState<Unit>("B");
  const sequenceTrigger=useRef<HTMLButtonElement|null>(null);
  useEffect(()=>{if(!sequence)sequenceTrigger.current?.focus();},[sequence]);
  const budget=tryInput(()=>{
    const values=Object.fromEntries(budgetKeys.map(key=>[key,parseAdapterInteger(budgetDraft[key],key)])) as typeof DEFAULT_ADAPTER_BUDGET;
    // Reuse core validation on a known valid plan, independently of edits on either side.
    estimateAdapterMemory(layout,defaultAdapterPlan(layout,"lora"),values);
    return values;
  });
  const left=tryInput(()=>estimateAdapterMemory(layout,parse(plans.left),budget.value??DEFAULT_ADAPTER_BUDGET));
  const right=tryInput(()=>estimateAdapterMemory(layout,parse(plans.right),budget.value??DEFAULT_ADAPTER_BUDGET));
  // Never display results computed with a fallback budget; still preserve independent plan errors.
  const invalidate=(result:typeof left):typeof left=>budget.error&&result.value?{value:null,error:budget.error}:result;
  const active=[left.value,right.value];
  const scale=Math.max(1,...active.flatMap(x=>x?[x.lowerBoundBytes,x.budgetBytes]:[]));
  const rows=budget.value&&left.value&&right.value?compareAdapterMemory(left.value,right.value):null;
  const change=(side:"left"|"right",plan:Draft)=>setPlans(previous=>({...previous,[side]:plan}));
  const reset=()=>{setLayout(initialLayout);setPlans({left:draft(initialLayout,"lora"),right:draft(initialLayout,"qlora")});setBudgetDraft(makeBudget());setUnit("B");setEpoch(e=>e+1);};
  const example={...defaultAdapterSequence(),label:"固定七节点示例 · 独立默认预算"};
  const startSequence=(side:"left"|"right",trigger:HTMLButtonElement)=>{
    if(!budget.value||!(side==="left"?left.value:right.value))return;
    const plan=parse(plans[side]);
    const initial={source:createAdapterSequenceSource(layout,plan,budget.value),nodes:[adapterSequenceNodeFromPlan(plan)],label:side==="left"?"左侧方案快照":"右侧方案快照"};
    sequenceTrigger.current=trigger;setSequenceUnit(unit);setSequenceOrigin(initial);setSequence(initial);
  };
  return <section id="adapter-panel" aria-labelledby="adapter-title" onFocus={event=>{
    // Native Tab can select a descendant of this nested scrollport without exposing it.
    const target=event.target, panel=event.currentTarget;
    requestAnimationFrame(()=>{
      if(document.activeElement!==target||!target.matches(":focus-visible"))return;
      const focus=target.getBoundingClientRect(), viewport=panel.getBoundingClientRect();
      const top=Math.max(0,viewport.top), bottom=Math.min(innerHeight,viewport.bottom);
      if(focus.bottom<=top||focus.top>=bottom)target.scrollIntoView({block:"nearest",inline:"nearest"});
    });
  }}>
    <div className="ad-head"><h2 id="adapter-title">微调资源 · Simulation</h2><button id="close-adapter" type="button" ref={close} onClick={onClose}>返回工作区</button></div>
    <p>Synthetic · adapter-memory-v1 · 单虚拟 GPU。条件估算，不读取模型，不执行训练，不测量实际峰值。</p>
    {sequence&&<AdapterSequencePanel initial={sequence} origin={sequenceOrigin} example={example} unit={sequenceUnit} setUnit={setSequenceUnit} onReturn={()=>{setSequence(null);setSequenceOrigin(null);}}/>}
    <div hidden={!!sequence}>
    <nav className="ad-actions" aria-label="双方案与配置序列">
      <span>双方案</span>
      <button type="button" data-action="sequence-create" data-side="right" disabled={!budget.value||!right.value} onClick={e=>startSequence("right",e.currentTarget)}>从右侧方案创建序列</button>
      <button type="button" data-action="sequence-create" data-side="left" disabled={!budget.value||!left.value} onClick={e=>startSequence("left",e.currentTarget)}>从左侧方案创建序列</button>
      <button type="button" data-action="sequence-example" onClick={e=>{sequenceTrigger.current=e.currentTarget;setSequenceUnit(unit);setSequenceOrigin({...example,label:"示例源配置 · 独立默认预算",nodes:[adapterSequenceNodeFromPlan(example.source.plan)]});setSequence(example);}}>载入示例</button>
    </nav>
    <section className="ad-shared" aria-label="共享布局和虚拟 GPU">
      <div className="ad-fields">
        <label className="ad-field ad-layout">共享合成布局<select data-field="layoutId" value={layout} onChange={e=>setLayout(e.currentTarget.value as Layout)}>{Object.keys(ADAPTER_LAYOUTS).map(id=><option key={id} value={id}>合成 {id} · {parameterScale(layoutCounts[id])}</option>)}</select><small data-base-count={layoutCounts[layout]}>基础参数 {layoutCounts[layout].toLocaleString("en-US")} · B 表示十亿参数，账单 B 表示字节</small></label>
        {budgetKeys.map(key=><NumberField key={key} field={key} value={budgetDraft[key]} invalid={budget.error?.field===key} onChange={value=>setBudgetDraft(prev=>({...prev,[key]:value}))}/>)}
        <label className="ad-field">结果单位<select data-field="unit" value={unit} onChange={e=>setUnit(e.currentTarget.value as Unit)}><option>B</option><option>MiB</option><option>GiB</option></select></label>
      </div>
      <div id="adapter-errors">{budget.error&&errorMessage(budget.error)}</div>
      <p>{geometry.name} · {geometry.layers} 层 · H={count(geometry.hidden)} · Q={count(geometry.queryHeads*geometry.headDim)} · K/V={count(geometry.kvHeads*geometry.headDim)} · 序列长度上限 {count(geometry.maxSequenceLength)}。</p>
      <p>当前 Rank 上限：左 {current.left.limits.rank??"待确认"}，右 {current.right.limits.rank??"待确认"}。</p>
      <LayoutPreflight layout={layout} checks={current} alternate={alternate} preview={preview}/>
      <div className="ad-actions" aria-label="虚拟容量预设">{[4,8,12,16,24,48].map(size=><button type="button" key={size} onClick={()=>setBudgetDraft(prev=>({...prev,capacityBytes:String(size*gib)}))}>{size} GiB</button>)}</div>
      <div className="ad-actions"><button type="button" data-action="copy" disabled={!left.value||!budget.value} onClick={()=>setPlans(prev=>({...prev,right:{...prev.left,targets:[...prev.left.targets]}}))}>复制左到右</button>
        <button type="button" data-action="swap" onClick={()=>setPlans(prev=>({left:prev.right,right:prev.left}))}>交换</button><button type="button" data-action="reset" onClick={reset}>恢复默认</button></div>
    </section>
    <div className="ad-grid" key={epoch}>{(["left","right"] as const).map(side=><PlanView key={side} side={side} plan={plans[side]} layout={layout} check={current[side]} change={plan=>change(side,plan)} result={invalidate(side==="left"?left:right)} unit={unit} scale={scale} lookup={()=>findMaxMicroBatch(layout,parse(plans[side]),budget.value??DEFAULT_ADAPTER_BUDGET)}/>)}</div>
    <section className="ad-compare" aria-label="差异明细"><h3>差异明细 · 右减左</h3>
      {rows?<><p>左：max({format(left.value?.forwardBackward.bytes??null,unit)}, {format(left.value?.update.bytes??null,unit)})；右：max({format(right.value?.forwardBackward.bytes??null,unit)}, {format(right.value?.update.bytes??null,unit)})。先逐侧取实际阶段最大值，再做差。</p>
        <div className="ad-scroll" tabIndex={0} role="region" aria-label="左右差异表"><table><thead><tr><th>字段</th><th>左</th><th>右</th><th>右减左</th></tr></thead><tbody>{rows.map(row=>{
          const isCount=["trainableParameters","totalParameters","matrixCount","effectiveBatch","nominalTokens"].includes(row.field);
          const show=(n:number|null,signed=false)=>isCount?n===null?"Unknown":(signed&&n>0?"+":"")+count(n):format(n,unit,signed);
          return <tr key={row.field} data-difference={row.field} data-value={row.delta??"unknown"}><th scope="row">{label(row.field)}</th><td>{show(row.left)}</td><td>{show(row.right)}</td><td>{show(row.delta,true)}{row.unknowns.length>0&&"："+reason(row.unknowns)}</td></tr>;
        })}</tbody></table></div></>:<p>请先修正共享预算或方案错误。另一侧仍可独立编辑。</p>}
    </section>
    <details><summary>建模假设与排除项</summary><p>逐层槽位 L；分段重计算 ceil(L/4)+min(4,L)−1，可能增加计算工作。按全部层覆盖；仅估算保存的隐藏状态，不含未指定的框架和分配器开销，也不预测损失、吞吐或收敛。</p><p>驻留 R = 冻结权重 + W + G + M + O。前反向 = R+A+D+额外工作区；更新 = R+更新工作区。更新时释放 A、D 和前反向工作区。条件峰值取最大阶段，预算为容量−预留−其他。</p></details>
    </div>
  </section>;
}
