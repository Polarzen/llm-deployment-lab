import React,{useEffect,useRef,useState} from "react";
import { compareRoutingAsync, type compareRouting, type RoutingInput, type RoutingRequest, type RoutingStrategy, validateRoutingInput } from "../src/instance-routing.ts";
import { captureRoutingFacts, deriveRoutingGroup, type RoutingFacts, type RoutingInstance } from "../src/instance-routing-source.ts";
import { createRoutingRecord, reproduceRoutingRecord, routingRecordLimit, type RoutingRecord } from "../src/routing-record.ts";
import { workspaceModels } from "../src/model-registry.ts";
import { modelOptions } from "../src/workspace-identity.ts";
import type { WorkspaceSnapshot } from "../src/workspace.ts";
import { routeLabels } from "./routing-labels.ts";
type Prop={visible:boolean;snapshot:WorkspaceSnapshot;scene:"A"|"B";session:number;projectId:string;draftPending:boolean;records:readonly RoutingRecord[];update:(r:readonly RoutingRecord[])=>void;onClose:()=>void;locateCard:(id:string,origin:HTMLElement)=>void};
type Draft={engineDeviceId:string;modelDeviceId:string;model:string;engine:"sglang"|"vllm";context:string;parallel:string;shards:{deviceId:string;layers:string}[]};
type RequestDraft={id:string;model:string;arrivalStep:string;inputTokens:string;outputTokens:string};
type OfflineDraft={instance:string;step:string};
type Finished={key:string;facts:RoutingFacts;input:RoutingInput;result:ReturnType<typeof compareRouting>};
const fmt=(n:number|null|undefined)=>n==null?"Unknown":n.toLocaleString("en-US");
const message=(e:unknown)=>e instanceof Error?e.message:String(e);
const integer=(raw:string,name:string)=>{if(!/^\d+$/.test(raw)||!Number.isSafeInteger(Number(raw)))throw new Error(name+"：请输入十进制安全整数");return Number(raw);};
const invalidInteger=(raw:string,min:number,max:number)=>!/^\d+$/.test(raw)||!Number.isSafeInteger(Number(raw))||Number(raw)<min||Number(raw)>max;
const draft=(row:RoutingInstance):Draft=>({engineDeviceId:row.engineDeviceId,modelDeviceId:row.modelDeviceId,model:row.model,engine:row.engine,context:String(row.context),parallel:String(row.parallel),shards:row.shards.map(s=>({deviceId:s.deviceId,layers:String(s.layers)}))});
const requestDraft=(r:RoutingRequest):RequestDraft=>({id:r.id,model:r.model,arrivalStep:String(r.arrivalStep),inputTokens:String(r.inputTokens),outputTokens:String(r.outputTokens)});
const blankRow=(s:WorkspaceSnapshot):Draft=>{
  const p=s.deployment;const cards=s.devices.filter(d=>d.kind==="gpu"&&d.enabled);
  return {engineDeviceId:p?.engineDeviceId??"",modelDeviceId:p?.modelDeviceId??"",model:p?.model??"lab:moe-mla-4b",engine:p?.engine==="vllm"?"vllm":"sglang",
    context:String(p?.context??16384),parallel:String(p?.parallel??2),shards:p?.gpuPlacement?p.gpuPlacement.shards.map(x=>({deviceId:x.deviceId,layers:String(x.layers)})):[{deviceId:cards.length===1?cards[0].id:"",layers:String(p?.gpuLayers??32)}]};
};
const firstRequests=(model:string):RequestDraft[]=>[
  ["A",0,1,1],["B",0,1,3],["C",1,1,1],["D",2,1,4],["E",2,1,1]
].map(([id,a,i,o])=>requestDraft({id:String(id),model,arrivalStep:Number(a),inputTokens:Number(i),outputTokens:Number(o)}));
function parseRows(rows:Draft[]):RoutingInstance[]{
  return rows.map((r,i)=>({...r,context:integer(r.context,`实例 ${i+1} C`),parallel:integer(r.parallel,`实例 ${i+1} P`),precision:"fp16",sharedPrefixTokens:0,
    shards:r.shards.map((s,j)=>({deviceId:s.deviceId,layers:integer(s.layers,`实例 ${i+1} 卡 ${j+1} 层数`)}))}));
}
function parseInput(requests:RequestDraft[],offline:OfflineDraft[]):RoutingInput{
  return {requests:requests.map(r=>({...r,arrivalStep:integer(r.arrivalStep,r.id+" 到达"),inputTokens:integer(r.inputTokens,r.id+" 输入"),outputTokens:integer(r.outputTokens,r.id+" 输出")})),
    offline:offline.map(r=>({instance:r.instance,step:integer(r.step,"离线步")}))};
}
function moved<T>(items:readonly T[],at:number,direction:number){const copy=[...items],to=at+direction;if(to<0||to>=copy.length)return copy;[copy[at],copy[to]]=[copy[to],copy[at]];return copy;}
const translations:Record<string,string>={resident:"全组权重驻留",complete:"正常完成",offline:"实例离线（权重仍驻留）",interrupt:"中断并释放尝试",arrival:"到达",dispatch:"提交",reject:"拒绝",fail:"失败",waiting:"等待",teardown:"统一拆除",fifo:"同模型队首阻塞",parallel:"并发满",context:"上下文不足","wrong-model":"目标不符","alone-memory":"独自超限","no-instance":"无对应实例","all-offline":"全部离线","no-retry-instance":"没有可重派实例","retry-exhausted":"第二次中断"};
const why=(s:string)=>translations[s]??(s.startsWith("memory:")?"显存不足 "+s.slice(7):s.startsWith("alone-memory:")?"独自超限 "+s.slice(13):s);
export function RoutingPanel(p:Prop){
  const {snapshot,scene,session,projectId}=p;
  const models=[...workspaceModels,...snapshot.customModels],engineDevices=snapshot.devices.filter(d=>d.kind==="engine"),modelDevices=snapshot.devices.filter(d=>d.kind==="model"),gpuDevices=snapshot.devices.filter(d=>d.kind==="gpu");
  const names=new Map(modelOptions(models).map(m=>[m.id,m.label]));
  const [rows,setRows]=useState<Draft[]>(()=>[blankRow(snapshot)]);
  const [requests,setRequests]=useState(()=>firstRequests(rows[0].model));const [offline,setOffline]=useState<OfflineDraft[]>([]);
  const [finished,setFinished]=useState<Finished>(),[error,setError]=useState(""),[running,setRunning]=useState(false),[playing,setPlaying]=useState(false),[step,setStep]=useState(0),[eventOrder,setEventOrder]=useState<Partial<Record<RoutingStrategy,number>>>({}),[selected,setSelected]=useState("A"),[column,setColumn]=useState<RoutingStrategy|"all">("all"),[recordName,setRecordName]=useState("多实例对照");
  const [filter,setFilter]=useState<"all"|"waiting"|"retried"|"rejected"|"failed">("all");
  const [preflight,setPreflight]=useState<{key:string;group:ReturnType<typeof deriveRoutingGroup>}>();
  const [review,setReview]=useState<{id:string;result:ReturnType<typeof reproduceRoutingRecord>}>(),[preview,setPreview]=useState<{id:string;key:string;facts:RoutingFacts;record:RoutingRecord}>(),[deleteId,setDeleteId]=useState("");
  const opener=useRef<HTMLElement|null>(null);
  const focusInvalid=(instancesOnly=false)=>requestAnimationFrame(()=>{
    const panel=document.querySelector<HTMLElement>(".routing-panel");
    if(!panel||panel.hidden)return;
    const field=panel.querySelector<HTMLElement>(instancesOnly?"[data-routing-instances] [aria-invalid=true]":"input[aria-invalid=true],select[aria-invalid=true]");
    if(field){const details=field.closest("details");if(details)details.open=true;field.focus();}
  });
  const requestInvalid=(r:RequestDraft,k:"arrivalStep"|"inputTokens"|"outputTokens")=>{
    const max=models.find(m=>m.id===r.model)?.maxContext??0;
    if(k==="arrivalStep")return invalidInteger(r[k],0,4096);
    if(k==="inputTokens")return invalidInteger(r[k],1,max);
    return invalidInteger(r[k],1,512)||(!invalidInteger(r.inputTokens,1,max)&&Number(r.inputTokens)+Number(r.outputTokens)>max);
  };
  const closeDialog=()=>{setPreview(undefined);setDeleteId("");requestAnimationFrame(()=>opener.current?.focus());};
  useEffect(()=>{if(preview||deleteId)requestAnimationFrame(()=>document.querySelector<HTMLElement>(".routing-panel [role=dialog] button")?.focus());},[preview,deleteId]);
  const serial=useRef(0);const key=JSON.stringify([projectId,session,scene,snapshot.revision,rows,requests,offline,p.draftPending]);const latest=useRef(key);latest.current=key;
  const stale=Boolean(finished&&finished.key!==key);const end=finished?.result.status==="complete"?Math.max(...finished.result.results.map(r=>r.end)):0;
  useEffect(()=>()=>{serial.current++;},[]);
  useEffect(()=>{if(!p.visible){serial.current++;setPlaying(false);setRunning(false);}},[p.visible]);
  useEffect(()=>{setPlaying(false);setRunning(false);},[key]);
  useEffect(()=>{if(!playing||step>=end){if(playing)setPlaying(false);return;}const timer=setTimeout(()=>{setStep(n=>Math.min(end,n+1));setEventOrder({});},250);return()=>clearTimeout(timer);},[playing,step,end]);
  const change=(index:number,delta:Partial<Draft>)=>setRows(old=>old.map((r,i)=>i===index?{...r,...delta}:r));
  const changeRequest=(index:number,delta:Partial<RequestDraft>)=>setRequests(old=>old.map((r,i)=>i===index?{...r,...delta}:r));
  const cancel=()=>{serial.current++;setRunning(false);setPlaying(false);setError("比较已取消；不收录未完成结果。");};
  const checkGroup=()=>{try{if(p.draftPending)throw new Error("请先处理正式配置草稿");const facts=captureRoutingFacts(snapshot,parseRows(rows));setPreflight({key,group:deriveRoutingGroup(facts)});setError("");}catch(e){setPreflight(undefined);setError(message(e));focusInvalid(true);}};
  const run=async()=>{
    if(running)return;
    const ticket=++serial.current,frozenKey=key;
    setPlaying(false);setRunning(true);setError("");setFinished(undefined);
    try{
      if(p.draftPending)throw new Error("请先解决未应用的正式配置草稿");
      const facts=captureRoutingFacts(snapshot,parseRows(rows)),input=parseInput(requests,offline);
      const result=await compareRoutingAsync(facts,input,{current:()=>ticket===serial.current&&latest.current===frozenKey,yieldPoint:()=>new Promise(resolve=>setTimeout(resolve,0))});
      if(result&&ticket===serial.current&&latest.current===frozenKey){setFinished({key:frozenKey,facts,input,result});setStep(0);setEventOrder({});setSelected(input.requests[0].id);setFilter("all");}
    }catch(e){if(ticket===serial.current&&latest.current===frozenKey){setError(message(e));focusInvalid();}}
    finally{if(ticket===serial.current&&latest.current===frozenKey)setRunning(false);}
  };
  const replaceRequests=(kind:string)=>{
    if(!window.confirm("替换当前路由请求和离线草稿？不会修改拓扑或正式部署。"))return;
    const m=rows[0]?.model??"lab:moe-mla-4b",n=rows[2]?.model??"lab:moe-gqa-4b";
    const q=(id:string,arrivalStep:number,inputTokens:number,outputTokens:number,model=m)=>requestDraft({id,arrivalStep,inputTokens,outputTokens,model});
    let a=[...firstRequests(m)],f:OfflineDraft[]=[];
    if(kind==="R02")a=[q("A",0,11996,4),q("B",0,2996,4),q("C",0,2998,2),q("D",0,11999,1)];
    if(kind==="R03")a=[q("A",0,1,4),q("B",0,1,2),q("C",0,1,1),q("D",0,4095,1,n)];
    if(kind==="R04"||kind==="R05")a=[q("A",0,16001,2),q("B",0,16001,2)];
    if(kind==="R06")a=[q("A",0,16002,1)];
    if(kind==="R07"||kind==="R08"){a=[q("A",0,1,4),q("B",0,1,2),q("C",1,1,1)];f=[{instance:rows[0]?.engineDeviceId??"",step:"2"}];if(kind==="R08")f.push({instance:rows[1]?.engineDeviceId??"",step:"3"});}
    if(kind==="R10"){a=Array.from({length:32},(_,i)=>q("R"+(i+1),i===31?4096:i%4,1,512));f=rows.map((r,i)=>({instance:r.engineDeviceId,step:String(i+1)}));}
    setRequests(a);setOffline(f);setError("已载入 "+kind+" 输入。请核对相应卡组、上下文、并发及故障，无拓扑自动修改。");
  };
  const archive=()=>{
    try{if(!finished||finished.key!==key||finished.result.status!=="complete")throw new Error("只有当前完整比较可收录");
      if(p.records.length>=routingRecordLimit)throw new Error("每工程最多四条路由记录");
      p.update([...p.records,createRoutingRecord(crypto.randomUUID(),recordName,scene,finished.facts,finished.input)]);setError("已收录，尚未写入文件。");
    }catch(e){setError(message(e));}
  };
  const inspect=(record:RoutingRecord)=>{
    try{setReview({id:record.id,result:reproduceRoutingRecord(record)});setError("");}catch(e){setError(message(e));}
  };
  const prepareLoad=(record:RoutingRecord)=>{
    try{if(p.draftPending)throw new Error("请先处理未应用正式草稿");const current=captureRoutingFacts(snapshot,record.source.instances);
      const models=new Set([...record.source.instances.map(r=>r.model),...record.input.requests.map(r=>r.model)]);
      if([...models].some(id=>JSON.stringify(record.source.models.find(m=>m.definition.id===id))!==JSON.stringify(current.models.find(m=>m.definition.id===id))))throw new Error("模型定义或版本不匹配");validateRoutingInput(current,record.input);
      setPreview({id:record.id,key,facts:current,record});setError("");
    }catch(e){setError("无法载入： "+message(e));}
  };
  const loadPreview=()=>{
    if(!preview||preview.key!==key){setPreview(undefined);setError("来源已变化，重新预览");return;}
    setRows(preview.record.source.instances.map(draft));setRequests(preview.record.input.requests.map(requestDraft));setOffline(preview.record.input.offline.map(e=>({...e,step:String(e.step)})));closeDialog();setFinished(undefined);setError("已替换路由草稿；需要重新比较。");
  };
  const events=finished?.result.results.flatMap(r=>r.events.map(e=>e.step))??[];
  const steps=Array.from(new Set(events)).sort((a,b)=>a-b);
  const stepError="逻辑步必须是 0 至 "+end+" 的十进制整数";
  const go=(next:number)=>{if(!Number.isSafeInteger(next)||next<0||next>end){setError(stepError);return;}setStep(next);setEventOrder({});setPlaying(false);setError(old=>old===stepError?"":old);};
  const shownRequests=new Set(finished?.result.results.flatMap(run=>run.result.filter(r=>filter==="all"||(filter==="waiting"&&r.wait>0)||(filter==="retried"&&r.attempts.length>1)||r.status===filter).map(r=>r.input.id))??[]);
  const showEvent=(strategy:RoutingStrategy,event:{step:number;order:number;request?:string})=>{setPlaying(false);setStep(event.step);setEventOrder({[strategy]:event.order});if(event.request)setSelected(event.request);};
  const updateCards=(i:number,j:number,delta:Partial<Draft["shards"][number]>)=>change(i,{shards:rows[i].shards.map((s,k)=>k===j?{...s,...delta}:s)});
  return <section hidden={!p.visible} className="routing-panel panel" data-testid="routing-panel" onKeyDown={e=>{if((e.key==="Enter"||e.code==="Enter"||e.code==="NumpadEnter")&&(e.nativeEvent.isComposing||e.nativeEvent.keyCode===229)){e.stopPropagation();return;}if(e.key==="Escape"&&!e.nativeEvent.isComposing){e.stopPropagation();if(preview||deleteId)closeDialog();else if(running)cancel();else if(playing)setPlaying(false);else p.onClose();}}}>
    <header className="row"><h2>多实例路由 · Simulation</h2><span>来源 {scene} · 修订 {snapshot.revision}</span><button type="button" onClick={()=>{if(running)cancel();setPlaying(false);p.onClose();}}>返回工作区</button></header>
    <p>合成逻辑时间；不执行真实推理。S=0 · 全层 GPU · FP16 权重 / KV。</p>
    <div role="status" className={error?"warn":""}>{error}{stale?" · 旧结果已过期，不可收录":""}{running?" 正在计算":""}</div>
    <details open data-routing-instances><summary>实例与共享资源（1–4）</summary>
      <div className="row"><button onClick={()=>{const d=snapshot.deployment;if(!d||!["sglang","vllm"].includes(d.engine)||d.precision!=="fp16"||(d.sharedPrefixTokens??0)!==0){setError("正式配置不属于本实验范围；请明确组建合法的 vLLM/SGLang 全层 FP16 实例。");return;}setRows([blankRow(snapshot)]);}}>从正式配置读取</button><button disabled={rows.length>=4} onClick={()=>setRows([...rows,{...blankRow(snapshot),engineDeviceId:"",modelDeviceId:""}])}>添加实例</button><button onClick={()=>{if(window.confirm("清空路由草稿？")){setRows([]);setOffline([]);setFinished(undefined);}}}>清空草稿</button></div>
      <p>调整顺序影响轮询与并列选择。复制后需明确选择不同引擎。</p><button disabled={!rows.length||running} onClick={checkGroup}>共同驻留预检 / 重新读取来源</button>{preflight&&<div role="status" data-testid="routing-group-preview"><b>{preflight.key!==key?"来源已过期":preflight.group.ok?"预检通过":"整组预检阻断"}</b>{preflight.group.issues.map((e,i)=><p key={i}>{e}</p>)}{preflight.group.bills.map(b=><p key={b.id}>{b.id} · 预算 {fmt(b.available)} B · 驻留 {fmt(b.required)} B · 缺口 {fmt(b.shortage)} B · {b.unknown?"未知文件分项":b.unavailable?"不可用":b.fits?"满足":"请减少实例或调整卡组"}</p>)}</div>}
      {rows.map((r,i)=><fieldset key={i} className={!r.engineDeviceId||!r.modelDeviceId?"routing-invalid":""}><legend>实例 {i+1} · {r.engineDeviceId||"未绑定"}</legend>
        <div className="routing-grid"><label>引擎设备<select aria-label={"实例 "+(i+1)+" 引擎设备"} aria-invalid={!engineDevices.some(d=>d.id===r.engineDeviceId&&d.enabled)||rows.slice(0,i).some(x=>x.engineDeviceId===r.engineDeviceId)} value={r.engineDeviceId} onChange={e=>change(i,{engineDeviceId:e.target.value})}><option value="">选择</option>{engineDevices.map(d=><option key={d.id} value={d.id}>{d.name} · {d.id}{d.enabled?"":"（禁用）"}</option>)}</select></label>
        <label>模型设备<select aria-label={"实例 "+(i+1)+" 模型设备"} aria-invalid={!modelDevices.some(d=>d.id===r.modelDeviceId&&d.enabled)} value={r.modelDeviceId} onChange={e=>change(i,{modelDeviceId:e.target.value})}><option value="">选择</option>{modelDevices.map(d=><option key={d.id} value={d.id}>{d.name} · {d.id}</option>)}</select></label>
        <label>模型定义<select aria-invalid={!models.some(m=>m.id===r.model)} value={r.model} onChange={e=>change(i,{model:e.target.value})}>{models.map(m=><option value={m.id} key={m.id}>{names.get(m.id)} · {m.id}</option>)}</select></label>
        <label>框架<select value={r.engine} onChange={e=>change(i,{engine:e.target.value==="vllm"?"vllm":"sglang"})}><option value="sglang">SGLang</option><option value="vllm">vLLM</option></select></label>
        <label>上下文 C<input inputMode="numeric" aria-label={"实例 "+(i+1)+" 上下文"} aria-invalid={invalidInteger(r.context,1,models.find(m=>m.id===r.model)?.maxContext??0)} value={r.context} onChange={e=>change(i,{context:e.target.value})}/></label>
        <label>并发 P<input inputMode="numeric" aria-label={"实例 "+(i+1)+" 并发"} aria-invalid={invalidInteger(r.parallel,1,65536)} value={r.parallel} onChange={e=>change(i,{parallel:e.target.value})}/></label></div>
        {r.shards.map((s,j)=><div className="row" key={j}><label>GPU {j+1}<select aria-invalid={!gpuDevices.some(d=>d.id===s.deviceId&&d.enabled)||r.shards.slice(0,j).some(x=>x.deviceId===s.deviceId)} value={s.deviceId} onChange={e=>updateCards(i,j,{deviceId:e.target.value})}><option value="">明确选卡</option>{gpuDevices.map(d=><option key={d.id} value={d.id}>{d.name} · {d.id}</option>)}</select></label><label>层数<input aria-invalid={invalidInteger(s.layers,1,models.find(m=>m.id===r.model)?.layers??0)||(j===r.shards.length-1&&r.shards.every(x=>!invalidInteger(x.layers,1,models.find(m=>m.id===r.model)?.layers??0))&&r.shards.reduce((n,x)=>n+Number(x.layers),0)!==(models.find(m=>m.id===r.model)?.layers??0))} inputMode="numeric" value={s.layers} onChange={e=>updateCards(i,j,{layers:e.target.value})}/></label><button disabled={j===0} onClick={()=>change(i,{shards:moved(r.shards,j,-1)})}>上移卡</button><button disabled={j===r.shards.length-1} onClick={()=>change(i,{shards:moved(r.shards,j,1)})}>下移卡</button><button disabled={r.shards.length===1} onClick={()=>change(i,{shards:r.shards.filter((_,k)=>k!==j)})}>删除卡</button></div>)}
        <div className="row"><button disabled={r.shards.length>=4} onClick={()=>change(i,{shards:[...r.shards,{deviceId:"",layers:"1"}]})}>添加卡</button><button disabled={rows.length>=4} onClick={()=>setRows([...rows,{...structuredClone(r),engineDeviceId:""}])}>复制配置</button><button disabled={i===0} onClick={()=>setRows(moved(rows,i,-1))}>上移实例</button><button disabled={i===rows.length-1} onClick={()=>setRows(moved(rows,i,1))}>下移实例</button><button onClick={()=>setRows(rows.filter((_,k)=>k!==i))}>删除实例</button></div>
      </fieldset>)}
    </details>
    <details open><summary>请求与离线事件（保持输入顺序）</summary><div className="row">{["R01","R02","R03","R04","R05","R06","R07","R08","R10"].map(k=><button key={k} onClick={()=>replaceRequests(k)}>{k}</button>)}</div>
      <div className="routing-scroll"><table><thead><tr><th>请求 ID</th><th>目标模型</th><th>到达</th><th>输入</th><th>输出</th><th>顺序</th></tr></thead><tbody>{requests.map((r,i)=><tr key={i}><td><input aria-label={"请求 "+(i+1)+" ID"} aria-invalid={!/^[A-Za-z0-9_-]{1,32}$/.test(r.id)||requests.slice(0,i).some(x=>x.id===r.id)} maxLength={32} value={r.id} onChange={e=>changeRequest(i,{id:e.target.value})}/></td><td><select aria-label={"请求 "+(i+1)+" 目标模型"} aria-invalid={!models.some(m=>m.id===r.model)} value={r.model} onChange={e=>changeRequest(i,{model:e.target.value})}>{models.map(m=><option key={m.id} value={m.id}>{names.get(m.id)} · {m.id}</option>)}</select></td>{(["arrivalStep","inputTokens","outputTokens"] as const).map(k=><td key={k}><input aria-label={"请求 "+(i+1)+" "+k} aria-invalid={requestInvalid(r,k)} inputMode="numeric" value={r[k]} onChange={e=>changeRequest(i,{[k]:e.target.value})}/></td>)}<td><button disabled={!i} onClick={()=>setRequests(moved(requests,i,-1))}>上移</button><button disabled={i===requests.length-1} onClick={()=>setRequests(moved(requests,i,1))}>下移</button><button disabled={requests.length===1} onClick={()=>setRequests(requests.filter((_,j)=>i!==j))}>删</button></td></tr>)}</tbody></table></div>
      <button disabled={requests.length>=32} onClick={()=>setRequests([...requests,{id:"R"+Date.now().toString(36),model:rows[0]?.model??"lab:moe-mla-4b",arrivalStep:"0",inputTokens:"1",outputTokens:"1"}])}>添加请求</button>
      {offline.map((o,i)=><div key={i} className="row"><label>离线实例<select aria-label={"离线 "+(i+1)+" 实例"} aria-invalid={!rows.some(r=>r.engineDeviceId&&r.engineDeviceId===o.instance)||offline.slice(0,i).some(x=>x.instance===o.instance)} value={o.instance} onChange={e=>setOffline(offline.map((x,j)=>j===i?{...x,instance:e.target.value}:x))}><option value="">选择实例</option>{rows.filter(r=>r.engineDeviceId).map(r=><option key={r.engineDeviceId}>{r.engineDeviceId}</option>)}</select></label><label>逻辑步<input aria-label={"离线 "+(i+1)+" 逻辑步"} aria-invalid={invalidInteger(o.step,0,4096)} inputMode="numeric" value={o.step} onChange={e=>setOffline(offline.map((x,j)=>j===i?{...x,step:e.target.value}:x))}/></label><button onClick={()=>setOffline(offline.filter((_,j)=>i!==j))}>删除离线</button></div>)}
      <button disabled={offline.length>=rows.length} onClick={()=>setOffline([...offline,{instance:"",step:"0"}])}>添加离线事件</button>
    </details>
    <div className="row"><button data-testid="routing-run" disabled={running||p.draftPending||!rows.length} onClick={run}>比较三策略</button><button disabled={!running} onClick={cancel}>停止计算</button></div>
    {finished&&<section aria-label="共同驻留及策略"><h3>共同驻留预检 {finished.result.group.ok?"通过":"阻断"}{stale?" · 历史输入":""}</h3><p>{finished.result.group.scope==="memory-only"?"仅核对内存；存储未知":"已核对独立池"}</p>{finished.result.group.issues.map(issue=><p key={issue} className="warn">{issue}</p>)}
      <div className="routing-scroll"><table><thead><tr><th>物理池</th><th>总计 / 保留 / 其他 / 压力</th><th>有效预算</th><th>驻留权重或独立需求</th><th>完整并发上界</th><th>缺口</th></tr></thead><tbody>{finished.result.group.bills.map(b=><tr key={b.id}><td>{b.kind==="gpu"?<button onClick={e=>p.locateCard(b.id,e.currentTarget)}>{b.id}</button>:b.id}</td><td>{fmt(b.capacity)} / {fmt(b.reserved)} / {fmt(b.other)} / {fmt(b.pressure)} B</td><td>{fmt(b.available)}</td><td>{fmt(b.required)} B<br/>{b.contributions.map(c=>c.instance+" "+fmt(c.bytes)).join(" · ")}</td><td>{fmt(b.full)}</td><td>{b.unavailable?"不可用":fmt(b.shortage)} B</td></tr>)}</tbody></table></div>
      {finished.result.status==="complete"&&<><div className="row"><label>显示策略<select value={column} onChange={e=>setColumn(e.target.value as RoutingStrategy|"all")}><option value="all">三列对照</option>{Object.entries(routeLabels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label><label>逻辑步<input aria-label="路由绝对步" type="number" min={0} max={end} step={1} value={step} onChange={e=>{if(invalidInteger(e.target.value,0,end)){setError(stepError);return;}go(Number(e.target.value));}}/></label><button onClick={()=>go(0)}>初始</button><button onClick={()=>go([...steps].reverse().find(n=>n<step)??0)}>前一事件</button><button onClick={()=>go(steps.find(n=>n>step)??end)}>后一事件</button><button onClick={()=>go(end)}>末尾</button><button onClick={()=>setPlaying(!playing)} disabled={step>=end}>{playing?"暂停回看":"播放回看"}</button><label>请求筛选<select aria-label="请求筛选" value={filter} onChange={e=>setFilter(e.target.value as typeof filter)}><option value="all">全部</option><option value="waiting">有等待</option><option value="retried">有重派</option><option value="rejected">已拒绝</option><option value="failed">已失败</option></select></label><label>请求<select value={selected} onChange={e=>setSelected(e.target.value)}>{finished.input.requests.map(r=><option key={r.id}>{r.id}</option>)}</select></label></div>
      <div className="routing-columns">{finished.result.results.filter(r=>column==="all"||r.strategy===column).map(run=>{
        const at=run.events.filter(e=>e.step<=step),current=eventOrder[run.strategy]===undefined?at.at(-1):at.find(e=>e.step===step&&e.order===eventOrder[run.strategy])??at.at(-1);
        const selectedRow=run.result.find(r=>r.input.id===selected);const decisions=run.events.filter(e=>e.request===selected&&(e.kind==="dispatch"||e.kind==="reject"||e.kind==="fail"));
        return <article className="routing-side" key={run.strategy} data-testid={"routing-"+run.strategy} data-wait={run.totals.wait} data-end={run.end} data-current-step={current?.step} data-current-order={current?.order}>
          <h3>{routeLabels[run.strategy]}</h3><p>完成 {run.totals.complete} · 拒绝 {run.totals.rejected} · 失败 {run.totals.failed} · 等待 {run.totals.wait} · 结束 {run.end}</p><p>尝试 {run.totals.attempts} · 重派 {run.totals.retried} · 中断 {run.totals.interrupted} · 交付 {run.totals.delivered} · 丢弃 {run.totals.discarded}</p>
          <div className="routing-scroll"><table><thead><tr><th>请求</th><th>目标 / 尝试归属</th><th>开始→终态</th><th>等待</th></tr></thead><tbody>{run.result.filter(r=>shownRequests.has(r.input.id)).map(r=><tr key={r.input.id}><th><button aria-pressed={selected===r.input.id} onClick={()=>setSelected(r.input.id)}>{r.input.id}</button></th><td>{names.get(r.input.model)??r.input.model}<br/>{r.attempts.map(a=>a.instance).join(" → ")||"无"} · {r.status}</td><td>{r.attempts[0]?.start??"—"}→{r.terminal}</td><td>{r.wait}</td></tr>)}</tbody></table></div>
          <p>{step>run.end?"本策略已结束 · ":null}{current?.kind==="teardown"?"已拆除":current?.kind?why(current.kind):"尚未发生事件"} · t={step}</p>
          <div className="row">{run.events.filter(e=>e.step===step).map(e=><button aria-pressed={current?.order===e.order} key={e.order} onClick={()=>{setEventOrder(old=>({...old,[run.strategy]:e.order}));if(e.request)setSelected(e.request);}}>{e.order} {why(e.kind)} {e.request??e.instance??""}</button>)}</div>
          <p>{current?.pools.filter(b=>!run.cards.some(c=>c.deviceId===b.deviceId)).map(b=>b.deviceId+" 本轮 "+fmt(b.projectBytes)+" B · 原占用 "+fmt(b.otherBytes)+" B"+(b.unknown?" · 未知文件分项":"")).join("；")}</p>
          <div>公共队列 {current?.queues.length?current.queues.map(q=><div key={q.model}>{q.model}：{q.requests.length?q.requests.map((id,n)=><button key={id} data-routing-queue={id} onClick={()=>{const event=run.events.find(e=>e.order===current.order&&e.step===current.step)??current;showEvent(run.strategy,{...event,request:id});}}>{n===0?"队首 ":""}{id}</button>):"空"}</div>):"无"}</div>
          {current?.active.map(a=>{const definition=finished.result.group.instances.find(i=>i.engineDeviceId===a.instance);const past=run.events.filter(e=>e.step<current.step||(e.step===current.step&&e.order<=current.order));const ended=past.filter(e=>e.instance===a.instance&&(e.kind==="complete"||e.kind==="interrupt"));
            const related=past.filter(e=>e.instance===a.instance||e.candidates?.some(c=>c.instance===a.instance)).at(-1);
            return <p key={a.instance}><button data-routing-instance={a.instance} onClick={()=>showEvent(run.strategy,related??current)}>{a.instance}</button> · {a.online?"在线":"离线"} · 活跃 {a.requests.length}/{definition?.parallel??"—"} {a.requests.map(id=><button key={id} onClick={()=>{showEvent(run.strategy,{...current,request:id});}}>{id}</button>)} · 完成 {ended.filter(e=>e.kind==="complete").length} · 中断 {ended.filter(e=>e.kind==="interrupt").length}</p>;})}
          {run.cards.map(c=>{const used=current?.used.find(x=>x.deviceId===c.deviceId)?.bytes??0;
            return <div key={c.deviceId}><p><button onClick={e=>p.locateCard(c.deviceId,e.currentTarget)}>{c.deviceId}</button> · 当前 {fmt(used)} B · 当前余量 {fmt(c.available-used)} B · 峰值 {fmt(c.peak)} B · <button data-routing-card-event={c.deviceId} onClick={()=>showEvent(run.strategy,{step:c.peakStep,order:c.peakOrder})}>首次 t={c.peakStep} #{c.peakOrder}</button> · 最少余量 {fmt(c.available-c.peak)} B</p>
            {current&&finished.result.group.instances.flatMap(i=>{const card=i.cards.find(g=>g.deviceId===c.deviceId);if(!card)return [];const active=current.active.find(a=>a.instance===i.engineDeviceId)?.requests??[];const kv=active.map(id=>{const attempt=run.result.find(r=>r.input.id===id)?.attempts.find(at=>at.instance===i.engineDeviceId);return {id,bytes:(attempt?.slots??0)*card.perSlot};});return [<p key={i.engineDeviceId}>{i.engineDeviceId} · 权重 {fmt(current.kind==="teardown"?0:card.weights)} B{kv.map(a=><span key={a.id}> · {a.id} KV {fmt(a.bytes)} B</span>)}</p>];})}</div>;})}
          {selectedRow&&<details open><summary>{selected} 详情</summary>{selectedRow.attempts.map(a=><p key={a.number}>第 {a.number} 次 · {a.instance} · [{a.start},{a.end}) · {a.reason} · {a.slots} 槽 · {a.executed} 步</p>)}{selectedRow.waits.map((w,i)=><p key={i}>[{w.start},{w.end}) · {w.reasons.map(why).join("、")} {w.blocker??""} {w.candidates.flatMap(c=>c.cards.filter(x=>x.shortage).map(x=>c.instance+" "+x.deviceId+" 缺 "+x.shortage+" B")).join("；")}</p>)}
            {decisions.map((e,i)=><div key={i}><button onClick={()=>showEvent(run.strategy,e)}>定位 t={e.step} #{e.order}</button> · {why(e.kind)} · {e.instance??e.reason}{e.kind==="dispatch"&&<p>选中 {e.instance}：{run.strategy==="round-robin"?"从该模型当前轮询位置选择首个可行实例":run.strategy==="least-requests"?"可行实例中活跃请求数最少，并列按实例顺序":"可行实例中逐卡试放后的最高占用比例最小，并列按实例顺序"}。{e.candidates?.filter(c=>!c.permanent.length&&!c.temporary.length).map(c=>c.instance+" "+(run.strategy==="resource-aware"&&c.score?c.score.numerator+"/"+c.score.denominator:"活跃 "+c.active)).join("；")}</p>}{e.candidates?.map(c=><div key={c.instance}><b>{c.instance}</b> 活跃 {c.active}/{c.parallel} · {c.slots??"—"} 槽 · {[...c.permanent,...c.temporary].map(why).join(" · ")||"可行"}{c.score&&" · 精确分数 "+c.score.numerator+"/"+c.score.denominator+" · "+c.score.devices.join("、")}{c.cards.map(b=><p key={b.deviceId}>若放入 {b.deviceId} · 当前 {fmt(b.before)} + {fmt(b.added)} = {fmt(b.after)} / {fmt(b.available)} B · 缺 {fmt(b.shortage)} B</p>)}</div>)}</div>)}
          </details>}
        </article>;
      })}</div><div className="row"><label>记录名称<input aria-label="记录名称" value={recordName} maxLength={64} onChange={e=>setRecordName(e.target.value)}/></label><button disabled={stale||p.records.length>=4} onClick={archive}>收录当前比较</button></div></>}
    </section>}
    <section><h3>已保存路由历史（{p.records.length}/4）</h3>{p.records.map(rec=><div key={rec.id}><b>{rec.name} · 场景 {rec.scene} · {rec.rules.routing}</b><div className="row"><button onClick={()=>inspect(rec)}>独立复算</button><button onClick={e=>{opener.current=e.currentTarget;prepareLoad(rec);}}>预览载入当前草稿</button><button onClick={e=>{opener.current=e.currentTarget;setDeleteId(rec.id);}}>删除记录</button></div>{review?.id===rec.id&&<p role="status">{review.result.status==="consistent"?"一致":review.result.status==="different"?"有差异":"无法复核"} · 差异 {review.result.differenceCount} {review.result.first&&JSON.stringify(review.result.first)}</p>}</div>)}
      {preview&&<div role="dialog" aria-label="载入路由记录"><p>仅替换路由草稿：{preview.record.name} · 当前 {scene} · {JSON.stringify(preview.facts)===JSON.stringify(preview.record.source)?"当前来源事实一致":"当前来源或资源事实变化，需要重新比较"}</p><p>实例：{preview.record.source.instances.map(r=>r.engineDeviceId+" / "+r.model+" / "+r.shards.map(s=>s.deviceId+":"+s.layers).join(",")).join("；")}</p><p>请求 {preview.record.input.requests.length} 条；离线 {preview.record.input.offline.length} 条；当前资源 {preview.facts.pools.map(x=>x.id+" "+fmt(x.capacity)+" B").join("；")}</p><button disabled={preview.key!==key} onClick={loadPreview}>确认载入草稿</button><button onClick={closeDialog}>取消</button></div>}
      {deleteId&&<div role="dialog" aria-label="删除路由记录"><p>仅删除选中的路由记录。</p><button onClick={()=>{try{p.update(p.records.filter(r=>r.id!==deleteId));closeDialog();}catch(e){setError(message(e));}}}>确认删除</button><button onClick={closeDialog}>取消</button></div>}
    </section>
  </section>;
}
