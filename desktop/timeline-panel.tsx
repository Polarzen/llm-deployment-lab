import {resolveDeployment} from "../src/deployment-binding.ts";
import {eventLink} from "../src/deployment-diagnosis.ts";
import {focusControl,type Link} from "./diagnosis-panel.tsx";
import {deviceLabels} from "../src/workspace-identity.ts";
import {caption} from "./identity.tsx";
import React, { useEffect,useLayoutEffect,useState } from "react";
import type { Scenario } from "../src/experiment.ts";
import type { SimulationEvent } from "../src/lab.ts";
import { makeTrace, replayTrace, type TraceResult } from "../src/run-trace.ts";
import type { WorkspaceSnapshot } from "../src/workspace.ts";

function phase(type: SimulationEvent["type"]): string {
  if (type==="FAULT_APPLIED") return "故障";
  if (type==="CONFIG_VALIDATED" || type==="ENGINE_PROFILE_CONFLICT") return "配置";
  if (type==="MODEL_METADATA_RESOLVED" || type==="MODEL_METADATA_MISSING") return "元数据";
  if (type==="WEIGHTS_MEMORY_ESTIMATED" || type==="KV_CACHE_ESTIMATED") return "内存估算";
  if (type==="SIMULATED_SERVICE_READY") return "服务";
  return "资源检查";
}
function severity(event:SimulationEvent):string {
  return event.after.status==="failed" ? "错误" : event.type==="FAULT_APPLIED" ? "警告" : "信息";
}
export function TimelinePanel({scene,snapshot,request,locate,back}:{scene:Scenario;snapshot:WorkspaceSnapshot;request?:{event?:number;device?:string};locate:(l:Link,origin:HTMLElement)=>void;back:()=>void}){
  const [filters,setFilters]=useState({phase:"",device:"",severity:"",type:""});
  const [selected,select]=useState(0);
  const [verified,setVerified]=useState<{revision:number;result:TraceResult}|null>(null);
  const [error,setError]=useState("");
  const tags=deviceLabels(snapshot.devices);
  const completed=["ready","failed"].includes(snapshot.deployment?.status??"")?scene.workspace.diagnoses.at(-1)?.serial:undefined;
  const recorded=scene.workspace.lastRun;
  const events=snapshot.deployment?.events??[];
  const binding=resolveDeployment(snapshot);
  const link=(e:SimulationEvent)=>binding.ok?eventLink(e,binding):{ids:[],edges:[],reason:"缺少本次绑定"};
  const empty={phase:"",device:"",severity:"",type:""};
  useEffect(()=>{if(!events.length)select(0)},[events.length]);
  // Focus the committed selection before the next user input. A later animation
  // frame could otherwise steal focus from a subsequent filter or scene.
  const previousDevice=React.useRef<string|null>(null);
  const [applied,setApplied]=useState<typeof request>();
  useLayoutEffect(()=>{
    setApplied(request);
    if(request?.device){
      if(previousDevice.current===null)previousDevice.current=filters.device;
      setFilters(f=>({...f,device:request.device!}));select(0);
    } else if(previousDevice.current!==null) {
      const value=previousDevice.current;previousDevice.current=null;
      setFilters(f=>({...f,device:value}));
    }
    if(!request)select(0);
    if(request?.event)select(request.event);
  },[request]);
  useLayoutEffect(()=>{
    if(!applied||applied!==request)return;
    const target="[data-current-event],#hidden-event";
    focusControl(document.querySelector(target)?target:"[data-testid=timeline] h2");
  },[applied,request]);
  const shown=events.filter(e=>(!filters.phase||filters.phase===phase(e.type))&&
    (!filters.device||link(e).ids.includes(filters.device))&&
    (!filters.severity||filters.severity===severity(e))&&(!filters.type||filters.type===e.type));
  const event=selected?shown.find(e=>e.id===selected):shown.at(-1);
  const options={
    phase:{label:"阶段",values:[...new Set(events.map(e=>phase(e.type)))]},
    device:{label:"设备",values:[...new Set(events.flatMap(e=>link(e).ids))]},
    severity:{label:"严重性",values:["信息","警告","错误"]},
    type:{label:"事件类型",values:[...new Set(events.map(e=>e.type))]},
  };
  const trigger=event?recorded?.actions.findIndex(step=>step.steps>=event.id)??-1:-1;
  const checked=verified?.revision===snapshot.revision?verified.result:null;
  const available=Boolean(recorded||scene.importedTrace);
  function verify(){
    setError("");
    setVerified(null);
    try{
      const trace=recorded?makeTrace(recorded):scene.importedTrace;
      if(trace)setVerified({revision:snapshot.revision,result:replayTrace(trace)});
    }catch(error){setError(error instanceof Error?error.message:"轨迹验证失败");}
  }
  return <section className="panel" data-testid="timeline">
    <h2 tabIndex={-1}>模拟事件</h2>
    {selected>0&&!event&&<button id="hidden-event" onClick={()=>setFilters(empty)}>筛选隐藏了 #{selected}，解除筛选</button>}
    {!shown.length&&<div>没有匹配事件</div>}
    {event&&<div data-current-event={event.id} tabIndex={-1}>
    {completed?"运行 "+completed:"本次运行"} · {selected?"已选":"跟随最新"} #{event.id} · {phase(event.type)} · {event.type}
    {link(event).ids.length?<button id="event-locate" onClick={e=>locate(link(event),e.currentTarget)}>定位 {link(event).ids.map(id=>caption(tags,id)).join(" / ")}</button>:<span>无可确认的设备 · {link(event).reason}</span>}
    <button onClick={()=>select(0)}>跟随最新事件</button>
    {request&&<button id="back-event" onClick={back}>返回来源</button>}</div>}
    {!event&&request&&<button id="back-event" onClick={back}>直接返回来源</button>}
    <div className="row timeline-controls">
      {(Object.keys(options) as Array<keyof typeof options>).map(key=><label key={key}>{options[key].label}
        <select aria-label={options[key].label} value={filters[key]} onChange={e=>setFilters({...filters,[key]:e.target.value})}>
          <option value="">全部</option>
          {options[key].values.map(value=><option key={value} value={value}>{key==="device"?caption(tags,value):value}</option>)}
        </select>
      </label>)}
      <button onClick={()=>setFilters({phase:"",device:"",severity:"",type:""})}>清除筛选</button>
    </div>
    <ol className="events">{shown.map(e=><li key={e.id}><button aria-pressed={event?.id===e.id} onClick={()=>select(e.id)}>{e.id}. {e.type}</button></li>)}</ol>
    {event&&<details key={event.id}><summary>逻辑步 {event.id} · {phase(event.type)} · {severity(event)}</summary>
      <pre className="details">{JSON.stringify({logicalStep:event.id,source:event.source,target:event.target,
        action:trigger>=0?recorded?.actions[trigger].command.type:"Unknown",
        deltaBytes:{gpu:event.after.allocatedBytes.gpu-event.before.allocatedBytes.gpu,ram:event.after.allocatedBytes.ram-event.before.allocatedBytes.ram},
        before:event.before,after:event.after,diagnostic:event.diagnostic},null,2)}</pre>
    </details>}
    <div className="row divider"><button disabled={!available} onClick={verify}>隔离重放轨迹</button>
      <span>{recorded?"本次场景轨迹":scene.importedTrace?"已导入，尚未应用":"暂无轨迹"}</span>
    </div>
    {(checked||error)&&<div role="status" data-testid="trace-verdict">
      {error||(checked?.ok?`重放一致：${checked.events} 个事件，${checked.actions} 个动作，${checked.allocations} 项分配；终态 ${checked.status}`:
        checked?`首个差异：${checked.at}。 ${checked.reason}`:"")}
    </div>}
  </section>;
}
