import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  analyzeAdapterCapacity, capacityPositionEvidence, inspectAdapterCapacityLowerBound, verifyAdapterCapacity,
  type AdapterCapacity,
} from "../src/adapter-capacity.ts";
import { TRANSITION_ORDERS, type TransitionOrder, type TransitionPosition } from "../src/adapter-transition.ts";
import "./adapter-capacity.css";

type Props = {
  source: Parameters<typeof analyzeAdapterCapacity>[0];
  nodes: Parameters<typeof analyzeAdapterCapacity>[1];
  currentScratch: number | null;
  scratchInvalid: boolean;
  previewScratch: number | null;
  scope: AdapterCapacity["scope"];
  contextKey: string;
  format: (value: number | null, signed?: boolean) => string;
  onSelect: (position: TransitionPosition) => void;
};
type Format = Props["format"];
type Report = AdapterCapacity["orders"][TransitionOrder];
type Verification = NonNullable<ReturnType<typeof verifyAdapterCapacity>>;
const names: Record<TransitionOrder,string> = {"release-first":"先释放", "allocate-first":"先申请"};
const labels = {
  "within-budget":"预算内","exact-budget":"恰满","over-budget":"超预算",
  "at-least-over-budget":"至少超预算","insufficient-evidence":"证据不足",
};
const firstLabels: Record<Report["first"]["kind"],string> = {
  "starts-over":"起始即超预算", "first-over":"当前最早超限",
  "first-uncertain":"最早超限仍未定；以下为已证实超限", "all-within":"全程未超预算",
  "insufficient-evidence":"未确认超限，仍有未定位置",
};
const stages = {"forward-backward":"前反向","update":"更新","both":"前反向与更新并列"} as const;
const operations = {enter:"进入","allocate-scratch":"申请暂存","release-old-workspace":"释放旧工作区","allocate-new-activation":"申请新激活","release-scratch":"释放暂存"} as const;
const objectNames = {resident:"模型驻留","old-workspace":"旧更新工作区","new-activation":"新保存激活",scratch:"暂存 S"} as const;
const missingNames: Record<string,string> = {activations:"保存激活",forwardWorkspace:"前反向额外工作区",updateWorkspace:"更新额外工作区",dequantization:"反量化缓冲",scratchMiB:"切换暂存 S",resident:"模型驻留"};
const pid = (p:TransitionPosition) => p.kind==="node" ? "node:"+p.index : "transition:"+p.fromIndex+":"+p.toIndex;
const location = (p:TransitionPosition) => p.kind==="node" ? "节点 "+p.index : "切换 "+p.fromIndex+" → "+p.toIndex;
const byteText = (value:number) => value.toLocaleString("en-US")+" B";

