import { MultiGpuSweepPanel } from "./multi-gpu-sweep-panel.tsx";
import { sharedPrefixRule } from "../src/shared-prefix.ts";
import { architectureRules } from "../src/architecture-evidence.ts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Experiment, ScenarioId } from "../src/experiment.ts";
import { axes, parseSweepValues, planRules, projectWriteSchema, readSweepPlan, sourceProjectSchema, sweepPlanText, type SweepAxis } from "../src/sweep-plan.ts";
import { readSweepReport, sweepReportJson, sweepReportMarkdown, type ReportFormat } from "../src/sweep-report.ts";
import { bindSweep, canApplySweepPoint, type SweepPoint, type SweepResults } from "../src/sweep-run.ts";

declare global {interface Window {sweepFiles:{
  open():Promise<string|null>; save(content:string):Promise<string|null>;
  report(format:ReportFormat,content:string):Promise<string|null>;
}}}
type Batch = ReturnType<typeof bindSweep>;
type Ticket = ReturnType<Batch["preview"]>;
const err=(e:unknown)=>e instanceof Error ? e.message : "未知错误";
const resultsText:Record<SweepPoint["conclusion"],string>={
  "modeled-pools-pass":"已建模资源通过","memory-only-pass":"仅内存通过",
  "resource-shortfall":"资源不足","missing-evidence":"证据缺失","device-unavailable":"设备不可用",
  "engine-conflict":"引擎版本冲突","precondition-failed":"配置前置条件未满足",
};
const statusText:Record<SweepResults["status"],string>={
  complete:"完成", cancelled:"已取消 · 不完整", invalidated:"已失效 · 不完整", interrupted:"已中断 · 不完整",
};
const axisText:Record<SweepAxis,string>={context:"上下文",parallel:"并发",gpuLayers:"GPU 卸载层数"};
import planA from "../examples/phase4-a-context.llmplan";
import planB from "../examples/phase4-b-context.llmplan";
import planParallel from "../examples/phase4-b-parallel.llmplan";
import planLayers from "../examples/phase4-a-offload.llmplan";

