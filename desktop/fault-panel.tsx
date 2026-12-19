import {deviceLabels} from "../src/workspace-identity.ts";
import {Target,Identity,caption,full} from "./identity.tsx";
import React, { useState } from "react";
import { previewFaultDisable } from "../src/fault-repair.ts";
import { faultKinds, makeFault } from "../src/faults.ts";
import type { Action, Workspace } from "../src/workspace.ts";

type Input<T = Action> = T extends Action ? Omit<T,"id"|"source"|"expectedRevision"> : never;
const names = {
  "vram-pressure":"显存压力",
  "ram-pressure":"内存压力",
  "gpu-unavailable":"GPU 不可用",
  "metadata-missing":"缺少模型元数据",
  "engine-conflict":"引擎版本冲突",
};

export function FaultPanel({workspace,snapshot,busy}: {
  workspace: Workspace;
  snapshot: Workspace["snapshot"];
  busy: boolean;
}) {
  const [message,setMessage] = useState("");
  const [acceptedDraft,setAcceptedDraft] = useState<string>();
  const [touched,setTouched] = useState(false);
  const initialTarget=snapshot.devices.find(device=>device.kind==="gpu")?.id??"";
  const [kind,setKind] = useState<(typeof faultKinds)[number]>("vram-pressure");
  const [preview,setPreview] = useState<ReturnType<typeof previewFaultDisable>>();
  const targetKind = kind==="ram-pressure"?"ram":kind==="metadata-missing"?"model":kind==="engine-conflict"?"engine":"gpu";
  const candidates = snapshot.devices.filter(device=>device.kind===targetKind);
  const act = (input:Input, revision=snapshot.revision) => {
    const outcome = workspace.dispatch({...input,id:crypto.randomUUID(),source:"GUI",expectedRevision:revision});
    setMessage(outcome.ok?"虚拟故障计划已更新，未启动模拟":outcome.message);
    setPreview(undefined);
    return outcome.ok;
  };
  const error = (problem:unknown) => setMessage(problem instanceof Error?problem.message:"虚拟故障操作失败");
  return <details className="fields divider" data-testid="fault-panel">
    <summary>故障实验 · Simulation</summary>
    <form className="fields" data-fault-draft={touched?(acceptedDraft??JSON.stringify(["vram-pressure","",initialTarget,""])):undefined} onChange={()=>setTouched(true)} onSubmit={event=>{
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const value = String(fields.get("faultParameter")??"");
      try {
        if(act({type:"PUT_FAULT",fault:makeFault(kind,String(fields.get("faultId")??""),String(fields.get("faultTarget")??""),value||undefined)})){setAcceptedDraft(JSON.stringify([fields.get("faultKind"),fields.get("faultId"),fields.get("faultTarget"),value]));setTouched(false);}
      } catch (problem) {error(problem);}
    }}>
      <label>故障类型<select name="faultKind" value={kind} onChange={event=>setKind(event.target.value as typeof kind)}>{faultKinds.map(value=><option key={value} value={value}>{names[value]}</option>)}</select></label>
      <label>故障 ID<input name="faultId" required maxLength={80} placeholder="fault-1"/></label>
      <Target key={kind} snapshot={snapshot} candidates={candidates} name="faultTarget" title="虚拟设备"/>
      {kind!=="gpu-unavailable"&&<label>{kind==="engine-conflict"?"冲突版本":kind==="metadata-missing"?"隐藏字段":"压力字节 (B)"}<input name="faultParameter" key={kind} required maxLength={32} placeholder={kind==="engine-conflict"?"v0.0.1":kind==="metadata-missing"?"kvHeads / kvLatentDim / ropeKeyDim":"67108864"}/></label>}
      <button disabled={busy||!candidates.length}>添加虚拟故障</button>
    </form>
    <small role="status">{message}</small>
    {(snapshot.faults??[]).map(fault=><div key={fault.id} className="divider" data-fault-id={fault.id}>
      <small>故障 ID {fault.id} · {names[fault.kind]} · 目标 {caption(deviceLabels(snapshot.devices),fault.target)} · {fault.enabled?"已启用":"已停用"}</small>
      <div className="row">
        {fault.enabled?<button disabled={busy} onClick={()=>{
          try {setPreview(previewFaultDisable(workspace.snapshot,fault.id));setMessage("仅预览，故障计划未改变");}
          catch(problem){setPreview(undefined);error(problem);}
        }}>预览停用故障</button>:<button disabled={busy} onClick={()=>act({type:"SET_FAULT_ENABLED",target:fault.id,enabled:true})}>启用故障</button>}
        <button disabled={busy} onClick={()=>act({type:"REMOVE_FAULT",target:fault.id})}>清除故障</button>
      </div><Identity title={"故障目标 "+fault.id}>{full(snapshot.devices.find(d=>d.id===fault.target),fault.target)}</Identity></div>)}
    {preview&&<div data-testid="fault-preview">
      <small>预览：{preview.id} 启用 → 停用</small>
      <pre className="details">{JSON.stringify({before:preview.before,after:preview.after},null,2)}</pre>
      <div className="row"><button disabled={busy||snapshot.revision!==preview.revision} onClick={()=>act({type:"SET_FAULT_ENABLED",target:preview.id,enabled:false},preview.revision)}>确认停用故障</button>
      <button onClick={()=>{setPreview(undefined);setMessage("恢复预览已取消");}}>取消恢复</button></div>
    </div>}
  </details>;
}
