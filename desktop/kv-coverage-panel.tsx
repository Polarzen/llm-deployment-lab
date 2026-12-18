import React, { useEffect, useMemo, useRef, useState } from "react";
import { bindKvCoverage, type KvObservation } from "../src/kv-coverage.ts";
import type { PrefillComparison, PrefillRun } from "../src/prefill-scheduling.ts";

type Coverage = ReturnType<typeof bindKvCoverage>;
type Side = Coverage["chunked"];
type Ledger = ReturnType<Side["at"]>["start"];
type Phase = KvObservation;
const phases = [["start","进入本步"],["write","写入后、释放前"],["release","释放后、补位前"]] as const;
const measures = [["reserved","完整预留 R"],["touched","页面容量 V"],["written","已写入 U"]] as const;
const number = (x:number|null|undefined) => x == null ? "未计算" : x.toLocaleString("en-US");
type Props = {comparison:PrefillComparison;step:number;selected:string;select:(id:string)=>void;jump:(t:number, phase?:Phase)=>void;phase:Phase;setPhase:(phase:Phase)=>void};

function Segments({written,touched,reserved}:{written:number;touched:number;reserved:number}){
  if(!reserved)return <span>无预留</span>;
  const counts=[written,touched-written,reserved-touched];
  return <><div className="kv-segments" aria-hidden="true">{counts.map((amount,index)=><span key={index}
    className={"kv-fill-"+index} style={{width:100*amount/reserved+"%"}} />)}</div>
    <small>写入 {number(counts[0])} · 页内空位 {number(counts[1])} · 未触及 {number(counts[2])} 槽</small></>;
}

function Graph({side,boundary,end,maximum,ledger}:{side:Side;boundary:number;end:number;maximum:number;ledger:Ledger}){
  const xx=(t:number)=>6+Math.min(t,Math.max(end,1))/Math.max(end,1)*308;
  const yy=(slots:number)=>68-slots/Math.max(maximum,1)*58;
  // Insert the exact active boundary if it falls between display samples.
  const index=side.series.findIndex(point=>point.x>=boundary);
  const series=index!==-1&&side.series[index].x!==boundary
    ?[...side.series.slice(0,index),{x:boundary,values:ledger},...side.series.slice(index)]:side.series;
  return <svg className="kv-graph" viewBox="0 0 320 76" aria-hidden="true">
    <path className="kv-axis" d="M 6 68 H 314" />
    {measures.map(([key])=><path key={key} className={"kv-line-"+key} d={series.map((p,i)=>
      i?"H "+xx(p.x)+" V "+yy(p.values[key]):"M "+xx(p.x)+" "+yy(p.values[key])).join(" ") + (series.at(-1)?.x !== end ? " H "+xx(end) : "")} />)}
    <path className="kv-cursor" data-kv-boundary={boundary} d={"M "+xx(boundary)+" 4 V 72"} />
  </svg>;
}

function Breakdown({ledger, selected, select}:{ledger:Ledger;selected:string;select:Props["select"]}){
  return <>
    <p>公共段{selected&&ledger.rows.some(r=>r.id===selected)? " · "+selected+" 覆盖 "+number(ledger.rows.find(r=>r.id===selected)?.sharedWritten)+" 槽":""}</p>
    <Segments {...ledger.shared} />
    <div className="schedule-scroll" tabIndex={0} aria-label="KV 缓存逐请求数值">
      <table><thead><tr><th>请求</th><th>输入 / 输出 / X</th><th>公共覆盖</th><th>私有布局</th><th>触及页 / 独立预留</th></tr></thead>
        <tbody>{ledger.rows.map(row=><tr key={row.id} data-kv-row={row.id}>
          <th><button type="button" aria-pressed={selected===row.id} onClick={()=>select(row.id)}>查看请求 {row.id}</button></th>
          <td>{number(row.input)} / {number(row.output)} / {number(row.positions)}</td>
          <td>{number(row.sharedWritten)} 槽</td>
          <td><Segments written={row.privateWritten} touched={row.privateTouched} reserved={row.privateReserved}/></td>
          <td>{number(row.pages)} / {number(row.reserved)} 槽</td>
        </tr>)}</tbody></table>
    </div>
    {!ledger.rows.length&&<p>当前无驻留请求；缓存占比不适用。</p>}
    <small>公共段按并集只计一份；共处理位置 {number(ledger.working)}，重复覆盖 {number(ledger.duplicate)}。</small>
  </>;
}

