import { ClassroomPanel } from "./classroom-panel.tsx";
import { useMemo, useRef, useState } from "react";
import { compareReports, reviewSummaryText, type ReportComparison } from "../src/report-comparison.ts";
import { assessLesson, poolEvidence, reasonLabels } from "../src/classroom-lessons.ts";
import type { ReadableReport } from "../src/report-review.ts";

type Side = "left" | "right";
type Reply = {status:"ok";report:ReadableReport} | {status:"error";kind:string;field:string;message:string}
  | {status:"cancelled"|"stale"};
declare global {
  interface Window {
    reviewFiles: {
      open(side:Side):Promise<Reply>;
      swap():Promise<void>;
      clear(side:Side|"all"):Promise<void>;
      save(format:"json"|"md"):Promise<{status:string;message?:string}>;
    }
  }
}

const sideName = {left:"左侧", right:"右侧"} as const;
const rowLabels: Record<string,string> = {
  "both-executed":"两侧均已运行","left-only":"仅左侧采样","right-only":"仅右侧采样",
  "left-not-run":"左侧未运行","right-not-run":"右侧未运行","both-not-run":"两侧未运行",
};
const headings=["共同完成点","全部取值","仅一侧","无法比较","结论变化"] as const;
const boundLabels: Record<string,string> = {
  "not-proven":"原报告未证明","model-bound":"模型允许上限","adjacent-resource-shortfall":"相邻点资源不足",
};
function Lesson({comparison,row,reports}: {comparison:ReportComparison;row:ReportComparison["rows"][number]|undefined;reports:{left:ReadableReport;right:ReadableReport}}){
  const [lesson,setLesson]=useState(0),[answer,setAnswer]=useState(""),[feedback,setFeedback]=useState("");
  const gpu=row?.resources.find(r=>r.name==="gpu");
  const budget=gpu?.fields.find(f=>f.field==="budgetBytes");
  const need=gpu?.fields.find(f=>f.field==="requiredBytes");
  const margin=gpu?.fields.find(f=>f.field==="differenceBytes");
  const {left,right}=comparison;
  const types = ["gpu-margin","sparse-proof","bound-kind"] as const;
  const assessment = assessLesson(types[lesson], lesson===2 ? null : lesson===1 ? left.bound.sampled : row?.value??null, reports.left, reports.right);
  const key = assessment.ok ? "delta" in assessment.expected ? String(assessment.expected.delta) : sideName[assessment.expected.side] : null;
  const evidence=lesson===0
    ? "右减左：预算 " + (budget?.difference??"Unknown") + " B，需求 " + (need?.difference??"Unknown") +
      " B，余量变化 " + (margin?.difference??"Unknown") + " B。首次数值差异 " +
      (comparison.firstNumericDifference??"无") + "，首次结论变化 " + (comparison.firstConclusionChange??"无") + "。"
    : "左侧采样最大 " + (left.bound.sampled??"Unknown") + "，" + boundLabels[left.bound.evidence] +
      "；右侧采样最大 " + (right.bound.sampled??"Unknown") + "，" + boundLabels[right.bound.evidence] + "。";
  const prompt=["选中共同完成行。填入显存余量变化（右减左，精确字节）。",
    "采样最大值不足以证明上限。哪一侧缺少支持边界的证据？",
    "哪一侧的上下文边界由模型允许值决定？"][lesson];
  return <details data-testid="review-lessons"><summary>教学练习</summary><div className="review-toolbar">
    {["一字节差异","稀疏样本","两类边界"].map((label,i)=><button type="button" key={label} aria-pressed={lesson===i}
      onClick={()=>{setLesson(i);setAnswer("");setFeedback("");}}>{label}</button>)}</div>
    <p>{prompt}</p>{!assessment.ok&&<p role="status">{assessment.reason}</p>}<label>答案 <input aria-label="练习答案" value={answer} maxLength={40} onChange={e=>{setAnswer(e.target.value);setFeedback("");}}/></label>{" "}
    <button disabled={!assessment.ok} onClick={()=>setFeedback(key===null?"当前报告或所选行没有此题所需证据。":answer.trim()===key?"正确。 "+evidence:"再看左右原值和证据类型。 "+evidence)}>检查答案</button>{" "}
    <button disabled={!assessment.ok} onClick={()=>setFeedback(key===null?"当前报告或所选行没有此题所需证据。":"答案："+key+"。 "+evidence)}>查看答案</button>
    <p role="status" data-testid="review-feedback">{feedback}</p>
  </details>;
}

