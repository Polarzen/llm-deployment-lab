import React,{useRef,useState} from "react";
import {compareScheduling,referenceRequests,scheduleAt,waitingIntervals,schedulingRule,schedulingSource,SchedulingInputError,
  type RequestRow,type Schedule,type ScheduleBill,type SchedulingComparison,type SchedulingSource} from "../src/request-scheduling.ts";
import type {WorkspaceSnapshot} from "../src/workspace.ts";

type Draft = {id:string;arrivalStep:string;inputTokens:string;outputTokens:string};
const fields=[["arrivalStep","到达步"],["inputTokens","输入 Token"],["outputTokens","输出 Token"]] as const;
const reasons={batch:"等待当前批次结束",parallel:"并发已满",memory:"显存不足",fifo:"排在更早请求之后"} as const;
const n=(x:number|null|undefined)=>x==null?"不适用":x.toLocaleString("en-US");
const summary=(row:RequestRow):Draft=>({id:row.id,arrivalStep:String(row.arrivalStep),inputTokens:String(row.inputTokens),outputTokens:String(row.outputTokens)});
function parse(value:string,field:string,id?:string){
  if(!/^\d+$/.test(value)||!Number.isSafeInteger(Number(value)))throw new SchedulingInputError(field,"请输入非负安全整数",id);
  return Number(value);
}
function Bill({bill}:{bill:ScheduleBill}){
  return <span>权重 {n(bill.weights)} B · 缓存 {n(bill.cache)} B · 总需求 {n(bill.required)} B · 余 {n(bill.remaining)} B ·
    逻辑 {n(bill.logical)} Token · 公共 {n(bill.shared)} 槽 · 私有 {n(bill.private)} 槽 · 物理 {n(bill.slots)} 槽 ·
    独立 {n(bill.independent)} 槽 · 填充 {n(bill.padding)} 槽 · 节省 {n(bill.saved)} 槽</span>;
}
function columnState(run:Schedule,step:number,id:string){
  const at=scheduleAt(run,step), row=run.requests.find(row=>row.id===id);
  if(!row||row.arrivalStep>step)return "未到达";
  if(row.kind==="rejected")return "拒绝";
  if(row.end<=step)return "完成";
  if(at.active.some(row=>row.id===id))return "运行";
  return "等待";
}
function Side({run,step,end,selected,select}:{run:Schedule;step:number;end:number;selected:string;select:(id:string)=>void}){
  const at=scheduleAt(run,step), stats=run.summary;
  const row=run.requests.find(item=>item.id===selected);
  const current=at.active.find(item=>item.id===selected);
  const wait=at.waiting.find(item=>item.id===selected);
  return <section className="schedule-side" data-testid={"schedule-"+run.strategy} data-end={run.end} data-last={stats.last??undefined} data-wait={stats.totalWait} data-remaining={at.bill.remaining}
    data-active={at.active.map(row=>row.id).join(",")} data-finished={at.ended}>
    <h3>{run.strategy==="fixed"?"固定批次":"连续批处理"}</h3>
    <p>完成 {stats.completed} · 拒绝 {stats.rejected} · 输出 {stats.output} Token · 最后完成 t = {n(stats.last)} · 处理至 t = {run.end}</p>
    <p>等待 {n(stats.totalWait)} 请求步 · 平均 {n(stats.averageWait)} · 最大 {n(stats.maxWait)} · 峰值 {n(stats.peak?.bill.required)} B（KV {n(stats.peak?.bill.cache)} B），首次 t = {n(stats.peak?.step)}</p>
    <p>{at.ended?"已结束":"活动："+(at.active.map(row=>row.id).join("、")||"无")}</p>
    <p data-testid="schedule-bill"><Bill bill={at.bill}/></p>
    <div className="schedule-scroll" tabIndex={0} aria-label="请求时间表"><table><thead><tr><th>请求</th><th>时间条及当前状态</th><th>到达</th><th>开始</th><th>结束</th><th>等待</th></tr></thead>
    <tbody>{run.requests.map(item=>{
      const state=columnState(run,step,item.id), denominator=Math.max(1,end), ok=item.kind==="completed";
      return <tr key={item.id} data-status={state}><th><button type="button" aria-pressed={selected===item.id} onClick={()=>select(item.id)}>{item.id}</button></th>
        <td><span>{state}</span><div aria-hidden="true" className="schedule-track" style={{backgroundImage:"linear-gradient(90deg,transparent "+(step/denominator*100)+"%,#ffe69c "+(step/denominator*100)+"%, transparent "+(step/denominator*100+0.6)+"%)"}}>
        {ok&&<><i style={{left:(item.arrivalStep/denominator*100)+"%",width:((item.start-item.arrivalStep)/denominator*100)+"%"}}/><b style={{left:(item.start/denominator*100)+"%",width:((item.end-item.start)/denominator*100)+"%"}}/></>}
        </div></td><td>{item.arrivalStep}</td><td>{ok?item.start:"—"}</td><td>{ok?item.end:"—"}</td><td>{ok?item.waited:"—"}</td></tr>;
    })}</tbody></table></div>
    {row&&<div data-testid="schedule-selected"><p>{row.id} · {columnState(run,step,row.id)} · 预留 {row.inputTokens+row.outputTokens} Token · 已完成 {current?current.output:row.kind==="completed"&&step>=row.end?row.outputTokens:0}/{row.outputTokens}</p>
      {row.kind==="rejected"&&<p>单请求超预算，缺 {n(-row.attempt.remaining)} B · <Bill bill={row.attempt}/></p>}
      {row.kind==="completed"&&<p>准入轮次 {row.wave} · 等待 {row.waited} 步</p>}
      {wait&&<p>{reasons[wait.reason]} {wait.ahead?(" · 前一条 "+wait.ahead):""} {wait.attempt&&<>· 再加入 {row.id} 缺 {n(-wait.attempt.remaining)} B · <Bill bill={wait.attempt}/></>}</p>}
      {row.kind==="completed"&&<details><summary>该请求的等待区间</summary>{waitingIntervals(run,row.id).map(w=><p key={w.start}>[{w.start}, {w.end}) · {reasons[w.reason]}{w.attempt&&" · 缺 "+n(-w.attempt.remaining)+" B"}</p>)}</details>}
    </div>}
    {!at.ended&&<p>仍在等待：{at.waiting.map(w=>w.id+" "+reasons[w.reason]+(w.attempt?"，缺 "+n(-w.attempt.remaining)+" B":"")).join("；")||"无"}</p>}
    <details open><summary>此逻辑步的有序变动</summary>
      {at.events.length===0?<p>该步无变动</p>:<ol>{at.events.map((e,i)=><li key={i}>
        {e.kind==="arrival"?e.id+" 到达":e.kind==="admit"?<>{e.id} 本步准入 · <Bill bill={e.bill}/></>:
        e.kind==="reject"?<>{e.id} 单请求超预算 · <Bill bill={e.bill}/></>:
        e.kind==="complete"?<>{e.ids.join("、")} 完成并释放 {n(e.before.cache-e.after.cache)} B · 释放后 <Bill bill={e.after}/></>:
        <>实验结束，释放权重 {n(e.before.weights)} B · 局部占用 {n(e.after.required)} B</>}
      </li>)}</ol>}
    </details>
  </section>;
}

