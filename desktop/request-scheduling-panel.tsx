import {SchedulingCards,defaultDevice} from "./scheduling-cards.tsx";
import {firstSchedulingDifference,readSchedulingInput,type SchedulingCheckpoint,type SchedulingInput} from "../src/scheduling-evidence.ts";
import {createSchedulingRecord,reproduceSchedulingRecord,schedulingRecordLimit,schedulingRecordName,type SchedulingRecord} from "../src/scheduling-record.ts";
import {captureSchedulingFacts,deriveSchedulingSource,type SchedulingFacts} from "../src/scheduling-source.ts";
import React,{useEffect,useRef,useState} from "react";
import {compareScheduling,referenceRequests,scheduleAt,waitingIntervals,schedulingRule,schedulingSource,SchedulingInputError,sameArrivalNeighbor,
  type RequestRow,type Schedule,type ScheduleBill,type SchedulingComparison,type SchedulingSource} from "../src/request-scheduling.ts";
import {comparePrefill,comparePrefixReuse,prefixReuseReference,prefixReuseRule,prefillAt,prefillReference,prefillRule,prefillWaits,type PrefillRun,type PrefillComparison} from "../src/prefill-scheduling.ts";
import type {KvObservation} from "../src/kv-coverage.ts";
import {KvCoveragePanel} from "./kv-coverage-panel.tsx";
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
function Side({run,step,end,selected,select,jump}:{run:Schedule;step:number;end:number;selected:string;select:(id:string)=>void;jump:(step:number)=>void}){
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
      {row.kind==="completed"&&<details><summary>该请求的等待区间</summary>{waitingIntervals(run,row.id).map(w=><p key={w.start}>[{w.start}, {w.end}) · {reasons[w.reason]}{w.attempt&&<> · 缺 {n(-w.attempt.remaining)} B · <button type="button" onClick={()=>jump(w.start)}>查看 t = {w.start} 试算</button>{w.before&&<> · 准入前 <Bill bill={w.before}/></>} · 试算后 <Bill bill={w.attempt}/></>}</p>)}</details>}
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

const prefillReasons={parallel:"并发已满",memory:"显存不足",budget:"本步预算用完",whole:"本步无法整段放入",fifo:"等待队列中前一条"} as const;
function PrefillSide({run,step,end,selected,select,jump,comparisonSide}:{run:PrefillRun;step:number;end:number;selected:string;select:(id:string)=>void;jump:(step:number,observation?:KvObservation)=>void;comparisonSide?:"cold"|"warm"}){
  const at=prefillAt(run,step);
  const stats=run.summary;
  const reuse=run.reuse;
  const allocations=at.allocations.map(row=>row.decode?"解码 "+row.id+" "+row.decode:"预填充 "+row.id+" "+row.input);
  const row=run.requests.find(item=>item.id===selected);
  const active=at.active.find(item=>item.id===selected);
  const lookup=reuse?.lookups[selected];
  const firstHit=Object.entries(reuse?.lookups??{}).find(([,entry])=>entry.hit>0);
  const wait=at.waiting.find(item=>item.id===selected);
  const intervals=prefillWaits(run,selected);
  const describe=(item:NonNullable<typeof wait>)=><>{prefillReasons[item.reason]} {item.ahead??""}{reuse&&(item.reason==="budget"||item.reason==="memory")&&<> · 尚未查找前缀</>}{item.neededTokens!==undefined&&
    <> · 需要 {item.neededTokens}，本步还剩 {item.remainingTokens}，差 {item.missingTokens} Token</>}{item.attempt&&<> · 缺 {n(-item.attempt.remaining)} B</>}</>;
  const segment=(from:number,to:number,className:string)=><span className={className}
    style={{left:from===to&&from===end?"calc(100% - 4px)":(100*from/Math.max(1,end))+"%",width:(100*(to-from)/Math.max(1,end))+"%"}}/>;
  return <section className="schedule-side" data-testid={"prefill-"+(comparisonSide??run.strategy)} data-hits={reuse?.hits} data-retained={at.retained??0} data-input={stats.input} data-end={run.end} data-last={stats.last??undefined}
    data-peak={stats.peak?.bill.required??undefined} data-unused={at.unused??undefined} data-allocations={JSON.stringify(at.allocations)}>
    <h3>{comparisonSide==="cold"?"不复用 · 分块":comparisonSide==="warm"?"复用前缀 · 分块":run.strategy==="whole"?"整段预填充":"分块预填充"}</h3>
    <p>最后完成 t = {n(stats.last)} · 处理末边界 {run.end} · 首个输出等待（逻辑步）平均 {n(stats.averageFirst)}、最大 {n(stats.maxFirst)} · 峰值 {n(stats.peak?.bill.required)} B / {n(stats.peak?.bill.slots)} 槽 · 首次 t = {n(stats.peak?.step)}</p>
    <p>最终完成 {stats.completed} · 拒绝 {stats.rejected} · 输入 {stats.input} · 后续解码 {stats.decode} · 总输出 {stats.output} Token · 排队总步 {stats.totalQueue} · 累计未用预算 {stats.unused}</p>
    {comparisonSide==="cold"&&<p>未启用复用 · 实际预填充 {stats.input} Token · 空闲保留 0 B</p>}
    {reuse&&<p data-testid="reuse-summary">计划输入 {reuse.planned} · 实际预填充 {stats.input} · 跳过 {reuse.hits} Token · 总工作 {stats.input+stats.decode} ·
      请求命中 {stats.completed?reuse.hitRequests+" / "+stats.completed:"未计算"} · 输入复用 {reuse.planned?reuse.hits+" / "+reuse.planned:"未计算"} ·
      空闲保留 {n(reuse.idleBytes)} B / {reuse.idleSteps} 步
      {reuse.publication&&<> · <button type="button" onClick={()=>jump(reuse.publication!.step)}>首次发布 · {reuse.publication.id} · t = {reuse.publication.step}</button></>}
      {firstHit&&<> · <button type="button" onClick={()=>{select(firstHit[0]);jump(firstHit[1].step);}}>首次命中 · {firstHit[0]} · t = {firstHit[1].step}</button></>}
      {reuse.publication&&<> · <button type="button" onClick={()=>jump(run.end)}>实验清空 · t = {run.end}</button></>}
    </p>}
    <p data-testid="prefill-step-budget">{at.ended?"已结束，本侧无下一轮分配":<>[t, t+1) · {allocations.join(" · ")||"无输入或解码"} · 未用 {at.unused} / {run.budget}</>}</p>
    <p>截至 t = {step} 已完成 {at.completed}，已拒绝 {at.rejected} · 驻留 {at.active.map(item=>item.id).join("、")||"无"}</p>
    <p><Bill bill={at.bill}/></p>
    <div className="schedule-scroll" tabIndex={0} aria-label={run.strategy==="whole"?"整段请求时间表":"分块请求时间表"}><table>
      <thead><tr><th>请求</th><th>轨迹及状态</th><th>到达</th><th>开始</th><th>首个输出</th><th>完成</th></tr></thead>
      <tbody>{run.requests.map(item=>{
        const ok=item.kind==="completed", current=at.active.find(value=>value.id===item.id);
        const state=step<item.arrivalStep?"未到达":!ok?"拒绝":step>=item.end?"完成":current?.first!==undefined?"解码":current?"预填充":"等待";
        return <tr key={item.id} data-status={state}><th><button type="button" onClick={()=>select(item.id)}
          aria-pressed={selected===item.id}>{item.id}</button></th>
          <td>{state}<div aria-hidden="true" className="schedule-track prefill-track">
            {segment(item.arrivalStep,item.arrivalStep,"arrival-mark")}
            {ok?<>{segment(item.arrivalStep,item.start,"wait-span")}{segment(item.start,item.first,"prefill-span")}
              {segment(item.first,item.end,"decode-span")}{item.first===item.end?segment(item.first,item.first,"first-end-mark"):<>{segment(item.first,item.first,"first-mark")}{segment(item.end,item.end,"end-mark")}</>}</>:segment(item.arrivalStep,item.arrivalStep,"reject-mark")}
          </div></td><td>{item.arrivalStep}</td><td>{ok?item.start:"—"}</td><td>{ok?item.first:"—"}</td><td>{ok?item.end:"—"}</td></tr>;
      })}</tbody>
    </table></div>
    {at.waiting.length>0&&<ul>{at.waiting.map(item=><li key={item.id}>{item.id} · {describe(item)}</li>)}</ul>}
    {row&&<div data-testid="prefill-selected">
      <p>{row.id} · 实际输入 {active?.input??(row.kind==="completed"&&step>=row.end?(lookup?.work??row.inputTokens):0)}/{lookup?.work??row.inputTokens}
        {" "}· 已产生 {active?.output??(row.kind==="completed"&&step>=row.end?row.outputTokens:0)}/{row.outputTokens} · 完整预留计划 {row.inputTokens+row.outputTokens} Token · {run.reservations[row.id]?.slots} 独立槽位</p>
      {lookup&&<p data-testid="reuse-lookup">{step<lookup.step&&<strong>当前步尚未查找前缀。后续结果 · </strong>}首次获配 t = {lookup.step}：
        {lookup.source?<>从 {lookup.source.id} 在边界 {lookup.source.step} 发布的前缀复用 {lookup.hit} 个位置，本请求输入 {row.inputTokens}，仍需处理 {lookup.work}。
          <button type="button" data-testid="reuse-origin" onClick={()=>jump(lookup.source!.step)}>定位 {lookup.source.id} 的发布</button>
          <button type="button" data-testid="reuse-return" onClick={()=>jump(lookup.step)}>返回 {row.id} 的首次获配</button></>:
          lookup.reason==="cold"?"冷启动，尚未发布":lookup.reason==="last-input"?"保留末次输入计算后没有完整可复用页":"不足一整页"}。
      </p>}
      {row.kind==="rejected"?<p>单条显存试算 · 缺 {n(-row.attempt.remaining)} B · <Bill bill={row.attempt}/></p>:
        <p>到达 {row.arrivalStep} / 开始 {row.start} / 首个输出 {row.first} / 完成 {row.end} · 排队 {row.queue} · 预填充跨度 {row.prefill} · 首个输出等待 {row.firstWait} 步
        {step<row.start&&<> · <button type="button" onClick={()=>jump(row.start)}>跳到首次获配</button></>}
        {reuse&&<> · <button type="button" onClick={()=>jump(row.end-1,"write")}>最后写入</button></>}</p>}
      {wait&&<p>{describe(wait)}{wait.before&&<> · 准入前 <Bill bill={wait.before}/></>}{wait.attempt&&<> · 试算后 <Bill bill={wait.attempt}/></>}</p>}
      {intervals.length>0&&<details><summary>该请求的等待区间</summary>{intervals.map(item=><p key={item.start}>[{item.start}, {item.end}) · {describe(item)} · <button type="button" onClick={()=>jump(item.start)}>查看 t = {item.start}</button></p>)}</details>}
    </div>}
    <details open><summary>截至本步的边界变动</summary><ol>{at.events.map((item,i)=><li key={i}>{
      item.kind==="arrival"?item.id+" 到达":item.kind==="first"?item.id+" 首个输出":
      item.kind==="admit"?<>{item.id} 准入 · <Bill bill={item.bill}/></>:
      item.kind==="reject"?<>{item.id} 拒绝 · <Bill bill={item.bill}/></>:
      item.kind==="publish"?<>{item.id} 首次发布 {item.slots} 槽公共段</>:
      item.kind==="lookup"?<>{item.id} 首次查找 · 复用 {item.lookup.hit} · 实际输入 {item.lookup.work}</>:
      item.kind==="clear-prefix"?<>清空公共段 {item.before.slots-item.after.slots} 槽 · 释放 {n(item.before.cache-item.after.cache)} B</>:
      "after" in item?<>{item.ids.join("、")} {item.kind==="complete"?"完成并释放缓存":"释放权重"} · 原 {n(item.before.required)} B → {n(item.after.required)} B</>:null
    }</li>)}</ol></details>
  </section>;
}

function formatEvidence(value:unknown){
  if(value===null||value===undefined)return "无";
  if(typeof value==="number")return n(value);
  return typeof value==="string"?value:JSON.stringify(value);
}
const viewLabel={batch:"批次调度",prefill:"预填充预算",reuse:"前缀复用"} as const;
function byteEvidence(path:string){
  return (path.includes(".shards.")&&/required|remaining|cache|weights|written|gaps|untouched|budget|perSlot/.test(path))||/(?:Bytes|\.bill\.(?:cache|weights|required|remaining)|\.retainedBytes)$/.test(path);
}
function SourceDifferences({saved,current}:{saved:SchedulingFacts;current:SchedulingFacts}){
  const view=(facts:SchedulingFacts)=>{
    const source=deriveSchedulingSource(facts,null);
    return {
      cards:source.cards??[{deviceId:facts.gpu.id,layers:facts.settings.gpuLayers,availableBytes:source.budget}],
      "推理框架":facts.settings.engine,"模型":facts.model,"引擎设备":facts.settings.engineDeviceId,"模型设备":facts.settings.modelDeviceId,
      "上下文":facts.settings.context,"并发":facts.settings.parallel,"正式前缀":source.prefix,
      "卡数":source.cards?.length??1,"GPU":facts.gpu.id,"GPU 容量 B":facts.gpu.capacity,"GPU 预留 B":facts.gpu.reserved,"GPU 其他占用 B":facts.gpu.other,
      "有效 GPU 预算 B":source.budget,"RAM":facts.ram,"显存与内存故障":facts.faults,
      "存储检查":source.scope,"存储资源":facts.storage,"文件证据 B":source.fileBytes,"文件规则":facts.fileProof.rule,"模型目录版本":facts.modelRevision,"KV 布局":facts.kvLayout,
    };
  };
  const {cards:oldCards,...before}=view(saved),{cards:newCards,...after}=view(current);
  const describe=(cards:typeof oldCards)=>new Map(cards.map((c,i)=>[c.deviceId,`第 ${i+1} 位 · ${c.layers} 层 · ${c.availableBytes} B`]));
  const prior=describe(oldCards),next=describe(newCards);
  const removed=oldCards.filter(c=>!next.has(c.deviceId));
  const added=newCards.filter(c=>!prior.has(c.deviceId));
  const changes=(Object.keys(before) as (keyof typeof before)[]).filter(key=>firstSchedulingDifference(before[key],after[key]));
  return <div data-testid="source-card-differences">
    <ul>{oldCards.filter(c=>next.has(c.deviceId)).map(({deviceId:id})=>
      <li key={id}>共同卡 {id}：{prior.get(id)} → {next.get(id)}</li>)}</ul>
    {(removed.length>0||added.length>0)&&<div className="schedule-pair">
      <section>移除（原实验）{removed.map(({deviceId:id})=><p key={id}>{id}：{prior.get(id)}</p>)}</section>
      <section>新增（当前场景）{added.map(({deviceId:id})=><p key={id}>{id}：{next.get(id)}</p>)}</section>
    </div>}
    {changes.length?<ul>{changes.map(key=><li key={key}>{key}：{formatEvidence(before[key])} → {formatEvidence(after[key])}</li>)}</ul>:!removed.length&&!added.length&&oldCards.every(c=>prior.get(c.deviceId)===next.get(c.deviceId))&&<p>原条件与当前已应用来源相同。</p>}
  </div>;
}

export function RequestSchedulingPanel({locateCard,snapshot,scene,workspace,draftPending,openRequest,historyRequest,returnToDeployment,records,schedulingDirty,updateRecords}:{locateCard:(id:string,origin:HTMLElement)=>void;snapshot:WorkspaceSnapshot;scene:"A"|"B";workspace:string;draftPending:boolean;openRequest:number;historyRequest:number;returnToDeployment:(origin:HTMLButtonElement)=>void;records:readonly SchedulingRecord[];schedulingDirty:boolean;updateRecords:(records:readonly SchedulingRecord[])=>void}){

  const entry=useRef<HTMLElement>(null), sequence=useRef(0), visited=useRef(false);
  const [open,setOpen]=useState(false);
  const lastOpenRequest=useRef(openRequest);
  useEffect(()=>{if(lastOpenRequest.current!==openRequest){lastOpenRequest.current=openRequest;setOpen(true);}},[openRequest]);
  const read=()=>{try{return {source:schedulingSource(snapshot),problem:"",revision:snapshot.revision}}catch(error){return {source:null,problem:error instanceof Error?error.message:String(error),revision:snapshot.revision}}};
  const [origin,setOrigin]=useState<{source:SchedulingSource|null;problem:string;revision:number}>(read);
  const [draft,setDraft]=useState<Draft[]>([]);
  const [prefix,setPrefix]=useState(()=>String(origin.source?.prefix??0));
  const [mode,setMode]=useState<"batch"|"prefill">("batch");
  const [budget,setBudget]=useState("4");
  const [prefillView,setPrefillView]=useState<"classic"|"reuse">("classic");
  const [phase,setPhase]=useState<KvObservation>("start");
  const [prefill,setPrefill]=useState<PrefillComparison|null>(null);
  const [comparison,setComparison]=useState<SchedulingComparison|null>(null);
  const [step,setStep]=useState(0),[goto,setGoto]=useState("0"),[selected,setSelected]=useState(""),[error,setError]=useState("");
  const [evaluated,setEvaluated]=useState<{source:SchedulingFacts;input:SchedulingInput}|null>(null);
  const [saveName,setSaveName]=useState<string|null>(null);
  const [device,choose]=useState(""),[historyDevice,chooseHistory]=useState("");
  const [checkpointSide,setCheckpointSide]=useState<"left"|"right">("right");
  const [historySide,setHistorySide]=useState<"left"|"right">("right");
  const [storePoint,setStorePoint]=useState(true);
  const [historyOpen,setHistoryOpen]=useState(false);
  const [recordId,setRecordId]=useState("");
  const [rename,setRename]=useState<string|null>(null);
  const [pendingLoad,setPendingLoad]=useState<{id:string;revision:number;source:SchedulingFacts;input:SchedulingInput;draftSignature:string}|null>(null);
  const [reviewed,setReviewed]=useState<Record<string,ReturnType<typeof reproduceSchedulingRecord>>>({});
  const [historyError,setHistoryError]=useState("");
  const [reviewClosed,setReviewClosed]=useState(false);
  const [historyGoto,setHistoryGoto]=useState("0");
  const reproduceButton=useRef<HTMLButtonElement>(null),loadButton=useRef<HTMLButtonElement>(null),loadConfirmation=useRef<HTMLElement>(null);
  const [historyStep,setHistoryStep]=useState(0),[historySelected,setHistorySelected]=useState(""),[historyPhase,setHistoryPhase]=useState<KvObservation>("start");
  const historyButton=useRef<HTMLButtonElement>(null),saveButton=useRef<HTMLButtonElement>(null);
  const renameButton=useRef<HTMLButtonElement>(null);
  const recordButtons=useRef(new Map<string,HTMLButtonElement>());
  const lastHistoryRequest=useRef(historyRequest);
  useEffect(()=>{
    if(lastHistoryRequest.current===historyRequest)return;
    lastHistoryRequest.current=historyRequest;
    setOpen(true);setHistoryOpen(true);
    requestAnimationFrame(()=>{historyButton.current?.focus();historyButton.current?.scrollIntoView({block:"nearest"});});
  },[historyRequest]);
  const record=records.find(row=>row.id===recordId);
  const review=record&&!reviewClosed?reviewed[record.id]:undefined;
  const liveDraftSignature=JSON.stringify([draft,prefix,budget,mode,prefillView]);
  const stale=origin.revision!==snapshot.revision;

  const timeline=stale?null:(prefill??comparison);
  const observationDevice=timeline?.origin.cards?(device||defaultDevice(timeline,step,selected,checkpointSide)):"";
  function invalidate(){setCheckpointSide("right");choose("");setEvaluated(null);setSaveName(null);setComparison(null);setPrefill(null);setError("");setStep(0);setGoto("0");setPhase("start");}
  function reset(){sequence.current=0;setDraft([]);setBudget("4");setPrefix(String(origin.source?.prefix??0));setSelected("");invalidate();}
  function id(){
    let candidate:string;
    do {
      const index=sequence.current++;
      candidate=String.fromCharCode(65+index%26)+(index>=26?String(Math.floor(index/26)):"");
    } while(draft.some(row=>row.id===candidate));
    return candidate;
  }
  function refresh(){
    const next=read();
    if(!origin.source || prefix===String(origin.source.prefix))setPrefix(String(next.source?.prefix??0));
    setOrigin(next);invalidate();
  }
  function sample(){
    const reuse=mode==="prefill"&&prefillView==="reuse";
    setDraft((mode==="batch"?referenceRequests:reuse?prefixReuseReference:prefillReference).map(summary));
    sequence.current=mode==="batch"?4:3;
    if(mode==="prefill")setBudget("4");
    if(reuse)setPrefix("4");
    setSelected("A");invalidate();
  }
  function edit(id:string,field:keyof Omit<Draft,"id">,value:string){setDraft(draft.map(row=>row.id===id?{...row,[field]:value}:row));invalidate();}
  function jump(value:number, observation:KvObservation="start"){if(!timeline)return;const newStep=Math.max(0,Math.min(value,timeline.end));setStep(newStep);setPhase(observation);setGoto(String(newStep));setError("");}
  function submitJump(){
    if(!timeline)return;
    try{
      const target=parse(goto,"跳转逻辑步");
      if(target>timeline.end)throw new Error("逻辑步超出本次实验范围");
      jump(target);
    }catch(e){setError(e instanceof Error?e.message:String(e));}
  }
  function compare(){
    invalidate();
    if(!origin.source||stale)return;
    try{
      const request=draft.map(row=>({id:row.id,arrivalStep:parse(row.arrivalStep,"到达步",row.id),
        inputTokens:parse(row.inputTokens,"输入 Token",row.id),outputTokens:parse(row.outputTokens,"输出 Token",row.id)}));
      const s=parse(prefix,"公共前缀"), identity={workspace,scene};
      const facts=captureSchedulingFacts(snapshot);
      const input=readSchedulingInput(mode==="prefill"?{view:prefillView==="reuse"?"reuse":"prefill",rows:request,prefix:s,budget:parse(budget,"每步预算 T")}:{view:"batch",rows:request,prefix:s},origin.source);
      if(input.view==="batch")setComparison(compareScheduling(origin.source,input.rows,input.prefix,identity));
      else setPrefill((input.view==="reuse"?comparePrefixReuse:comparePrefill)(origin.source,input.rows,input.budget,input.prefix,identity));
      setEvaluated({source:facts,input});
      if(!draft.some(row=>row.id===selected))setSelected(draft[0]?.id??"");
    }catch(e){setError(e instanceof Error?e.message:String(e));}
  }
  function reportHistory(action:()=>void){
    try{setHistoryError("");action();}catch(error){setHistoryError(error instanceof Error?error.message:String(error));}
  }
  function store(){
    reportHistory(()=>{
      if(!timeline||!evaluated||stale||saveName===null)throw new Error("比较已失效，请重新比较后收录。");
      const name=schedulingRecordName(saveName);
      if(records.some(row=>row.name===name))throw new Error("同名实验已存在，请改名。");
      if(records.length>=schedulingRecordLimit)throw new Error(`已经收录 ${records.length}/${schedulingRecordLimit} 条。删除不需要的记录后再保存。`);
      const checkpoint:SchedulingCheckpoint|null=storePoint&&selected?{...(timeline.origin.cards?{deviceId:observationDevice}:{}),side:checkpointSide,requestId:selected,step,...(evaluated.input.view==="batch"?{}:{phase})}:null;
      const created=createSchedulingRecord({id:crypto.randomUUID(),name,scene,createdAt:new Date().toISOString()},evaluated.source,evaluated.input,checkpoint);
      updateRecords([...records,created]);setSaveName(null);setHistoryOpen(true);setRecordId(created.id);
      requestAnimationFrame(()=>recordButtons.current.get(created.id)?.focus());
    });
  }
  function finishRename(){
    setRename(null);
    setHistoryError("");
    renameButton.current?.focus();
  }
  function remove(row:SchedulingRecord){
    if(!window.confirm(`删除实验「${row.name}」？`))return;
    reportHistory(()=>{
      const index=records.indexOf(row), next=records[index+1]??records[index-1];
      updateRecords(records.filter(item=>item.id!==row.id));
      setReviewed(current=>Object.fromEntries(Object.entries(current).filter(([id])=>id!==row.id)));
      setRecordId(next?.id??"");setRename(null);setPendingLoad(null);
      if(next)restorePoint(next);
      requestAnimationFrame(()=>{(next?recordButtons.current.get(next.id):historyButton.current)?.focus();});
    });
  }
  function inspect(row:SchedulingRecord){
    reportHistory(()=>{
      const result=reproduceSchedulingRecord(row);
      setReviewed(current=>({...current,[row.id]:result}));setReviewClosed(false);
      restorePoint(row,result.run.end);
    });
  }
  function restorePoint(row:SchedulingRecord,end=reviewed[row.id]?.run.end??0){
    const point=row.checkpoint;
    chooseHistory(point?.deviceId??"");
    setHistorySide(point?.side??"right");
    setHistorySelected(point?.requestId??row.input.rows[0].id);
    if(!point||point.step>end)moveHistory(end,0);
    else moveHistory(end,point.step,point.phase);
  }
  function moveHistory(end:number,t:number,at:KvObservation="start"){
    const bounded=Math.max(0,Math.min(t,end));setHistoryStep(bounded);setHistoryGoto(String(bounded));setHistoryPhase(at);
  }
  function previewLoad(row:SchedulingRecord){
    reportHistory(()=>{
      const facts=captureSchedulingFacts(snapshot);
      const input=readSchedulingInput(row.input,deriveSchedulingSource(facts,snapshot.revision));
      setPendingLoad({id:row.id,revision:snapshot.revision,source:facts,input,draftSignature:liveDraftSignature});
      requestAnimationFrame(()=>loadConfirmation.current?.focus());

    });
  }
  function cancelLoad(){setPendingLoad(null);loadButton.current?.focus();}
  function applyLoad(){
    reportHistory(()=>{
      if(!pendingLoad||!record||record.id!==pendingLoad.id)return;
      if(pendingLoad.revision!==snapshot.revision||pendingLoad.draftSignature!==liveDraftSignature){
        cancelLoad();throw new Error("场景、正式来源或临时输入已经变动，请重新预检。");
      }
      const next=read();
      if(!next.source)throw new Error(next.problem);
      const {input}=pendingLoad;
      setOrigin(next);setDraft(input.rows.map(summary));setPrefix(String(input.prefix));
      setMode(input.view==="batch"?"batch":"prefill");setPrefillView(input.view==="reuse"?"reuse":"classic");
      setBudget(input.view==="batch"?"4":String(input.budget));
      sequence.current=0;setSelected("");invalidate();cancelLoad();
    });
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
  return <details open={open} className="divider request-scheduling" data-testid="request-scheduling" data-observation={phase} data-clock={step} data-experiment-budget={budget} data-experiment-prefix={prefix} data-experiment-mode={mode} data-experiment-requests={draft.length} data-prefill-view={prefillView}>
    <summary ref={entry} onClick={e=>{e.preventDefault();toggle();}} onKeyDown={e=>{
      if(e.key==="Enter"||e.key===" "){e.preventDefault();if(!e.repeat)toggle();}
    }}>请求调度 · Simulation</summary>
    <p>场景 {scene} · {mode==="batch"?schedulingRule:prefillView==="reuse"?prefixReuseRule:prefillRule} · 已应用设置；部署草稿不参与。完整预留输入与计划输出，{mode==="batch"?"预填充不计时":"每个区间先分配解码，再处理输入；最后一块完成时给出首个输出"}。示例按当前已应用配置计算；参考值仅对应任务书的 4B、8 GiB 基准。逻辑步不代表真实延迟或吞吐。</p>
    {source&&<p data-testid="schedule-source">{source.cards&&source.cards.length+" 卡 · "}模型 {source.model.id==="lab:moe-mla-4b"?"合成 MoE MLA · 4B":source.model.id+" · "+(source.model.parameters/1e9).toLocaleString("en-US",{maximumFractionDigits:6})+"B"} · {source.engine==="vllm"?"vLLM":"SGLang"} ·
      {source.rule} · {source.cards?"合计可用（不跨卡借用）":"有效显存"} {n(source.budget)} B · 上限 {source.context} Token / {source.parallel} 并发 · 部署前缀 {source.prefix} Token · {source.scope==="memory-only"?"仅核对内存，存储未知":"存储条件已核对"}</p>}
    {draftPending&&<p data-testid="schedule-draft">存在未应用部署草稿。本实验仍使用已应用部署。</p>}
    {source?.cards?.map(c=><details key={c.deviceId}><summary>{c.name} · {c.deviceId} · 层 {c.firstLayer}–{c.lastLayer} · 权重 {n(c.weightBytes)} B · 每槽 {n(c.perSlot)} B · 正式满载余量 {n(c.fullMargin)} B</summary>容量 {n(c.capacityBytes)} B · 预留 {n(c.reservedBytes)} B · 其他 {n(c.otherBytes)} B · 压力 {c.pressureBytes} B · 预算 {n(c.availableBytes)} B · 上限 {n(c.maxSlots)} 槽 / {n(c.pages)} 页 · {c.kBytes===null?"潜在向量 / 位置键":"K / V"} 每页 {n(c.kBytes??c.latentBytes)} / {n(c.vBytes??c.ropeKeyBytes)} B</details>)}
    {source&&!source.cards&&<details><summary>来源账单</summary>GPU {source.device??"未知"} · 总容量 {n(source.gpuCapacity)} B · 预留 {n(source.gpuReserved)} B · 其他占用 {n(source.gpuOther)} B · 生效压力 {n(source.gpuPressure)} B</details>}
    {(stale||origin.problem)&&<p role="status">{stale?"部署来源已变化，旧结果失效；请重新读取。":origin.problem}</p>}
    <div className="row">
      <button type="button" onClick={refresh}>重新读取部署</button><button type="button" data-testid="schedule-locate-deployment" onClick={e=>returnToDeployment(e.currentTarget)}>定位部署设置</button>
      <button type="button" data-testid="schedule-exit" onClick={()=>{reset();setMode("batch");setPrefillView("classic");visited.current=false;setOpen(false);setHistoryOpen(false);setRename(null);setPendingLoad(null);entry.current?.focus();}}>退出并清空实验</button>
    </div>
    <label>对照视角 <select aria-label="对照视角" value={mode} onChange={e=>{setMode(e.target.value==="prefill"?"prefill":"batch");invalidate();}}>
      <option value="batch">批次补位</option><option value="prefill">预填充预算</option></select></label>
    {mode==="prefill"&&<label>每步预算 T <input aria-label="每步预算 T" inputMode="numeric" value={budget}
      onChange={e=>{setBudget(e.target.value);invalidate();}}/></label>}
    {mode==="prefill"&&<label>预填充比较对象 <select aria-label="预填充比较对象" value={prefillView} onChange={e=>{setPrefillView(e.target.value==="reuse"?"reuse":"classic");invalidate();}}>
      <option value="classic">整段与分块</option><option value="reuse">前缀复用对照</option></select></label>}
    {mode==="prefill"&&prefillView==="reuse"&&<p>两侧均用分块预填充，共用相同前缀预留。仅右侧跨请求复用，本次设置不改动正式部署。</p>}
    <label>实验公共前缀 <input aria-label="实验公共前缀" inputMode="numeric" value={prefix} onChange={e=>{setPrefix(e.target.value);invalidate();}}/></label>
    <div className="row">
      <button type="button" disabled={!source||stale} onClick={()=>{setPrefix(String(source?.prefix??0));invalidate();}}>恢复部署前缀</button>
      <button type="button" data-testid="schedule-sample" onClick={sample}>{mode==="batch"?"载入四请求示例":prefillView==="reuse"?"载入重复文档示例":"载入三请求示例"}</button><button type="button" onClick={reset}>重置实验</button>
      <button type="button" disabled={draft.length>=32} onClick={()=>{setDraft([...draft,{id:id(),arrivalStep:"0",inputTokens:"1",outputTokens:"1"}]);invalidate();}}>新增请求</button>
    </div>
    <div className="schedule-scroll" tabIndex={0} aria-label="编辑请求表"><table><thead><tr><th>请求</th>{fields.map(([,label])=><th key={label}>{label}</th>)}<th>编辑</th></tr></thead>
      <tbody>{draft.map((row,i)=><tr key={row.id}><th>{row.id}</th>{fields.map(([field,label])=><td key={field}><input aria-label={row.id+" "+label} inputMode="numeric" value={row[field]} onChange={e=>edit(row.id,field,e.target.value)}/></td>)}
      <td><div className="row"><button type="button" aria-label={"复制 "+row.id} disabled={draft.length>=32} onClick={()=>{const next=[...draft];next.splice(i+1,0,{...row,id:id()});setDraft(next);invalidate();}}>复制</button>
      <button type="button" aria-label={"删除 "+row.id} onClick={()=>{setDraft(draft.filter(r=>r.id!==row.id));invalidate();}}>删除</button>
      {([-1,1] as const).map(dir=><button key={dir} type="button" aria-label={(dir<0?"上移 ":"下移 ")+row.id} disabled={sameArrivalNeighbor(draft,i,dir)<0} onClick={()=>{const other=sameArrivalNeighbor(draft,i,dir);if(other<0)return;const next=[...draft];[next[i],next[other]]=[next[other],next[i]];setDraft(next);invalidate();}}>{dir<0?"↑":"↓"}</button>)}</div></td></tr>)}</tbody></table></div>
    <button type="button" data-testid="schedule-compare" disabled={!source||stale} onClick={compare}>比较调度</button>
    <div className="row">
      {timeline&&evaluated&&<button type="button" ref={saveButton} data-testid="schedule-save-record" onClick={()=>{setStorePoint(Boolean(selected));setSaveName("");setHistoryError("");}}>保存实验</button>}
      <button type="button" ref={historyButton} data-testid="schedule-history" aria-expanded={historyOpen} onClick={()=>{setHistoryOpen(!historyOpen);setPendingLoad(null);setHistoryError("");}}>已保存实验（{records.length}/{schedulingRecordLimit}）</button>
    </div>
    {timeline?.origin.cards&&<p>收录多卡实验后将使用工程 v9，旧版无法打开。请另存保留原件。</p>}
    {saveName!==null&&timeline&&<form aria-label="保存实验" onSubmit={e=>{e.preventDefault();if(!e.nativeEvent.isComposing)store();}} onKeyDown={e=>{if(e.key==="Escape"&&!e.nativeEvent.isComposing){setSaveName(null);saveButton.current?.focus();}}}>
      {evaluated&&<p>来源 {scene} · {viewLabel[evaluated.input.view]} · {evaluated.input.rows.length} 项请求 · 正式前缀 {evaluated.source.settings.sharedPrefixTokens??0} · S = {evaluated.input.prefix}{evaluated.input.view!=="batch"&&` · T = ${evaluated.input.budget}`}{selected&&` · 当前观察 ${selected} / t = ${step} / ${phase}`}</p>}
      <label>实验名称 <input aria-label="实验名称" autoFocus value={saveName} onChange={e=>setSaveName(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"&&e.nativeEvent.isComposing)e.preventDefault();}}/></label>
      <label><input type="checkbox" checked={storePoint} disabled={!selected} onChange={e=>setStorePoint(e.target.checked)}/>随记录保留当前观察点</label>
      {storePoint&&<><label>观察侧 <select aria-label="观察侧" value={checkpointSide} onChange={e=>setCheckpointSide(e.target.value==="left"?"left":"right")}><option value="left">左侧</option><option value="right">右侧</option></select></label>{observationDevice&&<p data-testid="schedule-observation-preview" data-device={observationDevice} data-side={checkpointSide}>将保存观察卡 {observationDevice} · {checkpointSide==="left"?"左侧":"右侧"} · {selected} / t = {step}{evaluated?.input.view!=="batch"&&` / ${phase}`}</p>}</>}
      <button type="submit">收录到工程</button> <button type="button" onClick={()=>{setSaveName(null);saveButton.current?.focus();}}>取消</button>
    </form>}
    {historyError&&<p role="alert">{historyError}</p>}
    {historyOpen&&<section data-testid="schedule-records" tabIndex={-1} onKeyDown={e=>{
      if(e.key==="Escape"&&!e.nativeEvent.isComposing){
        if(pendingLoad)cancelLoad();else if(rename!==null)finishRename();else if(review){setReviewClosed(true);reproduceButton.current?.focus();}else{setHistoryOpen(false);historyButton.current?.focus();}
      }
    }}>
      <h3>工程中的调度实验</h3>
      {schedulingDirty&&<p role="status">实验改动尚未写入文件。</p>}
      {records.length===0?<p>尚未主动收录实验。</p>:<ul>{records.map(row=><li key={row.id}>
        <button type="button" aria-pressed={recordId===row.id} ref={node=>{if(node)recordButtons.current.set(row.id,node);else recordButtons.current.delete(row.id);}} onClick={()=>{setRecordId(row.id);setReviewClosed(false);setRename(null);setPendingLoad(null);setHistoryError("");restorePoint(row);}}>{row.name}</button>
        <small> · 场景 {row.scene} · {new Date(row.createdAt).toLocaleString("zh-CN")} · {viewLabel[row.input.view]} · {row.source.settings.engine} · {row.source.model.id} · {row.input.rows.length} 项 · S = {row.input.prefix}{row.input.view!=="batch"&&` · T = ${row.input.budget}`}</small>
        {" · "}{!reviewed[row.id]?"未复核":reviewed[row.id].difference?"复核不一致":"已复核一致"}
      </li>)}</ul>}
      {record&&<section aria-label="记录详情">
        <h4>{record.name} · 场景 {record.scene}</h4>
        <p>记录来源：{record.source.settings.engine} · {record.source.model.id} · 正式前缀 {record.source.settings.sharedPrefixTokens??0} · 实验 S = {record.input.prefix} · {record.rules.scheduling}</p>
        {record.source.sharding&&<p>历史分片 · {record.source.sharding.pools.map(c=>c.name+" ["+c.deviceId+"] × "+c.layers+" 层").join(" → ")} · 观察卡 {record.checkpoint?.deviceId??"未保存"}</p>}
        <p>核对范围：来源、两侧摘要、逐行结果及已保存观察点。未保存逐步轨迹。</p>
        <details><summary>原始请求队列</summary><ol>{record.input.rows.map(row=><li key={row.id}>{row.id} · 到达 {row.arrivalStep} · 输入 {row.inputTokens} · 输出 {row.outputTokens}</li>)}</ol></details>
        <details><summary>文件中的预期值（不代表已复核）</summary><pre className="schedule-scroll" tabIndex={0}>{JSON.stringify(record.expected,null,2)}</pre></details>
        <div className="row"><button type="button" data-testid="schedule-reproduce" ref={reproduceButton} onClick={()=>inspect(record)}>按原条件复算</button>
          <button type="button" data-testid="schedule-load-record" ref={loadButton} onClick={()=>previewLoad(record)}>载入到当前场景</button>
          <button type="button" ref={renameButton} onClick={()=>{setHistoryError("");setRename(record.name);}}>重命名</button>
          <button type="button" onClick={()=>remove(record)}>删除记录</button></div>
        {rename!==null&&<form aria-label="重命名记录" onSubmit={e=>{e.preventDefault();reportHistory(()=>{
          const name=schedulingRecordName(rename);
          if(records.some(row=>row.id!==record.id&&row.name===name))throw new Error("同名实验已存在，请改名。");
          updateRecords(records.map(row=>row.id===record.id?{...row,name}:row));finishRename();
        });}}><label>新名称 <input autoFocus value={rename} onChange={e=>setRename(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"&&e.nativeEvent.isComposing)e.preventDefault();}}/></label><button>确认改名</button><button type="button" onClick={finishRename}>取消</button></form>}
        {pendingLoad&&<section data-testid="schedule-load-confirm" ref={loadConfirmation} tabIndex={-1}>
          <h5>历史来源与当前已应用来源 · 场景 {scene}</h5>
          <p>确认后只替换调度输入；旧比较清除，必须重新点「比较调度」。未应用的部署草稿不会修改。</p>
          <SourceDifferences saved={record.source} current={pendingLoad.source}/>
          <button type="button" onClick={applyLoad}>确认载入</button> <button type="button" onClick={cancelLoad}>取消替换</button>
        </section>}
        {review&&<section aria-label="按原条件复算" data-testid="schedule-record-review">
          <details><summary>实算证据</summary><pre className="schedule-scroll" tabIndex={0}>{JSON.stringify(review.actual,null,2)}</pre></details>
          <p role="status">{review.difference?"复核不一致":"已复核一致"}</p>
          {review.difference&&<p data-testid="schedule-record-difference">{review.difference.path} · 文件 {formatEvidence(review.difference.file)} → 实算 {formatEvidence(review.difference.actual)}{byteEvidence(review.difference.path)?" B":""}</p>}
          {record.checkpoint&&<button type="button" disabled={record.checkpoint.step>review.run.end} onClick={()=>restorePoint(record,review.run.end)}>回到记录中的观察点</button>}
          <button type="button" onClick={()=>{setReviewClosed(true);reproduceButton.current?.focus();}}>关闭只读复算</button>
          <form aria-label="复算逻辑步跳转" onSubmit={e=>{e.preventDefault();if(e.nativeEvent.isComposing)return;reportHistory(()=>{
            const jump=parse(historyGoto,"复算逻辑步");
            if(jump>review.run.end)throw new Error("逻辑步超出复算范围");
            moveHistory(review.run.end,jump);
          });}}><label>复算跳转 t <input inputMode="numeric" aria-label="复算跳转 t" value={historyGoto} onChange={e=>setHistoryGoto(e.target.value)}/></label><button>跳转到复算逻辑步</button></form>
          <label>复算逻辑步 <input aria-label="复算逻辑步" type="range" min={0} max={review.run.end} value={historyStep} onChange={e=>moveHistory(review.run.end,Number(e.target.value))}/>{historyStep}</label>
          <SchedulingCards select={setHistorySelected} timeline={review.run} step={historyStep} phase={historyPhase} selected={historySelected} device={historyDevice} side={historySide} choose={chooseHistory} jump={t=>moveHistory(review.run.end,t)} onSide={setHistorySide}/>
          {"fixed" in review.run?<div className="schedule-pair">
            {[review.run.fixed,review.run.continuous].map((run,index)=><Side key={run.strategy} run={run} step={Math.min(historyStep,run.end)} end={review.run.end} selected={historySelected} select={id=>{setHistorySide(index===0?"left":"right");chooseHistory("");setHistorySelected(id)}} jump={t=>moveHistory(review.run.end,t)}/>)}
          </div>:<>
            <KvCoveragePanel comparison={review.run} step={historyStep} phase={historyPhase} setPhase={setHistoryPhase} selected={historySelected} select={setHistorySelected} jump={(t,at)=>moveHistory(review.run.end,t,at)}/>
            <div className="schedule-pair">{[review.run.whole,review.run.chunked].map((run,index)=>run?<PrefillSide key={index} run={run} comparisonSide={record.input.view==="reuse"?(index===0?"cold":"warm"):undefined} step={Math.min(historyStep,run.end)} end={review.run.end} selected={historySelected} select={id=>{setHistorySide(index===0?"left":"right");chooseHistory("");setHistorySelected(id)}} jump={(t,at)=>moveHistory(review.run.end,t,at)}/>:<p key={index}>整段策略不适用，最低 T = {"wholeUnavailable" in review.run&&review.run.wholeUnavailable?.minimum}</p>)}</div>
          </>}
        </section>}
      </section>}
    </section>}
    {error&&!stale&&<p role="alert">{error}</p>}
    {timeline&&<SchedulingCards select={setSelected} timeline={timeline} step={step} phase={phase} selected={selected} device={observationDevice} side={checkpointSide} choose={choose} jump={jump} onSide={setCheckpointSide} locate={locateCard}/>}
    {timeline&&<section data-testid={prefill?"prefill-result":"scheduling-result"} data-step={step} data-end={timeline.end}>
      {prefill&&<h3>t = {step} / {timeline.end} · {prefill.chunked.reuse?"复用减不复用":"分块减整段"}：平均首个输出等待 {(prefill.difference.first===null?"未计算":n(prefill.difference.first))} · 完成步 {(prefill.difference.last===null?"未计算":n(prefill.difference.last))} · 峰值 {(prefill.difference.peak===null?"未计算":n(prefill.difference.peak))} B</h3>}
      {comparison&&<h3>t = {step} / {comparison.end} · 连续减固定：完成步 {n(comparison.difference.last)} · 总等待 {n(comparison.difference.totalWait)} · 峰值 {n(comparison.difference.peak)} B</h3>}
      <div className="row schedule-nav">
        <button type="button" onClick={()=>jump(0)} disabled={step===0}>回到开始</button>
        <button type="button" onClick={()=>jump(step-1)} disabled={step===0}>上一步</button>
        <button type="button" onClick={()=>jump(timeline.changes.findLast(x=>x<step)??0)} disabled={step===0}>上个变化</button>
        <button type="button" data-testid="schedule-next" onClick={()=>jump(step+1)} disabled={step===timeline.end}>下一步</button>
        <button type="button" onClick={()=>jump(timeline.changes.find(x=>x>step)??timeline.end)} disabled={step===timeline.end}>下个变化</button>
        <button type="button" onClick={()=>jump(timeline.end)} disabled={step===timeline.end}>到结束</button>
        <form onSubmit={e=>{e.preventDefault();submitJump();}}>
          <input aria-label="逻辑步 t" inputMode="numeric" value={goto} onChange={e=>setGoto(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"&&!e.nativeEvent.isComposing){e.preventDefault();submitJump();}}}/><button>跳转</button>
        </form>
      </div>
      <p>计算来源：{timeline.origin.identity?.scene} · 修订 {timeline.origin.revision} · {timeline.origin.engine} · {timeline.origin.model.id} · 实验 S = {timeline.origin.experimentalPrefix}{prefill&&" · T = "+prefill.budget}</p>
      {comparison&&<><p data-testid="schedule-step-delta" data-remaining-delta={currentDelta}>本步显存余量差（连续减固定）：{n(currentDelta)} B{sameAdmission&&" · 相同：两侧的各请求准入、完成或拒绝均一致。"}</p>
      <div className="schedule-pair"><Side run={comparison.fixed} step={step} end={comparison.end} selected={selected} select={id=>{setCheckpointSide("left");choose("");setSelected(id)}} jump={jump}/><Side run={comparison.continuous} step={step} end={comparison.end} selected={selected} select={id=>{setCheckpointSide("right");choose("");setSelected(id)}} jump={jump}/></div></>}
      {prefill?.chunked.reuse&&<p>G = {prefill.chunked.reuse.granularity} · E = {prefill.chunked.reuse.eligible} 槽 · {prefill.chunked.summary.completed?<>实际预填充差 −{prefill.chunked.reuse.hits} Token；少执行 {prefill.chunked.reuse.hits} 个输入 Token{prefill.difference.last===0&&prefill.chunked.reuse.hits>0?"，但两侧最后完成步相同：减少的工作没有跨过最后一个处理区间":""}</>:"无成功样本，工作差及比例未计算"}。</p>}
      {prefill&&<KvCoveragePanel comparison={prefill} step={step} phase={phase} setPhase={setPhase} selected={selected} select={id=>{choose("");setSelected(id)}} jump={jump}/>}
      {prefill&&<div className="schedule-pair">
        {prefill.whole?<PrefillSide comparisonSide={prefill.chunked.reuse?"cold":undefined} run={prefill.whole} step={step} end={timeline.end} selected={selected} select={id=>{setCheckpointSide("left");choose("");setSelected(id)}} jump={jump}/>:
          <section className="schedule-side" data-testid="prefill-whole-unavailable"><h3>本预算下无法整段运行</h3>
            <p>最小可行 T = {prefill.wholeUnavailable?.minimum}。{prefill.wholeUnavailable?.rows.map(row=>row.id+" 需要 "+row.needed+" Token").join("；")}。</p><p>两侧差值未计算。</p></section>}
        <PrefillSide comparisonSide={prefill.chunked.reuse?"warm":undefined} run={prefill.chunked} step={step} end={timeline.end} selected={selected} select={id=>{setCheckpointSide("right");choose("");setSelected(id)}} jump={jump}/>
      </div>}
    </section>}
  </details>;
}