function Strategy({side, run, step, selected, select, jump, end, maximum, phase, granularity, perSlot, title, testId}:{
  side:Side;run:PrefillRun;step:number;selected:string;select:Props["select"];jump:Props["jump"];end:number;maximum:number;
  phase:Phase;granularity:number;perSlot:number;title:string;testId:string
}){
  const frame=side.at(step), ledger=frame[phase]??frame.start;
  const previous=side.pageChange(selected,step,-1,phase),next=side.pageChange(selected,step,1,phase);
  const row=run.requests.find(r=>r.id===selected&&r.kind==="completed");
  const failed=frame.waiting.find(w=>w.id===selected&&w.reason==="memory")??frame.waiting.find(w=>w.reason==="memory");
  return <section className="schedule-side kv-strategy" data-testid={"kv-"+testId}
    data-reserved={ledger.reserved} data-written={ledger.written} data-touched={ledger.touched}
    data-phase={frame[phase]?phase:"start"} data-done={frame.done.join(",")}>
    <h4>{title} · t = {step}</h4>
    <Graph side={side} boundary={frame[phase]&&phase!=="start"?step+1:step} end={end} maximum={maximum} ledger={ledger}/>
    <div className="row kv-peaks">{measures.map(([key,label])=>{const peak=side.peaks[key];return <button type="button" key={key} disabled={!peak}
      onClick={()=>{if(peak){jump(peak.interval,key==="reserved"?"start":"write");}}}>
      {title}{label}峰值 {peak?number(peak.slots)+" 槽 · 边界 "+peak.boundary:"未计算"}</button>;})}</div>
    <p>{frame.write? (phase==="start"?"进入区间": "区间末边界 "+(step+1)):"已到末边界，无后续写入"}</p>
    <dl className="kv-counts">{measures.map(([key,label])=><div key={key}><dt>{label}</dt><dd>{number(ledger[key])} 槽 · {number(ledger.bytes[key])} B</dd></div>)}</dl>
    <p>触及 {number(ledger.pages)} 页 · 每槽 {number(perSlot)} B · G = {granularity}。三种范围嵌套，只有完整预留计费。</p>
    {frame.write&&frame.release&&<p data-testid="kv-change">
      写入 +{number(frame.write.written-frame.start.written)} 槽、涉及页容量 +{number(frame.write.touched-frame.start.touched)} 槽；
      释放 {frame.done.join("、")||"无完成请求"}：预留 −{number(frame.write.reserved-frame.release.reserved)} 槽 /
      {number(frame.write.bytes.reserved-frame.release.bytes.reserved)} B、覆盖 −{number(frame.write.written-frame.release.written)} 槽、
      涉及页容量 −{number(frame.write.touched-frame.release.touched)} 槽；
      {frame.cleared>0&&<>清空公共段 {number(frame.cleared)} 槽 / {number(frame.cleared*perSlot)} B；</>}
      {frame.releasedWeights>0&&" 另释放权重 "+number(frame.releasedWeights)+" B；"}
      随后补位 {frame.admitted.join("、")||"无"}，预留 +{number(frame.addedReservation)} 槽。
    </p>}
    {ledger.retained>0&&<p data-testid="kv-retained">活动请求 {ledger.rows.length} · {ledger.rows.length?"已发布公共段包含在当前账单中":"空闲保留公共段"} {number(ledger.retained)} 槽 · {number(ledger.retained*perSlot)} B</p>}
    {failed?.attempt&&failed.before&&<p data-testid="kv-shortage">
      {failed.id}：已写入 {number(frame.start.written)} 槽，已预留 {number(frame.start.reserved)} 槽。
      加入还需 {number(failed.attempt.slots-failed.before.slots)} 槽，差 {number(-failed.attempt.remaining)} B。未写入的预留不可借用。
    </p>}
    <div className="row">{granularity>1&&<>
      <button type="button" disabled={previous===null} onClick={()=>{if(previous!==null){jump(previous,"write");}}}>{title}上次跨页</button>
      <button type="button" data-kv-jump="next-page" disabled={next===null} onClick={()=>{if(next!==null){jump(next,"write");}}}>{title}下次跨页</button>
    </>}
    <button type="button" disabled={!row||row.kind!=="completed"} onClick={()=>{if(row?.kind==="completed"){jump(row.end-1,"write");}}}>{title}选中请求最后写入</button></div>
    <Breakdown ledger={ledger} selected={selected} select={select}/>
  </section>;
}