function Amount({field,value,format,signed=false}:{field:string;value:number|null;format:Format;signed?:boolean}) {
  const precise=value===null?"未知":(signed&&value>0?"+":"")+byteText(value);
  const display=format(value,signed);
  return <span data-capacity-field={field} data-value={value??"unknown"} className="ad-capacity-amount">
    {precise}{value!==null && /\b(?:MiB|GiB)\b/.test(display) && <small>（{display.split("（")[0]}）</small>}
  </span>;
}
function Jump({p,onSelect}:{p:TransitionPosition;onSelect:Props["onSelect"]}) {
  return <button type="button" data-capacity-position={pid(p)} aria-label={"定位"+location(p)} onClick={()=>onSelect(p)}>{location(p)}</button>;
}
function First({first,onSelect,format,hypothetical=false}:{first:Report["first"];onSelect:Props["onSelect"];format:Format;hypothetical?:boolean}) {
  return <div data-capacity-first={first.kind}>
    <span>{hypothetical&&first.kind==="first-over"?"本次假设最早超限":firstLabels[first.kind]}</span>
    {first.firstOver&&<>：<Jump p={first.firstOver} onSelect={onSelect}/>；{first.excessIsLowerBound?"至少":""}超出 <Amount field="firstExcessBytes" value={first.excessBytes} format={format}/></>}
    {first.firstUnknown&&<>；首个未定位置 <Jump p={first.firstUnknown} onSelect={onSelect}/></>}
  </div>;
}
function LedgerBar({result,peak,unknown,scale}:{result:AdapterCapacity;peak:number;unknown:boolean;scale:number}) {
  const {capacityBytes,reservedBytes,otherBytes}=result.budget;
  return <div className="ad-capacity-bar" aria-hidden="true" data-lower-bound={unknown}>
    <i className="ad-capacity-reserved" style={{width:100*reservedBytes/scale+"%"}}/>
    <i className="ad-capacity-other" style={{width:100*otherBytes/scale+"%"}}/>
    <i className="ad-capacity-path" style={{width:100*peak/scale+"%"}}/>
    <b style={{left:100*capacityBytes/scale+"%"}}/>
  </div>;
}
function Card({result,order,format,onSelect,onVerify,commonScale}:{result:AdapterCapacity;order:TransitionOrder;format:Format;onSelect:Props["onSelect"];onVerify:React.MouseEventHandler<HTMLButtonElement>;commonScale:number}) {
  const r=result.orders[order], max=r.maximum, exact=r.minimumCapacityBytes!==null;
  const origins=exact?max.peakPositions:max.lowerBoundPositions;
  return <section className="ad-capacity-card" data-capacity-order={order} data-status={max.status} data-domain={r.domainStatus} aria-label={names[order]+"容量诊断"}>
    <h6>{names[order]} · {labels[max.status]}</h6>
    <div>{exact?"最小总容量":"已知总容量下界"}：<Amount field={exact?"minimumCapacityBytes":"capacityLowerBoundBytes"} value={exact?r.minimumCapacityBytes:r.capacityLowerBoundBytes} format={format}/></div>
    {exact&&<div>按整数 MiB 最少 <span data-capacity-field="minimumCapacityMiB" data-value={r.minimumCapacityMiB}>{r.minimumCapacityMiB?.toLocaleString("en-US")} MiB</span>。</div>}
    <div>{exact?"路径峰值 P":"路径需求已知下界"}：<Amount field="pathBytes" value={max.peakBytes??max.lowerBoundBytes} format={format}/></div>
    <LedgerBar result={result} peak={max.peakBytes??max.lowerBoundBytes} unknown={!exact} scale={commonScale}/>
    {r.differenceBytes!==null
      ? <p>{r.differenceBytes<0?"当前预算差（负值为缺口）":r.differenceBytes>0?"当前可用余量":"当前容量恰好满足"}：<Amount field="differenceBytes" value={r.differenceBytes} format={format} signed/></p>
      : r.minimumIncreaseBytes!==null
        ? <p>当前至少缺 <Amount field="minimumIncreaseBytes" value={r.minimumIncreaseBytes} format={format}/>；增至下界仍需核实未知项。</p>
        : <p>证据不足。当前是否可行未定，不能给出精确余量。</p>}
    {r.domainStatus==="impossible"&&<p>域内无解。{exact?"理论最小总容量":"已知总容量下界"}超过模拟器容量上限 <Amount field="domainOverageBytes" value={r.domainOverageBytes} format={format}/>。</p>}
    {!exact&&r.domainStatus==="unknown"&&r.capacityLowerBoundBytes===result.domain.maximumBytes&&<p>已知下界等于 128 GiB 上限；上限处仍未定。</p>}
    <First first={r.first} onSelect={onSelect} format={format}/>
    <p>{exact?"限制位置":"已知下界来源"}：{origins.map(location).join("、")||"无"}。</p>
    <details>
      <summary>{exact?"限制位置与账单":"已知下界来源与缺项"}（{origins.length}）</summary>
      <ol data-capacity-limits="">
        {origins.map(p=>{
          const evidence=capacityPositionEvidence(result,order,p);
          return <li key={pid(p)} data-capacity-limit={pid(p)}>
            <Jump p={p} onSelect={onSelect}/>
            {evidence?.kind==="node"&&<> · {evidence.stage!==null?stages[evidence.stage]:"主导阶段未知"}
              {!exact&&evidence.stage===null&&<>；下界来源：{[
                evidence.estimate.forwardBackward.lowerBoundBytes===evidence.estimate.lowerBoundBytes?"前反向":null,
                evidence.estimate.update.lowerBoundBytes===evidence.estimate.lowerBoundBytes?"更新":null,
              ].filter(Boolean).join("、")}</>}</>}
            {evidence?.kind==="transition"&&<ul>{evidence.steps.map(step=><li key={step.index} data-capacity-step={step.index}>步骤 {step.index} · {operations[step.operation]}；
              存活对象：{step.objects.map(part=>objectNames[part.kind]).join("、")||"无"}。</li>)}</ul>}
          </li>;
        })}
      </ol>
      {r.missing.length>0&&<ul data-capacity-missing="">{r.missing.map(item=>
        <li key={pid(item.position)+":"+item.field} data-field={item.field} data-origin={item.originNode??"none"}><Jump p={item.position} onSelect={onSelect}/>：{missingNames[item.field]??item.field}未知{item.originNode===null?"":"（来源节点 "+item.originNode+"）"}。</li>)}</ul>}
    </details>
    {r.canVerify&&<button type="button" data-action="capacity-verify" aria-label={"验证"+names[order]+"的最小容量"} onClick={onVerify}>验证最小容量</button>}
    {r.canInspectLowerBound&&<button type="button" data-action="capacity-inspect-bound" aria-label={"查看"+names[order]+"的容量下界证据"} onClick={onVerify}>查看下界证据</button>}
  </section>;
}
function View({result,context,props,preview}:{result:AdapterCapacity;context:string;props:Props;preview:boolean}) {
  const {source,nodes,format,onSelect}=props;
  const [open,setOpen]=useState<{context:string;order:TransitionOrder;rows:Verification;lower:boolean}|null>(null);
  const active=open?.context===context?open:null;
  const title=useRef<HTMLHeadingElement>(null);
  const origin=useRef<HTMLButtonElement|null>(null);
  const commonScale=Math.max(result.budget.capacityBytes,result.orders["release-first"].capacityLowerBoundBytes,result.orders["allocate-first"].capacityLowerBoundBytes);
  useEffect(()=>{if(active)title.current?.focus();},[active]);
  useEffect(()=>{if(open&&!active)setOpen(null);},[open,active]);
  const phrasing=(r:Report)=>r.differenceBytes===null?(r.minimumIncreaseBytes===null?"证据不足":"至少缺 "+byteText(r.minimumIncreaseBytes)):
    r.differenceBytes<0?"缺 "+byteText(-r.differenceBytes):r.differenceBytes===0?"恰满":"余 "+byteText(r.differenceBytes);
  const range=result.scope.kind==="full"?"完整路径":"原 "+(result.scope.toIndex-1)+" → "+result.scope.toIndex;
  const compared=result.comparison;
  const total=result.budget.capacityBytes;
  const currentDisplay=total % (2**30)===0 ? (total/(2**30)).toLocaleString("en-US")+" GiB" : format(total);
  return <section data-capacity-view={preview?"hypothetical":"current"} aria-label={preview?"假设暂存的容量诊断":"当前暂存的容量诊断"}>
    <h6>{preview?"假设 S":"当前 S"}：{result.scratchMiB===null?"未知":result.scratchMiB.toLocaleString("en-US")+" MiB"}</h6>
    <p className="ad-capacity-summary">当前 {currentDisplay}，{range}：先释放{phrasing(result.orders["release-first"])}，先申请{phrasing(result.orders["allocate-first"])}。</p>
    <div className="ad-capacity-ledger">
      <div>总容量 V <Amount field="capacityBytes" value={result.budget.capacityBytes} format={format}/></div>
      <div>系统预留 R <Amount field="reservedBytes" value={result.budget.reservedBytes} format={format}/></div>
      <div>其他占用 O <Amount field="otherBytes" value={result.budget.otherBytes} format={format}/></div>
      <div>有效预算 B <Amount field="effectiveBytes" value={result.budget.effectiveBytes} format={format}/></div>
    </div>
    <p>图条按同一字节比例：预留 + 其他占用 + 路径需求；竖线为总容量。未知时图条只画已知下界。</p>
    <div className="ad-capacity-pair">{TRANSITION_ORDERS.map(order=><Card key={order} result={result} order={order} format={format} onSelect={onSelect} commonScale={commonScale}
      onVerify={event=>{
        const lower=result.orders[order].minimumCapacityBytes===null;
        const replay=lower?inspectAdapterCapacityLowerBound:verifyAdapterCapacity;
        const rows=replay(source,nodes,result.scratchMiB,result.scope,order);
        if(rows){origin.current=event.currentTarget;setOpen({context,order,rows,lower});}
      }}/>)}</div>
    {compared&&<p data-capacity-comparison="">
      {compared.preferredOrder===null?"两种顺序最小总容量相同。":"任选一种时 "+names[compared.preferredOrder]+"需求更低，少 "}
      {compared.preferredOrder!==null&&<><Amount field="orderDifferenceBytes" value={compared.differenceBytes} format={format}/>；</>}
      理论总容量：任一顺序 <Amount field="eitherBytes" value={compared.eitherBytes} format={format}/>，两种均满足 <Amount field="bothBytes" value={compared.bothBytes} format={format}/>。
    </p>}
    {active&&<section className="ad-capacity-verify" data-capacity-verification={active.order} data-capacity-evidence={active.lower?"lower-bound":"exact"}>
      <h6 tabIndex={-1} ref={title}>{active.lower?"查看下界证据":"验证最小容量"} · {names[active.order]}</h6>
      {active.lower&&<p>下界不是可行门槛；达到或高于下界时仍需核实未知项。</p>}
      <p>假设总容量；固定系统预留 {byteText(result.budget.reservedBytes)}、其他占用 {byteText(result.budget.otherBytes)} 和 {result.scratchMiB===null?"未知暂存":result.scratchMiB+" MiB 暂存"}。不改写当前预算。</p>
      <button type="button" data-action="capacity-return" onClick={()=>{setOpen(null);origin.current?.focus();}}>返回容量诊断</button>
      <div className="ad-capacity-pair">{active.rows.map(point=><div className="ad-capacity-card" key={point.delta} data-capacity-delta={point.delta} data-status={point.kind==="replayed"?point.maximum.status:point.kind}>
        <strong>{point.delta===0?(active.lower?"等于下界":"刚好达到"):point.delta<0?(active.lower?"低于下界 1 B":"少 1 B"):(active.lower?"高于下界 1 B":"多 1 B")}</strong>：<Amount field="hypotheticalBytes" value={point.capacityBytes} format={format}/>
        {point.kind==="outside-domain"?<p>超出合法容量域，未回代。</p>:<>
          <p>{labels[point.maximum.status]} · {active.lower ? (point.maximum.minimumExcessBytes===null?"精确预算差未知":<>至少缺 <Amount field="minimumExcessBytes" value={point.maximum.minimumExcessBytes} format={format}/></>) : <>预算差 <Amount field="marginBytes" value={point.maximum.marginBytes} format={format} signed/></>}；有效预算 <Amount field="effectiveBytes" value={point.effectiveBytes} format={format}/>；{active.lower?"需求下界不变":"路径峰值不变"} <Amount field="pathBytes" value={point.maximum.peakBytes??point.maximum.lowerBoundBytes} format={format}/>。</p>
          <First first={point.first} onSelect={onSelect} format={format} hypothetical/>
        </>}
      </div>)}</div>
    </section>}
  </section>;
}
export function AdapterCapacityPanel(props:Props) {
  const [open,setOpen]=useState(false);
  const id=useId(), content=useId();
  const {source,nodes,scope,currentScratch,scratchInvalid,previewScratch,contextKey}=props;
  const {current,preview,error,previewError}=useMemo(()=>{
    let current:AdapterCapacity|null=null,preview:AdapterCapacity|null=null,error="",previewError="";
    if(open&&!scratchInvalid)try{current=analyzeAdapterCapacity(source,nodes,currentScratch,scope);}
    catch(err){error=err instanceof Error?err.message:String(err);}
    if(open&&previewScratch!==null)try{preview=analyzeAdapterCapacity(source,nodes,previewScratch,scope);}
    catch(err){previewError=err instanceof Error?err.message:String(err);}
    return {current,preview,error,previewError};
  },[open,source,nodes,scope,currentScratch,scratchInvalid,previewScratch]);
  return <section className="ad-capacity" data-adapter-capacity="" aria-labelledby={id}>
    <h5 id={id}><button type="button" data-action="capacity-toggle" aria-expanded={open} aria-controls={content} onClick={()=>setOpen(!open)}>需要多大显存 <span aria-hidden="true">{open?"▾":"▸"}</span></button></h5>
    <div id={content} hidden={!open}>{open&&<>
      <p>合成容量诊断，仅适用于当前假设；不保证真实硬件可运行。</p>
      {scratchInvalid&&<p role="alert" className="ad-error" data-capacity-invalid="scratch">暂存草稿无效；当前容量结论已隐藏。可另看明确选取的假设 S。</p>}
      {error&&<p role="alert" className="ad-error" data-capacity-invalid="sequence">修正所选范围的无效输入：{error}</p>}
      {current&&<View result={current} context={contextKey+":current:"+previewScratch} props={props} preview={false}/>}
      {previewError&&<p role="alert" className="ad-error">{previewError}</p>}
      {preview&&<View result={preview} context={contextKey+":hypothetical:"+previewScratch} props={props} preview/>}
    </>}</div>
  </section>;
}