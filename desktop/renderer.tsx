import type { CutSearchArchive } from "../src/cut-search-record.ts";
import type { CutWindowArchive } from "../src/cut-window-record.ts";
import type { TripleArchive } from "../src/triple-record.ts";
import type { SchedulingRecord } from "../src/scheduling-record.ts";
import type { RoutingRecord } from "../src/routing-record.ts";
import { RoutingPanel } from "./routing-panel.tsx";
import { ClusterPanel } from "./cluster-panel.tsx";
import { TensorPanel } from "./tensor-panel.tsx";
import { HybridPanel } from "./hybrid-panel.tsx";
import { ExpertPanel } from "./expert-panel.tsx";
import type { TensorArchive } from "../src/tensor-record.ts";
import type { HybridArchive } from "../src/hybrid-record.ts";
import type { ExpertArchive } from "../src/expert-record.ts";
import type { BalanceArchive } from "../src/expert-balance-record.ts";
import type { RebalanceArchive } from "../src/expert-rebalance-record.ts";
import type { TensorExpertArchive } from "../src/tensor-expert-record.ts";
import type { MigrationArchive } from "../src/expert-migration-record.ts";
import { PipelinePanel } from "./pipeline-panel.tsx";
import type { PipelineArchive } from "../src/pipeline-record.ts";
import type { ClusterSetup } from "../src/cluster-setup.ts";
import type { ClusterArchive } from "../src/cluster-record.ts";
import "./cluster-panel.css";
import "./routing-panel.css";
import { canRestoreRepair, commitRepair, compareRepairEvidence, openRepairComparison, repairCurrent, repairRunEvidence, restoreRepair, type RepairChange, type RepairReceipt, type RepairSession } from "../src/deployment-repair.ts";
import { RepairComparison, repairChangeLabel } from "./repair-comparison.tsx";
import { capacityRepairTarget, poolStatus } from "../src/deployment-diagnosis.ts";
import { WorkspaceSplitter } from "./workspace-splitter.tsx";
import { RequestSchedulingPanel } from "./request-scheduling-panel.tsx";
import { ModelArchitecturePanel } from "./model-architecture-panel.tsx";
import { FrameworkPanel } from "./framework-panel.tsx";
import { SharedPrefixPanel } from "./shared-prefix-panel.tsx";
import { previewFramework, type FrameworkDraft } from "../src/framework-preflight.ts";
import { frameworkCatalog, isFrameworkId, isSimulationEngine } from "../src/inference-frameworks.ts";
import {deviceLabels,modelOptions} from "../src/workspace-identity.ts";
import {Identity,Target,Links,Metadata,caption,full} from "./identity.tsx";
import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { DiagnosisPanel, CurrentLedger, diagnosisCaption, focusControl,type Link } from "./diagnosis-panel.tsx";
import { Background, Controls, MarkerType, type NodeChangeset, type ReactFlowInstance, ReactFlow } from "@xyflow/react";
import { Terminal } from "@xterm/xterm";
import "@xyflow/react/dist/style.css";
import "@xterm/xterm/css/xterm.css";
import "./style.css";
import { SweepPanel } from "./sweep-panel.tsx";
import { SamplingPanel } from "./sampling-panel.tsx";
import { AdapterPanel } from "./adapter-panel.tsx";
import { ReportReviewPanel } from "./report-review-panel.tsx";
import { ResourcePanel } from "./resource-panel.tsx";
import { Phase3ResourcePanel } from "./phase3-resource-panel.tsx";
import { TeachingManifest } from "./teaching-manifest.tsx";
import type { TensorManifest } from "../src/resource-evidence.ts";
import { TimelinePanel } from "./timeline-panel.tsx";
import { ComparisonPanel } from "./comparison-panel.tsx";
import { FaultPanel } from "./fault-panel.tsx";
import { explainConfigOrigin } from "../src/config-origin.ts";
import { ConfigError, previewConfig } from "../src/config-draft.ts";
import { virtualPath } from "../src/workspace-files.ts";
import { CardLedger, GpuShardingPanel } from "./gpu-sharding-panel.tsx";
import { workspaceContextCapacity } from "../src/deployment.ts";
import { GiB } from "../src/domain.ts";
import { resolveDeployment } from "../src/deployment-binding.ts";
import { workspaceModels as models } from "../src/model-registry.ts";
import { createReferenceWorkspace } from "../src/reference-workspace.ts";
import type { Position } from "../src/project-file.ts";
import { activeScene, copyBaseline, decodeExperiment, encodeExperiment, experimentEnvelope, legacyExperimentEnvelope, needsExperimentV8, projectWriteSchema, switchScene, type Experiment, type ScenarioId } from "../src/experiment.ts";
import { type Action, type ConnectionKind, type DeviceKind, Workspace } from "../src/workspace.ts";
import { WorkspaceShell } from "../src/workspace-shell.ts";

declare global { interface Window { schedulingClose: {setDirty(dirty:boolean):void};projectFiles: {open():Promise<string|null>;save(text:string):Promise<string|null>}; } }
type Input<T = Action> = T extends Action ? Omit<T,"id"|"source"|"expectedRevision"> : never;
const names: Record<DeviceKind,string> = {host:"虚拟主机",cpu:"CPU",gpu:"GPU",ram:"RAM",storage:"存储",os:"操作系统",backend:"后端",engine:"引擎",model:"模型",endpoint:"虚拟端点",client:"客户端","request-generator":"请求发生器"};
const edges: ConnectionKind[] = ["CONTAINS","ATTACHED_TO","RUNS_ON","USES","LOADS","EXPOSES","CONNECTS_TO"];
const exactBytes = (n:number) => n.toLocaleString("en-US")+" B";
const bytes = (n:number) => `${(n/GiB).toFixed(2)} GiB`;
const errorText = (e:unknown) => e instanceof Error ? e.message : "未知错误";
function initial(reference:boolean): Experiment {
  return {projectId:crypto.randomUUID(),name:reference?"单机参考实验":"新实验",createdAt:new Date().toISOString(),active:"A",a:{workspace:reference?createReferenceWorkspace():new Workspace(),positions:new Map<string,Position>()}};
}

function Console({workspace}:{workspace:Workspace}) {
  const holder=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const term=new Terminal({cursorBlink:true,fontSize:12,rows:10,cols:70,theme:{background:"#0c1826",foreground:"#d6eaf4"}});
    // The restricted shell has no Tab completion; let Tab and Shift+Tab traverse the workspace.
    term.attachCustomKeyEventHandler(event=>event.key!=="Tab");
    const element=holder.current;
    if (!element) return;
    term.open(element);
    const size=()=>term.resize(Math.max(20,Math.floor(element.clientWidth/7.4)),Math.max(4,Math.floor(element.clientHeight/16)));
    const observer=new ResizeObserver(size); observer.observe(element);
    const shell=new WorkspaceShell(workspace);
    const history:string[]=[];
    let index=0, line="";
    const prompt=()=>term.write("sim> ");
    const replace=(value:string)=>{line=value;term.write("\r\x1b[2Ksim> "+line);};
    term.writeln("Simulation | Virtual Shell | help");prompt();
    const disposable=term.onData((data)=>{
      if(data === "\x1b[A" || data === "\x1b[B"){
        index=Math.max(0,Math.min(history.length,index+(data==="\x1b[A"?-1:1)));replace(history[index]??"");return;
      }
      if(data==="\t"){if("simulate".startsWith(line)&&line)replace("simulate");return;}
      for(const char of data) {
        if(char==="\r" || char==="\n") {
          const cmd=line.trim();line="";term.writeln("");
          if(cmd) {
            history.push(cmd);if(history.length>100)history.shift();index=history.length;
            if(cmd==="clear")term.clear();
            else if(cmd==="exit")term.writeln("Use the window controls to close the lab.");
            else try {term.writeln(shell.execute(cmd).replace(/\r?\n/g,"\r\n"));} catch(e){term.writeln(errorText(e).replace(/[\p{Cc}\p{Cf}]/gu," "));}
          }
          prompt();
        } else if (char==="\x7f") {if(line.length)replace(line.slice(0,-1));}
        else if(/[\x20-\x7e]/.test(char)&&line.length<512){line+=char;term.write(char);}
      }
    });
    return ()=>{observer.disconnect();disposable.dispose();term.dispose();};
  },[workspace]);
  return <div className="terminal" ref={holder} aria-label="Simulation Shell"/>;
}

function ConfigEditor({workspace, snapshot, busy}: {
  workspace: Workspace;
  snapshot: Workspace["snapshot"];
  busy: boolean;
}) {
  const [path, setPath] = useState("/config/deploy.json");
  const [edited, setEdited] = useState(false);
  const [text, setText] = useState('{\n  "context": 8192\n}');
  const [message, setMessage] = useState("");
  const [preview, setPreview] = useState<ReturnType<typeof previewConfig>>();
  const files = snapshot.files.filter(file => file.kind === "text" && file.path.startsWith("/config/"));
  const current = files.find(file => file.path === path);
  const saved = current?.text === text;
  const stale = preview && preview.revision !== snapshot.revision;
  function clear() { setPreview(undefined); setMessage(""); }
  function edit() {
    clear();
    try {
      const normalized = virtualPath(path);
      if (!normalized.startsWith("/config/") || normalized !== path) throw new Error("请输入 /config/ 下的虚拟文件路径");
      const result = workspace.dispatch({type:"EDIT_VIRTUAL_FILE", mode:"write", path:normalized, text, id:crypto.randomUUID(), source:"GUI", expectedRevision:snapshot.revision});
      if(result.ok)setEdited(false);
      setMessage(result.ok ? "虚拟草稿已保存，尚未应用" : result.message);
    } catch (error) { setMessage(errorText(error)); }
  }
  function inspect(diff:boolean) {
    clear();
    try {
      const result = previewConfig(workspace.snapshot, path);
      if (diff) setPreview(result);
      setMessage(diff ? "仅预览，尚未应用" : "配置校验通过，尚未应用");
    } catch (error) {
      setMessage(error instanceof ConfigError ? [error.code,error.at,error.message].join(" · ") : errorText(error));
    }
  }
  function commit() {
    if (!preview || !saved || stale || !preview.mayApply) return;
    const result = workspace.dispatch({type:"APPLY_CONFIG_FILE", path:preview.path, id:crypto.randomUUID(), source:"GUI", expectedRevision:preview.revision});
    setPreview(undefined);
    setMessage(result.ok ? "配置已应用，模拟未启动" : result.message);
  }
  return <details className="fields divider" data-testid="config-editor" data-pending={edited&&!saved}>
    <summary>虚拟配置文件 · Simulation</summary>
    <small>llama.cpp v1.1.1：虚拟模型路径、显式上下文和 GPU 层。Ollama v0.40.22：虚拟 list/show/run/ps/stop，无推理、无下载。真实兼容性 Unknown。</small>
    <div className="fields">
      <label>打开虚拟草稿<select aria-label="打开虚拟草稿" value="" onChange={event=>{
        const file = files.find(item => item.path === event.target.value);
        if(file) {clear(); setEdited(false); setPath(file.path); setText(file.text ?? "");}
      }}><option value="">选择 /config 文件</option>{files.map(file=><option key={file.path}>{file.path}</option>)}</select></label>
      <label>虚拟配置路径<input aria-label="虚拟配置路径" value={path} maxLength={160} onChange={event=>{clear();setEdited(true);setPath(event.target.value);}}/></label>
      <label>草稿内容<textarea aria-label="草稿内容" maxLength={8192} rows={5} value={text} onChange={event=>{clear();setEdited(true);setText(event.target.value);}}/></label>
      <div className="row"><button disabled={busy || saved} onClick={edit}>保存草稿</button><button disabled={!saved} onClick={()=>inspect(false)}>校验草稿</button><button disabled={!saved} onClick={()=>inspect(true)}>预览差异</button></div>
      <small role="status">{stale?"工作区已变化，请重新预览。":message}</small>
      {preview&&<div data-testid="config-preview"><small>{preview.rule} · {preview.engineVersion} · 服务 {preview.affectedService.id}</small>
        <ul>{preview.fields.map(field=><li key={field.field}>{field.field}: {field.before} → {field.normalized}<br/><small>{String(field.input)} · {field.source} · {field.reason}</small></li>)}</ul>
        {preview.resourceDiff&&<p data-testid="config-kv-diff">K/V：{preview.resourceDiff.before} → {preview.resourceDiff.normalized} · {preview.resourceDiff.rule} · {preview.resourceDiff.source}</p>}
        <details><summary>预计资源变化</summary><pre className="details">{JSON.stringify(preview.resources,null,2)}</pre></details>
        <div className="row"><button onClick={commit} disabled={busy||!saved||stale||!preview.mayApply}>确认应用配置</button><button onClick={clear}>取消预览</button></div>
      </div>}
      {snapshot.configOrigin&&<details data-testid="config-origin"><summary>当前配置来源</summary>
        <small>{snapshot.configOrigin.rule} · {snapshot.configOrigin.engineVersion}</small>
        <ul className="config-origin-rows">{snapshot.configOrigin.fields.map(entry=><li key={entry.field} data-field={entry.field} data-origin={entry.kind}>
          <strong>{entry.field}</strong>: {String(entry.input)} → {String(entry.normalized)}<br/><small>{entry.kind} · {entry.location} · {explainConfigOrigin(entry.kind)}</small>
        </li>)}</ul>
      </details>}
    </div>
  </details>;
}