type SweepPanelProps={project:Experiment;session:number;visible:boolean;includeTrace:boolean;draftPending?:boolean;locateCard?:(id:string,origin?:HTMLElement)=>void};
export function SweepPanel(props:SweepPanelProps){
  const [multi,setMulti]=useState(false);
  return <div className="sweep-mode-container" hidden={!props.visible}><div className="row" aria-label="批量实验模式"><button aria-pressed={!multi} onClick={()=>setMulti(false)}>单变量实验</button><button aria-pressed={multi} onClick={()=>setMulti(true)}>多 GPU 方案对比</button></div><LegacySweepPanel {...props} visible={props.visible&&!multi}/><MultiGpuSweepPanel {...props} visible={props.visible&&multi}/></div>;
}
function LegacySweepPanel({project,session,visible,includeTrace}:SweepPanelProps){
  const [scene,setScene]=useState<ScenarioId>(project.active);
  const [axis,setAxis]=useState<SweepAxis>("context");
  const [values,setValues]=useState("8192, 8472, 8473");
  const [max,setMax]=useState("3");
  const [draft,setDraft]=useState("");
  const [preview,setPreview]=useState<Batch>();
  const [result,setResult]=useState<SweepResults>();
  const [message,setMessage]=useState("");
  const [filePending,setFilePending]=useState(false);
  const fileLock=useRef(false);
  const [selection,setSelection]=useState<number>();
  const [apply,setApply]=useState<Ticket>();
  const [unit,setUnit]=useState<"B"|"MiB">("B");
  const [report,setReport]=useState<ReportFormat>();
  const [progress,setProgress]=useState<{completed:number;total:number;current:number|null}>();
  const busy=useRef<AbortController|null>(null);
  const latest=useRef({project,session,visible});
  latest.current={project,session,visible};
  const viewEpoch=useRef(0);
  useLayoutEffect(()=>{viewEpoch.current++;},[visible,session,project.projectId]);
  useEffect(()=>()=>busy.current?.abort(),[]);
  useEffect(()=>{ if(!visible)busy.current?.abort(); },[visible]);
  const stale=preview ? !preview.isCurrent(project,session) : false;
  const writable = projectWriteSchema(project, includeTrace);
  const boundSchema = sourceProjectSchema(project);
  const requiresSave = project.sourceSchema !== undefined && writable >= 3 && writable > boundSchema;
  const current=scene==="A"?project.a:project.b;
  const switchDraft=(text:string)=>{ preview?.discardPreview();setPreview(undefined);setApply(undefined);setDraft(text);setMessage(""); };
  const loadDraft=(text:string)=>{
    const plan=readSweepPlan(text);
    setScene(plan.scene);setAxis(plan.axis);setValues(plan.values.join(", "));setMax(String(plan.budget.maxPoints));
    switchDraft(text);
  };
  const buildDraft=()=>{
    if(!current){setMessage("选定场景不存在");return;}
    try{
      if(requiresSave) throw new Error("请先保存 / 另存为新版项目，再绑定批量计划");
      const parsed=parseSweepValues(values);
      const plan=readSweepPlan(JSON.stringify({kind:"llmlab-sweep",version:boundSchema===6?4:boundSchema===5?3:boundSchema===4?2:1,projectSchema:boundSchema,scene,
        ...(boundSchema>=5?{architectureRules}:{}),
        ...(boundSchema===6?{sharedPrefixRule,sharedPrefixTokens:current.workspace.snapshot.deployment?.sharedPrefixTokens??0}:{}),
        ...planRules(current.workspace.snapshot),axis,values:parsed,budget:{maxPoints:Number(max)}}));
      switchDraft(sweepPlanText(plan));
    }catch(e){setMessage(err(e))}
  };
  function validate(){
    try{
      const bound=bindSweep(project,draft,session);
      if(result && JSON.stringify(result.baseline)!==JSON.stringify(bound.baseline))
        setMessage("当前固定条件与上一批不同，需重新核对基线");
      else setMessage("校验通过，等待显式运行");
      setPreview(bound);setApply(undefined);setResult(undefined);setReport(undefined);
    }catch(e){setMessage("未执行任何点："+err(e));setPreview(undefined);setApply(undefined);}
  }
  async function run(){
    if(!preview || stale || busy.current)return;
    const active=new AbortController();
    busy.current=active;
    preview.discardPreview();
    setApply(undefined);setMessage("");setSelection(undefined);setResult(undefined);setReport(undefined);
    setProgress({completed:0,total:preview.ordered.length,current:null});
    const origin=viewEpoch.current;
    const sameView=()=>origin===viewEpoch.current&&latest.current.visible;
    const allowed=()=>sameView() && preview.isCurrent(latest.current.project,latest.current.session);
    try{
      const outcome=await preview.run({signal:active.signal,current:allowed,progress:(p)=>{
        if(allowed()&&busy.current===active)setProgress(p);
      }});
      if(busy.current===active && allowed())setResult(outcome);
      else if(sameView())setMessage("工作区已变更，原批次已终止");
    }catch(e){if(sameView())setMessage(err(e))}
    finally {if(busy.current===active){busy.current=null;setProgress(undefined);}}
  }
  async function files(operation:"open"|"save"|"export",format?:ReportFormat){
    if(fileLock.current)return;
    fileLock.current=true;setFilePending(true);setMessage("");
    const origin=viewEpoch.current;
    const sameView=()=>origin===viewEpoch.current&&latest.current.visible;
    try{
      if(operation==="open"){
        const text=await window.sweepFiles.open();
        if(text!==null&&sameView()){loadDraft(text);setMessage("计划已导入，尚未运行");}
      }else if(operation==="save"){
        const name=await window.sweepFiles.save(sweepPlanText(readSweepPlan(draft)));
        if(name&&sameView())setMessage("计划已保存");
      }else if(result && format){
        const name=await window.sweepFiles.report(format,sweepReportJson(result));
        if(name&&sameView())setMessage("报告已导出");
      }
    }catch(e){if(sameView())setMessage(err(e))}
    finally {fileLock.current=false;setFilePending(false);}
  }
  const point=result?.points.find((p):p is SweepPoint=>p.value===selection&&p.status!=="not-run");
  const format=(n:number|null)=>n===null?"Unknown":unit==="B"?n.toLocaleString("en-US")+" B":
    (n/1048576).toLocaleString("en-US",{maximumFractionDigits:6})+" MiB";
  const differences=point&&result ? readSweepReport(sweepReportJson(result)).points.find(p=>p.value===point.value) : undefined;
  const previewText=report&&result?(report==="json"?sweepReportJson(result):sweepReportMarkdown(readSweepReport(sweepReportJson(result)))):null;
  const applyError=preview?.mayApply(project,session);
  return <section className="sweep-layout" data-testid="sweep-panel" hidden={!visible} aria-label="批量实验">
    <h2>批量实验 · Simulation</h2>
    <p>只运行离线资源模拟，不改变源场景。{project.sourceSchema === undefined ? "未保存的新项目" : `来源 v${project.sourceSchema}`}，拟写出 v{writable}。{requiresSave && "请先保存 / 另存为新版项目，再绑定批量计划。"}</p>
    <fieldset disabled={Boolean(progress)||filePending}>
      <legend>生成或导入单变量计划</legend>
      <div className="row">
        <label>来源 <select aria-label="实验来源" value={scene} onChange={e=>{setScene(e.target.value as ScenarioId);switchDraft("");}}>
          <option value="A">场景 A</option>{project.b&&<option value="B">场景 B</option>}</select></label>
        <label>变量 <select aria-label="实验变量" value={axis} onChange={e=>{setAxis(e.target.value as SweepAxis);switchDraft("");}}>
          {axes.map(a=><option key={a} value={a}>{axisText[a]}</option>)}</select></label>
        <label>取值 <input aria-label="实验取值" value={values} onChange={e=>{setValues(e.target.value);switchDraft("");}}/></label>
        <label>点数预算 <input aria-label="点数预算" value={max} type="number" min="1" max="64" onChange={e=>{setMax(e.target.value);switchDraft("");}}/></label>
        <button onClick={buildDraft}>生成计划</button>
        <button onClick={()=>void files("open")}>导入计划</button>
        <button disabled={!draft} onClick={()=>void files("save")}>另存计划</button>
        <label>内置计划 <select aria-label="内置计划" value="" onChange={e=>{const text=[planA,planB,planParallel,planLayers][Number(e.target.value)];if(text)loadDraft(text);}}>
          <option value="">选择 Phase 3 参考场景的计划</option>
          <option value="0">A · 上下文上下界</option><option value="1">B · 上下文上下界</option>
          <option value="2">B · 并发</option><option value="3">A · GPU 卸载层数</option>
        </select></label>
      </div>
      <details open={!preview}><summary>计划 JSON（可选中复制）</summary>
        <textarea aria-label="计划 JSON" data-testid="sweep-draft" rows={8} value={draft} spellCheck={false} onChange={e=>switchDraft(e.target.value)} />
      </details>
      <button disabled={!draft} onClick={validate}>校验与预览</button>
    </fieldset>
    <p role="status" data-testid="sweep-message">{message}</p>
    {preview&&<section data-testid="sweep-preview">
      <p>场景 {preview.plan.scene} · {preview.plan.resourceRule} · {preview.plan.kvLayout} · {axisText[preview.plan.axis]} ·
        {" "+preview.ordered.map(({value})=>value).join("、")} · {preview.ordered.length}/{preview.plan.budget.maxPoints} 点
        {preview.extraBaseline?" · 另复算一次源值":" · 源值已在序列内"}</p>
      <p>{applyError??"此来源可预览并显式应用"}{stale?" · 历史结果":""}</p>
      <details><summary>固定条件与外部占用</summary><pre>{JSON.stringify(preview.baseline,null,2)}</pre></details>
      <button disabled={Boolean(progress)||stale} onClick={()=>void run()}>运行批量实验</button>
      {progress&&<div className="row" data-testid="sweep-progress" data-completed={progress.completed}>
        <progress value={progress.completed} max={progress.total}/>
        <span>{progress.completed}/{progress.total}{progress.current===null?"":" · 正在准备 "+progress.current}</span>
        <button onClick={()=>busy.current?.abort()}>取消批量实验</button>
      </div>}
    </section>}
    {result&&<section data-testid="sweep-results">
      <div className="row"><strong>{statusText[result.status]}{stale||!preview?" · 历史结果":""}</strong>
        <span>{result.points.filter(p=>p.status!=="not-run").length}/{result.points.length} 点</span>
        <label>显示单位 <select value={unit} onChange={e=>setUnit(e.target.value==="MiB"?"MiB":"B")}>
          <option>B</option><option>MiB</option></select></label>
        <button onClick={()=>setReport(report==="json"?undefined:"json")}>预览 JSON 报告</button>
        <button onClick={()=>setReport(report==="md"?undefined:"md")}>预览 Markdown 报告</button>
        <button disabled={filePending} onClick={()=>void files("export","json")}>导出 JSON</button>
        <button disabled={filePending} onClick={()=>void files("export","md")}>导出 Markdown</button>
      </div>
      {result.reason&&<p>{result.reason}</p>}
      <p>已采样最大通过值：{result.sampledMaximum??"未确定"} · 已复核的上下文上限：{result.provenContextMaximum??"未证明"}。不代表真实设备性能。</p>
      <div className="sweep-scroll" tabIndex={0}>
        <table><thead><tr><th scope="col">点</th><th scope="col">范围</th><th scope="col">GPU 需求</th><th scope="col">GPU 差额</th>
        <th scope="col">RAM 需求</th><th scope="col">RAM 差额</th><th scope="col">结论</th><th scope="col">诊断</th></tr></thead><tbody>
        {result.points.map((p)=><tr key={p.value} data-value={p.value}>
          <td><button disabled={p.status==="not-run"} aria-pressed={selection===p.value} onClick={()=>{setSelection(p.value);setApply(undefined);preview?.discardPreview();}}>{p.value}</button></td>
          {p.status==="not-run"?<td colSpan={7}>未运行</td>:<>
            <td>{p.scope==="memory-only"?"仅内存":p.scope==="modeled-pools"?"含存储":"未检查"}</td><td>{format(p.resources.gpu.requiredBytes)}</td><td>{format(p.resources.gpu.differenceBytes)}</td>
            <td>{format(p.resources.ram.requiredBytes)}</td><td>{format(p.resources.ram.differenceBytes)}</td>
            <td className={p.status==="ready"?"pill":"warn"}>{resultsText[p.conclusion]}</td><td>{p.diagnosis.join(" · ")||"无"}</td>
          </>}
        </tr>)}</tbody></table>
      </div>
      {point&&<section data-testid="sweep-point">
        <h3>{point.value} · {resultsText[point.conclusion]}</h3>
        <p>权重 {format(point.weightsBytes)} · K {format(point.kBytes)} · V {format(point.vBytes)} · KV {format(point.kvBytes)} · 文件 {format(point.fileBytes)}</p>
        <div className="sweep-scroll" tabIndex={0}><table aria-label="逐池证据"><thead><tr>
          <th scope="col">池</th><th scope="col">总容量</th><th scope="col">预留</th><th scope="col">其他占用</th>
          <th scope="col">有效压力</th><th scope="col">预算</th><th scope="col">需求</th>
          <th scope="col">实际提交</th><th scope="col">差额</th><th scope="col">备注</th>
        </tr></thead><tbody>{(["gpu","ram","storage"] as const).map(pool=>{
          const r=point.resources[pool];
          return <tr key={pool}><th scope="row">{pool.toUpperCase()}</th><td>{format(r.capacityBytes)}</td>
            <td>{format(r.reservedBytes)}</td><td>{format(r.otherBytes)}</td><td>{format(r.effectivePressureBytes)}</td>
            <td>{format(r.budgetBytes)}</td><td>{format(r.requiredBytes)}</td><td>{format(r.committedBytes)}</td>
            <td>{format(r.differenceBytes)}</td><td>{r.unknown??"已检查"}</td></tr>;
        })}</tbody></table></div>
        {differences?.status!=="not-run"&&differences&&<p>对照源参数：GPU 变化 {format(differences.comparedWithSource.gpuBytes)} · RAM 变化 {format(differences.comparedWithSource.ramBytes)}。首个关键差异：{differences.comparedWithSource.firstDifference??"无或未知"}</p>}
        <details><summary>逻辑事件与计算依据</summary><ol>{point.events.map((e,i)=><li key={i}>{e.stage} · {e.target} · {e.category} · {e.basis}</li>)}</ol></details>
        {!canApplySweepPoint(point)&&<p>本点无法安全应用，请先处理诊断中的配置或证据问题。</p>}
        <button disabled={!preview||result.status!=="complete"||!canApplySweepPoint(point)||Boolean(applyError)}
          onClick={()=>{try{setApply(preview?.preview(project,session,point.value));setMessage("");}catch(e){setMessage(err(e));}}}>预览应用此点</button>
        {apply&&<section data-testid="sweep-apply">
          <p>场景 {result.plan.scene}：{axisText[result.plan.axis]} {apply.oldValue} → {apply.newValue}。确认后保持 idle，不自动运行。</p>
          <p>GPU：{format(apply.baseline?.resources.gpu.requiredBytes??null)} → {format(apply.point.resources.gpu.requiredBytes)}；RAM：
            {format(apply.baseline?.resources.ram.requiredBytes??null)} → {format(apply.point.resources.ram.requiredBytes)}。</p>
          <p>{resultsText[apply.point.conclusion]} · GPU 差额 {format(apply.point.resources.gpu.differenceBytes)}</p>
          <button onClick={()=>{try{preview?.apply(project,session);setApply(undefined);setMessage("已应用单项参数；请手动复跑。旧结果为历史记录。");}catch(e){setApply(undefined);setMessage(err(e));}}}>确认应用此点</button>
          <button onClick={()=>{preview?.discardPreview();setApply(undefined);}}>取消应用</button>
        </section>}
      </section>}
      {previewText&&<pre data-testid="sweep-report">{previewText}</pre>}
    </section>}
  </section>;
}
