import React,{useState} from "react";
import { describePhase3Manifest, type TensorManifest } from "../src/resource-evidence.ts";
import { parseTeachingManifest, teachingPreset } from "../src/teaching-manifest.ts";

const json=(value:TensorManifest)=>JSON.stringify(value,null,2);
const bytes=(value:number|null)=>value===null?"Unknown":value+" B";
export function TeachingManifest({value,freeze,onSave}:{value?:TensorManifest;freeze:boolean;onSave:(value:TensorManifest)=>void}){
  const [draft,setDraft]=useState(()=>json(value??teachingPreset("single")));
  const [status,setStatus]=useState("");
  let input:TensorManifest|undefined;
  let evidence:ReturnType<typeof describePhase3Manifest>|undefined;
  let error="";
  try {input=parseTeachingManifest(draft);evidence=describePhase3Manifest(input);}
  catch(e){error=e instanceof Error?e.message:String(e);}
  function change(next:string){setDraft(next);setStatus("");}
  function setEncoding(encoding:string) {
    if(!input?.tensors.length)return;
    change(json({...input,tensors:input.tensors.map((x,i)=>i===0?{...x,encoding}:x)}));
  }
  return <details className="fields divider" data-testid="teaching-manifest">
    <summary>可编辑张量清单 · Synthetic</summary>
    <p>独立纯数字练习。形状第一维是连续轴。这里的编码不改变部署精度、缓存、文件预留或服务。未提供 synthetic 头部与对齐时，容器大小保持 Unknown。</p>
    <div className="row">
      <button onClick={()=>change(json(teachingPreset("single")))}>单张量默认值</button>
      <button onClick={()=>change(json(teachingPreset("mixed")))}>混合张量默认值</button>
      <button onClick={()=>change(json(value??teachingPreset("single")))}>恢复已保存练习</button>
    </div>
    <label>首个张量编码<select aria-label="首个张量编码" disabled={!input?.tensors.length} value={input?.tensors[0]?.encoding??""} onChange={e=>setEncoding(e.target.value)}>
      {Array.from(new Set(["FP32","FP16","INT8_IDEAL","Q4_0","Q4_1","Q5_0","Q8_0","Q5_K",input?.tensors[0]?.encoding??""])).map(x=><option key={x} value={x}>{x||"Unknown"}</option>)}
    </select></label>
    <label>清单完整<input type="checkbox" aria-label="清单完整" checked={input?.complete??false} disabled={!input} onChange={e=>{if(input)change(json({...input,complete:e.target.checked}));}}/></label>
    <label>纯数字张量与容器草稿<textarea aria-label="纯数字张量与容器草稿" value={draft} maxLength={8192} rows={8} onChange={e=>change(e.target.value)}/></label>
    <button disabled={freeze||!input} onClick={()=>{if(input){onSave(input);setStatus("已保存输入；下次打开项目时重新计算。");}}}>保存教学输入</button>
    <small role="status">{error||status}</small>
    {input&&evidence&&<div data-testid="teaching-result">
      <p>{evidence.encodedTensors.rule} · {evidence.encodedTensors.confidence}</p>
      <ol>{evidence.rows.map((row,i)=><li key={i}>{input.tensors[i].shape.join(" × ")} · {input.tensors[i].encoding}: {row.layout ? <>{row.layout.blockElements} 元素/块；{row.layout.blockBytes} B/块；块数 {row.layout.blockCount}；编码数据 {bytes(row.layout.quantBytes)}；附加字段 {bytes(row.layout.fieldBytes)}</> : "Unknown"}<br/>有效载荷 {bytes(row.payload.bytes)}；对齐后 {bytes(row.paddedBytes)}<br/><small>{row.payload.confidence==="Unknown"?row.payload.missing:row.payload.source}</small></li>)}</ol>
      <p>张量合计 {bytes(evidence.encodedTensors.bytes)}；头部 {bytes(input.synthetic?.headerBytes??null)}；对齐后头部 {bytes(evidence.headerPadded)}；填充 {bytes(evidence.paddingBytes)}；容器合计 {bytes(evidence.containerFile.bytes)}</p>
      {evidence.containerFile.confidence==="Unknown"&&<small>{evidence.containerFile.missing}</small>}
    </div>}
  </details>;
}