export function RequestSchedulingPanel({snapshot,scene,returnToDeployment}:{snapshot:WorkspaceSnapshot;scene:string;returnToDeployment:()=>void}){
  const entry=useRef<HTMLElement>(null), sequence=useRef(0), visited=useRef(false);
  const [open,setOpen]=useState(false);
  const read=()=>{try{return {source:schedulingSource(snapshot),problem:"",revision:snapshot.revision}}catch(error){return {source:null,problem:error instanceof Error?error.message:String(error),revision:snapshot.revision}}};
  const [origin,setOrigin]=useState<{source:SchedulingSource|null;problem:string;revision:number}>(read);
  const [draft,setDraft]=useState<Draft[]>([]);
  const [prefix,setPrefix]=useState(()=>String(origin.source?.prefix??0));
  const [comparison,setComparison]=useState<SchedulingComparison|null>(null);
  const [step,setStep]=useState(0),[goto,setGoto]=useState("0"),[selected,setSelected]=useState(""),[error,setError]=useState("");
  const stale=origin.revision!==snapshot.revision;
  function invalidate(){setComparison(null);setError("");setStep(0);setGoto("0");}
  function reset(){sequence.current=0;setDraft([]);setPrefix(String(origin.source?.prefix??0));setSelected("");invalidate();}
  function id(){return String.fromCharCode(65+sequence.current++%26)+(sequence.current>26?String(Math.floor((sequence.current-1)/26)):"");}
  function refresh(){
    const next=read();
    if(!origin.source || prefix===String(origin.source.prefix))setPrefix(String(next.source?.prefix??0));
    setOrigin(next);invalidate();
  }
  function sample(){setDraft(referenceRequests.map(summary));sequence.current=4;setSelected("A");invalidate();}
  function edit(id:string,field:keyof Omit<Draft,"id">,value:string){setDraft(draft.map(row=>row.id===id?{...row,[field]:value}:row));invalidate();}
  function jump(value:number){if(!comparison)return;const newStep=Math.max(0,Math.min(value,comparison.end));setStep(newStep);setGoto(String(newStep));setError("");}
  function compare(){
    invalidate();
    if(!origin.source||stale)return;
    try{
      const request=draft.map(row=>({id:row.id,arrivalStep:parse(row.arrivalStep,"到达步",row.id),
        inputTokens:parse(row.inputTokens,"输入 Token",row.id),outputTokens:parse(row.outputTokens,"输出 Token",row.id)}));
      setComparison(compareScheduling(origin.source,request,parse(prefix,"公共前缀")));
      if(!draft.some(row=>row.id===selected))setSelected(draft[0]?.id??"");
    }catch(e){setError(e instanceof Error?e.message:String(e));}
  }
  const source=origin.source;
  const currentDelta=comparison===null?null:scheduleAt(comparison.continuous,step).bill.remaining-scheduleAt(comparison.fixed,step).bill.remaining;
  const sameAdmission=comparison!==null&&comparison.fixed.requests.every((row,i)=>{
    const other=comparison.continuous.requests[i];
    return other?.id===row.id&&(row.kind==="rejected"?other.kind==="rejected":
      other.kind==="completed"&&other.start===row.start&&other.end===row.end);
  });
  function toggle(){
    if(!open&&!visited.current){visited.current=true;refresh();}
    setOpen(!open);
  }
  return <details open={open} className="divider request-scheduling" data-testid="request-scheduling">
    <summary ref={entry} onClick={e=>{e.preventDefault();toggle();}} onKeyDown={e=>{
      if(e.key==="Enter"||e.key===" "){e.preventDefault();if(!e.repeat)toggle();}
    }}>请求调度 · Simulation</summary>
    <p>场景 {scene} · {schedulingRule} · 已应用设置；部署草稿不参与。完整预留输入与计划输出，预填充不计时。示例按当前已应用配置计算；参考值仅对应任务书的 4B、8 GiB 基准。逻辑步不代表真实延迟或吞吐。</p>
    {source&&<p data-testid="schedule-source">模型 {source.model.id==="lab:moe-mla-4b"?"合成 MoE MLA · 4B":source.model.id+" · "+(source.model.parameters/1e9).toLocaleString("en-US",{maximumFractionDigits:6})+"B"} · {source.engine==="vllm"?"vLLM":"SGLang"} ·
      {source.rule} · 有效显存 {n(source.budget)} B · 上限 {source.context} Token / {source.parallel} 并发 · 部署前缀 {source.prefix} Token · {source.scope==="memory-only"?"仅核对内存，存储未知":"存储条件已核对"}</p>}
    {source&&<details><summary>来源账单</summary>GPU {source.device??"未知"} · 总容量 {n(source.gpuCapacity)} B · 预留 {n(source.gpuReserved)} B · 其他占用 {n(source.gpuOther)} B · 生效压力 {n(source.gpuPressure)} B</details>}
    {(stale||origin.problem)&&<p role="status">{stale?"部署来源已变化，旧结果失效；请重新读取。":origin.problem}</p>}
    <div className="row">
      <button type="button" onClick={refresh}>重新读取部署</button><button type="button" onClick={returnToDeployment}>定位部署设置</button>
      <button type="button" onClick={()=>{reset();visited.current=false;setOpen(false);entry.current?.focus();}}>退出并清空实验</button>
    </div>
    <label>实验公共前缀 <input aria-label="实验公共前缀" inputMode="numeric" value={prefix} onChange={e=>{setPrefix(e.target.value);invalidate();}}/></label>
    <div className="row">
      <button type="button" disabled={!source||stale} onClick={()=>{setPrefix(String(source?.prefix??0));invalidate();}}>恢复部署前缀</button>
      <button type="button" onClick={sample}>载入四请求示例</button><button type="button" onClick={reset}>重置实验</button>
      <button type="button" disabled={draft.length>=32} onClick={()=>{setDraft([...draft,{id:id(),arrivalStep:"0",inputTokens:"1",outputTokens:"1"}]);invalidate();}}>新增请求</button>
    </div>
    <div className="schedule-scroll" tabIndex={0} aria-label="编辑请求表"><table><thead><tr><th>请求</th>{fields.map(([,label])=><th key={label}>{label}</th>)}<th>编辑</th></tr></thead>
      <tbody>{draft.map((row,i)=><tr key={row.id}><th>{row.id}</th>{fields.map(([field,label])=><td key={field}><input aria-label={row.id+" "+label} inputMode="numeric" value={row[field]} onChange={e=>edit(row.id,field,e.target.value)}/></td>)}
      <td><div className="row"><button type="button" aria-label={"复制 "+row.id} disabled={draft.length>=32} onClick={()=>{const next=[...draft];next.splice(i+1,0,{...row,id:id()});setDraft(next);invalidate();}}>复制</button>
      <button type="button" aria-label={"删除 "+row.id} onClick={()=>{setDraft(draft.filter(r=>r.id!==row.id));invalidate();}}>删除</button>
      {[-1,1].map(dir=><button key={dir} type="button" aria-label={(dir<0?"上移 ":"下移 ")+row.id} disabled={!draft[i+dir]||draft[i+dir].arrivalStep!==row.arrivalStep} onClick={()=>{const next=[...draft];[next[i],next[i+dir]]=[next[i+dir],next[i]];setDraft(next);invalidate();}}>{dir<0?"↑":"↓"}</button>)}</div></td></tr>)}</tbody></table></div>
    <button type="button" disabled={!source||stale} onClick={compare}>比较调度</button>
    {error&&!stale&&<p role="alert">{error}</p>}
    {comparison&&!stale&&<section data-testid="scheduling-result" data-step={step} data-end={comparison.end}>
      <h3>t = {step} / {comparison.end} · 连续减固定：完成步 {n(comparison.difference.last)} · 总等待 {n(comparison.difference.totalWait)} · 峰值 {n(comparison.difference.peak)} B</h3>
      <div className="row schedule-nav">
        <button type="button" onClick={()=>jump(0)} disabled={step===0}>回到开始</button>
        <button type="button" onClick={()=>jump(step-1)} disabled={step===0}>上一步</button>
        <button type="button" onClick={()=>jump(comparison.changes.findLast(x=>x<step)??0)} disabled={step===0}>上个变化</button>
        <button type="button" onClick={()=>jump(step+1)} disabled={step===comparison.end}>下一步</button>
        <button type="button" onClick={()=>jump(comparison.changes.find(x=>x>step)??comparison.end)} disabled={step===comparison.end}>下个变化</button>
        <button type="button" onClick={()=>jump(comparison.end)} disabled={step===comparison.end}>到结束</button>
        <form onSubmit={e=>{e.preventDefault();try{const target=parse(goto,"跳转逻辑步");if(target>comparison.end)throw new Error("逻辑步超出本次实验范围");jump(target);}catch(e){setError(e instanceof Error?e.message:String(e));}}}>
          <input aria-label="逻辑步 t" inputMode="numeric" value={goto} onChange={e=>setGoto(e.target.value)}/><button>跳转</button>
        </form>
      </div>
      <p data-testid="schedule-step-delta" data-remaining-delta={currentDelta}>本步显存余量差（连续减固定）：{n(currentDelta)} B{sameAdmission&&" · 相同：两侧的各请求准入、完成或拒绝均一致。"}</p>
      <div className="schedule-pair"><Side run={comparison.fixed} step={step} end={comparison.end} selected={selected} select={setSelected}/><Side run={comparison.continuous} step={step} end={comparison.end} selected={selected} select={setSelected}/></div>
    </section>}
  </details>;
}
