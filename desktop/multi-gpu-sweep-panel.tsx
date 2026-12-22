import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { architectureRules } from "../src/architecture-evidence.ts";
import type { Experiment, ScenarioId } from "../src/experiment.ts";
import { gpuPlacementRule } from "../src/gpu-sharding.ts";
import { compareMultiGpuPoints, completedPoint, filterMultiGpuPoints, rankMultiGpuSweep, rankMultiGpuWorkload, sampledContextBoundaries } from "../src/multi-gpu-sweep-analysis.ts";
import { coordinateKey, multiGpuWorkloadRules, proportionalLayers, readMultiGpuSweepPlan, type MultiGpuSweepPlan, type SweepCoordinate } from "../src/multi-gpu-sweep-plan.ts";
import { bindMultiGpuSweep, type MultiGpuPoint, type MultiGpuSweepResults } from "../src/multi-gpu-sweep-run.ts";
import { multiGpuReportJson } from "../src/multi-gpu-sweep-report.ts";
import type { SchedulingInput } from "../src/scheduling-evidence.ts";
import { sharedPrefixRule } from "../src/shared-prefix.ts";
import { planRules } from "../src/sweep-plan.ts";

type Batch=ReturnType<typeof bindMultiGpuSweep>;
type Ticket=ReturnType<Batch["preview"]>;
type Props={project:Experiment;session:number;visible:boolean;draftPending?:boolean;locateCard?:(id:string,origin?:HTMLElement)=>void};
const err=(error:unknown)=>error instanceof Error?error.message:"未知错误";
const caption=(c:SweepCoordinate)=>`C=${c.context} · P=${c.parallel} · ${c.layers.join(" / ")}`;
const bytes=(n:number|null|undefined)=>n==null?"Unknown":n.toLocaleString("en-US")+" B";
const stateText={ready:"通过",failed:"失败",rejected:"拒绝","not-run":"未运行"};
function numbers(text:string,label:string){
  const items=text.trim().split(/[\s,，/]+/).filter(Boolean);
  if(!items.length||items.some(v=>!/^\d+$/.test(v)||!Number.isSafeInteger(Number(v))||Number(v)<1))throw new Error(label+"：请输入正安全整数");
  return items.map(Number);
}
function statusLabel(p:MultiGpuPoint){
  return !completedPoint(p)?stateText[p.status]:p.scope==="memory-only"&&p.status==="ready"?"仅内存通过":stateText[p.status];
}
function scopeLabel(p:MultiGpuPoint){
  if(!completedPoint(p))return "未运行";
  return p.scope==="modeled-pools"?"已建模全部资源":p.scope==="memory-only"?"仅内存":"未检查";
}
function shortageLabel(p:MultiGpuPoint){
  if(!completedPoint(p))return "未运行";
  if(p.scope==="not-checked"||!p.cards.length)return "未检查 · Unknown";
  const insufficient=p.cards.filter(c=>c.marginBytes!==null&&c.marginBytes<0).map(c=>c.deviceId);
  const unknown=p.cards.filter(c=>c.availableBytes===null||c.marginBytes===null).map(c=>c.deviceId);
  return [insufficient.length?"不足："+insufficient.join("、"):"",unknown.length?"未知："+unknown.join("、")+" · Unknown":""].filter(Boolean).join("；")||"无";
}
function minimum(p:MultiGpuPoint){
  if(!completedPoint(p)||!p.cards.length||p.cards.some(c=>c.marginBytes===null))return null;
  return Math.min(...p.cards.map(c=>c.marginBytes??0));
}
function peak(p:MultiGpuPoint){
  if(!completedPoint(p)||!p.cards.length||p.cards.some(c=>c.availableBytes===null||c.availableBytes<=0))return "Unknown";
  const cmp=(a:typeof p.cards[number],b:typeof p.cards[number])=>BigInt(a.requiredBytes)*BigInt(b.availableBytes??1)-BigInt(b.requiredBytes)*BigInt(a.availableBytes??1);
  const largest=p.cards.reduce((a,b)=>cmp(a,b)>=0n?a:b);
  return (100*largest.requiredBytes/(largest.availableBytes??1)).toFixed(4)+"% · "+p.cards.filter(c=>cmp(c,largest)===0n).map(c=>c.deviceId).join("、");
}
function marginLabel(p:MultiGpuPoint){
  const value=minimum(p);
  return value===null?"Unknown":bytes(value)+" · "+(completedPoint(p)?p.cards.filter(c=>c.marginBytes===value).map(c=>c.deviceId).join("、"):"");
}
function marginFor(p:MultiGpuPoint,sort:string){
  if(sort==="margin")return minimum(p);
  return completedPoint(p)?p.cards.find(c=>c.deviceId===sort)?.marginBytes??null:null;
}
export function MultiGpuSweepPanel({project,session,visible,draftPending,locateCard}:Props){
  const [scene,setScene]=useState<ScenarioId>(project.active);
  const state=(scene==="A"?project.a:project.b)?.workspace.snapshot;
  const deployment=state?.deployment;
  const ids=deployment?.gpuPlacement?.shards.map(r=>r.deviceId)??[];
  const layers=deployment?.gpuLayers??0;
  const [contexts,setContexts]=useState("");
  const [parallels,setParallels]=useState("");
  const [splits,setSplits]=useState<string[]>([]);
  const [ratio,setRatio]=useState("");
  const [budget,setBudget]=useState("64");
  const [workload,setWorkload]=useState<SchedulingInput|null>(null);
  const [record,setRecord]=useState("");
  const [draft,setDraft]=useState("");
  const [bound,setBound]=useState<Batch>();
  const [result,setResult]=useState<MultiGpuSweepResults>();
  const [progress,setProgress]=useState<{completed:number;total:number;current:SweepCoordinate|null;extra:boolean}>();
  const [message,setMessage]=useState("");
  const [selection,setSelection]=useState("");
  const [left,setLeft]=useState("");
  const [right,setRight]=useState("");
  const [ticket,setTicket]=useState<Ticket>();
  const [minC,setMinC]=useState("");
  const [minP,setMinP]=useState("");
  const [pass,setPass]=useState(false);
  const [queue,setQueue]=useState<""|"left"|"right">("");
  const [sort,setSort]=useState("coordinate");
  const [scope,setScope]=useState<""|"modeled-pools"|"memory-only"|"not-checked">("");
  const [filePending,setFilePending]=useState(false);
  const controller=useRef<AbortController|null>(null);
  const applyButton=useRef<HTMLButtonElement>(null),confirmButton=useRef<HTMLButtonElement>(null);
  const fileLock=useRef(false);
  const latest=useRef({project,session,visible,draftPending});
  latest.current={project,session,visible,draftPending};
  const epoch=useRef(0);
  useLayoutEffect(()=>{epoch.current++;if(!visible)controller.current?.abort()},[project.projectId,session,visible]);
  useLayoutEffect(()=>{controller.current?.abort();bound?.discardPreview();setScene(project.active);setImportedIdentity(null);setBound(undefined);setResult(undefined);setTicket(undefined);setDraft("");setSelection("");setLeft("");setRight("");setContexts("");setParallels("");setSplits([]);setWorkload(null);setRecord("");setMessage("");},[project.projectId,session]);
  useEffect(()=>()=>controller.current?.abort(),[]);
  const reset=()=>{
    bound?.discardPreview();setBound(undefined);setTicket(undefined);setResult(undefined);setDraft("");setSelection("");setLeft("");setRight("");setMessage("");
  };
  function readSource(){
    reset();
    if(!deployment||ids.length<2){setContexts("");setParallels("");setSplits([]);setMessage("请先在部署配置中应用 2–4 张 GPU 的正式分片");return}
    setContexts(String(deployment.context));setParallels(String(deployment.parallel));
    setSplits([deployment.gpuPlacement!.shards.map(r=>r.layers).join(" / ")]);
    setRatio(ids.map(()=>1).join(" / "));setWorkload(null);setRecord("");setMessage("已读取正式条件，尚未执行");
  }
  function addSplit(row:number[]){
    if(row.length!==ids.length||row.some(n=>n<1)||row.reduce((a,b)=>a+b,0)!==layers)throw new Error("层向量必须与正式卡序等长且合计为总卸载层数");
    if(splits.some(s=>JSON.stringify(numbers(s,"分片"))===JSON.stringify(row)))throw new Error("重复分片向量");
    reset();setSplits([...splits,row.join(" / ")]);
  }
  function construct(){
    if(!state||!deployment)throw new Error("目标场景不存在或无正式部署");
    const budgetValues=numbers(budget,"预算");if(budgetValues.length!==1)throw new Error("预算必须为一个整数");
    const input={kind:"llmlab-sweep",version:5,projectSchema:8,scene,
      ...planRules(state),architectureRules,sharedPrefixRule,sharedPrefixTokens:deployment.sharedPrefixTokens??0,
      placementRule:gpuPlacementRule,deviceIds:ids,gpuLayers:layers,
      grid:{contexts:numbers(contexts,"上下文"),parallels:numbers(parallels,"并发"),layerSplits:splits.map((s,i)=>numbers(s,"分片 "+(i+1)))},
      workload,...(workload?{workloadRules:multiGpuWorkloadRules(workload.view,planRules(state).resourceRule)}:{}),
      budget:{maxPoints:budgetValues[0]}};
    return readMultiGpuSweepPlan(JSON.stringify(input));
  }
  function preview(){
    try{
      const plan=construct();
      const text=JSON.stringify(plan,null,2)+"\n";
      const next=bindMultiGpuSweep(project,text,session);
      setDraft(text);setBound(next);setResult(undefined);setTicket(undefined);setMessage("校验通过，等待运行");
    }catch(error){setMessage(err(error));setBound(undefined);setResult(undefined);setTicket(undefined)}
  }
  function imported(plan:MultiGpuSweepPlan){
    reset();setScene(plan.scene);setContexts(plan.grid.contexts.join(", "));setParallels(plan.grid.parallels.join(", "));
    setSplits(plan.grid.layerSplits.map(s=>s.join(" / ")));setBudget(String(plan.budget.maxPoints));setWorkload(plan.workload);
    setRecord("");setDraft(JSON.stringify(plan,null,2)+"\n");setMessage("计划已导入，核对来源后显式预览");
    // Preserve imported identity until the owner explicitly reads another source.
  }
  const [importedIdentity,setImportedIdentity]=useState<MultiGpuSweepPlan|null>(null);
  function verifyImported(){
    if(importedIdentity&&(!state||!deployment||JSON.stringify(ids)!==JSON.stringify(importedIdentity.deviceIds)||layers!==importedIdentity.gpuLayers||scene!==importedIdentity.scene||planRules(state).resourceRule!==importedIdentity.resourceRule||planRules(state).kvLayout!==importedIdentity.kvLayout||(deployment.sharedPrefixTokens??0)!==importedIdentity.sharedPrefixTokens))
      throw new Error("导入计划来源与目前正式条件不一致，请核对，不自动替换设备或规则");
  }
  async function files(operation:"open"|"save"|"json"|"md"){
    if(fileLock.current)return;
    fileLock.current=true;setFilePending(true);
    const token=epoch.current;const valid=()=>token===epoch.current&&latest.current.visible;
    try{
      if(operation==="open"){
        const content=await window.sweepFiles.open();
        if(content&&valid()){const plan=readMultiGpuSweepPlan(content);imported(plan);setImportedIdentity(plan)}
      }else if(operation==="save"){
        verifyImported();
        const text=JSON.stringify(construct(),null,2)+"\n";
        const name=await window.sweepFiles.save(text);
        if(name&&valid())setMessage("已保存独立计划 "+name+"（含虚拟设备与请求标识）");
      }else if(result&&bound){
        const name=await window.sweepFiles.report(operation,multiGpuReportJson(result,bound.fixed));
        if(name&&valid())setMessage("已导出脱敏报告 "+name);
      }
    }catch(error){if(valid())setMessage(err(error))}
    finally{fileLock.current=false;setFilePending(false)}
  }
  async function run(){
    if(!bound||controller.current)return;
    const control=new AbortController();controller.current=control;const token=epoch.current;
    const valid=()=>token===epoch.current&&latest.current.visible&&bound.isCurrent(latest.current.project,latest.current.session);
    bound.discardPreview();setTicket(undefined);setResult(undefined);setSelection("");setLeft("");setRight("");setProgress({completed:0,total:bound.ordered.length,current:null,extra:false});
    try{
      const output=await bound.run({signal:control.signal,current:valid,progress:p=>{if(token===epoch.current)setProgress(p)}});
      if(token===epoch.current){setResult(output);setMessage(output.status==="complete"?"批次完成":(output.reason??output.status)+"，结果不完整")}
    }catch(error){if(token===epoch.current)setMessage(err(error))}
    finally{if(controller.current===control){controller.current=null;setProgress(undefined)}}
  }
  const stale=bound?!bound.isCurrent(project,session):false;
  const filtered=result?filterMultiGpuPoints(result,{context:Number(minC)||0,parallel:Number(minP)||0,pass,allRequests:queue||undefined,scope:scope||undefined}):[];
  if(sort!=="coordinate")filtered.sort((a,b)=>{const l=marginFor(a,sort),r=marginFor(b,sort);return l===r?0:l===null?1:r===null?-1:l>r?-1:1});
  const get=(key:string)=>key==="baseline"?result?.baseline??undefined:result?.points.find(p=>coordinateKey(p.coordinate)===key);
  const chosen=get(selection),l=get(left),r=get(right),comparison=l&&r?compareMultiGpuPoints(l,r):null;
  const ranks=result?rankMultiGpuSweep(result):[];
  const rankOf=(p:MultiGpuPoint)=>ranks.flatMap(g=>g.ranks).find(r=>coordinateKey(r.coordinate)===coordinateKey(p.coordinate))?.rank;
  const boundaries=result&&bound?sampledContextBoundaries(result,bound.contextBound):[];
  const total=contexts.trim().split(/[\s,，]+/).filter(Boolean).length*parallels.trim().split(/[\s,，]+/).filter(Boolean).length*splits.length;
  const mayApply=Boolean(chosen&&completedPoint(chosen)&&result?.status==="complete"&&!stale&&!draftPending&&bound&&!bound.mayApply(project,session)&&["modeled-pools-pass","memory-only-pass","resource-shortfall"].includes(chosen.conclusion));
  const cancelApply=()=>{bound?.discardPreview();setTicket(undefined);requestAnimationFrame(()=>applyButton.current?.focus())};
  return <section data-testid="multi-gpu-sweep-panel" className="sweep-layout" hidden={!visible} aria-label="多 GPU 方案对比" onKeyDown={e=>{if(e.key==='Escape'&&!e.nativeEvent.isComposing&&ticket){e.preventDefault();cancelApply()}}}>
    <h2>多 GPU 方案对比 · Simulation</h2>
    <p>固定正式设备顺序与模型，候选独立执行。这里的占比为需求 / 有效显存预算，非算力使用率。</p>
    {draftPending&&<p className="warn">存在未应用部署草稿。本批只采用正式条件；应用候选前请处理草稿。</p>}
    <fieldset disabled={!!progress||filePending}><legend>正式来源与候选</legend>
      <div className="row"><label>场景 <select aria-label="多卡实验来源" value={scene} onChange={e=>{reset();setImportedIdentity(null);setScene(e.target.value as ScenarioId);setSplits([]);}}><option value="A">A</option>{project.b&&<option value="B">B</option>}</select></label>
      <button onClick={()=>{setImportedIdentity(null);readSource()}}>读取正式来源</button>
      <button disabled={ids.length!==2||layers!==32} onClick={()=>{reset();setImportedIdentity(null);setContexts("4096, 8192");setParallels("1, 2");setSplits(["16 / 16","17 / 15","20 / 12"]);setBudget("12")}}>双卡 12 点示例</button></div>
      <p>{deployment?deployment.engine+" · "+deployment.model+" · "+layers+" 层 · 正式前缀 "+(deployment.sharedPrefixTokens??0):"没有正式部署"}</p>
      <ul>{ids.map((id,i)=>{const d=state?.devices.find(x=>x.id===id);const other=state?.allocations.filter(a=>a.deviceId===id).reduce((n,a)=>n+a.allocatedBytes,0)??0;const fault=state?.faults?.filter(f=>f.enabled&&f.target===id)??[];const pressure=fault.reduce((n,f)=>n+(f.kind==="vram-pressure"?BigInt(f.bytes):0n),0n);const unavailable=fault.some(f=>f.kind==="gpu-unavailable");const budget=BigInt(d?.capacityBytes??0)-BigInt(d?.reservedBytes??0)-BigInt(other)-pressure;return <li key={id}>G{i} · {d?.name} [{id}] · 容量 {bytes(d?.capacityBytes)} · 预留 {bytes(d?.reservedBytes??0)} · 其他占用 {bytes(other)} · 压力 {pressure.toString()} B · 有效预算 {unavailable?"Unknown":bytes(Number(budget<0n?0n:budget))}</li>})}</ul>
      <div className="row"><label>上下文候选 <input aria-label="多卡上下文候选" value={contexts} onChange={e=>{reset();setContexts(e.target.value)}}/></label>
      <label>并发候选 <input aria-label="多卡并发候选" value={parallels} onChange={e=>{reset();setParallels(e.target.value)}}/></label>
      <label>点数预算 <input aria-label="多卡点数预算" value={budget} onChange={e=>{reset();setBudget(e.target.value)}}/></label></div>
      <div className="schedule-scroll" tabIndex={0} aria-label="分片候选列表"><table><thead><tr><th>分片候选（按正式卡序）</th>{ids.map((id,i)=><th key={id}>G{i} [{id}]</th>)}<th>操作</th></tr></thead><tbody>
      {splits.map((s,i)=><tr key={i}><td><input aria-label={"分片候选 "+(i+1)} value={s} onChange={e=>{reset();setSplits(splits.map((v,j)=>i===j?e.target.value:v))}}/></td>{ids.map((id,j)=><td key={id}>{s.split(/[\s,，/]+/).filter(Boolean)[j]??"—"}</td>)}<td><button onClick={()=>{reset();setSplits([...splits,s])}}>复制</button><button onClick={()=>{reset();setSplits(splits.filter((_,j)=>i!==j))}}>删除</button></td></tr>)}
      </tbody></table></div>
      <div className="row"><button onClick={()=>{reset();setSplits([...splits,ids.map(()=>1).join(" / ")])}}>新增分片</button>
      <button disabled={ids.length<2} onClick={()=>{try{addSplit(proportionalLayers(layers,ids.map(()=>1)))}catch(e){setMessage(err(e))}}}>按层均分</button>
      <label>比例 <input aria-label="分片比例" value={ratio} onChange={e=>setRatio(e.target.value)}/></label>
      <button onClick={()=>{try{addSplit(proportionalLayers(layers,numbers(ratio,"比例")))}catch(e){setMessage(err(e))}}}>按比例换算并加入草稿</button></div>
      <label>固定负载 <select aria-label="多卡固定负载" value={record} onChange={e=>{reset();const id=e.target.value;setRecord(id);setWorkload(id?structuredClone(project.schedulingRecords?.find(r=>r.id===id)?.input??null):null)}}><option value="">仅正式部署</option>{project.schedulingRecords?.map(r=><option key={r.id} value={r.id}>{r.name} · {r.input.view}</option>)}</select></label>
      {workload&&<details><summary>复制的负载 · {workload.view} · {workload.rows.length} 行</summary><pre>{JSON.stringify(workload,null,2)}</pre><button onClick={()=>{reset();setWorkload(null);setRecord("")}}>清除负载</button></details>}
      <p>预计 {total} 个唯一坐标（重复或非法输入会被拒绝）。</p>
      <div className="row"><button onClick={()=>void files("open")}>导入多卡计划</button><button onClick={()=>void files("save")}>另存多卡计划</button><button onClick={()=>{try{verifyImported();preview()}catch(error){setMessage(err(error))}}}>预览多卡批次</button></div>
      {draft&&<details><summary>计划 JSON</summary><pre>{draft}</pre></details>}
    </fieldset>
    <p role="status" data-testid="multi-gpu-sweep-message">{message}</p>
    {bound&&<section data-testid="multi-gpu-sweep-preview">
      <p>基线 {caption(bound.baselineCoordinate)} · {bound.ordered.length} 点 · {bound.extraBaseline?"另执行一次基线":"基线在候选内"} {stale?" · 来源失效":""}</p>
      <details><summary>固定资源与来源</summary><pre>{JSON.stringify(bound.fixed,null,2)}</pre></details>
      <details><summary>规范执行顺序与点级预检</summary><ol>{bound.ordered.map(p=><li key={coordinateKey(p.coordinate)}>{caption(p.coordinate)} · {p.inputIndices?.join(", ")}{p.rejection&&" · "+p.rejection}</li>)}</ol></details>
      <button disabled={stale||!!progress} onClick={()=>void run()}>运行多卡批量实验</button>
      {progress&&<div data-testid="multi-gpu-sweep-progress"><progress max={progress.total} value={progress.completed}/>{progress.completed}/{progress.total}{progress.extra?" · 额外基线":progress.current?" · "+caption(progress.current):""}<button onClick={()=>controller.current?.abort()}>取消多卡批次</button></div>}
    </section>}
    {result&&<section data-testid="multi-gpu-sweep-result">
      <p>{result.status} · 全部 {result.points.length} · 通过 {result.points.filter(p=>p.status==="ready").length} · 失败 {result.points.filter(p=>p.status==="failed").length} · 拒绝 {result.points.filter(p=>p.status==="rejected").length} · 未运行 {result.points.filter(p=>p.status==="not-run").length}</p>
      <div className="row"><label>最低上下文 <input aria-label="最低上下文" value={minC} onChange={e=>setMinC(e.target.value)}/></label>
      <label>最低并发 <input aria-label="最低并发" value={minP} onChange={e=>setMinP(e.target.value)}/></label>
      <label><input type="checkbox" checked={pass} onChange={e=>setPass(e.target.checked)}/>仅通过</label>
      <label>队列全部完成 <select value={queue} onChange={e=>setQueue(e.target.value as typeof queue)}><option value="">不限</option><option value="left">左侧</option><option value="right">右侧</option></select></label>
      <label>检查范围 <select aria-label="检验证据范围" value={scope} onChange={e=>setScope(e.target.value as typeof scope)}><option value="">全部</option><option value="modeled-pools">已建模全部资源</option><option value="memory-only">仅内存</option><option value="not-checked">未检查</option></select></label>
      <label>排序 <select value={sort} onChange={e=>setSort(e.target.value)}><option value="coordinate">规范坐标</option><option value="margin">最小余量降序</option>{result.plan.deviceIds.map(id=><option key={id} value={id}>{id} 余量降序</option>)}</select></label>
      <button onClick={()=>{setMinC("");setMinP("");setPass(false);setQueue("");setScope("");setSort("coordinate")}}>显示全部</button></div>
      <p>显示 {filtered.length}/{result.points.length}。排名只在同 C、P、检查范围内比较最高需求占比，再比较最小余量。</p>
      <div className="schedule-scroll" role="region" tabIndex={0} aria-label="多卡候选结果"><table><thead><tr><th>坐标</th><th>状态</th><th>最高占比</th><th>最小余量</th><th>不足卡</th><th>队列最后完成（左 / 右）</th><th>组内排名</th><th>对照</th><th>与源基线逐卡需求差</th><th>检查范围</th><th>队列完成数（左 / 右）</th></tr></thead><tbody>
      {filtered.map(p=>{const key=coordinateKey(p.coordinate);return <tr key={key} data-coordinate={key} data-status={p.status}><th><button aria-pressed={selection===key} onClick={()=>{bound?.discardPreview();setTicket(undefined);setSelection(key)}}>{caption(p.coordinate)}</button></th><td>{statusLabel(p)}</td><td>{peak(p)}</td><td>{marginLabel(p)}</td><td data-testid="p29-shortage">{shortageLabel(p)}</td><td>{completedPoint(p)&&p.workload.status==="evaluated"?String(p.workload.left?.last??"不适用")+" / "+String(p.workload.right.last??"无成功请求"):"不适用"}</td><td>{rankOf(p)??"不参与"}</td><td><button disabled={!completedPoint(p)} onClick={()=>setLeft(key)}>左</button><button disabled={!completedPoint(p)} onClick={()=>setRight(key)}>右</button></td><td>{result.baseline&&completedPoint(p)?compareMultiGpuPoints(result.baseline,p).evidence?.cards.map(c=>c.deviceId+": "+bytes(c.difference.demand)).join("；"):"Unknown"}</td><td data-testid="p29-scope">{scopeLabel(p)}</td><td>{completedPoint(p)&&p.workload.status==="evaluated"?String(p.workload.left?.completed??"不适用")+" / "+String(p.workload.right.completed):"不适用"}</td></tr>})}
      </tbody></table></div>
      {result.baseline&&<p>源基线 {caption(result.baseline.coordinate)} <button onClick={()=>setLeft("baseline")}>基线作左</button> <button onClick={()=>setRight("baseline")}>基线作右</button></p>}
      {selection&&!filtered.some(p=>coordinateKey(p.coordinate)===selection)&&chosen&&<p>隐藏的已选坐标：{caption(chosen.coordinate)}</p>}
      {chosen&&completedPoint(chosen)&&<section aria-label="候选逐卡详情">
        <h3>{caption(chosen.coordinate)}</h3><p>{statusLabel(chosen)} · {chosen.conclusion} · {chosen.reason}</p>
        <div className="schedule-scroll" tabIndex={0} aria-label="候选逐卡账本"><table><thead><tr><th>卡与层</th><th>额定</th><th>预留</th><th>占用</th><th>压力</th><th>可用</th><th>权重</th><th>KV</th><th>需求</th><th>余量</th><th>实际新增</th></tr></thead><tbody>{chosen.cards.map(c=><tr key={c.deviceId}><th>{c.deviceId} · {c.firstLayer}–{c.lastLayer} {locateCard&&<button disabled={stale} onClick={e=>locateCard(c.deviceId,e.currentTarget)}>定位设备</button>}</th><td>{bytes(c.capacityBytes)}</td><td>{bytes(c.reservedBytes)}</td><td>{bytes(c.otherBytes)}</td><td>{c.pressureBytes} B</td><td>{bytes(c.availableBytes)}</td><td>{bytes(c.weightBytes)}</td><td>{bytes(c.kvBytes)}</td><td>{bytes(c.requiredBytes)}</td><td>{bytes(c.marginBytes)}</td><td>{bytes(c.committed.total)}</td></tr>)}</tbody></table></div>
        <details><summary>独立池、事件、负载依据</summary><pre>{JSON.stringify({ram:chosen.ram,storage:chosen.storage,events:chosen.events,workload:chosen.workload},null,2)}</pre></details>
        <button ref={applyButton} disabled={!mayApply} onClick={()=>{try{setTicket(bound?.preview(project,session,chosen.coordinate));requestAnimationFrame(()=>confirmButton.current?.focus())}catch(error){setMessage(err(error))}}}>应用方案预览</button>
      </section>}
      {ticket&&<section aria-label="应用多卡方案确认" className="warn"><p>{caption(ticket.old)} → {caption(ticket.point.coordinate)}。{ticket.failure?"复现失败：资源不足，仍需手动 Run。":"只更新正式配置，仍为空闲。"}</p>{ticket.failure&&<p>不足池：{ticket.point.cards.filter(c=>!c.fits).map(c=>c.deviceId+" "+bytes(c.marginBytes)).join("、")} {ticket.point.ram?.margin!=null&&ticket.point.ram.margin<0?"RAM "+bytes(ticket.point.ram.margin):""} {ticket.point.storage?.margin!=null&&ticket.point.storage.margin<0?"存储 "+bytes(ticket.point.storage.margin):""}</p>}
      {result.baseline&&<div className="schedule-scroll" tabIndex={0} aria-label="应用前后逐卡依据"><table><thead><tr><th>设备</th><th>层段变化</th><th>需求差</th><th>预算差</th><th>候选余量</th></tr></thead><tbody>{compareMultiGpuPoints(result.baseline,ticket.point).evidence?.cards.map(c=><tr key={c.deviceId}><th>{c.deviceId}</th><td>{c.left?.firstLayer??"—"}–{c.left?.lastLayer??"—"} → {c.right?.firstLayer??"—"}–{c.right?.lastLayer??"—"}</td><td>{bytes(c.difference.demand)}</td><td>{bytes(c.difference.budget)}</td><td>{bytes(c.right?.marginBytes)}</td></tr>)}</tbody></table></div>}
      <p>预期正式结论：{ticket.point.conclusion}；队列：{ticket.point.workload.status}。</p><button ref={confirmButton} onClick={()=>{try{if(latest.current.draftPending)throw new Error("未应用草稿阻止确认");bound?.apply(latest.current.project,latest.current.session);setMessage("已应用，等待手动 Run");setTicket(undefined)}catch(error){bound?.discardPreview();setTicket(undefined);setMessage(err(error))}}}>{ticket.failure?"确认复现失败":"确认应用"}</button>
      <button onClick={cancelApply}>取消应用</button></section>}
      {l&&r&&<section data-testid="multi-gpu-comparison"><h3>左右方案对照</h3><p>{caption(l.coordinate)} → {caption(r.coordinate)} · 右减左</p><button onClick={()=>{setLeft(right);setRight(left)}}>交换左右</button><div className="schedule-scroll" tabIndex={0}><table><thead><tr><th>设备</th><th>需求差</th><th>预算差</th><th>余量差</th><th>实际新增差</th></tr></thead><tbody>{comparison?.evidence?.cards.map(c=><tr key={c.deviceId}><th>{c.deviceId}</th><td>{bytes(c.difference.demand)}</td><td>{bytes(c.difference.budget)}</td><td>{bytes(c.difference.margin)}</td><td>{bytes(c.difference.actual)}</td></tr>)}</tbody></table></div><details><summary>完整对照依据</summary><pre>{JSON.stringify(comparison,null,2)}</pre></details></section>}
      <div className="row"><button disabled={filePending} onClick={()=>void files("json")}>导出多卡 JSON 报告</button><button disabled={filePending} onClick={()=>void files("md")}>导出多卡 Markdown 报告</button></div><details><summary>组内排名与边界</summary><pre>{JSON.stringify({deployments:ranks,queueLeft:rankMultiGpuWorkload(result,"left"),queueRight:rankMultiGpuWorkload(result,"right"),boundaries},null,2)}</pre></details>
    </section>}
  </section>
}