function experimentHistorySignature(project:Experiment){return JSON.stringify([project.schedulingRecords??[],project.routingRecords??[],project.cluster??null,project.pipeline??null,project.tensor??null,project.hybrid??null,project.expert??null,project.balance??null,project.rebalance??null,project.migration??null,project.tensorExpert??null,project.triple??null,project.cutSearch??null,project.cutWindow??null]);}
function App(){
  const [project,setProject]=useState(()=>initial(true));
  const [savedScheduling,setSavedScheduling]=useState(()=>experimentHistorySignature(project));
  const schedulingSignature=experimentHistorySignature(project);
  const schedulingDirty=schedulingSignature!==savedScheduling;
  const [tripleDirty,setTripleDirty]=useState(false);
  const [tensorExpertDirty,setTensorExpertDirty]=useState(false);
  const [migrationDraftDirty,setMigrationDraftDirty]=useState(false);
  React.useLayoutEffect(()=>{window.schedulingClose.setDirty(schedulingDirty||migrationDraftDirty||tensorExpertDirty||tripleDirty);},[schedulingDirty,migrationDraftDirty,tensorExpertDirty,tripleDirty]);

  const [revision,setRevision]=useState(0);
  const flow=useRef<ReactFlowInstance|null>(null);
  const targetOrigin=useRef<HTMLElement|null>(null);
  const eventOrigin=useRef<HTMLElement|null>(null);
  const shardingResourceOrigin=useRef<{epoch:number;node:HTMLElement}|null>(null);
  const viewport=useRef<ReturnType<ReactFlowInstance["getViewport"]>>();
  const canvasOrigin=useRef<{node:HTMLElement;id:string;view?:ReturnType<ReactFlowInstance["getViewport"]>}>();
  const [highlight,setHighlight]=useState<Link & {software?:string}>();
  const [request,setRequest]=useState<{event?:number;device?:string;epoch:number}>();
  const [endpoints,setEndpoints]=useState({from:"",to:""});
  const [repairing,setRepairing]=useState(false);
  const [capacityEdit,setCapacityEdit]=useState<{
    workspace: Workspace; revision: number; serial: number; deviceId: string;
  }>();
  const [repairSession,setRepairSession]=useState<RepairSession>();
  const [repairReceipt,setRepairReceipt]=useState<RepairReceipt>();
  const [restoreConfirm,setRestoreConfirm]=useState(false);
  const [drafts,setDrafts]=useState(()=>new Map<string,{label?:string;size?:string}>());
  const [selected,setSelected]=useState("");
  const [edgeType,setEdgeType]=useState<ConnectionKind>("CONTAINS");
  const [message,setMessage]=useState("");
  const [includeTrace,setIncludeTrace]=useState(false);
  const [configSession,setConfigSession]=useState(0);
  const [nodeMeasurements,setNodeMeasurements]=useState(new Map<string,{width:number;height:number}>());
  const [sweepOpen,setSweepOpen]=useState(false);
  const [routingOpen,setRoutingOpen]=useState(false);
  const [routingVisited,setRoutingVisited]=useState(false);
  const [clusterOpen,setClusterOpen]=useState(false);
  const [clusterVisited,setClusterVisited]=useState(false);
  const [tensorOpen,setTensorOpen]=useState(false);const [tensorVisited,setTensorVisited]=useState(false);
  const [hybridOpen,setHybridOpen]=useState(false);const [hybridVisited,setHybridVisited]=useState(false);
  const [expertOpen,setExpertOpen]=useState(false);const [expertVisited,setExpertVisited]=useState(false);
  const [pipelineOpen,setPipelineOpen]=useState(false);const [pipelineVisited,setPipelineVisited]=useState(false);const [pipelineSeed,setPipelineSeed]=useState<ClusterSetup>();
  const [section,setSection]=useState<"device"|"deploy"|"diagnosis"|"resources">("deploy");
  const [toolsOpen,setToolsOpen]=useState(false);
  const [filesOpen,setFilesOpen]=useState(false);
  const [schedulingRequest,setSchedulingRequest]=useState(0);
  const [savedExperimentsRequest,showSavedExperiments]=useState(0);
  const [schedulingOrigin,setSchedulingOrigin]=useState<HTMLElement|null>(null);
  const toolsEntry=useRef<HTMLButtonElement>(null);
  const filesEntry=useRef<HTMLButtonElement>(null);
  const navigationTicket=useRef(0);
  const sectionScroll=useRef(new Map<typeof section,number>());
  const fileTicket=useRef(0);
  const filing=useRef(false);
  const [fileBusy,setFileBusy]=useState(false);
  const [reviewOpen,setReviewOpen]=useState(false);
  const restoreReviewFocus=useRef(false);
  useEffect(()=>{if(!reviewOpen&&restoreReviewFocus.current){restoreReviewFocus.current=false;toolsEntry.current?.focus();}},[reviewOpen]);
  const [samplingOpen,setSamplingOpen]=useState(false);
  const [adapterOpen,setAdapterOpen]=useState(false);
  const adapterEntry=useRef<HTMLButtonElement>(null);
  const restoreAdapterFocus=useRef(false);
  useEffect(()=>{if(!adapterOpen&&restoreAdapterFocus.current){restoreAdapterFocus.current=false;toolsEntry.current?.focus();}},[adapterOpen]);
  const samplingEntry=useRef<HTMLButtonElement>(null);
  const restoreSamplingFocus=useRef(false);
  useEffect(()=>{if(!samplingOpen&&restoreSamplingFocus.current){restoreSamplingFocus.current=false;toolsEntry.current?.focus();}},[samplingOpen]);
  const scene=activeScene(project);
  const {workspace,positions}=scene;
  const liveWorkspace=useRef(workspace);
  useEffect(()=>workspace.subscribe(()=>setRevision(n=>n+1)),[workspace]);
  const snapshot=workspace.snapshot;
  const current=snapshot.devices.find(d=>d.id===selected);
  const deployment=snapshot.deployment;
  const history=workspace.diagnoses;
  const repairTarget=capacityRepairTarget(snapshot, history.at(-1));
  const activeCapacityRepair=repairTarget &&
    capacityEdit?.workspace===workspace && capacityEdit.revision===snapshot.revision &&
    capacityEdit.serial===repairTarget.serial && capacityEdit.deviceId===repairTarget.deviceId &&
    capacityEdit.deviceId===selected &&
    highlight?.ids[0]===selected ? repairTarget : null;
  const tags=deviceLabels(snapshot.devices);
  const label=(d:(typeof snapshot.devices)[number])=>caption(tags,d.id);
  const epoch=workspace.runEpoch;
  function afterNavigation(render:()=>void){
    const ticket=++navigationTicket.current, runEpoch=workspace.runEpoch;
    requestAnimationFrame(()=>{if(ticket===navigationTicket.current&&liveWorkspace.current===workspace&&workspace.runEpoch===runEpoch)render();});
  }
  function showSection(next:typeof section,selector?:string){
    const ticket=++navigationTicket.current;
    const currentWorkspace=workspace;
    const currentEpoch=epoch;
    const sourceFocus=document.activeElement;
    if(next!==section){
      const previous=document.getElementById("workbench-"+section);
      if(previous&&!previous.hidden)sectionScroll.current.set(section,previous.scrollTop);
    }
    setSection(next);
    requestAnimationFrame(()=>{
      if(ticket!==navigationTicket.current||liveWorkspace.current!==currentWorkspace||currentWorkspace.runEpoch!==currentEpoch)return;
      const visible=document.getElementById("workbench-"+next);
      if(!visible||visible.hidden)return;
      const active=document.activeElement;
      // Chromium can deliver a fresh Tab/click before this queued reveal.
      // An explicit newer focus is authoritative; don't hide it with saved scroll
      // or replace it with the deferred anchor. Body is the normal hidden-origin fallback.
      const focusMoved=!!active&&active!==sourceFocus&&active!==document.body&&
        active.isConnected&&!active.closest("[hidden],[inert]");
      if(next!==section&&!(focusMoved&&visible.contains(active)))visible.scrollTop=sectionScroll.current.get(next)??0;
      if(selector&&!focusMoved)focusControl(selector);
    });
  }
  function back(source:typeof targetOrigin){
    const node=source.current;
    source.current=null;
    if(source===targetOrigin){
      setHighlight(undefined);setRepairing(false);setCapacityEdit(undefined);
      if(viewport.current)flow.current?.setViewport(viewport.current);
      viewport.current=undefined;
      if(node===canvasOrigin.current?.node)canvasOrigin.current=undefined;
    }else {
      setRequest(undefined);
      const origin=canvasOrigin.current;
      if(origin?.node.isConnected){
        setSelected(origin.id);setHighlight({ids:[origin.id],edges:[]});showSection("device");
        targetOrigin.current=origin.node;viewport.current=origin.view;
        requestAnimationFrame(()=>{if(canvasOrigin.current===origin)focusControl("#related")});
        return;
      }
    }
    if(node?.isConnected&&node.closest('[data-testid=routing-panel]')){
      setRoutingOpen(true);requestAnimationFrame(()=>{if(node.isConnected&&!node.closest('[hidden],[inert]')){node.focus({preventScroll:true});node.scrollIntoView({block:'nearest'});}});return;
    }
    if(node?.isConnected&&node.closest('[data-testid=multi-gpu-sweep-panel]')){
      setSweepOpen(true);requestAnimationFrame(()=>{if(node.isConnected&&!node.closest('[hidden],[inert]')){node.focus({preventScroll:true});node.scrollIntoView({block:'nearest'});}});return;
    }
    const panel=node?.closest<HTMLElement>("[data-workbench-section]")?.dataset.workbenchSection as typeof section|undefined;
    if(node?.isConnected&&panel&&panel!==section){
      showSection(panel);
      const ticket=navigationTicket.current;
      requestAnimationFrame(()=>{if(ticket===navigationTicket.current&&liveWorkspace.current===workspace&&workspace.runEpoch===epoch&&node.isConnected&&!node.closest("[hidden],[inert]")){node.focus({preventScroll:true});node.scrollIntoView({block:"nearest"});}});
      return;
    }
    if(node?.isConnected&&node.getClientRects().length&&!node.matches(":disabled")&&!node.closest("[inert]")){
      node.focus({preventScroll:true});node.scrollIntoView({block:"center"});
      if(document.activeElement===node)return;
    }
    setMessage("来源已隐藏或不可用，已返回当前工作区");
    focusControl(document.querySelector("#outcome")?"#outcome":".toolbar button");
  }
  function inspect(query:{event?:number;device?:string},origin:HTMLElement){
    eventOrigin.current=origin;
    setRequest({...query,epoch});
  }
  function selectCanvasDevice(id:string,node:HTMLElement|null){
    targetOrigin.current=node;viewport.current=flow.current?.getViewport();
    canvasOrigin.current=node?{node,id,view:viewport.current}:undefined;
    showSection("device","#located");setSelected(id);setRepairing(false);setCapacityEdit(undefined);
    setHighlight({ids:[id],edges:[]});
  }
  function locate(link:Link & {software?:string},origin:HTMLElement,field?:string){
    setCapacityEdit(undefined);
    if(!origin.closest("[data-testid=timeline]"))canvasOrigin.current=undefined;
    targetOrigin.current=origin;
    viewport.current=flow.current?.getViewport();
    setRepairing(false);setHighlight(link);setSelected(link.ids[0]);
    const os=link.software?"[data-register="+JSON.stringify(link.software)+"]:enabled":undefined;
    showSection("device",field??os??"#located");
    const area=document.querySelector(".canvas");
    if(flow.current&&area){
      const bounds=flow.current.getNodesBounds(link.ids);
      const zoom=Math.max(.25,Math.min(1.2,area.clientWidth*.79/bounds.width,area.clientHeight*.79/bounds.height));
      flow.current.setViewport({x:area.clientWidth/2-(bounds.x+bounds.width/2)*zoom,y:area.clientHeight/2-(bounds.y+bounds.height/2)*zoom,zoom});
    }
  }
  React.useLayoutEffect(()=>{
    shardingResourceOrigin.current=null;
    if(targetOrigin.current||eventOrigin.current){
      setMessage("原定位已失效，已返回当前工作区");
      const focused=document.activeElement;
      if(focused===document.body||!focused?.isConnected||focused.closest("[hidden],[inert]")){
        focusControl('.workbench-top button[aria-pressed="true"]');
      }
    }
    setHighlight(undefined);setRequest(undefined);setRepairing(false);setCapacityEdit(undefined);
    targetOrigin.current=eventOrigin.current=null;
    viewport.current=undefined;canvasOrigin.current=undefined;
  },[workspace,epoch,configSession]);
  useEffect(()=>{const frame=requestAnimationFrame(()=>flow.current?.fitView({padding:.15,maxZoom:1}));return ()=>cancelAnimationFrame(frame)},[workspace,snapshot.devices.length]);
  const engineDevices=snapshot.devices.filter(d=>d.kind==="engine");
  const modelDevices=snapshot.devices.filter(d=>d.kind==="model");
  const selectedEngine=deployment?.engineDeviceId??engineDevices[0]?.id??"";
  const selectedModel=deployment?.modelDeviceId??modelDevices[0]?.id??"";
  const deploymentForm=useRef<HTMLFormElement>(null);
  const draftBaseline=useRef<FrameworkDraft|undefined>(undefined);
  const registration=useRef<{id:string;software:string}|null>(null);
  const [candidateDraft,setCandidateDraft]=useState<FrameworkDraft>();
  const formKey="deployment-"+configSession+JSON.stringify([selectedEngine,selectedModel,deployment?.engine,deployment?.model,deployment?.context,deployment?.precision,deployment?.gpuLayers,deployment?.parallel,deployment?.sharedPrefixTokens,deployment?.gpuPlacement]);
  const busy=["running","paused","ready"].includes(deployment?.status??"");
  const editBlocked=busy||workspace.inputsFrozen;
  const dispatch=(action:Input, expectedRevision=workspace.snapshot.revision)=>{
    const result=workspace.dispatch({...action,id:crypto.randomUUID(),source:"GUI",expectedRevision});
    setMessage(result.ok?"":result.code+" · "+result.message);
    if(!result.ok&&(action.type==="START_SIMULATION"||action.type==="STEP_SIMULATION"))showSection("diagnosis","#preflight");
    return result.ok;
  };
  useEffect(()=>{
    if(deployment?.status!=="running")return;
    const expected=workspace.snapshot.revision;
    const timer=setTimeout(()=>{
      if(liveWorkspace.current!==workspace)return;
      const result=workspace.dispatch({type:"TICK_SIMULATION",id:crypto.randomUUID(),source:"INTERNAL",expectedRevision:expected});
      if(!result.ok&&result.code!=="CONFLICT")setMessage(result.message);
    },260);
    return ()=>clearTimeout(timer);
  },[workspace,deployment?.status,revision]);
  function replace(next:typeof project,preserveSchedulingEdits=false){
    if(!preserveSchedulingEdits)setSavedScheduling(experimentHistorySignature(next));
    setRoutingOpen(false);setRoutingVisited(false);setClusterOpen(false);setClusterVisited(false);setPipelineOpen(false);setPipelineVisited(false);setPipelineSeed(undefined);setTensorOpen(false);setTensorVisited(false);setHybridOpen(false);setHybridVisited(false);setExpertOpen(false);setExpertVisited(false);setMigrationDraftDirty(false);setTensorExpertDirty(false);setTripleDirty(false);
    ++fileTicket.current;
    ++navigationTicket.current;
    sectionScroll.current.clear();
    setSchedulingOrigin(null);
    setNodeMeasurements(new Map());
    setSamplingOpen(false);setToolsOpen(false);setFilesOpen(false);setSection("deploy");
    setRepairSession(undefined);setRepairReceipt(undefined);setRestoreConfirm(false);
    liveWorkspace.current=activeScene(next).workspace;
    setEndpoints({from:'',to:''});setEdgeType('CONTAINS');setDrafts(new Map());setRequest(undefined);setHighlight(undefined);setProject(next);setSelected("");setMessage("");setConfigSession(n=>n+1);
  }
  function pendingEdits(){
    const pending:string[]=[];
    if(candidateDraft&&JSON.stringify(candidateDraft)!==JSON.stringify(draftBaseline.current))pending.push("部署配置");
    if(drafts.size)pending.push("设备属性");
    if(tripleDirty)pending.push("TP+PP+EP 混合推理草稿");
    if(tensorExpertDirty)pending.push("TP+EP 混合推理草稿");
    if(migrationDraftDirty)pending.push("专家权重迁移草稿");
    const metadata=document.querySelector<HTMLTextAreaElement>("[name=modelJson]");
    if(metadata?.value.trim())pending.push("模型元数据");
    if(document.querySelector('[data-testid="config-editor"][data-pending="true"]'))pending.push("虚拟配置文件");
    const fault=document.querySelector<HTMLFormElement>("[data-fault-draft]");
    if(fault){const f=new FormData(fault);const input=[f.get("faultKind"),f.get("faultId"),f.get("faultTarget"),f.get("faultParameter")??""];if(JSON.stringify(input)!==fault.dataset.faultDraft)pending.push("故障计划");}
    return pending;
  }
  function replacementQuestion(action:string,always=false,replaceProject=false){
    const pending=pendingEdits();
    const unsaved=replaceProject&&schedulingDirty;
    return (!always&&!pending.length&&!unsaved)||window.confirm(action+
      (pending.length?" 以下未应用编辑不会保存："+pending.join("、")+"。":"")+
      (unsaved?" 调度实验改动尚未写入工程文件。":""));
  }
  const latestReplacementQuestion=useRef(replacementQuestion);
  React.useLayoutEffect(()=>{latestReplacementQuestion.current=replacementQuestion;});
  function changeScene(id:ScenarioId) {
    if (id===project.active) return;
    try{const next=switchScene(project,id);if(replacementQuestion("要切换场景吗？"))replace(next,true);}catch(error){setMessage(errorText(error));}
  }
  function copyA() {
    if(!replacementQuestion(project.b?"从冻结的 A 恢复 B？B 当前配置和运行记录会被替换。":"冻结 A 并复制 B？",Boolean(project.b)))return;
    try{replace(copyBaseline(project),true);}catch(error){setMessage(errorText(error));}
  }
  function updateCanvasNodes(changes:NodeChangeset){
    if(liveWorkspace.current!==workspace)return;
    const dimensions=changes.getByType("dimensions");
    // Controlled React Flow nodes must retain their real measured dimensions.
    // Otherwise a simulation rerender can discard handle geometry and hide edges.
    if(dimensions.length)setNodeMeasurements(old=>{
      if(liveWorkspace.current!==workspace)return old;
      let next=old;
      for(const {id,dimensions:size} of dimensions){
        const previous=old.get(id);
        if(!size||size.width<=0||size.height<=0||(previous?.width===size.width&&previous.height===size.height))continue;
        if(next===old)next=new Map(old);
        next.set(id,size);
      }
      return next;
    });
    for(const change of changes.getByType("position"))if(change.position)move(change.id,change.position);
  }
  function move(id:string, point:Position){
    if(editBlocked)return;
    setProject(old=>{
      if(activeScene(old).workspace!==workspace)return old;
      const field=old.active==="B"?"b":"a";
      return {...old,[field]:{...activeScene(old),positions:new Map(activeScene(old).positions).set(id,point)}};
    });
  }
  const add=(kind:DeviceKind, point?:Position)=>{
    const id=crypto.randomUUID();
    const capacity=kind==="gpu"?8*GiB:kind==="ram"?16*GiB:kind==="storage"?128*GiB:undefined;
    if(dispatch({type:"CREATE_DEVICE",device:{id,kind,name:names[kind],capacityBytes:capacity,enabled:true}})){
      setSelected(id);showSection("device");
      if(point)move(id,point);
    }
  };
  function saveExercise(teachingManifest:TensorManifest){
    if(editBlocked)return;
    setProject(old=>{
      if(activeScene(old).workspace!==workspace||workspace.inputsFrozen)return old;
      return {...old,[old.active==="B"?"b":"a"]:{...activeScene(old),teachingManifest}};
    });
  }
  function updateScheduling(records:readonly SchedulingRecord[]){
    const next={...project,schedulingRecords:records};
    encodeExperiment(next,false);
    setProject(next);
  }
  function updateRouting(records:readonly RoutingRecord[]){
    const next={...project,routingRecords:records};
    encodeExperiment(next,includeTrace);
    setProject(next);
  }
  function updateTensor(tensor:TensorArchive|undefined){const next={...project,tensor};encodeExperiment(next,includeTrace);setProject(next);}
  function updateHybrid(hybrid:HybridArchive|undefined){const next={...project,hybrid};encodeExperiment(next,includeTrace);setProject(next);}
  function updateExpert(expert:ExpertArchive|undefined){const next={...project,expert};encodeExperiment(next,includeTrace);setProject(next);}
  function updateBalance(balance:BalanceArchive|undefined){const next={...project,balance};encodeExperiment(next,includeTrace);setProject(next);}
  function updateRebalance(rebalance:RebalanceArchive|undefined){const next={...project,rebalance};encodeExperiment(next,includeTrace);setProject(next);}
  function updateTriple(triple:TripleArchive|undefined){
    const next={...project,triple};
    encodeExperiment(next,includeTrace);
    setProject(next);
  }
  function updateCutSearch(cutSearch:CutSearchArchive|undefined){
    const next={...project,cutSearch};
    encodeExperiment(next,includeTrace);
    setProject(next);
  }
  function updateCutWindow(cutWindow:CutWindowArchive|undefined){
    const next={...project,cutWindow};
    encodeExperiment(next,includeTrace);
    setProject(next);
  }
  function updateTensorExpert(tensorExpert:TensorExpertArchive|undefined){
    const next={...project,tensorExpert};
    encodeExperiment(next,includeTrace);
    setProject(next);
  }
  function updateMigration(migration:MigrationArchive|undefined){const next={...project,migration};encodeExperiment(next,includeTrace);setProject(next);}
  function updatePipeline(pipeline:PipelineArchive|undefined){const next={...project,pipeline};encodeExperiment(next,includeTrace);setProject(next);}
  function updateCluster(cluster:ClusterArchive|undefined){const next={...project,cluster};encodeExperiment(next,includeTrace);setProject(next);}
  async function save(){
    if(filing.current)return;
    filing.current=true;setFileBusy(true);
    const ticket=fileTicket.current;
    try {
      const text=encodeExperiment(project,includeTrace);
      const sourceSchema=projectWriteSchema(project,includeTrace);
      const fileSchema=experimentEnvelope(project,includeTrace);
      const fileBaseSchema=needsExperimentV8(project,includeTrace)?8:sourceSchema;
      const result=await window.projectFiles.save(text);
      if(ticket!==fileTicket.current||liveWorkspace.current!==workspace)return;
      if(result){
        setSavedScheduling(schedulingSignature);
        const written=JSON.parse(text);const priorSchemaVersion=written.priorSchemaVersion;const prePipelineSchemaVersion=written.prePipelineSchemaVersion;const preTensorSchemaVersion=written.preTensorSchemaVersion;const preHybridSchemaVersion=written.preHybridSchemaVersion;const preExpertSchemaVersion=written.preExpertSchemaVersion;const preBalanceSchemaVersion=written.preBalanceSchemaVersion;
        const preClusterSchemaVersion=written.preClusterSchemaVersion;
        const preRebalanceSchemaVersion=written.preRebalanceSchemaVersion;
        const preMigrationSchemaVersion=written.preMigrationSchemaVersion;
        const preTripleSchemaVersion=written.preTripleSchemaVersion;const preCutSearchSchemaVersion=written.preCutSearchSchemaVersion;
        const preCutWindowSchemaVersion=written.preCutWindowSchemaVersion;
        const preTensorExpertSchemaVersion=written.preTensorExpertSchemaVersion;
        setProject(old=>activeScene(old).workspace===workspace&&experimentHistorySignature(old)===schedulingSignature?{...old,sourceSchema,fileSchema,fileBaseSchema,priorSchemaVersion,preClusterSchemaVersion,prePipelineSchemaVersion,preTensorSchemaVersion,preHybridSchemaVersion,preExpertSchemaVersion,preBalanceSchemaVersion,preRebalanceSchemaVersion,preMigrationSchemaVersion,preTensorExpertSchemaVersion,preTripleSchemaVersion,preCutSearchSchemaVersion,preCutWindowSchemaVersion}:old);
      }
      if(result)setMessage(`已保存 ${result}`);
    } catch(e){if(ticket===fileTicket.current&&liveWorkspace.current===workspace)setMessage(errorText(e));}
    finally{filing.current=false;setFileBusy(false);}
  }
  async function open(){
    if(filing.current)return;
    filing.current=true;setFileBusy(true);
    const ticket=fileTicket.current;
    try {
      const text=await window.projectFiles.open();
      if(text===null||ticket!==fileTicket.current||liveWorkspace.current!==workspace)return;
      const opened=decodeExperiment(text);
      if(!latestReplacementQuestion.current("打开工程并替换当前工作区？",false,true))return;
      replace(opened);setIncludeTrace(Boolean(opened.a.importedTrace||opened.b?.importedTrace));
    }catch(e){if(ticket===fileTicket.current&&liveWorkspace.current===workspace)setMessage(errorText(e));}
    finally{filing.current=false;setFileBusy(false);}
  }
  function readDraft(form:FormData):FrameworkDraft|undefined{
    const engine=form.get("engine");
    if(!isFrameworkId(engine))return;
    const sharding = String(form.get("gpuPlacement")??"");
    return {...(sharding?{gpuPlacement:JSON.parse(sharding)}:{}),engine,engineDeviceId:String(form.get("engineDeviceId")??""),modelDeviceId:String(form.get("modelDeviceId")??""),model:String(form.get("model")??""),context:String(form.get("context")??""),parallel:String(form.get("parallel")??""),sharedPrefixTokens:String(form.get("sharedPrefixTokens")??"0"),gpuLayers:String(form.get("gpuLayers")??""),precision:String(form.get("precision")??"")};
  }
  React.useLayoutEffect(()=>{const node=deploymentForm.current;if(node)draftBaseline.current=readDraft(new FormData(node));},[formKey]);
  React.useLayoutEffect(()=>{const node=deploymentForm.current;setCandidateDraft(node?readDraft(new FormData(node)):undefined);},[formKey,sweepOpen,editBlocked]);
  React.useLayoutEffect(()=>{if(registration.current?.id!==selected)return;const item=registration.current; registration.current=null;focusControl(item.software ? "[data-register="+JSON.stringify(item.software)+"]" : "#edit-target");},[selected]);
  function setFormField(field:string,value:string){
    const node=deploymentForm.current;
    const control=node?.elements.namedItem(field);
    if(!node || !(control instanceof HTMLInputElement || control instanceof HTMLSelectElement))return;
    control.value=value;
    setCandidateDraft(readDraft(new FormData(node)));
    focusControl("[name="+field+"]");
  }
  const currentPreview=candidateDraft?previewFramework(snapshot,candidateDraft):undefined;
  // Compare only the settings accepted by the same preflight used by Apply.
  // A numerically equivalent raw string can still be invalid (for example 0x2000).
  const validatedDraft=currentPreview?.kind==="simulation" && currentPreview.issues.length===0
    ? currentPreview.settings : null;
  const draftPending=Boolean(deployment&&candidateDraft&&(!validatedDraft||
    validatedDraft.engineDeviceId!==deployment.engineDeviceId || validatedDraft.modelDeviceId!==deployment.modelDeviceId ||
    validatedDraft.engine!==deployment.engine || validatedDraft.model!==deployment.model || validatedDraft.precision!==deployment.precision ||
    validatedDraft.context!==deployment.context || validatedDraft.parallel!==deployment.parallel ||
    validatedDraft.gpuLayers!==deployment.gpuLayers ||
    JSON.stringify(validatedDraft.gpuPlacement)!==JSON.stringify(deployment.gpuPlacement) ||
    (validatedDraft.sharedPrefixTokens??0)!==(deployment.sharedPrefixTokens??0)
  ));
  function setDeviceDraft(id: string, label?: string, size?: string) {
    setDrafts(previous=>{
      const next=new Map(previous);
      if(label===undefined && size===undefined)next.delete(id);
      else next.set(id,{label,size});
      return next;
    });
  }
  function retryWithCapacity(form: HTMLFormElement | null) {
    if (!form || !activeCapacityRepair || editBlocked || repairDraftBlocked) return;
    const size=form.elements.namedItem("size");
    if (!(size instanceof HTMLInputElement) || !size.reportValidity()) return;
    const capacityBytes=Math.round(size.valueAsNumber*GiB);
    if (!Number.isSafeInteger(capacityBytes) || capacityBytes < 0) {
      size.focus();
      setMessage("请输入可表示的非负虚拟容量");
      return;
    }
    if (capacityBytes===activeCapacityRepair.capacityBytes) {
      size.focus();
      setMessage("容量未变更，请修改后再重新部署");
      return;
    }
    if (!dispatch({type:"UPDATE_DEVICE",target:activeCapacityRepair.deviceId,patch:{capacityBytes}},snapshot.revision)) return;
    setDeviceDraft(activeCapacityRepair.deviceId,drafts.get(activeCapacityRepair.deviceId)?.label);
    setCapacityEdit(undefined);
    targetOrigin.current=null;
    dispatch({type:"START_SIMULATION"});
  }
  const shardRows=currentPreview?.kind==="simulation"?currentPreview.shardRows:[];
  const shardInverse=React.useMemo(()=>{
    if(!validatedDraft?.gpuPlacement||!shardRows.length)return undefined;
    try {return workspaceContextCapacity({...snapshot,deployment:{...validatedDraft,status:"idle",events:[]},allocations:snapshot.allocations.filter(row=>row.ownerId!==validatedDraft.engineDeviceId)});}
    catch(e){return errorText(e);}
  },[snapshot.revision,JSON.stringify(validatedDraft)]);
  const chooseShard=(id:string, origin?:HTMLElement)=>{
    setSelected(id);
    const edge=snapshot.connections.find(e=>e.kind==="CONTAINS"&&e.to===id);
    const link={ids:edge?[id,edge.from]:[id],edges:edge?[edge]:[]};
    if(origin)locate(link,origin,"#located");else setHighlight(link);
  };
  const blockedCandidate=currentPreview?.kind==="reference" || Boolean(candidateDraft && deployment && ((candidateDraft.engine!==deployment.engine && isSimulationEngine(candidateDraft.engine)) || Number(candidateDraft.sharedPrefixTokens??0)!==(deployment.sharedPrefixTokens??0) || currentPreview?.issues.some(i=>i.field==="sharedPrefixTokens")));
  const repairDraftBlocked=Boolean(deployment&&(!candidateDraft||!validatedDraft||draftPending));
  function repairConflict(change: RepairChange) {
    if (workspace.inputsFrozen) return "该场景已冻结";
    if (repairDraftBlocked) return "有未应用的部署草稿，请先处理";
    if (change.kind==="capacity" && drafts.has(change.deviceId))
      return "目标设备有未应用的草稿，请先处理";
    return null;
  }
  const activeReceipt=repairReceipt?.session.workspace===workspace ? repairReceipt : undefined;
  const actualRepair=activeReceipt ? repairRunEvidence(activeReceipt,workspace) : null;
  const mismatch=actualRepair&&activeReceipt ? compareRepairEvidence(activeReceipt.selected.expected,actualRepair) : null;
  const canRestore=activeReceipt ? canRestoreRepair(activeReceipt,workspace,Boolean(repairConflict(activeReceipt.selected.change))) : false;
  function configure(form:FormData){
    const engineDeviceId=String(form.get("engineDeviceId")??"");
    const modelDeviceId=String(form.get("modelDeviceId")??"");
    if (!engineDeviceId || !modelDeviceId) {setMessage("请选择引擎和模型设备");return;}
    const raw={engine:String(form.get("engine")),model:String(form.get("model")),context:String(form.get("context")),
      parallel:String(form.get("parallel")),sharedPrefixTokens:String(form.get("sharedPrefixTokens")??"0"),gpuLayers:String(form.get("gpuLayers")),precision:String(form.get("precision"))};
    const draft=readDraft(form);
    if(!draft){setMessage("未知推理框架");return;}
    const checked=previewFramework(workspace.snapshot,draft);
    if(checked.kind!=="simulation" || !checked.settings || checked.issues.length){setMessage("请先处理框架配置冲突。");return;}
    dispatch({type:"CONFIGURE_DEPLOYMENT",raw,settings:checked.settings},snapshot.revision);
  }
  const defaults:Record<string,Position>={host:{x:205,y:0},engine:{x:668,y:0},cpu:{x:0,y:220},gpu:{x:166,y:270},ram:{x:332,y:220},os:{x:498,y:270},model:{x:710,y:220}};
  const readiness=resolveDeployment(snapshot);
  const currentStatus=deployment?.status??"unconfigured";
  const lastDiagnosis=history.at(-1);
  const assignedLayers=new Map<string,{first:number;last:number}>();
  let nextLayer=1;
  for(const row of deployment?.gpuPlacement?.shards??[]){
    assignedLayers.set(row.deviceId,{first:nextLayer,last:nextLayer+row.layers-1});
    nextLayer+=row.layers;
  }
  const nodes=snapshot.devices.map((d,i)=>{
    const layers=assignedLayers.get(d.id);
    const isAllocated=Boolean(deployment&&snapshot.allocations.some(a=>a.deviceId===d.id&&a.ownerId===deployment.engineDeviceId));
    const failedCard=currentStatus==="failed"&&!lastDiagnosis?.stale&&lastDiagnosis?.gpuShards.find(r=>r.deviceId===d.id&&!r.fits);
    const cardState=!layers?"未参与":!d.enabled||failedCard&&failedCard.unavailable?"不可用":isAllocated?"已分配":
      failedCard?"不足":currentStatus==="failed"?"未提交":currentStatus==="running"||currentStatus==="paused"?"待完成":"未分配";
    return {id:d.id,data:{label:<span data-role={d.kind} data-caption={names[d.kind].toLowerCase()===d.name.toLowerCase()?undefined:names[d.kind]}>{label(d)}{d.enabled?"":"（禁用）"}
      {d.kind==="gpu"&&deployment?.gpuPlacement?<small className="gpu-canvas-role" data-card-state={cardState} data-first-layer={layers?.first} data-last-layer={layers?.last}>
        {layers?`层 ${layers.first}–${layers.last} · `:""}{cardState}
      </small>:null}
    </span>},type:"default",measured:nodeMeasurements.get(d.id),position:positions.get(d.id)??(snapshot.devices.find(o=>o.kind===d.kind)===d?defaults[d.kind]:undefined)??{x:(i%4)*180,y:390+Math.floor(i/4)*100},selected:d.id===selected,className:highlight?.ids.includes(d.id)?"located":""};
  });
  const labels=snapshot.connections.map(e=>{
    const active=highlight?.edges.some(a=>a.id===e.id&&a.from===e.from&&a.to===e.to&&a.kind===e.kind);
    const color=active?"#ffcc6c":"#8ab8db";
    return {id:e.id,source:e.from,target:e.to,label:e.kind,style:{stroke:color,strokeWidth:active?4:2},className:active?"located-edge":"",markerEnd:{type:MarkerType.ArrowClosed,color},labelBgStyle:{fill:'#142334'},labelStyle:{fill:'#e4eff7',fontSize:14,fontWeight:600},domAttributes:{"data-edge-id":e.id,"data-from":e.from,"data-to":e.to,"data-relation":e.kind}};
  });
  const samplingBlocked=sweepOpen||routingOpen||clusterOpen||pipelineOpen||tensorOpen||hybridOpen||expertOpen||reviewOpen||deployment?.status==="running"||deployment?.status==="paused";
  const currentRun=currentStatus==="ready"||currentStatus==="failed"?lastDiagnosis:undefined;
  const failure=deployment?.status==="failed"?lastDiagnosis?.events.at(-1):undefined;
  const appliedModel=modelOptions([...models,...snapshot.customModels]).find(entry=>entry.id===deployment?.model)?.label??deployment?.model;
  const statusCaption=({unconfigured:"未配置",idle:"空闲",running:"正在模拟",paused:"已暂停",ready:"模拟就绪",failed:"模拟失败",deploying:"正在部署"} as const)[currentStatus];
  const reviewBlocked=sweepOpen||routingOpen||clusterOpen||pipelineOpen||tensorOpen||hybridOpen||expertOpen||deployment?.status==="deploying"||deployment?.status==="paused";
  const toolBlockReason=sweepOpen?"请先退出批量实验。":reviewOpen||samplingOpen?"请先退出当前实验工具。":"请先结束正在运行或暂停的部署。";
  const adapterBlocked=samplingOpen||sweepOpen||routingOpen||clusterOpen||pipelineOpen||tensorOpen||hybridOpen||expertOpen||reviewOpen||deployment?.status==="deploying"||deployment?.status==="running"||deployment?.status==="paused";
  return <>{adapterOpen&&<AdapterPanel onClose={()=>{restoreAdapterFocus.current=true;setAdapterOpen(false);}}/>}{samplingOpen&&<SamplingPanel onClose={()=>{restoreSamplingFocus.current=true;setSamplingOpen(false);}}/>}{reviewOpen&&<ReportReviewPanel onClose={()=>{restoreReviewFocus.current=true;setReviewOpen(false);}}/>}<main className={reviewOpen||samplingOpen||adapterOpen?"app-review-hidden":sweepOpen||routingOpen||clusterOpen||pipelineOpen||tensorOpen||hybridOpen||expertOpen?"sweep-mode":undefined} inert={reviewOpen||samplingOpen||adapterOpen}>
    <header className="top workbench-top"><nav className="workbench-skip" aria-label="跳转到工作台区域">{!sweepOpen&&!routingOpen&&!clusterOpen&&!pipelineOpen&&!tensorOpen&&!hybridOpen&&!expertOpen&&<><button type="button" onClick={()=>focusControl("#workbench-canvas")}>跳到拓扑</button><button type="button" onClick={()=>focusControl(".workbench-sections [aria-pressed=true]")}>跳到当前分区</button><button type="button" onClick={()=>focusControl("#workspace-shell h2")}>跳到 Shell</button><button type="button" onClick={()=>focusControl("[data-testid=timeline] h2")}>跳到事件</button></>}</nav><h1>LLM Deployment Lab</h1><span className="pill">Simulation</span>
      <input value={project.name} maxLength={120} aria-label="项目名称" title={project.name} onChange={e=>setProject({...project,name:e.target.value})}/>
      <div className="workbench-popover" onKeyDown={e=>{if(e.key==="Escape"&&!e.nativeEvent.isComposing&&filesOpen){e.stopPropagation();setFilesOpen(false);filesEntry.current?.focus();}}}><button type="button" ref={filesEntry} aria-expanded={filesOpen} aria-controls="workbench-files" aria-busy={fileBusy} onClick={()=>{setToolsOpen(false);setFilesOpen(!filesOpen);}}>工程</button><div id="workbench-files" className="workbench-popup" hidden={!filesOpen} onClick={e=>{if((e.target as HTMLElement).closest("button")){setFilesOpen(false);filesEntry.current?.focus();}}}><button onClick={()=>{if(replacementQuestion("新建实验并替换当前工作区？",true,true)){setIncludeTrace(false);replace(initial(false));}}}>新建</button><button onClick={()=>{if(replacementQuestion("加载参考实验并替换当前工作区？",true,true)){setIncludeTrace(false);replace(initial(true));}}}>参考实验</button><button onClick={open} disabled={fileBusy}>打开</button><label><input type="checkbox" aria-label="保存时附带轨迹" checked={includeTrace} onChange={e=>setIncludeTrace(e.target.checked)}/>保存时附带轨迹</label><button onClick={save} disabled={fileBusy}>保存 / 另存为</button>{schedulingDirty&&<small role="status">实验历史有改动，尚未写入工程文件。</small>}</div></div>
      <button aria-pressed={project.active==="A"} onClick={()=>changeScene("A")}>场景 A</button><button aria-pressed={project.active==="B"} disabled={!project.b} onClick={()=>changeScene("B")}>场景 B</button>
      <button onClick={copyA}>{project.b?"恢复 B":"冻结 A 并复制 B"}</button><span data-testid="scenario-active">{project.active}{workspace.inputsFrozen?" · 冻结":""}</span>
      <div className="workbench-popover" onKeyDown={e=>{if(e.key==="Escape"&&!e.nativeEvent.isComposing&&toolsOpen){e.stopPropagation();setToolsOpen(false);toolsEntry.current?.focus();}}}><button type="button" ref={toolsEntry} aria-expanded={toolsOpen} aria-controls="workbench-tools" onClick={()=>{setFilesOpen(false);setToolsOpen(!toolsOpen);}}>实验工具</button><div id="workbench-tools" className="workbench-popup" hidden={!toolsOpen} onClick={e=>{if((e.target as HTMLElement).closest("button")){setToolsOpen(false);toolsEntry.current?.focus();}}}>      <button data-testid="toggle-review" aria-describedby="tool-review-hint" disabled={reviewBlocked} onClick={()=>setReviewOpen(true)} title="打开已有实验报告进行只读比较">报告复核 · Simulation</button>
      <small id="tool-review-hint">打开已有报告进行只读比较。{reviewBlocked&&" "+toolBlockReason}</small>
      <button ref={samplingEntry} data-testid="toggle-sampling" aria-describedby="tool-sampling-hint" disabled={samplingBlocked} onClick={()=>setSamplingOpen(true)} title="比较合成采样分布与轨迹">采样实验室 · Simulation</button>
      <small id="tool-sampling-hint">使用合成分布比较采样参数与轨迹。{samplingBlocked&&" "+toolBlockReason}</small>
      <button id="open-adapter" ref={adapterEntry} aria-describedby="tool-adapter-hint" disabled={adapterBlocked} onClick={()=>setAdapterOpen(true)} title="估算合成 LoRA / QLoRA 微调资源">微调资源 · Simulation</button>
      <small id="tool-adapter-hint">使用合成配置估算 LoRA / QLoRA 资源。{adapterBlocked&&" "+toolBlockReason}</small>
      <button type="button" data-testid="toggle-routing" aria-expanded={routingOpen} disabled={sweepOpen||clusterOpen||pipelineOpen||tensorOpen||hybridOpen||expertOpen||busy} onClick={()=>{setRoutingVisited(true);setRoutingOpen(v=>!v);}}>{routingOpen?"返回工作区":"多实例路由 · Simulation"}</button>
      <button type="button" data-testid="toggle-cluster" aria-expanded={clusterOpen} disabled={routingOpen||sweepOpen||pipelineOpen||tensorOpen||hybridOpen||expertOpen||busy} onClick={()=>{setClusterVisited(true);setClusterOpen(v=>!v);}}>{clusterOpen?"返回工作区":"集群调度 · Simulation"}</button>
      <button type="button" data-testid="toggle-pipeline" aria-expanded={pipelineOpen} disabled={routingOpen||clusterOpen||sweepOpen||tensorOpen||hybridOpen||expertOpen||busy} onClick={()=>{setPipelineVisited(true);setPipelineOpen(v=>!v);}}>{pipelineOpen?"返回工作区":"流水线推理 · Simulation"}</button>
      <button type="button" data-testid="toggle-tensor" aria-expanded={tensorOpen} disabled={routingOpen||clusterOpen||pipelineOpen||sweepOpen||hybridOpen||expertOpen||busy} onClick={()=>{setTensorVisited(true);setTensorOpen(v=>!v);}}>{tensorOpen?"返回工作区":"张量并行 · Simulation"}</button>
      <button type="button" data-testid="toggle-hybrid" aria-expanded={hybridOpen} disabled={routingOpen||clusterOpen||pipelineOpen||sweepOpen||tensorOpen||expertOpen||busy} onClick={()=>{setHybridVisited(true);setHybridOpen(v=>!v);}}>{hybridOpen?"返回工作区":"混合并行 · Simulation"}</button>
      <button type="button" data-testid="toggle-expert" aria-expanded={expertOpen} disabled={routingOpen||clusterOpen||pipelineOpen||sweepOpen||tensorOpen||hybridOpen||busy} onClick={()=>{setExpertVisited(true);setExpertOpen(v=>!v);}}>{expertOpen?"返回工作区":"专家并行 · Simulation"}</button>
      <button data-testid="toggle-sweep" disabled={routingOpen||clusterOpen||pipelineOpen||tensorOpen||hybridOpen||expertOpen} aria-describedby="tool-sweep-hint" aria-expanded={sweepOpen} onClick={()=>setSweepOpen(v=>!v)} title="以当前场景构建离线单变量对照">{sweepOpen?"返回工作区":"批量实验 · Simulation"}</button>
      <button type="button" data-testid="open-saved-experiments" disabled={sweepOpen||routingOpen||clusterOpen||pipelineOpen||tensorOpen||hybridOpen||expertOpen} onClick={()=>showSavedExperiments(n=>n+1)}>已保存实验</button>
      <small id="tool-sweep-hint">{sweepOpen?"返回时取消尚未完成的批量实验。":"读取当前工程场景，构建离线单变量对照。"}</small>
</div></div>
      {sweepOpen&&<button type="button" onClick={()=>{setSweepOpen(false);toolsEntry.current?.focus();}}>返回工作区</button>}
    </header>
    <section className="toolbar workbench-toolbar"><div className="workbench-run">      <button disabled={blockedCandidate} onClick={()=>dispatch({type:"START_SIMULATION"})}>Run</button><button disabled={blockedCandidate} onClick={()=>dispatch({type:"STEP_SIMULATION"})}>Step</button><button onClick={()=>dispatch({type:"PAUSE_SIMULATION"})}>Pause</button><button onClick={()=>dispatch({type:"RESUME_SIMULATION"})}>Resume</button><button onClick={()=>dispatch({type:"STOP_SIMULATION"})}>Stop</button><button onClick={()=>dispatch({type:"RESET_SIMULATION"})}>Reset</button>
        <span data-testid="simulation-status" className={deployment?.status==="failed"?"warn":"pill"}>{currentStatus}</span><small role="status" aria-atomic="true">{statusCaption}{currentStatus==="paused"?" · 可单步或继续":currentStatus==="idle"&&lastDiagnosis&&deployment&&!snapshot.allocations.some(a=>a.ownerId===deployment.engineDeviceId)?" · 无本轮活动分配":""}</small>
        {!readiness.ok&&(currentStatus==="idle"||currentStatus==="unconfigured")&&<button type="button" className="workbench-preflight" title={readiness.issue.hint} onClick={()=>showSection("diagnosis","#preflight")}>启动检查 · {readiness.issue.missing?.kind??readiness.issue.device?.name??readiness.issue.message}</button>}
          {deployment?.status==="failed"&&<>
          <button type="button" id="workbench-failure" onClick={()=>showSection("diagnosis","#outcome")}>当前诊断{failure?" · "+diagnosisCaption(failure.type):""}{repairTarget?" · 缺 "+exactBytes(repairTarget.shortfallBytes):""}</button>
          {failure?.ids.length&&!lastDiagnosis?.stale?<button id="workbench-failure-device" type="button" onClick={e=>locate(repairTarget?.link??failure,e.currentTarget)}>定位故障设备</button>:null}
          {failure&&(!lastDiagnosis?.binding.storage.length||lastDiagnosis.storageUnknown)&&<small id="workbench-failure-scope">存储未验证</small>}
          {failure&&<button id="workbench-failure-evidence" type="button" onClick={e=>inspect({event:lastDiagnosis?.check??failure.id},e.currentTarget)}>检查依据</button>}
          </>}
        {deployment?.status==="ready"&&<button type="button" onClick={()=>showSection("resources","#deployment-ledger")}>查看本轮账本</button>}
      </div><div className="workbench-applied" data-gpu-placement={deployment?.gpuPlacement?JSON.stringify(deployment.gpuPlacement):""}><small>{deployment?<>已应用 · {deployment.engine} · {appliedModel} · 上下文 {deployment.context} · 并发 {deployment.parallel} · GPU {deployment.gpuLayers} 层 · {deployment.precision.toUpperCase()}</>:"尚未配置部署"}</small>
      {draftPending&&<button className="warn" type="button" onClick={()=>showSection("deploy","[name=context]")}>{blockedCandidate?"草稿需处理":"Run 使用已应用配置"}{candidateDraft?.context!==String(deployment?.context)?" · 草稿 "+candidateDraft?.context:""}</button>}
      {message&&<details className="workbench-message"><summary title={message}>{message}</summary><small className="workbench-message-detail">{message}</small></details>}<span className="message workbench-announcement" role="status">{message}</span></div>
    </section>
    <SweepPanel project={project} session={configSession} visible={sweepOpen} includeTrace={includeTrace} draftPending={draftPending} locateCard={(id,origin)=>{setSweepOpen(false);requestAnimationFrame(()=>chooseShard(id,origin));}}/>
    {clusterVisited&&<ClusterPanel visible={clusterOpen} key={"cluster-"+configSession+":"+project.active} workspace={workspace} scene={project.active} session={configSession} draftPending={draftPending} archive={project.cluster} update={updateCluster} onPipeline={setup=>{setPipelineSeed(setup);setClusterOpen(false);setPipelineVisited(true);setPipelineOpen(true);}} onClose={()=>{setClusterOpen(false);toolsEntry.current?.focus();}}/>}
    {tensorVisited&&<TensorPanel key={"tensor-"+configSession+":"+project.active} visible={tensorOpen} scene={project.active} session={configSession} project={project} draftPending={draftPending} includeTrace={includeTrace} update={updateTensor} onClose={()=>{setTensorOpen(false);toolsEntry.current?.focus();}}/>}
    {hybridVisited&&<HybridPanel key={"hybrid-"+configSession+":"+project.active} visible={hybridOpen} scene={project.active} session={configSession} project={project} draftPending={draftPending} includeTrace={includeTrace} update={updateHybrid} onClose={()=>{setHybridOpen(false);toolsEntry.current?.focus();}}/>}
    {expertVisited&&<ExpertPanel key={"expert-"+configSession+":"+project.active} visible={expertOpen} scene={project.active} session={configSession} project={project} draftPending={draftPending} includeTrace={includeTrace} update={updateExpert} updateBalance={updateBalance} updateRebalance={updateRebalance} updateTriple={updateTriple} updateCutSearch={updateCutSearch} updateCutWindow={updateCutWindow} onTripleDirty={setTripleDirty} updateTensorExpert={updateTensorExpert} onTensorExpertDirty={setTensorExpertDirty} updateMigration={updateMigration} onMigrationDraftDirty={setMigrationDraftDirty} onClose={()=>{setExpertOpen(false);toolsEntry.current?.focus();}}/>}
    {pipelineVisited&&<PipelinePanel visible={pipelineOpen} key={"pipeline-"+configSession+":"+project.active} scene={project.active} session={configSession} draftPending={draftPending} archive={project.pipeline} cluster={project.cluster?.setups.find(s=>s.scene===project.active)} seed={pipelineSeed?.scene===project.active?pipelineSeed:undefined} update={updatePipeline} onClose={()=>{setPipelineOpen(false);toolsEntry.current?.focus();}}/>}
    {routingVisited&&<RoutingPanel visible={routingOpen} key={"routing-"+configSession+":"+project.active} snapshot={snapshot} scene={project.active} session={configSession} projectId={project.projectId} draftPending={draftPending} records={project.routingRecords??[]} update={updateRouting} onClose={()=>{setRoutingOpen(false);toolsEntry.current?.focus();}} locateCard={(id,origin)=>{setRoutingOpen(false);requestAnimationFrame(()=>chooseShard(id,origin));}}/>}
    <div className="layout" hidden={sweepOpen||routingOpen||clusterOpen||pipelineOpen||tensorOpen||hybridOpen||expertOpen}>
      <aside className="panel" id="device-palette"><h2>设备库</h2><div className="palette">{Object.entries(names).map(([kind,label])=><button key={kind} draggable disabled={editBlocked} onDragStart={e=>e.dataTransfer.setData("application/x-llmlab-device",kind)} onClick={()=>add(kind as DeviceKind)}>{label}</button>)}</div>
        <form className="fields divider" onSubmit={e=>{e.preventDefault();const values=new FormData(e.currentTarget);dispatch({type:"CONNECT_DEVICES",connection:{id:crypto.randomUUID(),kind:edgeType,from:String(values.get("sourceNode")),to:String(values.get("targetNode"))}});}}>
          <label>连线类型<select name="edgeType" value={edgeType} onChange={e=>setEdgeType(e.target.value as ConnectionKind)}>{edges.map(kind=><option key={kind}>{kind}</option>)}</select></label>
          <Target key={"from"+configSession} snapshot={snapshot} name="sourceNode" title="连线起点" selected={endpoints.from} onSelect={from=>setEndpoints({...endpoints,from})}/>
          <Target key={"to"+configSession} snapshot={snapshot} name="targetNode" title="连线终点" selected={endpoints.to} onSelect={to=>setEndpoints({...endpoints,to})}/>
          {repairing&&<button type="button" id="back-link" onClick={()=>back(targetOrigin)}>返回启动检查</button>}
          <button disabled={editBlocked||snapshot.devices.length<2}>连接设备</button>
        </form>
        <form className="fields divider" onSubmit={e=>{e.preventDefault();const id=String(new FormData(e.currentTarget).get("linkId"));dispatch({type:"DISCONNECT_DEVICES",target:id});}}>
          <Links key={configSession} snapshot={snapshot}/>
          <button disabled={editBlocked||!snapshot.connections.length}>断开连接</button>
        </form>
      </aside>
      <div className="canvas" id="workbench-canvas" role="region" aria-label="虚拟拓扑" tabIndex={-1} onClickCapture={e=>{
        const target=e.target as HTMLElement;
        const node=target.closest<HTMLElement>(".react-flow__node[data-id]");
        if(e.button===0&&node?.dataset.id&&!target.closest(".react-flow__handle"))selectCanvasDevice(node.dataset.id,node);
      }} onKeyDownCapture={e=>{
        if(e.repeat||e.nativeEvent.isComposing||(e.key!=="Enter"&&e.key!==" "))return;
        const node=e.target as HTMLElement;
        if(!node.matches(".react-flow__node[data-id]")||!node.dataset.id)return;
        e.preventDefault();e.stopPropagation();selectCanvasDevice(node.dataset.id,node);
      }} onDragOver={e=>{if(!editBlocked&&e.dataTransfer.types.includes("application/x-llmlab-device")){e.preventDefault();e.dataTransfer.dropEffect="copy";}}} onDrop={e=>{e.preventDefault();if(editBlocked)return;const kind=e.dataTransfer.getData("application/x-llmlab-device");const point=flow.current?.screenToFlowPosition({x:e.clientX,y:e.clientY});if(point&&Object.hasOwn(names,kind))add(kind as DeviceKind,point);}}>
        <ReactFlow onInit={instance=>{flow.current=instance}} key={configSession} nodes={nodes} edges={labels} minZoom={0.25} maxZoom={2} fitView nodesDraggable={!editBlocked}
          onNodesChange={updateCanvasNodes}
          onConnect={e=>{if(e.source&&e.target)dispatch({type:"CONNECT_DEVICES",connection:{id:crypto.randomUUID(),from:e.source,to:e.target,kind:edgeType}});}}
          onEdgesDelete={list=>{for(const edge of list)dispatch({type:"DISCONNECT_DEVICES",target:edge.id});}} nodesConnectable={!editBlocked} deleteKeyCode={null}><Background/><Controls/></ReactFlow>
      </div>
      <aside className="panel" id="inspector">
        <nav className="workbench-sections" aria-label="工作台分区">{([["device","设备"],["deploy","部署"],["diagnosis","诊断"],["resources","资源"]] as const).map(([id,label])=><button key={id} type="button" aria-controls={"workbench-"+id} aria-pressed={section===id} onClick={()=>showSection(id)}>{label}</button>)}</nav>
        <div key={"diagnosis-section-"+configSession} className="workbench-section" id="workbench-diagnosis" data-workbench-section="diagnosis" hidden={section!=="diagnosis"} inert={section!=="diagnosis"}>
        <h2>部署诊断</h2>
        <DiagnosisPanel key={configSession} snapshot={snapshot} history={history} locate={locate} showResourceRules={()=>showSection("resources","[data-testid=resource-evidence] summary")}
          compareRepair={repairTarget && (deployment?.gpuPlacement?.shards.length??0)<=1 ? ()=>{
            const next=openRepairComparison(workspace);
            if(!next){setMessage("比较不可用：无法复核原失败证据，请重新运行");return;}
            setRepairSession(next);
            afterNavigation(()=>focusControl("#repair-title"));
          } : undefined} repairCapacity={repairTarget&&!editBlocked&&(deployment?.gpuPlacement?.shards.length??0)<=1 ? origin=>{
          locate(repairTarget.link,origin,"#device-config [name=size]");
          setCapacityEdit({workspace,revision:snapshot.revision,serial:repairTarget.serial,deviceId:repairTarget.deviceId});
        } : undefined} inspect={(event,origin)=>{canvasOrigin.current=undefined;inspect({event},origin)}} connect={(m,origin)=>{
          const from=document.querySelector<HTMLSelectElement>("[name=sourceNode]")!,to=document.querySelector<HTMLSelectElement>("[name=targetNode]")!;
          if((from.selectedIndex>0||to.selectedIndex>0||edgeType!=="CONTAINS")&&!window.confirm("用启动检查的端点替换当前连线选择？"))return;
          targetOrigin.current=origin;viewport.current=undefined;setHighlight(undefined);setRepairing(true);
          setEdgeType(m.kind);setEndpoints(m);focusControl("[name=edgeType]");
        }}/>
        {currentRun?.gpuShards.length ? <>
          <CardLedger title={currentRun.stale?"本轮逐卡历史证据（只读）":"本轮逐卡检查与实际新增"} rows={currentRun.gpuShards} selected={selected} choose={currentRun.stale?undefined:chooseShard}
            resource={!currentRun.stale ? (id,origin)=>{
              shardingResourceOrigin.current={epoch,node:origin};
              setSelected(id);
              showSection("resources",'#workbench-resources [data-card-ledger="'+CSS.escape(id)+'"] summary');
            }:undefined}
            event={currentRun.check&&!currentRun.stale?()=>inspect({event:currentRun.check},document.activeElement as HTMLElement):undefined}/>
          {!currentRun.stale&&<button type="button" onClick={()=>showSection("deploy","#gpu-sharding")}>调整分片后重新部署</button>}
          <p>多卡方案不使用旧单卡修复确认。调整后需重新应用并运行。</p>
        </>:lastDiagnosis?.gpuShards.length ? <CardLedger title="上次逐卡检查（只读）" rows={lastDiagnosis.gpuShards}/>:null}
        {repairSession&&<RepairComparison key={configSession+":"+repairSession.serial+":"+repairSession.revision}
          session={repairSession} scene={project.active} stale={!repairCurrent(repairSession,workspace)}
          close={()=>{setRepairSession(undefined);afterNavigation(()=>focusControl(document.querySelector("#compare-repair")?"#compare-repair":"#outcome"));}}
          conflict={repairConflict} submit={candidate=>{
            const result=commitRepair(repairSession,workspace,candidate,Boolean(repairConflict(candidate.change)));
            if(!result.receipt)return result.reason;
            setRepairSession(undefined);setRepairReceipt(result.receipt);setRestoreConfirm(false);
            afterNavigation(()=>focusControl("#repair-result-title"));
            return null;
          }}/>}
        {activeReceipt&&<section className="diagnosis divider phase24" id="repair-result">
          <h3 id="repair-result-title" tabIndex={-1}>本次修复 · Simulation</h3>
          <p>场景 {project.active} · 原运行 {activeReceipt.session.serial} · {repairChangeLabel(activeReceipt.selected)}</p>
          {!activeReceipt.started ? <p role="alert">值已生效，未启动模拟：{activeReceipt.issue??"启动条件不满足"}</p> :
            !actualRepair ? <p role="status">等待本轮终态，或结果已被后续运行替换。</p> : <>
              <p>实际模拟运行 {activeReceipt.session.serial+1} · {actualRepair.status==="ready"?"通过":"失败"} · 检查 #{actualRepair.check??"未执行"}。</p>
              <p>{mismatch ? "预计与实际不同："+mismatch.field+" · 预计 "+String(mismatch.expected)+" · 实际 "+String(mismatch.actual) :
                "预计与实际的已检查字节和分配一致。"}{actualRepair.scope==="memory-only"&&" 存储未验证。"}</p>
              {actualRepair.rows.filter(row=>row.range==="checked").map(row=><div key={row.pool}>{row.pool.toUpperCase()} · 实际需求 {row.required===null?"未知":exactBytes(row.required)} · 实际新增 {exactBytes(row.added)}</div>)}
              <button id="repair-runtime-ledger" type="button" onClick={e=>{targetOrigin.current=e.currentTarget;viewport.current=undefined;showSection("resources","#deployment-ledger");}}>查看运行账本</button>
            </>}
          <div>{canRestore ? restoreConfirm ? <>
              <p>确认恢复：{repairChangeLabel(activeReceipt.selected,true)}。只恢复输入，保持空闲。</p>
              <button type="button" id="confirm-restore-repair" onClick={()=>{
                const result=restoreRepair(activeReceipt,workspace,Boolean(repairConflict(activeReceipt.selected.change)));
                if(result.restored){setRepairReceipt(undefined);setRestoreConfirm(false);setMessage("已恢复修复前配置，等待手动运行");focusControl('.workbench-top button[aria-pressed="true"]');}
                else setMessage(result.reason);
              }}>确认恢复</button>{" "}
              <button type="button" onClick={()=>{setRestoreConfirm(false);afterNavigation(()=>focusControl("#restore-repair"));}}>取消恢复</button>
            </> : <button id="restore-repair" type="button" onClick={()=>{setRestoreConfirm(true);afterNavigation(()=>focusControl("#confirm-restore-repair"));}}>恢复修复前配置</button>
            : <p>恢复仅适用于本次修复。请先 Stop；若配置、草稿或运行已更改则不可恢复。</p>}</div>
        </section>}
        <FaultPanel key={"fault-panel-"+configSession} workspace={workspace} snapshot={snapshot} busy={editBlocked}/>
        </div>
        <div key={"device-section-"+configSession} className="workbench-section" id="workbench-device" data-workbench-section="device" hidden={section!=="device"} inert={section!=="device"}>
        <h2>设备属性</h2>
        {!current&&<p>在拓扑画布选中一个设备，查看或编辑属性。</p>}
        {current&&<section id="located" tabIndex={-1} data-selected={current.id}>
          <b>{names[current.kind].toLowerCase()===current.name.toLowerCase()?"":names[current.kind]+" · "}{label(current)}{current.enabled?"":"（禁用）"}</b>
          {highlight&&<><div>已定位 · {highlight.edges.map(e=>e.kind+" "+caption(tags,e.from)+" → "+caption(tags,e.to)).join(" / ")}</div><button id="back-origin" onClick={()=>back(targetOrigin)}>返回来源</button></>}
          <Identity key={current.id} title={label(current)}>{full(current)}</Identity>
          <button id="edit-target" onClick={()=>focusControl(current.capacityBytes!==undefined?"[name=size]":"[name=label]")}>查看设备配置</button>
          <button id="related" onClick={e=>{if(canvasOrigin.current?.id!==current.id)canvasOrigin.current=undefined;inspect({device:current.id},e.currentTarget)}}>关联事件 · {label(current)}</button>
          {current.capacityBytes!==undefined&&<CurrentLedger snapshot={snapshot} device={current}/>}
          {current.kind==="gpu"&&snapshot.devices.filter(d=>d.kind==="gpu").length>1&&<button type="button" onClick={()=>{showSection("deploy",'[data-shard-device="'+CSS.escape(current.id)+'"] button');}}>查看该卡分片草稿</button>}
        </section>}
        {activeCapacityRepair&&<section className="diagnosis divider" id="capacity-repair-evidence" aria-label="容量修复依据">
          <strong>运行 {activeCapacityRepair.serial} · 容量修复依据</strong>
          <div>当前虚拟容量 {exactBytes(activeCapacityRepair.capacityBytes)}</div>
          <div>模拟需求 {exactBytes(activeCapacityRepair.requiredBytes)} · 检查时可用 {exactBytes(activeCapacityRepair.checkedAvailableBytes)}</div>
          <div>检查时缺口 {exactBytes(activeCapacityRepair.shortfallBytes)}。修改容量后以重新部署结果为准。</div>
          {repairDraftBlocked&&<small>部署表单有未应用的变更。请先处理草稿，再运行模拟。</small>}
        </section>}
        {current&&<form id="device-config" className="fields" key={configSession+":"+current.id+":"+current.capacityBytes+":"+current.name} onChange={e=>{
          const form=new FormData(e.currentTarget);
          const label=String(form.get("label"));
          const size=form.get("size");
          const changedSize=typeof size==="string" && (size==="" || Number(size)<0 || Math.round(Number(size)*GiB)!==current.capacityBytes);
          setDeviceDraft(current.id,label===current.name?undefined:label,changedSize?size:undefined);
        }} onSubmit={e=>{e.preventDefault();const data=new FormData(e.currentTarget); const size=data.get("size");if(dispatch({type:"UPDATE_DEVICE",target:current.id,patch:{name:String(data.get("label")), ...(size!==null?{capacityBytes:Math.round(Number(size)*GiB)}:{})}}))setDeviceDraft(current.id);}}>
          <label>名称<input name="label" defaultValue={drafts.get(current.id)?.label??current.name} required maxLength={120}/></label>
          {current.capacityBytes!==undefined&&<label>容量 (GiB)<input name="size" type="number" min="0" step="any" required aria-describedby={activeCapacityRepair?"capacity-repair-evidence":undefined} defaultValue={drafts.get(current.id)?.size??current.capacityBytes/GiB}/></label>}
          <div className="row"><button disabled={editBlocked}>应用设备</button><button type="button" disabled={editBlocked} onClick={()=>dispatch({type:"UPDATE_DEVICE",target:current.id,patch:{enabled:!current.enabled}})}>{current.enabled?"禁用":"启用"}</button><button type="button" disabled={editBlocked} onClick={()=>dispatch({type:"DELETE_DEVICE",target:current.id})}>删除</button></div>
          {activeCapacityRepair&&<button id="apply-capacity-retry" type="button" disabled={editBlocked||repairDraftBlocked} onClick={e=>retryWithCapacity(e.currentTarget.form)}>应用容量并重新部署</button>}
          {current.kind==="os"&&<div className="row">{(["windows","linux"] as const).map(platform=><button key={platform} type="button" disabled={editBlocked} onClick={()=>dispatch({type:"CONFIGURE_VIRTUAL_OS",target:current.id,platform,hostname:"lab",version:null})}>{platform}</button>)}
          {(["llama.cpp","ollama","vllm","sglang"] as const).map(software=><button key={software} data-register={software} type="button" disabled={editBlocked} onClick={()=>dispatch({type:"INSTALL_VIRTUAL_SOFTWARE",target:current.id,software})}>登记 {software}</button>)}{candidateDraft&&<button type="button" data-return-framework onClick={()=>showSection("deploy","[name=engine]")}>返回推理框架</button>}</div>}
        </form>}
        </div>
        <div key={"deploy-section-"+configSession} className="workbench-section" id="workbench-deploy" data-workbench-section="deploy" hidden={section!=="deploy"} inert={section!=="deploy"}>
        {schedulingOrigin&&<button id="workbench-return-schedule" type="button" onClick={()=>{setSchedulingRequest(n=>n+1);setSchedulingOrigin(null);const origin=schedulingOrigin;afterNavigation(()=>{if(origin.isConnected&&!origin.closest("[hidden],[inert]")){origin.focus({preventScroll:true});origin.scrollIntoView({block:"nearest"});}});}}>返回调度实验</button>}
        {draftPending&&<p className="warn">有未应用的部署草稿。{blockedCandidate?"请先处理框架或前缀设置。":"Run 将使用已应用配置。"}</p>}
        <form ref={deploymentForm} className="fields divider" key={formKey} onChange={e=>{
          // The sharding panel publishes its new ordered value synchronously via onDraft.
          // Its bubbling inputs run before React commits the hidden form value.
          if(e.target instanceof Element && e.target.closest("#gpu-sharding"))return;
          setCandidateDraft(readDraft(new FormData(e.currentTarget)));
        }} onSubmit={e=>{e.preventDefault();configure(new FormData(e.currentTarget));}}>
          <h2>部署方案</h2>
          <Target snapshot={snapshot} candidates={engineDevices} name="engineDeviceId" title="引擎设备" initial={selectedEngine}/>
          <Target snapshot={snapshot} candidates={modelDevices} name="modelDeviceId" title="模型设备" initial={selectedModel}/>
          <label>推理框架<select name="engine" aria-label="推理框架" disabled={editBlocked} defaultValue={deployment?.engine??"llama.cpp"}>{frameworkCatalog.map(row=><option key={row.id} value={row.id}>{row.label}</option>)}</select></label>
          {candidateDraft&&currentPreview&&<FrameworkPanel result={currentPreview} key={configSession+":"+candidateDraft.engine} state={snapshot} draft={candidateDraft} locked={editBlocked} locateField={field=>focusControl("[name="+JSON.stringify(field)+"]")} cancel={()=>setFormField("engine",deployment?.engine??"llama.cpp")} repair={(field,value)=>{
            if(field==="kvLayout"){showSection("resources","[aria-label="+JSON.stringify("K/V 布局")+"]");}
            else setFormField(field,value);
          }} locate={(id,software)=>{registration.current={id,software};showSection("device",software?"[data-register="+JSON.stringify(software)+"]":"#edit-target");if(selected===id)registration.current=null;else setSelected(id);}}/>}
          <Metadata initial={deployment?.model??"gqa"} models={[...models,...snapshot.customModels]}/>
          <label>上下文<input name="context" type="text" inputMode="numeric" defaultValue={deployment?.context??4096}/></label>
          <label>并发<input name="parallel" type="text" inputMode="numeric" defaultValue={deployment?.parallel??1}/></label>
          <label>GPU 层<input name="gpuLayers" type="text" inputMode="numeric" defaultValue={deployment?.gpuLayers??32}/></label>
          <GpuShardingPanel state={snapshot} placement={deployment?.gpuPlacement} total={candidateDraft?.gpuLayers}
            modelLayers={[...models,...snapshot.customModels].find(m=>m.id===candidateDraft?.model)?.layers}
            locked={editBlocked} rows={shardRows} inverse={shardInverse} selected={selected} choose={chooseShard}
            onDraft={value=>{if(deploymentForm.current){
              const fields=new FormData(deploymentForm.current);fields.set("gpuPlacement",value);setCandidateDraft(readDraft(fields));
            }}}
            useContext={value=>setFormField("context",String(value))}/>
          <label>精度<select name="precision" defaultValue={deployment?.precision}><option>fp16</option><option>int8</option></select></label><button disabled={editBlocked||currentPreview?.kind==="reference"||Boolean(currentPreview?.kind==="simulation"&&currentPreview.issues.length)||!snapshot.devices.some(d=>d.kind==="engine")||!snapshot.devices.some(d=>d.kind==="model")}>应用部署</button>
          <h3 className="workbench-group">公共前缀与模型架构</h3>
          <label>公共前缀 Token 数<input name="sharedPrefixTokens" type="text" inputMode="numeric" defaultValue={deployment?.sharedPrefixTokens??0}/></label>
          <small role="status" aria-live="polite">公共前缀草稿 {candidateDraft?.sharedPrefixTokens||"空"}</small>
          {currentPreview?.kind==="reference"&&candidateDraft?.sharedPrefixTokens!=="0"&&<p role="status">当前框架仅预检，不接受公共前缀；正式设置未变。</p>}
          {(currentPreview?.kind==="simulation"&&currentPreview.issues.some(i=>i.field==="sharedPrefixTokens")||currentPreview?.kind==="reference"&&candidateDraft?.sharedPrefixTokens!=="0")&&<div className="row"><button type="button" disabled={editBlocked} onClick={()=>setFormField("sharedPrefixTokens","0")}>关闭共享</button>{candidateDraft && /^(vllm|sglang)$/.test(candidateDraft.engine) && /^\d+$/.test(candidateDraft.context) && <button type="button" disabled={editBlocked} onClick={()=>setFormField("sharedPrefixTokens",candidateDraft.context)}>将前缀改为当前上下文</button>}</div>}
          {currentPreview?.kind==="simulation"&&<SharedPrefixPanel key={JSON.stringify([configSession,snapshot.revision,candidateDraft])} state={snapshot} result={currentPreview} locked={editBlocked} applyDraft={setFormField} inspectLedger={()=>showSection("resources","#deployment-ledger")}/>}
          <ModelArchitecturePanel state={snapshot} draft={candidateDraft} preview={currentPreview}/>
        </form>
        <form key={"metadata-"+configSession} className="fields divider" onSubmit={e=>{e.preventDefault();try {const metadata=JSON.parse(String(new FormData(e.currentTarget).get("modelJson")));dispatch({type:"REGISTER_MODEL",metadata});}catch(problem){setMessage(errorText(problem));}}}>
          <label>登记本地模型元数据<textarea name="modelJson" maxLength={8192} rows={3} placeholder="粘贴本地 JSON；不读取权重"/></label><button disabled={editBlocked}>登记模型</button>
        </form>
        <ConfigEditor key={"config-editor-"+configSession} workspace={workspace} snapshot={snapshot} busy={editBlocked}/>
        </div>
        <div key={"resources-section-"+configSession} className="workbench-section" id="workbench-resources" data-workbench-section="resources" hidden={section!=="resources"} inert={section!=="resources"}>
        <div className="resources divider" id="deployment-ledger" tabIndex={-1} data-gpu-allocated={snapshot.allocations.filter(a=>snapshot.devices.some(d=>d.id===a.deviceId&&d.kind==="gpu")).reduce((n,a)=>n+a.allocatedBytes,0)}><h2>资源账本</h2>{snapshot.devices.filter(d=>d.capacityBytes!==undefined).map(d=><div key={d.id}>{label(d)}: {bytes(snapshot.allocations.filter(a=>a.deviceId===d.id).reduce((n,a)=>n+a.allocatedBytes,0))} / {bytes(d.capacityBytes??0)}</div>)}{deployment?.status === "ready" && !deployment.events.at(-1)?.after.capacity?.storage && <small>已建模内存项通过，存储未验证</small>}<small>理论估算；吞吐和真实运行时开销未知</small></div>
        {targetOrigin.current?.id==="repair-runtime-ledger"&&<button type="button" onClick={()=>back(targetOrigin)}>返回本次修复</button>}
        {currentRun&&<section className="divider" aria-label="本轮资源核对" data-run-ledger={currentRun.serial}>
          <h3>运行 {currentRun.serial} · 资源核对</h3>
          {shardingResourceOrigin.current?.epoch===epoch&&<button type="button" onClick={()=>{
            const source=shardingResourceOrigin.current;shardingResourceOrigin.current=null;
            showSection("diagnosis",source?.node.isConnected?undefined:"#outcome");
            if(source)afterNavigation(()=>{if(source.epoch===workspace.runEpoch&&source.node.isConnected&&!source.node.closest("[inert]")){
              source.node.focus({preventScroll:true});source.node.scrollIntoView({block:"nearest"});
            }});
          }}>返回逐卡诊断</button>}
          <CardLedger rows={currentRun.gpuShards} selected={selected} title="本轮逐卡资源账本"/>
          <p>{currentRun.status==="failed"?"模拟失败，未提交本轮分配":"模拟就绪，以下为本轮实际新增分配"}</p>
          {currentRun.accounts.map(account=><div key={account.pool} data-run-pool={account.pool}>
            <b>{account.pool.toUpperCase()}</b>{account.device&&<> · {account.device.name}</>}
            {account.result?<p>检查需求 {exactBytes(account.result.requiredBytes)} · 检查可用 {exactBytes(account.result.availableBytes)}</p>:<p>{poolStatus(account,currentRun.storageUnknown)}，无法确认需求和检查可用量。</p>}
            <p>本轮实际新增 {exactBytes(account.added)}</p>
          </div>)}
        </section>}
        <h3 className="workbench-group">估算与对照</h3>
        <ComparisonPanel key={"comparison-"+configSession} project={project}/>
        <ResourcePanel key={"resource-"+configSession} snapshot={snapshot}/>
        <Phase3ResourcePanel key={"phase3-"+configSession} workspace={workspace} snapshot={snapshot} busy={editBlocked}/>
        <TeachingManifest key={"manifest-"+configSession} value={scene.teachingManifest} freeze={editBlocked} onSave={saveExercise}/>
        </div>
      </aside>
      <WorkspaceSplitter axis="x" className="split-palette" label="调整设备库宽度" controls="device-palette" variable="--palette-user" min={100} max={size=>size*.32}/>
      <WorkspaceSplitter axis="x" className="split-inspector" label="调整配置面板宽度" controls="inspector" variable="--inspector-user" direction={-1} min={200} max={size=>size*.45}/>
    </div>
    <div className="scheduling-slot" id="scheduling-slot" hidden={sweepOpen||routingOpen||clusterOpen||pipelineOpen||tensorOpen||hybridOpen||expertOpen}>
      <WorkspaceSplitter axis="y" className="split-scheduling" label="调整调度面板高度" controls="scheduling-slot" variable="--scheduling-user" direction={-1} outer min={112} max={size=>size*.63}/>
      {schedulingDirty&&<p data-testid="scheduling-dirty" role="status">实验历史有改动，尚未写入文件。使用「工程 → 保存 / 另存为」。</p>}
      {experimentEnvelope(project,includeTrace)&&<p data-testid="scheduling-file-version">将写为工程 v{experimentEnvelope(project,includeTrace)}，旧客户端无法打开；可用另存为保留旧文件。{project.fileSchema?" 当前已打开或保存的文件为 v"+project.fileSchema+"。":""}</p>}
      <RequestSchedulingPanel locateCard={chooseShard} records={project.schedulingRecords??[]} schedulingDirty={schedulingDirty} updateRecords={updateScheduling} key={"scheduling-"+configSession+":"+project.active} snapshot={snapshot} draftPending={draftPending} workspace={project.projectId} scene={project.active} openRequest={schedulingRequest} historyRequest={savedExperimentsRequest} returnToDeployment={origin=>{setSchedulingOrigin(origin);showSection("deploy","[name=engine]");}}/>
    </div>
    <div className="foot" id="workspace-foot"><section className="panel" id="workspace-shell"><h2 tabIndex={-1}>Deployment Shell</h2><Console workspace={workspace}/></section>
      <TimelinePanel request={request?.epoch===epoch?request:undefined} locate={locate} back={()=>back(eventOrigin)} key={"timeline-"+configSession+"-"+epoch} scene={scene} snapshot={snapshot}/>
      <WorkspaceSplitter axis="x" className="split-shell" label="调整 Shell 与事件区宽度" controls="workspace-shell" variable="--shell-user" min={190} max={size=>size-190}/>
      <WorkspaceSplitter axis="y" className="split-foot" label="调整 Shell 与事件区高度" controls="workspace-foot" variable="--foot-user" direction={-1} outer min={105} max={size=>size*.44}/>
    </div>
  </main></>;
}
const root = document.getElementById("root");
if(root)createRoot(root).render(<App/>);
