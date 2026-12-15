import { useEffect, useMemo, useRef, useState } from "react";
import { assessLesson, type LessonId, lessonRequirements, poolEvidence, reasonLabels, type Side } from "../src/classroom-lessons.ts";
import type { ClassroomManifest } from "../src/classroom.ts";
import type { ReadableReport } from "../src/report-review.ts";

type Request={lesson:LessonId;focus:number|null};
type Format="json"|"md";
type Status={
  state:string;manifest?:ClassroomManifest;fingerprint?:string;swapped?:boolean;reason?:string;
  failures?:Record<Side,string[]|null>;
};
type Reply=Status&{status:string;message?:string;text?:string;expected?:unknown;outcome?:string};
declare global{
  interface Window{
    classroomFiles:{
      status():Promise<Status>;open():Promise<Reply>;clear():Promise<void>;invalidate():Promise<void>;
      prepare(req:Request):Promise<{ok:boolean;reason?:string;manifest?:ClassroomManifest;fingerprint?:string;evaluation?:unknown}>;
      saveManifest(req:Request):Promise<Reply>;reference():Promise<Reply>;
      check(answer:unknown):Promise<Reply>;previewEvidence(format:Format):Promise<Reply>;saveEvidence(format:Format):Promise<Reply>;
    };
  }
}
const names:Record<LessonId,string>={"gpu-margin":"一字节与显存余量","sparse-proof":"缺少哪个相邻点","bound-kind":"模型上限还是资源上限","partial-coverage":"取消后的证据"};
const prompts:Record<LessonId,string>={
  "gpu-margin":"在焦点选共同执行行与双侧，填预算变化、需求变化和余量变化（右减左，精确 B）。",
  "sparse-proof":"定位有相邻失败证据的行和侧别，再回答缺证据的一侧和缺少的取值。",
  "bound-kind":"定位模型上限证据，回答其侧别、取值和 GPU 余量（精确 B）。",
  "partial-coverage":"定位未运行的取值和侧别，回答未运行侧、共同执行点数和能否证明该侧上限。",
};
const sideLabel={left:"左侧",right:"右侧"};
const lessonIds=Object.keys(names) as LessonId[];
const blank={delta:"",budgetDelta:"",demandDelta:"",side:"",value:"",margin:"",commonExecuted:"",canProve:""};
type Reports=Partial<Record<Side,ReadableReport>>;
type Props={reports:Reports;mode:"teacher"|"student";selection:number|undefined;locate:(value:number)=>void;swap:()=>void};
function Hashes({manifest,fingerprint}:{manifest:ClassroomManifest;fingerprint:string|undefined}){
  return <div><p>Simulation · 题型 v{manifest.lessonVersion} · 讲义指纹 {fingerprint?.slice(0,12)}</p>
    <p>左右原报告的字节必须一致。指纹不认证来源或独立完成情况。</p>
    <details><summary>展开完整指纹与核对条件</summary><p className="classroom-hash">{fingerprint}</p>
    {(["left","right"] as const).map(side=><p key={side} className="classroom-hash">{sideLabel[side]}：{manifest[side].bytes} B · {manifest[side].resourceRule} · {manifest[side].kvLayout} · {manifest[side].status} · {manifest[side].sha256}</p>)}
    </details></div>;
}
export function ClassroomPanel({reports,mode,selection,locate,swap}:Props){
  const [student,setStudent]=useState<Status>({state:"no-manifest"});
  const [lesson,setLesson]=useState<LessonId>("gpu-margin");
  const [focus,setFocus]=useState<number|null>(null);
  const [prepared,setPrepared]=useState<Awaited<ReturnType<Window["classroomFiles"]["prepare"]>>>();
  const [side,setSide]=useState("");
  const [answers,setAnswers]=useState(blank);
  const [info,setInfo]=useState("");
  const [outcome,setOutcome]=useState("");
  const [reference,setReference]=useState<unknown>();
  const [preview,setPreview]=useState<{format:Format;text:string}>();
  const [pending,setPending]=useState(false);
  const serial=useRef(0);
  const previousRow=useRef(selection);
  const underway=useRef(false);
  const values=useMemo(()=>[...new Set([...(reports.left?.plan.values??[]),...(reports.right?.plan.values??[])])].sort((a,b)=>a-b),[reports]);
  const options=useMemo(()=>{
    if(!reports.left||!reports.right)return [];
    const left=reports.left,right=reports.right;
    const candidates=lesson==="bound-kind"?[null]:lesson==="sparse-proof"?[left.sampledMaximum]:
      lesson==="gpu-margin"?left.plan.values.filter(v=>right.plan.values.includes(v)):
      values.filter(v=>[left,right].some(r=>r.points.some(p=>p.value===v&&p.status==="not-run")));
    return candidates.map(value=>({value,result:assessLesson(lesson,value,left,right)}));
  },[reports,lesson,values]);
  const usable=options.filter(o=>o.result.ok);
  const selected=usable.some(o=>o.value===focus)?focus:usable[0]?.value??null;
  const current=student.manifest?.lesson;
  useEffect(()=>{
    let active=true;
    window.classroomFiles.status().then(s=>{if(active)setStudent(s);}).catch(()=>{if(active)setInfo("无法核对当前课堂状态。");});
    return ()=>{active=false;serial.current++;};
  },[reports]);
  function invalidate(){
    serial.current++;setOutcome("");setPreview(undefined);
    void window.classroomFiles.invalidate().catch(()=>{});
  }
  useEffect(()=>{
    if(previousRow.current===selection)return;
    previousRow.current=selection;
    invalidate();
  },[selection]);
  async function invoke<T>(fn:()=>Promise<T>,done:(r:T)=>void){
    if(underway.current)return;
    underway.current=true;setPending(true);
    const stamp=++serial.current;
    try{const r=await fn();if(stamp===serial.current)done(r);}
    catch{if(stamp===serial.current)setInfo("操作没有完成，请重试。");}
    finally{underway.current=false;setPending(false);}
  }
  function clear(){
    serial.current++;
    setStudent({state:"no-manifest"});setOutcome("");setPreview(undefined);setReference(undefined);
    setAnswers(blank);setSide("");setInfo("");
    void window.classroomFiles.clear().catch(()=>setInfo("无法清除课堂状态。"));
  }
  function open(){
    void invoke(()=>window.classroomFiles.open(),r=>{
      if(r.status==="ok"){
        setStudent(r);setOutcome("");setPreview(undefined);setReference(undefined);setAnswers(blank);setSide("");setInfo("");
      }else if(r.status==="error")setInfo((r.message??"清单无效。")+" 仍保留先前有效清单。");
    });
  }
  function showResult(r:Reply){
    if(r.status==="saved")setInfo("已保存。");else if(r.status==="error")setInfo(r.message??"保存失败。");
  }
  function check(){
    if(selection===undefined||!side){setInfo("请先选择证据行和侧别。");return;}
    setPreview(undefined);
    const a=answers;
    const answer=current==="gpu-margin"?{delta:a.delta,budgetDelta:a.budgetDelta,demandDelta:a.demandDelta}:
      current==="sparse-proof"?{side:a.side,value:a.value}:
      current==="bound-kind"?{side:a.side,value:a.value,margin:a.margin}:
      {side:a.side,commonExecuted:a.commonExecuted,canProve:a.canProve===""?null:a.canProve==="yes"};
    void invoke(()=>window.classroomFiles.check({selection:{side,value:selection},answer}),r=>{
      setOutcome(r.status==="ok"?r.outcome??"":"");setInfo(r.status==="error"?r.message??"无法核对。":"");
    });
  }
  const field=(key:keyof typeof blank,label:string)=> <label>{label} <input maxLength={32} inputMode="numeric" value={answers[key]} data-testid={"classroom-answer-"+key}
    onChange={e=>{invalidate();setAnswers(prev=>({...prev,[key]:e.target.value}));}} /></label>;
  const chooseAnswerSide=<label>答案侧别 <select data-testid="classroom-answer-side" value={answers.side}
    onChange={e=>{invalidate();setAnswers(a=>({...a,side:e.target.value}));}}>
    <option value="">请选择</option><option value="left">左侧</option><option value="right">右侧</option></select></label>;
  const request={lesson,focus:selected};
  return <section className="panel classroom-panel" data-testid={"classroom-"+mode}>
    <h2>{mode==="teacher"?"教师备课":"学生练习"} · Simulation</h2>
    {mode==="teacher"?<>
      <p>应用只写清单。分发前请自行确认两份原报告均适合公开；建议使用合成报告。</p>
      <label>题型 <select data-testid="classroom-lesson" value={lesson} onChange={e=>{invalidate();setPrepared(undefined);setLesson(e.target.value as LessonId);setFocus(null);}}>
      {lessonIds.map(id=><option value={id} key={id}>{names[id]}</option>)}</select></label>
      <p>{prompts[lesson]} 证据：{lessonRequirements[lesson].join("、")}</p>
      {usable.length>0&&lesson!=="bound-kind"&&<label>焦点 <select data-testid="classroom-focus" value={selected??""}
        onChange={e=>{invalidate();setPrepared(undefined);setFocus(Number(e.target.value));}}>
        {usable.map(o=><option key={o.value} value={o.value??""}>{o.value}</option>)}</select></label>}
      {usable.length===0&&<p>{!reports.left||!reports.right?"请先选择有效左右报告。":options.flatMap(o=>o.result.ok?[]:[o.result.reason])[0]??"没有满足此题的焦点或覆盖。"}</p>}
      <div className="review-toolbar">
        <button data-testid="classroom-prepare" disabled={!usable.length||pending} onClick={()=>void invoke(()=>window.classroomFiles.prepare(request),setPrepared)}>预览教师清单</button>
        <button data-testid="classroom-save-manifest" disabled={!prepared?.ok||pending} onClick={()=>void invoke(()=>window.classroomFiles.saveManifest(request),showResult)}>另存课堂清单</button>
        <button onClick={()=>{invalidate();setPrepared(undefined);setInfo("");}}>清除预览</button>
      </div>
      {prepared?.ok&&prepared.manifest&&<section data-testid="classroom-teacher-preview"><Hashes manifest={prepared.manifest} fingerprint={prepared.fingerprint}/>
        <p>学生题干：{prompts[lesson]} 焦点 {selected??"按各侧上限定位"}。</p>
        <p>左采样：{reports.left?.plan.values.join("、")}；右采样：{reports.right?.plan.values.join("、")}。</p>
        <details open><summary>仅教师参考推导</summary><pre>{JSON.stringify(prepared.evaluation,null,2)}</pre></details>
      </section>}
    </>:<>
      <div className="review-toolbar"><button data-testid="classroom-open" onClick={open} disabled={pending}>选择课堂清单</button>
      <button data-testid="classroom-clear" onClick={clear}>清除课堂清单</button></div>
      {student.manifest&&current&&<>
        <Hashes manifest={student.manifest} fingerprint={student.fingerprint}/><p>{names[current]}：{prompts[current]} 焦点 {student.manifest.focus??"按证据定位"}。</p>
        <p>需找证据：{student.manifest.requires.join("、")}</p>
        {(["left","right"] as const).map(s=><p key={s}>{sideLabel[s]} {student.failures?.[s]===null?"待选报告":
          student.failures?.[s]?.length?"输入不匹配："+student.failures[s]?.join("、")+"。请重选此侧。":"输入摘要一致"}</p>)}
        {student.swapped&&<button data-testid="classroom-swap" onClick={swap}>显式交换左右并重新核对</button>}
        {student.state==="inapplicable"&&<p>输入匹配，但题型条件不足：{student.reason}</p>}
        {student.state==="ready"&&<section data-testid="classroom-ready">
          <p>输入摘要一致，规则复核一致，可以作答。</p>
          <label>定位证据 <select data-testid="classroom-locate" value={selection??""} onChange={e=>{if(e.target.value)locate(Number(e.target.value));}}>
            <option value="">选择取值</option>{values.map(value=><option value={value} key={value}>{value}</option>)}</select></label>
          <label>证据侧别 <select data-testid="classroom-selection-side" value={side} onChange={e=>{invalidate();setSide(e.target.value);}}>
            <option value="">请选择</option><option value="left">左侧</option><option value="right">右侧</option><option value="both">双侧</option></select></label>
          {selection!==undefined&&<div data-testid="classroom-absolute">{(["left","right"] as const).map(s=>{
            if(!reports[s])return null;
            const f=poolEvidence(reports[s],selection,"gpu");
            const bytes=(x:number|null)=>x===null?(f.reason?reasonLabels[f.reason]:"Unknown"):x.toLocaleString("en-US")+" B";
            return <p key={s}>{sideLabel[s]} · {f.status} · 预算 {bytes(f.budgetBytes)} · 需求 {bytes(f.requiredBytes)} · 余量 {bytes(f.differenceBytes)} · {f.scope??(f.reason?reasonLabels[f.reason]:"Unknown")}</p>;
          })}</div>}
          <div className="review-toolbar">{current==="gpu-margin"?<>{field("budgetDelta","预算变化 B")}{field("demandDelta","需求变化 B")}{field("delta","余量变化 B")}</>:
            <>{chooseAnswerSide}{current==="partial-coverage"?<>{field("commonExecuted","共同执行数")}
              <label>上限能否证明 <select data-testid="classroom-can-prove" value={answers.canProve} onChange={e=>{invalidate();setAnswers(a=>({...a,canProve:e.target.value}));}}>
              <option value="">请选择</option><option value="yes">能</option><option value="no">不能</option></select></label></>:field("value","证据取值")}
              {current==="bound-kind"&&field("margin","GPU 余量 B")}</>}</div>
          <div className="review-toolbar"><button data-testid="classroom-check" disabled={pending} onClick={check}>核对本次作答</button>
            <button data-testid="classroom-reference" disabled={pending} onClick={()=>void invoke(()=>window.classroomFiles.reference(),r=>{if(r.status==="ok")setReference(r.expected);else setInfo(r.message??"无法查看依据。");})}>查看参考推导</button>
          </div>
          <p role="status" data-testid="classroom-outcome">{outcome==="correct"?"本次回答符合证据（本会话未打开参考）。":outcome==="correct-after-reference"?"本次回答符合证据（已看参考）。":outcome==="retry"?"需要重试。可核对证据行和答案。":"尚未核对当前答案。"}</p>
          {reference!==undefined&&<pre>{JSON.stringify(reference,null,2)}</pre>}
          {outcome&&<div className="review-toolbar">{(["json","md"] as const).map(format=><button key={format} data-testid={"classroom-preview-"+format} disabled={pending}
            onClick={()=>void invoke(()=>window.classroomFiles.previewEvidence(format),r=>{if(r.status==="ok"&&r.text)setPreview({format,text:r.text});else setInfo(r.message??"无法预览。");})}>预览证据单 {format}</button>)}</div>}
          {preview&&<section><pre data-testid="classroom-evidence-preview">{preview.text}</pre>
            <button data-testid="classroom-save-evidence" disabled={pending} onClick={()=>void invoke(()=>window.classroomFiles.saveEvidence(preview.format),showResult)}>另存证据单 {preview.format}</button></section>}
        </section>}
      </>}
    </>}
    <p role="status" data-testid="classroom-info">{info}</p>
  </section>;
}
