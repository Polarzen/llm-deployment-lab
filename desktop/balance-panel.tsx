import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { exportNodeSetup, importNodeSetup, newClusterNode, openClusterSetup } from "../src/cluster-setup.ts";
import { balanceExample, balanceExamples, type BalanceExample } from "../src/expert-balance-examples.ts";
import {
  compareBalanceAsync, compareBalanceTiming, locateBalance, observeBalance, type BalanceComparison,
} from "../src/expert-balance.ts";
import {
  captureBalanceSetup, createBalanceRecord, openBalanceSetup, previewBalanceRecord, verifyBalanceRecordAsync,
  type BalanceArchive, type BalanceRecord, type BalanceSetup, type BalancePoint,
} from "../src/expert-balance-record.ts";
import {
  balanceColumns, balancePlans, explainReplication, initialBalance, plannedHeat, readBalanceSource,
  type BalanceSource, type BalanceColumn, type ExpertCopy, type ExpertHeat,
} from "../src/expert-replication.ts";
import { openExpertSetup, verifyExpertRecordAsync } from "../src/expert-record.ts";
import { captureExpert, expertOwners } from "../src/expert-source.ts";
import { activeScene, encodeExperiment, type Experiment } from "../src/experiment.ts";
import { openHybridSetup } from "../src/hybrid-record.ts";
import { projectLimit } from "../src/project-file.ts";
import { ExpertEditor, expertDraftFromNodes, type ExpertDraft } from "./expert-editor.tsx";
import "./balance-panel.css";

type Props = {
  visible:boolean; scene:"A"|"B"; session:number; project:Experiment; includeTrace:boolean;
  draftPending:boolean; seed:ExpertDraft|null;
  update:(archive:BalanceArchive|undefined)=>void;
  onExpert:()=>void; onClose:()=>void;
  onRebalance:(seed:{nodes:ExpertDraft["nodes"];source:BalanceSource}|null)=>void;
};
type Config={draft:ExpertDraft;budget:string;copies:ExpertCopy[];heat:ExpertHeat|null};
type Confirm={text:string;apply:()=>void;trigger:HTMLElement|null};
const label:Record<BalanceColumn,string>={primary:"只有主份","manual-local":"手动 · 就近","manual-balanced":"手动 · 均衡","auto-balanced":"自动 · 均衡"};
const fmt=(v:number|string|null)=>v===null?"受阻":typeof v==="number"?v.toLocaleString("en-US"):v;
const err=(error:unknown)=>error instanceof Error?error.message:String(error);
function decimal(raw:string,min:number,max:number,field:string){
  if(!/^\d+$/.test(raw)||!Number.isSafeInteger(Number(raw))||Number(raw)<min||Number(raw)>max)
    throw Error(field+"：请输入 "+min+"–"+max+" 的十进制整数");
  return Number(raw);
}
function cloneDraft(draft:ExpertDraft):ExpertDraft{
  return {nodes:draft.nodes.map(node=>importNodeSetup(exportNodeSetup(node))),settings:structuredClone(draft.settings)};
}
function fromCapture({nodes,source}:{nodes:ExpertDraft["nodes"];source:BalanceSource}):Config{
  return {draft:{nodes,settings:structuredClone(source.source.settings)},budget:String(source.budget),copies:structuredClone(source.copies),heat:structuredClone(source.heat)};
}
function emptyDraft(draft:ExpertDraft):Config{
  return {draft,budget:"0",copies:[],heat:null};
}

