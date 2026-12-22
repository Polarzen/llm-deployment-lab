import { useMemo, useRef, useState } from "react";
import { compareReports, hasComparableNumericEvidence, reviewSummaryText } from "../src/report-comparison.ts";
import { poolEvidence, reasonLabels } from "../src/report-pool-evidence.ts";
import { compareMultiGpuReports, isMultiGpuReport, multiGpuComparisonText, type AnyReviewReport } from "../src/multi-gpu-report-comparison.ts";
import type { ReadableReport } from "../src/report-review.ts";

type Side = "left" | "right";
type Reply = {status:"ok";report:AnyReviewReport} | {status:"error";kind:string;field:string;message:string}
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
export function ReportReviewPanel({onClose}: {onClose:()=>void}){
  const [reports,setReports]=useState<{left?:AnyReviewReport;right?:AnyReviewReport}>({});
  const [message,setMessage]=useState("");
  const [pending,setPending]=useState(false);
  const [selected,setSelected]=useState<number>();
  const [selectedMulti,setSelectedMulti]=useState("");
  const [filter,setFilter]=useState<(typeof headings)[number]>("全部取值");
  const [unit,setUnit]=useState<"B"|"MiB">("B");
  const [preview,setPreview]=useState<"md"|"json">();
  const serial=useRef(0), busy=useRef(false);
  const refresh=()=>{setSelected(undefined);setSelectedMulti("");setPreview(undefined);};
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
  async function save(format:"md"|"json"){
    const request=start();
    if(request===null)return;
    setMessage("");
    try{const r=await window.reviewFiles.save(format);if(request===serial.current)
      setMessage(r.status==="saved"?"已保存脱敏差异摘要。":r.message??"");}
    catch{if(request===serial.current)setMessage("保存失败。原报告未改动。");}finally{finish();}
  }
  const legacyReports={left:reports.left&&!isMultiGpuReport(reports.left)?reports.left:undefined,right:reports.right&&!isMultiGpuReport(reports.right)?reports.right:undefined};
  const comparison=useMemo(()=>legacyReports.left&&legacyReports.right?compareReports(legacyReports.left,legacyReports.right):undefined,[reports]);
  const multiComparison=useMemo(()=>reports.left&&reports.right&&(isMultiGpuReport(reports.left)||isMultiGpuReport(reports.right))?compareMultiGpuReports(reports.left,reports.right):undefined,[reports]);
  const multiPreview=useMemo(()=>{if(!multiComparison||!preview)return null;try{return {text:multiGpuComparisonText(multiComparison,preview),error:null}}catch(error){return {text:null,error:error instanceof Error?error.message:"摘要超限"}}},[multiComparison,preview]);
  const rows=comparison?.rows.filter(row=>filter==="全部取值"||
    filter==="共同完成点"&&row.state==="both-executed"||
    filter==="仅一侧"&&(row.state==="left-only"||row.state==="right-only")||
    filter==="无法比较"&&row.state!=="both-executed"||
    filter==="结论变化"&&row.conclusionChange)??[];
  const active=comparison?.rows.find(row=>row.value===selected);
  const show=(v:number|null|undefined)=>v==null?"Unknown":unit==="B"?v.toLocaleString("en-US")+" B":(v/1048576).toFixed(4)+" MiB";
  return <main className="review-page" data-testid="report-review">
    <header className="review-toolbar"><h1>报告复核 · Simulation</h1><button onClick={close}>返回工作区</button></header>
    <p>只读检查报告的声明和模拟字节。无法证明文件来源、真实硬件性能或后端兼容性。</p>
    <section className="review-sides">{(["left","right"] as const).map(side=>{
      const r=reports[side];
      return <article className="panel" key={side} data-testid={"review-"+side}><h2>{sideName[side]}</h2>
        <button disabled={pending} onClick={()=>open(side)} data-testid={"open-"+side}>选择 JSON 报告</button>{" "}
        <button disabled={pending||!r} onClick={()=>clear(side)}>清除此侧</button>
        {r?isMultiGpuReport(r)?<><p>v5 多卡报告 · 结构与规则复核一致 · {r.plan.resourceRule} · {r.plan.kvLayout}</p><p>{r.incomplete?"不完整":"完整"} · {r.status} · {r.stats.completed}/{r.stats.total} · 原场景 {r.plan.scene}</p>
          <details><summary>独立检查与固定条件</summary><pre>{JSON.stringify(r.source,null,2)}</pre><p>基线：{r.extraBaseline?"额外执行":"候选内"}；通过 {r.stats.ready} · 失败 {r.stats.failed} · 拒绝 {r.stats.rejected} · 未运行 {r.stats.notRun}</p><ul>{r.points.map(p=><li key={JSON.stringify(p.coordinate)}>{p.coordinate.context} / {p.coordinate.parallel} / {p.coordinate.layers.join(" / ")} · {p.status}</li>)}</ul><pre>{JSON.stringify(r.contextBounds,null,2)}</pre></details></>:<><p>v{r.version} 结构与已检查项一致 · {r.plan.axis} · {r.plan.resourceRule} · {r.plan.kvLayout}</p>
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
    {multiComparison&&<section className="panel review-comparison" data-testid="multi-gpu-review-comparison">
      <div className="review-toolbar"><button onClick={swap} disabled={pending}>交换左右</button><button onClick={()=>{refresh();setMessage("已重新比较。")}} disabled={pending}>重新比较</button></div>
      <p data-testid="multi-gpu-review-alignment">右减左 · {multiComparison.alignment} · 共同坐标 {multiComparison.common} · 两侧均已执行 {multiComparison.bothExecuted} · 并集 {multiComparison.rows.length}</p>
      {multiComparison.incompatible.length>0&&<p className="warn" data-testid="review-incompatible">不可比：{multiComparison.incompatible.join("、")}。保留各份原值，不强行计算差值。</p>}
      <p>固定条件变化：{multiComparison.changed.join("、")||"未观察到"}；队列对照 {multiComparison.workloadComparable?"同口径":"不可比或未要求"}。</p>
      <details><summary>两份固定条件</summary><pre>{JSON.stringify(multiComparison.fixed,null,2)}</pre></details>
      <div className="review-scroll" tabIndex={0} role="region" aria-label="组合坐标差异表"><table><thead><tr><th>坐标</th><th>覆盖</th><th>左</th><th>右</th><th>逐卡需求差</th><th>逐卡预算差</th><th>逐卡余量差</th></tr></thead><tbody>
      {multiComparison.rows.map(row=>{const key=JSON.stringify(row.coordinate);return <tr key={key}><th><button aria-pressed={selectedMulti===key} onClick={()=>setSelectedMulti(key)}>{row.coordinate.context} / {row.coordinate.parallel} / {row.coordinate.layers.join(" / ")}</button></th><td>{rowLabels[row.state]}</td><td>{row.left?.status??"未采样"}</td><td>{row.right?.status??"未采样"}</td><td>{row.difference?.cards.map(c=>c.deviceId+": "+show(c.demand)).join("；")??"不可比"}</td><td>{row.difference?.cards.map(c=>c.deviceId+": "+show(c.budget)).join("；")??"不可比"}</td><td>{row.difference?.cards.map(c=>c.deviceId+": "+show(c.margin)).join("；")??"不可比"}</td></tr>})}
      </tbody></table></div>
      {selectedMulti&&<details open><summary>选中坐标的绝对量与跨侧差异</summary><pre>{JSON.stringify(multiComparison.rows.find(row=>JSON.stringify(row.coordinate)===selectedMulti),null,2)}</pre></details>}
      <div className="review-toolbar"><button onClick={()=>setPreview("md")}>预览 Markdown 摘要</button><button onClick={()=>setPreview("json")}>预览 JSON 摘要</button></div>
      {preview&&multiPreview&&<section data-testid="review-preview">{multiPreview.error?<p className="warn">{multiPreview.error}</p>:<pre>{multiPreview.text}</pre>}<button disabled={pending||!!multiPreview.error} onClick={()=>save(preview)}>另存 {preview}</button></section>}
    </section>}
    {comparison&&<section className="panel review-comparison">
      <div className="review-toolbar"><button onClick={swap} disabled={pending}>交换左右</button>
        <button disabled={pending} onClick={()=>{refresh();setMessage("已重新比较。");}}>重新比较</button>
        <label>筛选 <select value={filter} onChange={e=>setFilter(headings[e.target.selectedIndex])}>{headings.map(x=><option key={x}>{x}</option>)}</select></label>
        <label>单位 <select value={unit} onChange={e=>setUnit(e.target.selectedIndex?"MiB":"B")}><option>B</option><option>MiB</option></select></label>
      </div>
      <p data-testid="review-alignment">右减左 · {comparison.alignment==="axis-mismatch"?"轴不同，不能对齐":
        comparison.alignment==="no-common-values"?"没有共同取值":"同轴按取值对齐"} · 共同 {comparison.commonValues} ·
        两侧完成 {comparison.comparedValues} · 显示 {rows.length}/{comparison.rows.length}</p>
      {comparison.incompatible&&<p data-testid="review-incompatible">{comparison.incompatible.startsWith("Different model")?"模型架构规则不同":"框架资源规则不同"}，仅并列原始证据，不计算跨规则差值。</p>}
      <p>首次数值差异：{comparison.firstNumericDifference??(comparison.incompatible?"不可比":hasComparableNumericEvidence(comparison)?"可比子集内无":"未计算")}；首次结论变化：{comparison.firstConclusionChange??(comparison.incompatible?"不可比":comparison.comparedValues?"可比子集内无":"未计算")}；
        首次事件差异：{comparison.firstEventDifference??(comparison.incompatible?"不可比":comparison.comparedValues?"可比子集内无":"未计算")}。</p>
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
            onKeyDown={e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();setSelected(row.value);}}}
            onClick={()=>setSelected(row.value)}>{row.value}</button></td><td>{rowLabels[row.state]}</td>
            <td>{row.left?.conclusion??row.left?.status??"未采样"}</td><td>{row.right?.conclusion??row.right?.status??"未采样"}</td>
            <td>{legacyReports.left?show(poolEvidence(legacyReports.left,row.value,"gpu").budgetBytes):show(budget?.left)}</td><td>{legacyReports.right?show(poolEvidence(legacyReports.right,row.value,"gpu").budgetBytes):show(budget?.right)}</td>
            <td>{show(gpu?.fields.find(f=>f.field==="requiredBytes")?.difference)}</td>
            <td>{show(gpu?.fields.find(f=>f.field==="differenceBytes")?.difference)}</td>
            <td>{row.firstEventDifference===null?(comparison.incompatible?"不可比":row.state==="both-executed"?"无可见事件差异":"未计算"):"事件序列第 "+(row.firstEventDifference+1)+" 项"}</td></tr>;
        })}
      </tbody></table></div>
      {active&&<section data-testid="review-detail"><h3>取值 {active.value} · {rowLabels[active.state]}</h3>
        {(["left","right"] as const).map(side=>{
          const report=legacyReports[side];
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
        {active.measured.map(x=>{
          const countUnit = x.name==='declared'||x.name==='eligible'?'Token':x.name==='physicalSlots'||x.name==='savedSlots'?'槽':null;
          const display=(v:number|null)=>countUnit?(v===null?'Unknown':v.toLocaleString('en-US')+' '+countUnit):show(v);
          return <p key={x.name}>{x.name}：{display(x.left)} / {display(x.right)}；右减左 {display(x.difference)}</p>;
        })}
        {active.resources.map(p=><details key={p.name} open={p.name==="gpu"}><summary>{p.name} · {p.cause}</summary>
          {p.fields.map(f=><p key={f.field}>{f.field}：{show(f.left)} / {show(f.right)}；右减左 {show(f.difference)}</p>)}
        </details>)}
      </section>}
      <div className="review-toolbar"><button onClick={()=>setPreview("md")}>预览 Markdown 摘要</button><button onClick={()=>setPreview("json")}>预览 JSON 摘要</button></div>
      {preview&&<section data-testid="review-preview"><pre>{reviewSummaryText(comparison,preview)}</pre>
        <button disabled={pending} onClick={()=>save(preview)}>另存 {preview}</button></section>}
    </section>}
  </main>;
}