export function ReportReviewPanel({onClose}: {onClose:()=>void}){
  const [reports,setReports]=useState<{left?:ReadableReport;right?:ReadableReport}>({});
  const [mode,setMode]=useState<"review"|"teacher"|"student">("review");
  const [reportRevision,setReportRevision]=useState(0);
  const [message,setMessage]=useState("");
  const [pending,setPending]=useState(false);
  const [selected,setSelected]=useState<number>();
  const [filter,setFilter]=useState<(typeof headings)[number]>("全部取值");
  const [unit,setUnit]=useState<"B"|"MiB">("B");
  const [preview,setPreview]=useState<"md"|"json">();
  const [generation,setGeneration]=useState(0);
  const serial=useRef(0), busy=useRef(false);
  const refresh=()=>{setSelected(undefined);setPreview(undefined);setGeneration(n=>n+1);setReportRevision(n=>n+1);};
  const start=()=>{if(busy.current)return null;busy.current=true;setPending(true);return ++serial.current;};
  const finish=()=>{busy.current=false;setPending(false);};
  async function open(side:Side){
    const request=start();
    if(request===null)return;
    setMessage("");
    try{
      const r=await window.reviewFiles.open(side);
      if(request!==serial.current)return;
      if(r.status==="ok"){setReports(prev=>({...prev,[side]:r.report}));refresh();}
      if(r.status==="error")setMessage(sideName[side]+"："+r.kind+" · "+r.field+" · "+r.message+" 本次替换失败，仍保留原报告。");
    }catch{if(request===serial.current)setMessage(sideName[side]+"：无法打开。本次替换失败，仍保留原报告。");}
    finally{finish();}
  }
  async function clear(side:Side){
    const request=start();
    if(request===null)return;
    try{await window.reviewFiles.clear(side);if(request===serial.current){
      setReports(prev=>({...prev,[side]:undefined}));setMessage("");refresh();
    }}catch{setMessage("无法清除报告。");}finally{finish();}
  }
  async function swap(){
    const request=start();
    if(request===null)return;
    try{await window.reviewFiles.swap();if(request===serial.current){
      setReports(prev=>({left:prev.right,right:prev.left}));refresh();setMessage("");
    }}catch{setMessage("无法交换报告。");}finally{finish();}
  }
  async function close(){
    const request=++serial.current;
    try{await window.reviewFiles.clear("all");if(request===serial.current)onClose();}
    catch{setMessage("无法清除报告会话。");}
  }
  async function changeMode(next:typeof mode,reuse=false){
    if(next===mode)return;
    try{
      if(next==="student"&&!reuse){
        ++serial.current;
        await window.reviewFiles.clear("all");
        setReports({});refresh();
      }else await window.classroomFiles.clear();
      setMode(next);setSelected(undefined);
    }catch{setMessage("无法切换课堂状态。");}
  }
  function locate(value:number){
    setFilter("全部取值");setSelected(value);
  }
  async function save(format:"md"|"json"){
    const request=start();
    if(request===null)return;
    setMessage("");
    try{const r=await window.reviewFiles.save(format);if(request===serial.current)
      setMessage(r.status==="saved"?"已保存脱敏差异摘要。":r.message??"");}
    catch{if(request===serial.current)setMessage("保存失败。原报告未改动。");}finally{finish();}
  }
  const comparison=useMemo(()=>reports.left&&reports.right?compareReports(reports.left,reports.right):undefined,[reports]);
  const rows=comparison?.rows.filter(row=>filter==="全部取值"||
    filter==="共同完成点"&&row.state==="both-executed"||
    filter==="仅一侧"&&(row.state==="left-only"||row.state==="right-only")||
    filter==="无法比较"&&row.state!=="both-executed"||
    filter==="结论变化"&&row.conclusionChange)??[];
  const active=comparison?.rows.find(row=>row.value===selected);
  const show=(v:number|null|undefined)=>v==null?"Unknown":unit==="B"?v.toLocaleString("en-US")+" B":(v/1048576).toFixed(4)+" MiB";
  return <main className="review-page" data-testid="report-review">
    <header className="review-toolbar"><h1>报告复核 · Simulation</h1><button onClick={close}>返回工作区</button></header>
    <nav className="review-toolbar" aria-label="复核模式">
      <button data-testid="mode-review" aria-pressed={mode==="review"} onClick={()=>changeMode("review")}>普通复核</button>
      <button data-testid="mode-teacher" aria-pressed={mode==="teacher"} onClick={()=>changeMode("teacher")}>制作课堂练习</button>
      <button data-testid="mode-student" aria-pressed={mode==="student"} onClick={()=>changeMode("student")}>打开课堂练习</button>
      {mode!=="student"&&reports.left&&reports.right&&<button data-testid="mode-student-reuse" onClick={()=>void changeMode("student",true)}>使用已打开的两份报告进入课堂</button>}
    </nav>
    <p>只读检查报告的声明和模拟字节。无法证明文件来源、真实硬件性能或后端兼容性。</p>
    <section className="review-sides">{(["left","right"] as const).map(side=>{
      const r=reports[side];
      return <article className="panel" key={side} data-testid={"review-"+side}><h2>{sideName[side]}</h2>
        <button disabled={pending} onClick={()=>open(side)} data-testid={"open-"+side}>选择 JSON 报告</button>{" "}
        <button disabled={pending||!r} onClick={()=>clear(side)}>清除此侧</button>
        {r?<><p>v1 结构与已检查项一致 · {r.plan.axis} · {r.plan.resourceRule} · {r.plan.kvLayout}</p>
          <p>{r.incomplete?"不完整":"完整"} · {r.status} · {r.completedPoints}/{r.pointCount} · 原场景 {r.plan.scene}</p>
          <p>采样最大值：{r.sampledMaximum??"Unknown"}；报告上限：{r.provenContextMaximum??"原报告未证明"}；
            模型允许上限：{r.baseline.model?.geometry.maxContext??"Unknown"}。</p>
          <details><summary>独立检查与固定条件</summary><p>项目 v{r.plan.projectSchema}；源轴取值 {r.baseline.settings[r.plan.axis]}；
            {r.extraBaseline?"另有独立基准":"源值包含在计划中"}；上限预算 {r.plan.budget.maxPoints} 点。</p>
            <p>引擎 {r.baseline.settings.engine} {r.baseline.settings.engineVersion}；精度 {r.baseline.settings.precision}；
              已声明设备 {r.baseline.devices.length}、拓扑 {r.baseline.topology.length}、占用 {r.baseline.externalReservations.length}、故障 {r.baseline.faults.length}。</p>
            <ul>{r.points.map(p=><li key={p.value}>{p.value} · {p.status} {p.status!=="not-run"&&p.conclusion}</li>)}</ul>
          </details></>:<p>未选择报告。</p>}
      </article>;
    })}</section>
    <p role="status" data-testid="review-message">{message}</p>
    {mode!=="review"&&<ClassroomPanel key={mode+reportRevision} reports={reports} mode={mode} selection={selected} locate={locate} swap={()=>void swap()}/>}
    {comparison&&<section className="panel review-comparison">
      <div className="review-toolbar"><button onClick={swap} disabled={pending}>交换左右</button>
        <button disabled={pending} onClick={()=>{refresh();setMessage("已重新比较。");}}>重新比较</button>
        <label>筛选 <select value={filter} onChange={e=>setFilter(headings[e.target.selectedIndex])}>{headings.map(x=><option key={x}>{x}</option>)}</select></label>
        <label>单位 <select value={unit} onChange={e=>setUnit(e.target.selectedIndex?"MiB":"B")}><option>B</option><option>MiB</option></select></label>
      </div>
      <p data-testid="review-alignment">右减左 · {comparison.alignment==="axis-mismatch"?"轴不同，不能对齐":
        comparison.alignment==="no-common-values"?"没有共同取值":"同轴按取值对齐"} · 共同 {comparison.commonValues} ·
        两侧完成 {comparison.comparedValues} · 显示 {rows.length}/{comparison.rows.length}</p>
      <p>首次数值差异：{comparison.firstNumericDifference??"可比子集内无"}；首次结论变化：{comparison.firstConclusionChange??"可比子集内无"}；
        首次事件差异：{comparison.firstEventDifference??"可比子集内无"}。</p>
      <details data-testid="review-conditions"><summary>固定条件与比较口径</summary>
        <p>变化分组：{comparison.conditions.changed.join("、")||"未观察到"}。</p>
        <p>{comparison.conditions.uniqueAttributionNotGuaranteed?"别名或元数据不足以确认唯一身份或唯一原因。":"别名仅在单份报告内有效；两侧条件仍只是报告声明。"}</p>
        <div className="review-sides"><pre>{JSON.stringify(comparison.conditions.left,null,2)}</pre><pre>{JSON.stringify(comparison.conditions.right,null,2)}</pre></div>
      </details>
      <div className="review-scroll" tabIndex={0} aria-label="差异表滚动区域" data-testid="review-scroll"><table><thead><tr>
        <th>取值</th><th>覆盖</th><th>左侧结论</th><th>右侧结论</th><th>左侧显存预算</th><th>右侧显存预算</th>
        <th>需求差</th><th>余量差</th><th>证据</th></tr></thead><tbody>
        {rows.map(row=>{
          const gpu=row.resources.find(p=>p.name==="gpu"),budget=gpu?.fields.find(f=>f.field==="budgetBytes");
          return <tr key={row.value}><td><button aria-pressed={selected===row.value} data-testid={"review-row-"+row.value}
            onKeyDown={e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();setSelected(row.value);setGeneration(n=>n+1);}}}
            onClick={()=>{setSelected(row.value);setGeneration(n=>n+1);}}>{row.value}</button></td><td>{rowLabels[row.state]}</td>
            <td>{row.left?.conclusion??row.left?.status??"未采样"}</td><td>{row.right?.conclusion??row.right?.status??"未采样"}</td>
            <td>{reports.left?show(poolEvidence(reports.left,row.value,"gpu").budgetBytes):show(budget?.left)}</td><td>{reports.right?show(poolEvidence(reports.right,row.value,"gpu").budgetBytes):show(budget?.right)}</td>
            <td>{show(gpu?.fields.find(f=>f.field==="requiredBytes")?.difference)}</td>
            <td>{show(gpu?.fields.find(f=>f.field==="differenceBytes")?.difference)}</td>
            <td>{row.firstEventDifference===null?"无可见事件差异":"事件序列第 "+(row.firstEventDifference+1)+" 项"}</td></tr>;
        })}
      </tbody></table></div>
      {active&&<section data-testid="review-detail"><h3>取值 {active.value} · {rowLabels[active.state]}</h3>
        {(["left","right"] as const).map(side=>{
          const report=reports[side];
          if(!report)return null;
          const row=report.points.find(p=>p.value===active.value);
          const facts=(["gpu","ram","storage"] as const).map(pool=>poolEvidence(report,active.value,pool));
          return <section key={side} data-testid={"review-absolute-"+side}>
            <h4>{sideName[side]}绝对值</h4>
            {facts.map(f=><p key={f.pool}>{f.pool}：预算 {show(f.budgetBytes)} · 需求 {show(f.requiredBytes)} · 余量 {show(f.differenceBytes)} · {f.reason?reasonLabels[f.reason]:f.scope}</p>)}
            {row&&row.status!=="not-run"&&<details><summary>{sideName[side]}逻辑事件与源内对照</summary>
            <p>范围：{row.scope} · 结论：{row.conclusion}。</p>
            <p>源内显存需求变化：{show(row.comparedWithSource.gpuBytes)}；此数值仅相对同份报告的源点。</p>
            <ol>{row.events.map((event,i)=><li key={i}>{event.stage} · {event.category} · {event.target}</li>)}</ol>
          </details>}
          </section>;
        })}
        {active.state!=="both-executed"&&<p>另一侧未采样或未运行，跨侧差值不可计算。</p>}
        {active.measured.map(x=><p key={x.name}>{x.name}：{show(x.left)} / {show(x.right)}；右减左 {show(x.difference)}</p>)}
        {active.resources.map(p=><details key={p.name} open={p.name==="gpu"}><summary>{p.name} · {p.cause}</summary>
          {p.fields.map(f=><p key={f.field}>{f.field}：{show(f.left)} / {show(f.right)}；右减左 {show(f.difference)}</p>)}
        </details>)}
      </section>}
      {mode==="review"&&reports.left&&reports.right&&<Lesson key={generation} comparison={comparison} row={active} reports={{left:reports.left,right:reports.right}}/>}
      <div className="review-toolbar"><button onClick={()=>setPreview("md")}>预览 Markdown 摘要</button><button onClick={()=>setPreview("json")}>预览 JSON 摘要</button></div>
      {preview&&<section data-testid="review-preview"><pre>{reviewSummaryText(comparison,preview)}</pre>
        <button disabled={pending} onClick={()=>save(preview)}>另存 {preview}</button></section>}
    </section>}
  </main>;
}
