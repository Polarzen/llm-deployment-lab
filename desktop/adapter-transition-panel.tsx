import React, { useEffect, useId, useRef, useState } from "react";
import { AdapterSensitivityPanel } from "./adapter-sensitivity-panel.tsx";
import {
  TRANSITION_ORDERS, estimateAdapterTransition, parseTransitionScratch,
  type AdapterTransitionDraft, type AdapterTransitionEstimate, type TransitionObject, type TransitionObjectKind,
  type TransitionOrder, type TransitionPeak, type TransitionPosition, type TransitionStep,
} from "../src/adapter-transition.ts";
import "./adapter-transition.css";

type Source = Parameters<typeof estimateAdapterTransition>[0];
type Nodes = Parameters<typeof estimateAdapterTransition>[1];
type Format = (value: number | null, signed?: boolean) => string;
type Boundary = AdapterTransitionEstimate["boundaries"][number];
type Path = AdapterTransitionEstimate["paths"][TransitionOrder];
const orders: Record<TransitionOrder, string> = {"release-first":"先释放旧工作区","allocate-first":"先申请新缓冲"};
const statuses: Record<TransitionPeak["status"],string> = {
  "within-budget":"预算内","exact-budget":"恰满","over-budget":"超预算",
  "at-least-over-budget":"至少超预算","insufficient-evidence":"证据不足",
};
const ranges: Record<Boundary["range"]["status"],string> = {
  "both-within":"两种顺序均未超","both-over":"两种顺序均超预算",
  "order-dependent":"取决于分配顺序","insufficient-evidence":"证据不足，分别查看两种顺序的判定",
};
const operations: Record<TransitionStep["operation"],string> = {
  enter:"进入（驻留与旧工作区）","allocate-scratch":"申请暂存 S","release-old-workspace":"释放旧工作区 W",
  "allocate-new-activation":"申请新激活 A","release-scratch":"释放暂存 S，交接",
};
const objects: Record<TransitionObjectKind,[string,string,string]> = {
  resident:["R","共享驻留",""],"old-workspace":["W","旧更新工作区","旧更新工作区大小未设定"],
  "new-activation":["A","新保存激活","新节点的保存激活策略未设定"],scratch:["S","额外暂存","交接暂存大小未设定"],
};
const valueAttr = (value: number|null) => value ?? "unknown";
const positionId = (p:TransitionPosition) => p.kind==="node" ? "node:"+p.index : "transition:"+p.fromIndex+":"+p.toIndex;
const positionLabel = (p:TransitionPosition) => p.kind==="node" ? "节点 "+p.index : "切换 "+p.fromIndex+" → "+p.toIndex;