export function BalancePanel(p:Props){
  const archive=p.project.balance??{version:1 as const,setups:[],records:[]};
  const setup=archive.setups.find(item=>item.scene===p.scene);
  const workspaceRevision=activeScene(p.project).workspace.snapshot.revision;
  const [config,setConfig]=useState<Config>(()=>fromCapture(setup?openBalanceSetup(setup):balanceExample("LB02")));
  const [fixture,setFixture]=useState<BalanceExample>("LB02");
  const [origin,setOrigin]=useState(setup?"保留配置":"LB02");
  const [epoch,setEpoch]=useState(0);
  const [tab,setTab]=useState<"editor"|"results"|"history">("editor");
  const [status,setStatus]=useState("配置与脚本独立，尚未运行。");
  const [error,setError]=useState("");
  const [pending,setPending]=useState(false);
  const [editing,setEditing]=useState(false);
  const [result,setResult]=useState<BalanceComparison>();
  const [column,setColumn]=useState<BalanceColumn>("primary");
  const [point,setPoint]=useState(0);
  const [stepText,setStepText]=useState("0");
  const [selectedExpert,setSelectedExpert]=useState(0);
  const [selectedPlan,setSelectedPlan]=useState(0);
  const [heatDraft,setHeatDraft]=useState<Record<number,string>>({});
  const [pairA,setPairA]=useState<BalanceColumn>("primary");
  const [pairB,setPairB]=useState<BalanceColumn>("manual-local");
  const [historyColumn,setHistoryColumn]=useState<BalanceColumn>("manual-local");
  const [epRecordId,setEpRecordId]=useState("");
  const [epColumn,setEpColumn]=useState<"replica"|"linear"|"round-robin"|"manual">("linear");
  const [epPrimary,setEpPrimary]=useState<"linear"|"round-robin"|"manual">("manual");
  const [request,setRequest]=useState("A");
  const [token,setToken]=useState("1");
  const [layer,setLayer]=useState("1");
  const [choice,setChoice]=useState("1");
  const [alignment,setAlignment]=useState<"step"|"selection">("step");
  const [recordName,setRecordName]=useState("复制与均衡对照");
  const [checks,setChecks]=useState<Map<BalanceRecord,string>>(()=>new Map());
  const [confirm,setConfirm]=useState<Confirm>();
  const [playing,setPlaying]=useState(false);
  const cancel=useRef(0);
  const revision=useRef(0);
  const unfinished=useRef(false);
  const current=useRef({p,workspaceRevision});
  current.current={p,workspaceRevision};
  const dialog=useRef<HTMLDialogElement>(null);
  const root=useRef<HTMLElement>(null);
  const editor=useRef<HTMLDivElement>(null);

  function invalidate(){
    cancel.current++;
    revision.current++;
    setPending(false);setResult(undefined);setConfirm(undefined);setPlaying(false);
  }
  useEffect(()=>()=>{cancel.current++;},[]);
  useLayoutEffect(()=>{
    if(!p.visible){cancel.current++;setPending(false);setPlaying(false);setConfirm(undefined);}
  },[p.visible]);
  useLayoutEffect(()=>{
    invalidate();
  },[workspaceRevision,p.project]);
  useLayoutEffect(()=>{
    if(confirm&&dialog.current&&!dialog.current.open){dialog.current.showModal();dialog.current.querySelector<HTMLElement>("[data-testid=balance-cancel]")?.focus();}
  },[confirm]);
  function attempt(fn:()=>void){setError("");try{fn();}catch(e){setError(err(e));}}
  function ask(text:string,apply:()=>void){
    const snapshot=current.current;
    const rev=revision.current;
    setConfirm({text,trigger:document.activeElement instanceof HTMLElement?document.activeElement:null,apply:()=>{
      const now=current.current;
      if(!now.p.visible||now.p.project!==snapshot.p.project||now.p.session!==snapshot.p.session||now.p.scene!==snapshot.p.scene||
        now.workspaceRevision!==snapshot.workspaceRevision||rev!==revision.current) throw Error("草稿或工程已改变，请重新预览。");
      apply();
    }});
  }
  function dismiss(yes=false){
    const saved=confirm;dialog.current?.close();setConfirm(undefined);
    if(yes&&saved)attempt(saved.apply);
    requestAnimationFrame(()=>{if(current.current.p.visible&&saved?.trigger?.isConnected)saved.trigger.focus();});
  }
  function change(next:Config){
    invalidate();setConfig(next);setError("");setStatus("草稿已更新，重新比较后才能收录。");
  }
  function changeDraft(draft:ExpertDraft){
    const before=config.draft.settings.members,after=draft.settings.members;
    const keys=(items:typeof before)=>items.map(m=>m.node+"/"+m.gpu);
    const a=keys(before),b=keys(after);
    if(a.length===b.length&&JSON.stringify([...a].sort())===JSON.stringify([...b].sort())&&JSON.stringify(a)!==JSON.stringify(b)){
      const changes=a.flatMap((v,i)=>v===b[i]?[]:["R"+i+" "+v+" → "+b[i]+"；主份 "+draft.settings.manual.flatMap((r,e)=>r===i?["E"+e]:[]).join(",")+"；额外 "+config.copies.filter(c=>c.rank===i).map(c=>"E"+c.expert).join(",")]);
      ask("交换逻辑 Rank 与物理卡？\n"+changes.join("\n"),()=>change({...config,draft}));return;
    }
    change({...config,draft});
  }
  function replace(next:Config,title:string){
    change(next);unfinished.current=false;setEditing(false);setEpoch(x=>x+1);setSelectedExpert(0);
    setSelectedPlan(0);setHeatDraft({});setOrigin(title);setTab("editor");setStatus("已载入 "+title+"，请核对约束。");
  }
  function capture(){
    const invalid=editor.current?.querySelector<HTMLElement>("input:invalid,select:invalid,textarea:invalid,[aria-invalid=true]");
    if(Object.keys(heatDraft).length)throw Error("请完成热度字段的十进制编辑。");
    if(unfinished.current||invalid){
      setTab("editor");
      if(invalid){for(let el=invalid.parentElement;el&&el!==editor.current;el=el.parentElement)if(el instanceof HTMLDetailsElement)el.open=true;
        requestAnimationFrame(()=>{invalid.focus();invalid.scrollIntoView({block:"center"});});}
      throw Error("先完成标记的输入。");
    }
    const source=captureExpert(config.draft.nodes,config.draft.settings);
    const base=initialBalance(source);
    const budget=decimal(config.budget,0,Math.min(64,base.heat.counts.length*(source.settings.members.length-1)),"副本预算");
    return readBalanceSource({...base,budget,copies:config.copies,heat:config.heat??base.heat});
  }
  const preview=useMemo(()=>{
    try{
      const source=captureExpert(config.draft.nodes,config.draft.settings);
      const base=initialBalance(source);
      const budget=decimal(config.budget,0,Math.min(64,base.heat.counts.length*(source.settings.members.length-1)),"副本预算");
      return {data:balancePlans(readBalanceSource({...base,budget,copies:config.copies,heat:config.heat??base.heat})),error:""};
    }catch(e){return {data:null,error:err(e)};}
  },[config,workspaceRevision]);
  const counts=preview.data?.source.heat.counts??config.heat?.counts??[];
  const planned=useMemo(()=>preview.data?plannedHeat(preview.data.source.source).counts:[],[preview]);
  const count=config.draft.settings.manual.length;
  const group=config.draft.settings.members.length;
  const conflicts=config.copies.flatMap((copy,i)=>copy.expert>=count||copy.rank>=group||config.draft.settings.manual[copy.expert]===copy.rank||config.copies.slice(0,i).some(c=>c.expert===copy.expert&&c.rank===copy.rank)?["E"+copy.expert+"@R"+copy.rank]:[]);
  function previewSource(next:Config,title:string){
    ask("复制 "+title+" 到独立草稿？\n模型 "+(next.draft.settings.modelId||"待选")+"；"+next.draft.settings.members.length+
      " 张卡，"+next.draft.settings.requests.length+" 条请求。原来源不会被修改；旧结果与历史不复制。\n"+next.draft.settings.members.map((m,i)=>"R"+i+" "+m.node+"/"+m.gpu+" ×"+m.multiplier).join("\n"),
      ()=>replace(next,title));
  }
  function copySource(kind:"blank"|"workspace"|"cluster"|"hybrid"|"current"|"stored"){
    if(kind==="blank"){previewSource(emptyDraft(expertDraftFromNodes([newClusterNode("H1","虚拟主机")])),"空白节点");return;}
    if(kind==="workspace"){
      const scene=activeScene(p.project);
      const node=importNodeSetup(exportNodeSetup({id:"H1",name:"当前单机",workspace:scene.workspace,positions:scene.positions,instances:[]}));
      previewSource(emptyDraft(expertDraftFromNodes([node])),p.draftPending?"当前单机已应用配置":"当前单机");return;
    }
    if(kind==="cluster"){
      const cluster=p.project.cluster?.setups.find(item=>item.scene===p.scene);if(!cluster)throw Error("没有保留集群");
      const {nodes,links}=openClusterSetup(cluster);
      previewSource(emptyDraft(expertDraftFromNodes(nodes,links.map(link=>({...link,fromGpu:null,toGpu:null})))),"保留集群");return;
    }
    if(kind==="hybrid"){
      const hybrid=p.project.hybrid?.setups.find(item=>item.scene===p.scene);if(!hybrid)throw Error("没有保留混合配置");
      const {nodes,source}=openHybridSetup(hybrid);
      previewSource(emptyDraft(expertDraftFromNodes(nodes,source.settings.links,source.settings.members)),"保留混合配置");return;
    }
    const stored=p.project.expert?.setups.find(item=>item.scene===p.scene);
    const copied=kind==="current"?p.seed:stored?openExpertSetup(stored):null;
    if(!copied)throw Error("没有可复制的 EP 配置");
    const draft="settings" in copied?cloneDraft(copied):{nodes:copied.nodes,settings:structuredClone(copied.source.settings)};
    const n=draft.settings.manual.length;if(n&&epPrimary!=="manual")draft.settings.manual=expertOwners(epPrimary,n,draft.settings.members.length,[]);
    previewSource(emptyDraft(draft),"EP 主份："+epPrimary+"（全副本不可作为主表）");
  }
  function heatSample(reset=false){
    const source=captureExpert(config.draft.nodes,config.draft.settings);
    const heat=reset?initialBalance(source).heat:plannedHeat(source);
    ask((reset?"重置为零热度":"冻结本批计划热度（不代表未知请求预测）")+"？\n"+heat.counts.map((v,i)=>"E"+i+"="+v).join("；"),()=>{setHeatDraft({});change({...config,heat});});
  }
  function changeHeat(index:number,raw:string){
    const source=captureExpert(config.draft.nodes,config.draft.settings);
    const heat=config.heat??initialBalance(source).heat;
    const values=heat.counts.map((v,i)=>i===index?decimal(raw,0,65536,"热度"):v);
    if(values.reduce((a,b)=>a+b,0)>65536)throw Error("热度总量不得超过 65536");
    change({...config,heat:{...heat,kind:"manual",counts:values}});
  }
  function editHeat(index:number,raw:string){
    try{changeHeat(index,raw);setHeatDraft(old=>{const next={...old};delete next[index];return next;});}
    catch(e){invalidate();setHeatDraft(old=>({...old,[index]:raw}));setError(err(e));}
  }
  function toggleCopy(rank:number){
    const present=config.copies.some(c=>c.expert===selectedExpert&&c.rank===rank);
    const copies=present?config.copies.filter(c=>c.expert!==selectedExpert||c.rank!==rank):[...config.copies,{expert:selectedExpert,rank}];
    change({...config,copies});
  }
  function copyAutomatic(){
    const data=preview.data;if(!data)throw Error("请先修正布局与热度");
    ask("将自动表原子复制到手动表？\n原 "+JSON.stringify(config.copies)+"\n新 "+JSON.stringify(data.automatic.copies),()=>change({...config,copies:data.automatic.copies}));
  }
  function begin(){
    const key=++cancel.current;const snapshot=current.current;const rev=revision.current;
    setPending(true);setError("");
    return ()=>{const now=current.current;return key!==cancel.current||rev!==revision.current||!now.p.visible||
      now.p.session!==snapshot.p.session||now.p.scene!==snapshot.p.scene||now.p.project!==snapshot.p.project||now.workspaceRevision!==snapshot.workspaceRevision;};
  }
  async function run(){
    let source:BalanceSource;try{source=capture();}catch(e){setError(err(e));return;}
    setResult(undefined);setPlaying(false);const stale=begin();setStatus("正在计算四列，离线模拟可取消…");
    try{const computed=await compareBalanceAsync(source,stale);if(stale()||!computed)return;
      setResult(computed);setColumn("primary");setPoint(0);setStepText("0");setTab("results");setStatus("比较完成。");
      setRequest(source.source.settings.requests[0].id);
      setLayer(String(source.source.settings.layers[0]));
    }catch(e){if(!stale())setError(err(e));}finally{if(!stale())setPending(false);}
  }
  function stop(){cancel.current++;setPending(false);setPlaying(false);setStatus("已取消。没有发布半份比较。");}
  const selected=result?.runs.find(r=>r.column===column);
  const end=selected?.result.end??null;
  const observation=useMemo(()=>result&&end!==null&&point<=end?observeBalance(result,column,point):null,[result,column,point,end]);
  function jump(next:number){if(end===null||!Number.isSafeInteger(next)||next<0||next>end)throw Error("步号超出本列范围");
    setPoint(next);setStepText(String(next));}
  function locate(col:BalanceColumn){
    if(!result)return null;
    const requested=result.source.source.settings.requests.find(r=>r.id===request);
    if(!requested)throw Error("未知请求");
    const t=decimal(token,1,requested.outputTokens,"输出位置");
    const l=decimal(layer,1,result.source.source.model.definition.layers,"全局层");
    decimal(choice,1,requested.choices.length,"选择序号");
    return locateBalance(result,col,request,t,l,"compute");
  }
  function selectTicket(ticket:{request:string;token:number;layer:number;choice:number}){
    setRequest(ticket.request);setToken(String(ticket.token));setLayer(String(ticket.layer));setChoice(String(ticket.choice));
  }
  function changeColumn(col:BalanceColumn){
    if(!result)return;
    const row=result.runs.find(r=>r.column===col);
    let next=point;
    if(alignment==="selection"){const located=locate(col);if(located===null){setStatus("该列没有对应逻辑动作。");next=0;}else next=located;}
    if(row?.result.end===null){setStatus("该列静态受阻，没有时间线。");next=0;}
    else if(row?.result.end!==undefined&&next>row.result.end){setStatus("该列已结束。当前时间超出范围。");next=row.result.end;}
    setColumn(col);setPoint(next);setStepText(String(next));setPlaying(false);
  }
  useEffect(()=>{
    if(!playing||!p.visible||observation?.next==null){if(playing)setPlaying(false);return;}
    const handle=setTimeout(()=>{setPoint(observation.next as number);setStepText(String(observation.next));},220);
    return ()=>clearTimeout(handle);
  },[playing,p.visible,observation]);
  function persist(next:BalanceArchive,question:string,done?:()=>void){
    const balance=next.setups.length||next.records.length?next:undefined;
    const encoded=encodeExperiment({...p.project,balance},p.includeTrace);
    const bytes=new TextEncoder().encode(encoded).length;
    ask(question+"\n预计 "+fmt(bytes)+" / "+fmt(projectLimit)+" UTF-8 B · v"+JSON.parse(encoded).schemaVersion+"，旧客户端可能无法打开。",()=>{
      p.update(balance);setStatus("已修改工程内配置/历史，仍需从工程菜单保存。");done?.();
    });
  }
  function retain(){const value=capture();const item=captureBalanceSetup(p.scene,config.draft.nodes,value);
    persist({...archive,setups:[...archive.setups.filter(x=>x.scene!==p.scene),item]},"保留本场景独立配置？");}
  function record(){
    if(!result||pending)throw Error("请先完成本次比较");
    if(archive.records.length>=2)throw Error("已有两条比较。请显式删除或另存；不会覆盖旧记录。");
    const currentPoint:BalancePoint|null=end===null?null:{column,step:point};
    const item=createBalanceRecord(crypto.randomUUID(),recordName,p.scene,result,currentPoint);
    persist({...archive,records:[...archive.records,item]},"收录完整比较「"+item.name+"」？",()=>setTab("history"));
  }
  async function verify(item:BalanceRecord){
    const stale=begin();setStatus("正在独立复算冻结输入…");
    try{const checked=await verifyBalanceRecordAsync(item,stale);if(stale())return;
      const mark=checked.status==="consistent"?"复算一致":checked.status==="different"?"存在差异："+JSON.stringify(checked.firstDifference):"无法复核："+checked.reason;
      setChecks(old=>new Map(old).set(item,mark));setStatus(mark);
    }catch(e){if(!stale())setError(err(e));}finally{if(!stale())setPending(false);}
  }
  function restore(item:BalanceSetup){previewSource(fromCapture(openBalanceSetup(item)),"本场景保留配置");}
  function load(item:BalanceRecord){const source=previewBalanceRecord(config.draft.nodes,capture(),item);
    ask("仅载入 "+source.source.settings.requests.length+" 条请求、覆盖和故障，保持当前网络、放置和热度？",()=>replace(fromCapture({nodes:config.draft.nodes,source}),"历史请求与故障"));}
  function historyHeat(item:BalanceRecord){
    if(checks.get(item)!=="复算一致")throw Error("先独立复算一致");
    const run=item.expected.find(r=>r.column===historyColumn);
    if(!run||run.metrics.end===null||run.metrics.rows.some(r=>r.status!=="delivered"))throw Error("仅完整成功列可提取热度");
    const heat:ExpertHeat={...item.source.heat,kind:"history",counts:run.metrics.hits};
    const currentInput=capture();
    readBalanceSource({...currentInput,heat});
    ask("冻结记录「"+item.name+"」"+label[historyColumn]+"的完整已执行热度？",()=>{setHeatDraft({});change({...config,heat});});
  }
  async function historyEp(){
    const item=p.project.expert?.records.find(r=>r.id===epRecordId)??p.project.expert?.records[0];if(!item){setError("没有 EP 历史");return;}
    const stale=begin();try{const checked=await verifyExpertRecordAsync(item,stale);
      if(stale())return;
      if(checked.status!=="consistent")throw Error("EP 记录须复算一致");
      const run=checked.computed.runs.find(r=>r.plan.column===epColumn);
      if(!run||run.end===null||run.rows.some(r=>r.status!=="delivered"))throw Error("EP 所选列不是完整成功列");
      const heat=initialBalance(checked.computed.source).heat;
      const next:ExpertHeat={...heat,kind:"history",counts:run.hits};
      readBalanceSource({...capture(),heat:next});ask("冻结已复算 EP 记录所选列热度？",()=>change({...config,heat:next}));
    }catch(e){if(!stale())setError(err(e));}finally{if(!stale())setPending(false);}
  }
  return <section ref={root} hidden={!p.visible} className="tensor-panel expert-panel balance-panel" data-testid="balance-panel" aria-label="复制与均衡实验"
    onKeyDown={e=>{if(e.nativeEvent.isComposing||e.keyCode===229){e.stopPropagation();}else if(e.key==="Escape"&&!confirm&&!root.current?.querySelector("dialog[open]")){e.stopPropagation();p.onClose();}}}>
    <div className="tp-shell">
      <div className="tp-line tp-head">
        <h2>复制与均衡 · Simulation</h2><span>场景 {p.scene} · 来源 {origin} · 修订 {workspaceRevision}/{revision.current}</span>
        <button type="button" data-testid="balance-expert-mode" onClick={p.onExpert}>专家放置</button>
        <button type="button" data-testid="balance-rebalance-mode" disabled={pending} onClick={()=>{
          const source=editing||Object.keys(heatDraft).length ? null : preview.data?.source;
          p.onRebalance(source ? {nodes:cloneDraft(config.draft).nodes,source} : null);
        }}>动态重平衡</button>
        <label>参考样例<select data-testid="balance-example" value={fixture} onChange={e=>setFixture(e.target.value as BalanceExample)}>{balanceExamples.map(id=><option key={id}>{id}</option>)}</select></label>
        <button type="button" data-testid="balance-example-preview" onClick={()=>attempt(()=>previewSource(fromCapture(balanceExample(fixture)),fixture))}>预览样例</button>
        <button type="button" data-testid="balance-run" className="tp-action" disabled={pending||editing||Object.keys(heatDraft).length>0} onClick={run}>运行四列</button>
        {pending&&<button type="button" data-testid="balance-stop" onClick={stop}>取消计算/复算</button>}
        <button type="button" data-testid="balance-close" onClick={p.onClose}>返回工作区</button>
      </div>
      <div className="tp-line tp-nav">{(["editor","results","history"] as const).map((v,i)=><button type="button" data-testid={"balance-view-"+v} aria-pressed={tab===v} key={v} onClick={()=>{setTab(v);setPlaying(false);}}>{["布置与热度","四列结果","配置与历史 ("+archive.records.length+")"][i]}</button>)}
        <span role="status" data-testid="balance-status">{status}</span></div>
      {error&&<p className="tp-error" role="alert">{error}</p>}
    </div>
    <div className="tp-body">
      <div hidden={tab!=="editor"}>
        <div className="tp-line">{(["blank","workspace","cluster","hybrid","current","stored"] as const).map((v,i)=><button type="button" data-testid={"balance-from-"+v} key={v} onClick={()=>attempt(()=>copySource(v))}>{["空白节点","当前单机","已保留集群","已保留混合","当前 EP","保留 EP"][i]}</button>)}
          <button type="button" data-testid="balance-setup" disabled={pending||editing} onClick={()=>attempt(retain)}>保留配置</button></div>
        <label>EP 复制时选主份<select data-testid="balance-primary-source" value={epPrimary} onChange={e=>setEpPrimary(e.target.value as typeof epPrimary)}><option value="manual">手动</option><option value="linear">连续</option><option value="round-robin">轮转</option><option disabled value="replica">全副本（必须另选主表）</option></select></label>
        <p>逻辑专家与激活参数不变；仅运行前复制权重，不计装载、搬迁或真实训练。下方同一编辑器中的手动放置表即主份表。</p>
        <div ref={editor}><ExpertEditor key={epoch} draft={config.draft} onChange={changeDraft} onPending={value=>{unfinished.current=value;setEditing(value);if(value)invalidate();}} balanceMode /></div>
        <section className="tp-entry"><h3>主份与额外份</h3>{(conflicts.length>0||Number(config.budget)<config.copies.length)&&<p role="alert">手动表冲突：{conflicts.join("、")}；预算 {config.budget}，额外 {config.copies.length} 份。请显式移除冲突项或恢复预算。</p>}<div className="tp-line">
          <button type="button" onClick={()=>attempt(()=>change({...config,draft:{...config.draft,settings:{...config.draft.settings,manual:expertOwners("linear",count,group,[])}}}))}>连续主表</button>
          <button type="button" onClick={()=>attempt(()=>change({...config,draft:{...config.draft,settings:{...config.draft.settings,manual:expertOwners("round-robin",count,group,[])}}}))}>轮转主表</button>
          <label>额外预算<input inputMode="numeric" data-testid="balance-budget" aria-invalid={!/^\d+$/.test(config.budget)} value={config.budget} onChange={e=>change({...config,budget:e.target.value})}/></label>
          <label>编辑专家<select data-testid="balance-expert-choice" value={selectedExpert} onChange={e=>setSelectedExpert(Number(e.target.value))}>{Array.from({length:count},(_,e)=><option key={e} value={e}>E{e}</option>)}</select></label>
          {config.draft.settings.members.map((m,rank)=><button key={rank} type="button" data-testid={"balance-copy-"+rank} disabled={config.draft.settings.manual[selectedExpert]===rank} aria-pressed={config.copies.some(c=>c.expert===selectedExpert&&c.rank===rank)} onClick={()=>toggleCopy(rank)}>R{rank} {config.draft.settings.manual[selectedExpert]===rank?"主份":config.copies.some(c=>c.expert===selectedExpert&&c.rank===rank)?"额外份":"未持有"} · {m.node}/{m.gpu}</button>)}
          <button type="button" data-testid="balance-clear" onClick={()=>ask("清空手动额外表？",()=>change({...config,copies:[]}))}>清空额外份</button></div>
          <div className="balance-scroll"><table><thead><tr><th>专家</th><th>主份</th><th>手动额外</th><th>自动额外</th><th>冻结热度</th><th>当前计划</th></tr></thead><tbody>
          {Array.from({length:count},(_,expert)=><tr key={expert}><th>E{expert}</th><td>R{config.draft.settings.manual[expert]}</td><td>{config.copies.filter(c=>c.expert===expert).map(c=>"R"+c.rank).join(", ")||"无"}</td><td>{preview.data?.automatic.copies.filter(c=>c.expert===expert).map(c=>"R"+c.rank).join(", ")||"无"}</td><td><input aria-label={"E"+expert+" 冻结热度"} data-testid={"balance-heat-"+expert} inputMode="numeric" aria-invalid={Object.hasOwn(heatDraft,expert)} value={heatDraft[expert]??counts[expert]??0} onChange={e=>editHeat(expert,e.target.value)}/></td><td>{planned[expert]??"—"}</td></tr>)}
          </tbody></table></div></section>
        <section className="tp-entry"><h3>冻结参考热度与自动规划</h3>
          <div className="tp-line"><button type="button" data-testid="balance-sample-heat" onClick={()=>attempt(()=>heatSample())}>从当前脚本取样</button><button type="button" onClick={()=>attempt(()=>heatSample(true))}>重置热度</button>
          <label>EP 历史<select value={epRecordId||p.project.expert?.records[0]?.id||""} onChange={e=>setEpRecordId(e.target.value)}>{(p.project.expert?.records??[]).map(r=><option key={r.id} value={r.id}>{r.name}</option>)}</select></label><label>EP 列<select value={epColumn} onChange={e=>setEpColumn(e.target.value as typeof epColumn)}>{(["replica","linear","round-robin","manual"] as const).map(c=><option key={c}>{c}</option>)}</select></label><button type="button" disabled={pending||!p.project.expert?.records.length} onClick={historyEp}>从 EP 已复算历史提取</button>
          <button type="button" data-testid="balance-copy-auto" disabled={!preview.data||Object.keys(heatDraft).length>0} onClick={()=>attempt(copyAutomatic)}>从自动方案复制到手动表</button></div>
          {preview.error?<p role="alert">{preview.error}</p>:preview.data&&<>
            <p>热度来源 {preview.data.source.heat.kind}；手动 {config.copies.length} 份，自动 {preview.data.automatic.copies.length} 份，未用 {preview.data.automatic.unused}；{preview.data.automatic.reasons.join("、")}</p>
            <label>查看规划步骤<select data-testid="balance-plan-step" value={Math.min(selectedPlan,Math.max(0,preview.data.automatic.decisions.length-1))} onChange={e=>setSelectedPlan(Number(e.target.value))}>{preview.data.automatic.decisions.map((d,i)=><option key={i} value={i}>第 {i+1} 步 E{d.expert}@R{d.rank}</option>)}</select></label>
            {preview.data.automatic.decisions[selectedPlan]&&<p data-testid="balance-plan-detail">{JSON.stringify(preview.data.automatic.decisions[selectedPlan])}</p>}
            {preview.data.automatic.decisions[selectedPlan]&&<details><summary>逐专家整数评分与逐目的卡排除原因</summary><div className="balance-scroll"><table><thead><tr><th>专家</th><th>精确评分</th><th>已持有</th><th>选址</th><th>各 Rank 余量与原因</th></tr></thead><tbody>{explainReplication(preview.data.source,selectedPlan).map(row=><tr key={row.expert}><td>E{row.expert}</td><td>{row.numerator}/{row.denominator} {row.chosen?"胜":row.tied?"同分":""}</td><td>{row.holders.join(",")}</td><td>{row.candidateRank??"无"}</td><td>{row.destinations.map(d=>"R"+d.rank+" "+d.held+"份，余量 "+d.free+" B"+(d.reason?" · "+d.reason:" → "+d.after+" B")).join("；")}</td></tr>)}</tbody></table></div></details>}
            <p>各列总权重（整数 B）：{preview.data.plans.map(p=>label[p.column]+" "+String(p.plan.cards.reduce((n,c)=>n+BigInt(c.weight),0n))).join("；")}</p>
            <div className="balance-scroll"><table><thead><tr><th>列</th><th>Rank</th><th>完整持有</th><th>权重 B</th><th>交换区 B</th><th>可用 B</th><th>预检</th></tr></thead><tbody>{preview.data.plans.flatMap(plan=>plan.plan.cards.map(card=><tr key={plan.column+card.rank}><th>{label[plan.column]}</th><td>R{card.rank}</td><td>{card.experts.join(",")}</td><td>{fmt(card.weight)}</td><td>{fmt(card.buffer)}</td><td>{fmt(card.available)}</td><td>{plan.plan.blockers.join("；")||"通过"}</td></tr>))}</tbody></table></div>
          </>}
        </section>
      </div>
      {tab==="results"&&(result?<><section className="tp-entry"><div className="tp-line"><label>记录名称<input data-testid="balance-record-name" maxLength={64} value={recordName} onChange={e=>setRecordName(e.target.value)}/></label><button type="button" data-testid="balance-record" disabled={pending} onClick={()=>attempt(record)}>收录完整比较</button></div>
        <div className="balance-scroll"><table data-testid="balance-summary"><thead><tr><th>列</th><th>计划额外权重 B</th><th>已驻留额外 B</th><th>未用权重 B</th><th>步</th><th>包</th><th>实发 B</th><th>跨机 B</th><th>首次位置 / 首行 / 最后交付</th><th>交付请求</th></tr></thead><tbody>{result.runs.map(r=><tr key={r.column}><th><button type="button" onClick={()=>attempt(()=>changeColumn(r.column))}>{label[r.column]}</button></th><td>{r.extraBytes}</td><td>{r.result.end===null?"0":r.extraBytes}</td><td>{r.unusedExtraBytes}</td><td>{fmt(r.result.end)}</td><td>{fmt(r.result.messages)}</td><td>{fmt(r.result.sent)}</td><td>{fmt(r.result.remote)}</td><td>{fmt(r.result.firstToken)}/{fmt(r.result.firstDelivery)}/{fmt(r.result.lastDelivery)}</td><td>{r.result.rows.filter(x=>x.status==="delivered").length}</td></tr>)}</tbody></table></div>
        <p>完整成功列按最后交付步排列：{result.runs.filter(r=>r.result.rows.length&&r.result.rows.every(x=>x.status==="delivered")).slice().sort((a,b)=>Number(a.result.lastDelivery)-Number(b.result.lastDelivery)).map(r=>label[r.column]+" "+fmt(r.result.lastDelivery)).join("；")||"无"}。相同步并列。只有相同且完整成功集合才可比较完成步；阶段差额来自绝对逻辑时钟，方向等待不可重复相加。</p><div className="tp-line"><label>对照起点<select value={pairA} onChange={e=>setPairA(e.target.value as BalanceColumn)}>{balanceColumns.map(c=><option key={c} value={c}>{label[c]}</option>)}</select></label><label>对照终点<select value={pairB} onChange={e=>setPairB(e.target.value as BalanceColumn)}>{balanceColumns.map(c=><option key={c} value={c}>{label[c]}</option>)}</select></label></div><div className="balance-scroll"><table><thead><tr><th>列差</th><th>结果</th><th>步差</th><th>阶段差</th><th>字节差 / 包差</th></tr></thead><tbody>{[[0,1],[1,2],[2,3],[balanceColumns.indexOf(pairA),balanceColumns.indexOf(pairB)]].map(([a,b],i)=>{const d=compareBalanceTiming(result.runs[a],result.runs[b]);return <tr key={i}><th>{label[d.from]} → {label[d.to]}</th><td>{d.comparable?"可比较":"仅事实，不宣布加速"}</td><td>{d.elapsed??"—"}</td><td>{JSON.stringify(d.deltas)}</td><td>{d.bytes} B / {d.packets}</td></tr>;})}</tbody></table></div></section>
        <section className="tp-entry"><h3>条目、候选与方向</h3><div className="tp-line">
          <label>列<select data-testid="balance-column" value={column} onChange={e=>attempt(()=>changeColumn(e.target.value as BalanceColumn))}>{balanceColumns.map(c=><option key={c} value={c}>{label[c]}</option>)}</select></label>
          <label>对齐<select value={alignment} onChange={e=>setAlignment(e.target.value as "step"|"selection")}><option value="step">同一绝对步</option><option value="selection">同一逻辑选择</option></select></label>
          <label>步号<input data-testid="balance-step" value={stepText} onChange={e=>setStepText(e.target.value)}/></label><button type="button" data-testid="balance-jump" onClick={()=>attempt(()=>jump(decimal(stepText,0,end??0,"步号")))}>跳转</button>
          <button type="button" disabled={observation?.previous==null} onClick={()=>attempt(()=>jump(observation?.previous??0))}>前事件</button><button type="button" disabled={observation?.next==null} onClick={()=>attempt(()=>jump(observation?.next??0))}>后事件</button>
          <button type="button" disabled={end===null} onClick={()=>setPlaying(v=>!v)}>{playing?"暂停":"播放"}</button></div>
          <div className="tp-line"><label>请求<select value={request} onChange={e=>setRequest(e.target.value)}>{result.source.source.settings.requests.map(r=><option key={r.id}>{r.id}</option>)}</select></label>
          <label>位置<input value={token} onChange={e=>setToken(e.target.value)}/></label><label>层<input value={layer} onChange={e=>setLayer(e.target.value)}/></label><label>选择<input value={choice} onChange={e=>setChoice(e.target.value)}/></label>
          <button type="button" data-testid="balance-locate" onClick={()=>attempt(()=>{const at=locate(column);if(at===null)throw Error("本列该逻辑动作尚未发生或已拒绝");jump(at);})}>定位选择</button></div>
          {selected&&<><p>{selected.result.plan.blockers.join("；")}</p><p>阶段步 {JSON.stringify(selected.result.times)}</p><p>请求终态 {selected.result.rows.map(r=>r.id+" "+r.status+" "+r.start+"→"+r.end).join("；")}</p>
          <details><summary>每份实际分担与资源峰值</summary><div className="balance-scroll"><table><thead><tr><th>专家</th><th>Rank</th><th>类型</th><th>获派</th><th>算完</th><th>交付</th></tr></thead><tbody>{selected.shares.map(s=><tr key={s.expert+"/"+s.rank}><td>E{s.expert}</td><td>R{s.rank}</td><td>{s.primary?"主份":"额外"}</td><td>{s.assigned}</td><td>{s.computed}</td><td>{s.delivered}</td></tr>)}</tbody></table></div><pre>{JSON.stringify(selected.result.ranks,null,2)}</pre></details></>}
          {selected?.firstMultiple&&<button type="button" onClick={()=>attempt(()=>jump(selected.firstMultiple?.step??0))}>首个多候选决定</button>}{result.firstDifference&&<p data-testid="balance-divergence">首个共同分歧：{result.firstDifference.local.request}/{result.firstDifference.local.token}/{result.firstDifference.local.layer}/{result.firstDifference.local.choice} · 就近 R{result.firstDifference.local.owner} @ {result.firstDifference.local.step}；均衡 R{result.firstDifference.balanced.owner} @ {result.firstDifference.balanced.step}</p>}
          {observation&&<><p data-testid="balance-observation">步 {fmt(observation.step)} · 轮 {observation.round??"—"} · 层 {observation.layer??"—"} · {observation.phase??"空闲"}</p>
          {observation.execution.length>0&&(()=>{const u=observation.execution.map(row=>row.length);const work=u.map((n,i)=>n*result.source.source.settings.compute*result.source.source.settings.members[i].multiplier);const sum=u.reduce((n,v)=>n+v,0),service=work.reduce((n,v)=>n+v,0);const max=Math.max(...u),maxWork=Math.max(...work);return <p data-testid="balance-skew">每卡 u={u.join(",")}；服务量={work.join(",")} 逻辑步；最忙 {u.flatMap((n,i)=>n===max?["R"+i]:[]).join(",")}；最长计算 {work.flatMap((n,i)=>n===maxWork?["R"+i]:[]).join(",")}；条目倾斜 {sum?u.length*max+"/"+sum:"不适用"}；服务倾斜 {service?work.length*maxWork+"/"+service:"不适用"}</p>;})()}
          <div className="balance-scroll"><table data-testid="balance-matrix"><thead><tr><th>归属→执行</th>{observation.matrix.map((_,i)=><th key={i}>R{i}</th>)}</tr></thead><tbody>{observation.matrix.map((row,i)=><tr key={i}><th>R{i}</th>{row.map((v,j)=><td key={j}>{v}</td>)}</tr>)}</tbody></table></div>
          {observation.decisions.filter(d=>d.ticket.request===request&&String(d.ticket.token)===token&&String(d.ticket.layer)===layer&&String(d.ticket.choice)===choice).map(d=><p key={d.ticket.request+"/"+d.ticket.choice} data-testid="balance-selected-decision">选中：E{d.ticket.expert}，权重 {d.ticket.weight}，归属 R{d.ticket.home}，主份 R{d.primary}，实际 R{d.ticket.owner}；{d.ticket.home===d.ticket.owner?"本地，不发包":"远端，反查下方往返包"}</p>)}
          <div className="balance-scroll"><table data-testid="balance-decisions"><thead><tr><th>逻辑选择</th><th>专家/权重</th><th>主份/归属/执行</th><th>候选前缀与键</th></tr></thead><tbody>{observation.decisions.map((d,i)=><tr key={i}><td><button type="button" onClick={()=>selectTicket(d.ticket)}>{d.ticket.request}/{d.ticket.token}/{d.ticket.layer}/{d.ticket.choice}</button></td><td>E{d.ticket.expert} / {d.ticket.weight}</td><td>R{d.primary} / R{d.ticket.home} / R{d.ticket.owner}</td><td>{d.candidates.map(c=>"R"+c.rank+" u="+c.prefix+" 预计="+c.projected+" "+(c.missing.length?"缺 "+c.missing.join(","):"键 "+c.key.join(","))).join("；")}</td></tr>)}</tbody></table></div>
          <div className="balance-scroll"><table data-testid="balance-packets"><thead><tr><th>阶段</th><th>方向</th><th>就绪/开始/结束/等待</th><th>实发/计划 B</th><th>前驱与逻辑条目</th></tr></thead><tbody>{observation.messages.map((m,i)=><tr key={i}><td>{m.phase}</td><td>R{m.sender}→R{m.receiver} {m.direction}</td><td>{m.ready}/{m.start??"—"}/{m.end??"—"}/{m.start===null?"—":m.start-m.ready}</td><td>{fmt(m.sent)}/{fmt(m.bytes)}</td><td>{m.previous??"无"} · {m.tickets.map(n=>{const t=observation.tickets[n];return t?<button type="button" key={n} onClick={()=>selectTicket(t)}>{t.request+"/"+t.token+"/"+t.layer+"/"+t.choice}</button>:"—";})}</td></tr>)}</tbody></table></div>
          {observation.decisions.filter(d=>d.ticket.request===request&&String(d.ticket.token)===token&&String(d.ticket.layer)===layer&&String(d.ticket.choice)===choice).map(d=>{const index=observation.tickets.indexOf(d.ticket);return <p key={index}>所选条目对应包：{observation.messages.flatMap((m,i)=>m.tickets.includes(index)?["#"+i+" "+m.phase+" R"+m.sender+"→R"+m.receiver]:[]).join("；")||"本地或该阶段尚未产生包"}</p>;})}<details><summary>事件、队列和归位</summary><pre>{JSON.stringify({active:observation.active,entry:observation.entry,events:observation.events,execution:observation.execution,terminals:observation.terminals},null,2)}</pre></details></>}
        </section></>:<p>先完成四列比较。</p>)}
      <section hidden={tab!=="history"} className="tp-history"><label>提取历史热度使用列<select value={historyColumn} onChange={e=>setHistoryColumn(e.target.value as BalanceColumn)}>{balanceColumns.map(c=><option key={c} value={c}>{label[c]}</option>)}</select></label>
        {archive.setups.map(s=><div className="tp-line" key={s.scene}>场景 {s.scene} · {s.source.source.settings.modelId}<button type="button" onClick={()=>attempt(()=>restore(s))}>恢复配置</button><button type="button" onClick={()=>attempt(()=>persist({...archive,setups:archive.setups.filter(x=>x!==s)},"删除保留配置？"))}>删除配置</button></div>)}
        {archive.records.map(item=><article className="tp-entry" key={item.id}><h3>{item.name}</h3><p>{item.expected.map(r=>label[r.column]+" "+fmt(r.metrics.end)).join("；")}</p><p role="status">{checks.get(item)??"未复核"}</p>
          <div className="tp-line"><button type="button" data-testid="balance-verify" disabled={pending} onClick={()=>verify(item)}>独立复算</button><button type="button" data-testid="balance-load" onClick={()=>attempt(()=>load(item))}>载入请求与故障</button><button type="button" onClick={()=>attempt(()=>historyHeat(item))}>提取已选列热度</button><button type="button" onClick={()=>attempt(()=>persist({...archive,records:archive.records.filter(x=>x!==item)},"删除「"+item.name+"」？"))}>删除记录</button></div>
          <details><summary>冻结输入与紧凑证据</summary><pre>{JSON.stringify(item,null,2)}</pre></details></article>)}
      </section>
    </div>
    {confirm&&<dialog ref={dialog} onCancel={e=>{e.preventDefault();dismiss();}} aria-label="确认修改"><h2>确认修改</h2><p>{confirm.text}</p><div className="tp-line"><button type="button" data-testid="balance-cancel" onClick={()=>dismiss()}>取消</button><button type="button" data-testid="balance-confirm" onClick={()=>dismiss(true)}>确认</button></div></dialog>}
  </section>;
}