export function KvCoveragePanel({comparison,step,selected,select,jump,phase,setPhase}:Props){
  const coverage=useMemo(()=>bindKvCoverage(comparison),[comparison]);
  const [open,setOpen]=useState(false);
  const reuse=Boolean(comparison.chunked.reuse);
  const trigger=useRef<HTMLElement>(null);
  useEffect(()=>{setOpen(false);},[comparison]);
  const maximum=Math.max(coverage.whole?.peaks.reserved?.slots??0,coverage.chunked.peaks.reserved?.slots??0);
  const current=coverage.chunked.at(step).start;
  return <details open={open} className="kv-coverage" data-testid="kv-coverage">
    <summary ref={trigger} onClick={e=>{e.preventDefault();setOpen(!open);}} onKeyDown={e=>{
      if(e.key==="Enter"||e.key===" "){e.preventDefault();if(!e.repeat)setOpen(!open);}
    }}>KV 缓存明细 · {reuse?"复用":"分块"}当前预留 {number(current.reserved)} / 写入 {number(current.written)} 槽</summary>
    {open&&<>
      <p>{coverage.rule} · 共用时间轴 0–{comparison.end}、纵轴 0–{maximum} 槽。蓝实线：预留；黄短划：页容量；绿点线：写入。长时间线按步取样，最终数值以表格为准。逻辑覆盖，不是真实页分配或缓存命中。</p>
      <div className="row kv-controls">
        {phases.map(([key,label])=><button type="button" key={key} aria-pressed={phase===key} onClick={()=>setPhase(key)}>{label}</button>)}
        <button type="button" onClick={()=>{setOpen(false);trigger.current?.focus();}}>收起 KV 明细</button>
      </div>
      <p>峰值差（{reuse?"复用减不复用":"分块减整段"}）：预留 {number(coverage.peakDelta("reserved"))} B、页容量 {number(coverage.peakDelta("touched"))} B、写入 {number(coverage.peakDelta("written"))} B。</p>
      <p>同一步开始差：{coverage.whole?number(current.bytes.written-coverage.whole.at(step).start.bytes.written)+" B 写入":"未计算"}。</p>
      <div className="schedule-pair">
        {coverage.whole&&comparison.whole?<Strategy {...{step,selected,select,jump,maximum,phase}}
          side={coverage.whole} run={comparison.whole} title={reuse?"不复用":"整段"} testId={reuse?"cold":"whole"} end={comparison.end} granularity={coverage.granularity} perSlot={coverage.perSlot}/>:
          <section className="schedule-side" data-testid="kv-unavailable">整段不适用；无轨迹或峰值。最小 T = {comparison.wholeUnavailable?.minimum}。</section>}
        <Strategy {...{step,selected,select,jump,maximum,phase}} side={coverage.chunked} run={comparison.chunked} title={reuse?"复用前缀":"分块"} testId={reuse?"warm":"chunked"}
          end={comparison.end} granularity={coverage.granularity} perSlot={coverage.perSlot}/>
      </div>
    </>}
  </details>;
}