export function useAdapterTransition(source:Source,nodes:Nodes|null) {
  const [enabled,setEnabled]=useState(false);
  const [scratchUnknown,setScratchUnknown]=useState(true);
  const [scratchDraft,setScratchDraft]=useState("");
  const [lastCustom,setLastCustom]=useState<string|null>(null);
  let scratchMiB:number|null=null, scratchError:string|null=null, calculationError:string|null=null;
  let result:AdapterTransitionEstimate|null=null;
  if(enabled&&!scratchUnknown) {
    try { scratchMiB=parseTransitionScratch(scratchDraft); }
    catch { scratchError="切换暂存须为 0–16,384 MiB 的整数，或选择「大小未知」。"; }
  }
  if(enabled&&nodes&&!scratchError){
    try { result=estimateAdapterTransition(source,nodes,scratchMiB); }
    catch(e){ calculationError=e instanceof Error?e.message:String(e); }
  }
  const editScratchDraft=(text:string)=>{
    setScratchDraft(text);
    try { parseTransitionScratch(text); setLastCustom(text); } catch { /* Keep the last valid custom value. */ }
  };
  return {enabled,setEnabled,scratchUnknown,setScratchUnknown,scratchDraft,setScratchDraft:editScratchDraft,result,scratchMiB,scratchError,calculationError,
    canRestoreCustom:lastCustom!==null&&(scratchDraft!==lastCustom||scratchUnknown),
    restoreCustom:()=>{if(lastCustom!==null){setScratchDraft(lastCustom);setScratchUnknown(false);}},
    applyExample:()=>{setScratchDraft("320");setScratchUnknown(false);}};
}
function Amount({field,value,format,signed=false}:{field:string;value:number|null;format:Format;signed?:boolean}) {
  return <span data-transition-output={field} data-value={valueAttr(value)}>{format(value,signed)}</span>;
}
function Peak({value,scope,format}:{value:TransitionPeak;scope:string;format:Format}) {
  const {peakBytes,lowerBoundBytes,marginBytes,minimumExcessBytes,status}=value;
  return <div className="ad-transition-evidence" data-peak-scope={scope} data-status={status}>
    <strong>{statuses[status]}</strong>
    <div>峰值 <Amount field="peakBytes" value={peakBytes} format={format}/>；{peakBytes===null?"已知下界 ":"下界（等于峰值） "}
      <Amount field="lowerBoundBytes" value={lowerBoundBytes} format={format}/></div>
    <div>{marginBytes===null?"精确预算差 ":marginBytes<0?"预算差（负值为缺口） ":marginBytes>0?"预算余量 ":"精确预算差 "}
      <Amount field="marginBytes" value={marginBytes} format={format} signed/>
      {minimumExcessBytes!==null&&<>；最小缺口 <Amount field="minimumExcessBytes" value={minimumExcessBytes} format={format}/></>}
    </div>
  </div>;
}
function Jump({position,onSelect}:{position:TransitionPosition;onSelect:(p:TransitionPosition)=>void}){
  return <button type="button" data-action="transition-jump" data-position={positionId(position)} onClick={()=>onSelect(position)}>定位{positionLabel(position)}</button>;
}
function PathSummary({order,path,format,onSelect}:{order:TransitionOrder;path:Path;format:Format;onSelect:(p:TransitionPosition)=>void}){
  const {first,maximum,positions}=path;
  const labels:Record<Path["first"]["kind"],string>={
    "starts-over":"起始即超预算","first-over":"首次超预算","first-uncertain":"首次越界位置未定",
    "insufficient-evidence":"有未定位置，未发现已确认的超限","all-within":"全程未超预算",
  };
  const exact=maximum.peakBytes!==null;
  const locations=exact?maximum.peakPositions:maximum.lowerBoundPositions;
  return <section className="ad-transition-card" data-transition-path={order} aria-label={orders[order]+"路径摘要"}>
    <h5>{orders[order]}</h5>
    <div data-transition-first="" data-kind={first.kind} data-first-over={first.firstOver?positionId(first.firstOver):""}
      data-first-unknown={first.firstUnknown?positionId(first.firstUnknown):""} data-excess={valueAttr(first.excessBytes)}
      data-lower-bound={String(first.excessIsLowerBound)}>
      <p><strong>{labels[first.kind]}</strong></p>
      {first.firstOver&&<p>{first.kind==="first-uncertain"?"最早确定超限：":"已定位："}{positionLabel(first.firstOver)}；{first.excessIsLowerBound?"至少超出 ":"超出 "}
        <Amount field="excessBytes" value={first.excessBytes} format={format}/>{" "}<Jump position={first.firstOver} onSelect={onSelect}/></p>}
      {first.firstUnknown&&<p>最早未定：{positionLabel(first.firstUnknown)}{" "}<Jump position={first.firstUnknown} onSelect={onSelect}/></p>}
    </div>
    <div data-transition-maximum="" data-peak-positions={maximum.peakPositions.map(positionId).join(",")}
      data-lower-bound-positions={maximum.lowerBoundPositions.map(positionId).join(",")}>
      <p><strong>{exact?"全路径最大值与最小预算差":"全路径最大值未知，保留最大下界"}</strong></p>
      <Peak value={maximum} scope="path" format={format}/>
      <p>{exact?"峰值位置：":"下界来源："}{locations.map(positionLabel).join("、")}</p>
      <div className="ad-actions">{locations.map(p=><Jump key={positionId(p)} position={p} onSelect={onSelect}/>)}</div>
    </div>
    <details data-transition-path-positions="">
      <summary>查看 {positions.length} 个路径位置</summary>
      <ol className="ad-transition-positions">{positions.map(({position,...p})=><li key={positionId(position)} data-transition-position={positionId(position)}>
        <Jump position={position} onSelect={onSelect}/><Peak value={p} scope="position" format={format}/></li>)}</ol>
    </details>
  </section>;
}
function ObjectEvidence({object,format}:{object:TransitionObject;format:Format}){
  const [symbol,label,reason]=objects[object.kind];
  return <li data-transition-object={object.kind} data-value={valueAttr(object.bytes)} data-source-index={object.sourceIndex??""} data-missing={object.missing??""}>
    <span className="ad-transition-key" data-component={object.kind} aria-hidden="true"/> {symbol} {label}：{format(object.bytes)}
    {object.sourceIndex!==null&&<>（节点 {object.sourceIndex}）</>}{object.bytes===null&&<>；缺项：{reason}</>}
  </li>;
}
function OrderView({order,boundary,scale,budget,format}:{order:TransitionOrder;boundary:Boundary;scale:number;budget:number;format:Format}){
  const result=boundary.orders[order];
  const [picked,setPicked]=useState<number|null>(null);
  const selected=picked??result.peakSteps[0]??result.lowerBoundSteps[0]??0;
  return <section className="ad-transition-card" data-transition-order={order} data-only-transition-over={String(result.onlyTransitionOver)} aria-label={orders[order]}>
    <h5>{orders[order]}</h5><Peak value={result} scope="boundary" format={format}/>
    {result.onlyTransitionOver&&<p><strong>仅切换超限：</strong>两端稳定节点均明确未超预算。</p>}
    <p><strong>局部最大值</strong>（旧稳态、切换、新稳态）</p><Peak value={result.local} scope="local" format={format}/>
    <ol className="ad-transition-steps" start={0} aria-label={orders[order]+"分配步骤"}>{result.steps.map(point=>{
      const atPeak=result.peakSteps.includes(point.index), atLower=result.lowerBoundSteps.includes(point.index);
      return <li key={point.index} data-transition-step={point.index} data-operation={point.operation} data-peak={String(atPeak)} data-lower-bound-peak={String(atLower)}>
        <button className="ad-transition-step-button" type="button" data-action="transition-step" data-step={point.index}
          aria-pressed={selected===point.index} onClick={()=>setPicked(point.index)}>步骤 {point.index}：{operations[point.operation]}{atPeak?"（峰值）":atLower?"（最大下界）":""}</button>
        <div className="ad-transition-track" aria-hidden="true" data-incomplete={String(point.bytes===null)}>
          {point.objects.map(o=>o.bytes===null?null:<i key={o.kind} data-component={o.kind} style={{width:o.bytes/scale*100+"%"}}/>)}
          <b data-transition-budget-line="" style={{left:budget/scale*100+"%"}}/>
        </div>
        <div>{point.bytes===null?"精确值 ":"合计 "}<Amount field="bytes" value={point.bytes} format={format}/>；
          {point.bytes===null?"已知下界 ":"下界（等于合计） "}<Amount field="lowerBoundBytes" value={point.lowerBoundBytes} format={format}/></div>
        <ul className="ad-transition-objects" aria-label={"步骤 "+point.index+" 存活分项"}>{point.objects.map(o=><ObjectEvidence key={o.kind} object={o} format={format}/>)}</ul>
        {point.index===selected&&<p className="ad-transition-formula" data-transition-selected-step={point.index} aria-live="polite">
          核对：{point.objects.map(o=>objects[o.kind][0]+"「"+format(o.bytes)+"」").join(" + ")}
          {point.bytes===null?"；已知项之和给出下界 ":" = "}{format(point.bytes??point.lowerBoundBytes)}。</p>}
      </li>;
    })}</ol>
  </section>;
}
function BoundaryView({boundary,budget,format}:{boundary:Boundary;budget:number;format:Format}){
  const {fromIndex,toIndex,source,target,range}=boundary;
  const scale=Math.max(1,budget,...TRANSITION_ORDERS.flatMap(o=>boundary.orders[o].steps.map(s=>s.lowerBoundBytes)));
  return <div data-transition-boundary="" data-from-index={fromIndex} data-to-index={toIndex}>
    <div className="ad-transition-grid">
      <div><h5>旧稳定节点 {fromIndex}</h5><Peak value={source} scope="source" format={format}/></div>
      <div><h5>新稳定节点 {toIndex}</h5><Peak value={target} scope="target" format={format}/></div>
    </div>
    {[source,target].some(p=>p.status==="over-budget"||p.status==="at-least-over-budget")&&<p>至少一个稳态本身已超预算。</p>}
    <div data-transition-range="" data-status={range.status}>
      <p><strong>{ranges[range.status]}</strong></p>
      <p>两种顺序的条件范围：下端 <Amount field="lowerBytes" value={range.lowerBytes} format={format}/>；
        上端 <Amount field="upperBytes" value={range.upperBytes} format={format}/>；
        先释放可节省 <Amount field="savingsBytes" value={range.savingsBytes} format={format}/>。
        {range.upperBytes===null?" 缺项时没有可证的有限上界或精确节省量。":" 只有两个离散方案，区间内其他值未建模。"}</p>
    </div>
    <p>共同尺度 0 B 至 {format(scale)}；竖线为同一有效预算。虚框标识有缺项，仅绘制已知分项。步骤表示离散操作，不表示耗时。</p>
    <ul className="ad-transition-legend" aria-label="显存分项图例">{(Object.keys(objects) as TransitionObjectKind[]).map(k=><li key={k}>
      <span className="ad-transition-key" data-component={k} aria-hidden="true"/> {objects[k][0]} {objects[k][1]}</li>)}</ul>
    <div className="ad-transition-grid">{TRANSITION_ORDERS.map(order=><OrderView key={order} order={order} boundary={boundary} scale={scale} budget={budget} format={format}/>)}</div>
  </div>;
}
export function AdapterTransitionPanel({controller,source,nodes,sequenceKey,selectedIndex,onSelect,format}:{controller:ReturnType<typeof useAdapterTransition>;source:Source;nodes:AdapterTransitionDraft;sequenceKey:string;selectedIndex:number;onSelect:(p:TransitionPosition,focusRow:boolean)=>void;format:Format}){
  const {enabled,setEnabled,scratchDraft,setScratchDraft,scratchUnknown,setScratchUnknown,applyExample,canRestoreCustom,restoreCustom,result,scratchMiB,scratchError,calculationError}=controller;
  const content=useId(), label=useId(), scratchErrorId=useId();
  const boundaryHeading=useRef<HTMLHeadingElement>(null);
  const requestedFocus=useRef(false);
  useEffect(()=>{if(requestedFocus.current){boundaryHeading.current?.focus();requestedFocus.current=false;}},[selectedIndex]);
  const navigate=(position:TransitionPosition)=>{
    onSelect(position, true);
    if(position.kind==="transition" && result?.boundaries.some(cut=>cut.toIndex===position.toIndex)){
      if(selectedIndex===position.toIndex) boundaryHeading.current?.focus();
      else requestedFocus.current=true;
    }
  };
  const boundary=result?.boundaries[selectedIndex-2];
  const l=result?.paths["release-first"].maximum.peakBytes??null, h=result?.paths["allocate-first"].maximum.peakBytes??null;
  return <section className="ad-transition" data-adapter-transition="" aria-labelledby={label}>
    <h4 id={label}><button type="button" data-action="transition-toggle" aria-expanded={enabled} aria-controls={content} onClick={()=>setEnabled(!enabled)}>切换显存 <span aria-hidden="true">{enabled?"▾":"▸"}</span></button></h4>
    <p>合成假设 · 每个边界重新准备缓冲 · 未测量硬件。</p>
    {!enabled&&<p data-transition-closed="">当前仅看稳态；尚未建模切换开销。</p>}
    <div id={content} hidden={!enabled}>{enabled&&<>
      <p>相邻配置相同或只改累积次数也重新准备缓冲。累积次数本身不触发分配；条件上界不保证真实硬件安全。</p>
      <div className="ad-actions" aria-label="暂存假设">
        <label className="ad-field">切换暂存（MiB）<input value={scratchDraft} data-field="scratchMiB" inputMode="numeric" disabled={scratchUnknown}
          aria-invalid={Boolean(scratchError)} aria-describedby={scratchError?scratchErrorId:undefined} onChange={e=>setScratchDraft(e.currentTarget.value)}/></label>
        <label><input type="checkbox" data-field="scratchUnknown" checked={scratchUnknown} onChange={e=>setScratchUnknown(e.currentTarget.checked)}/> 大小未知</label>
        <button type="button" data-action="transition-scratch-example" onClick={applyExample}>使用 320 MiB 示例（替换当前值）</button>
        <button type="button" data-action="transition-restore-custom" disabled={!canRestoreCustom} onClick={restoreCustom}>恢复上次自定义值</button>
      </div>
      {scratchError&&<p id={scratchErrorId} role="alert" className="ad-error" data-transition-invalid="scratch">{scratchError}</p>}
      {calculationError&&<p role="alert" className="ad-error" data-transition-invalid="estimate">当前切换对照无法计算：{calculationError}</p>}
      {!result&&!scratchError&&!calculationError&&<p data-transition-invalid="sequence">修正配置序列草稿后查看切换与路径。</p>}
      <AdapterSensitivityPanel source={source} nodes={nodes} sequenceKey={sequenceKey} selectedIndex={selectedIndex} currentScratch={scratchMiB} scratchInvalid={Boolean(scratchError)} format={format} onSelect={navigate}/>
      {result&&<>
        <h4 ref={boundaryHeading} tabIndex={-1}>当前切换{boundary?" "+boundary.fromIndex+" → "+boundary.toIndex:""}</h4>
        <p>有效预算 <Amount field="budgetBytes" value={result.budgetBytes} format={format}/>；
          暂存设定 <span data-transition-output="scratchMiB" data-value={valueAttr(result.scratchMiB)}>{result.scratchMiB===null?"未知":result.scratchMiB+" MiB"}</span>；
          规则 {result.ruleId}。</p>
        {!boundary&&<p data-transition-no-boundary="">{result.boundaries.length===0?"只有一个节点；没有相邻切换。":"首行没有前驱；请选择后续节点。"}</p>}
        {boundary&&<BoundaryView key={boundary.fromIndex+":"+boundary.toIndex} boundary={boundary} budget={result.budgetBytes} format={format}/>}
        <section aria-label="包含切换的路径">
          <h4>包含切换的路径</h4>
          <p>每个相邻稳定节点之间插入一个切换窗口；步骤不计为节点。两条路径峰值之差（先申请减先释放）：
            <Amount field="pathDifferenceBytes" value={l===null||h===null?null:h-l} format={format}/>。</p>
          <div className="ad-transition-grid">{TRANSITION_ORDERS.map(order=><PathSummary key={order} order={order} path={result.paths[order]} format={format} onSelect={navigate}/>)}</div>
        </section>
      </>}
    </>}</div>
  </section>;
}
