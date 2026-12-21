import React, {useState} from "react";
import {workspaceCapacityInput, workspacePrefixCapacity, type DeploymentSettings} from "../src/deployment.ts";
import {queryContextCapacity, type ContextCapacity, type PrefixCapacity} from "../src/context-capacity.ts";
import type {previewFramework} from "../src/framework-preflight.ts";
import type {WorkspaceSnapshot} from "../src/workspace.ts";

const n = (value: number | null | undefined) => value == null ? "不可表示或未知" : value.toLocaleString("en-US");
const gap = (capacity: {gpu:{availableBytes:number;requiredBytes:number}}) => n(capacity.gpu.availableBytes-capacity.gpu.requiredBytes)+" B";
type Preview = Extract<ReturnType<typeof previewFramework>, {kind:"simulation"}>;
export function SharedPrefixPanel({state,result,locked,applyDraft,inspectLedger}:{
  state:WorkspaceSnapshot;
  result:Preview;
  locked:boolean;
  applyDraft:(field:string,value:string)=>void;
  inspectLedger:()=>void;
}) {
  const [prefix,setPrefix]=useState<PrefixCapacity>();
  const [context,setContext]=useState<ContextCapacity>();
  const [issue,setIssue]=useState("");
  const settings=result.settings;
  if (result.issues.length || !settings || !result.binding?.ok) return null;
  const {cacheDetail,margin,required}=result.evidence;
  if (!cacheDetail) return null;
  const detail=cacheDetail.prefix;
  const multi=(settings.gpuPlacement?.shards.length??0)>1;
  function query(direction:"prefix"|"context", settings:DeploymentSettings) {
    setIssue("");setPrefix(undefined);setContext(undefined);
    try {
      if(direction==="prefix")setPrefix(workspacePrefixCapacity(state,settings));
      else setContext(queryContextCapacity(workspaceCapacityInput(state,settings)));
    }catch(e){setIssue(e instanceof Error?e.message:"查询失败");}
  }
  return <section className="framework-preview" data-testid="shared-prefix" aria-label="共享前缀与容量">
    <strong>共享前缀 · Simulation</strong>
    <p data-testid="shared-prefix-summary" data-prefix={settings.sharedPrefixTokens??0} data-eligible={detail?.eligible??0} data-slots={cacheDetail.slots} data-saved={detail?detail.savedSlots??undefined:0} data-margin={margin??undefined}>
      声明 {n(settings.sharedPrefixTokens??0)} Token · 可共享 {n(detail?.eligible??0)} Token · 少占 {n(detail?detail.savedSlots:0)} 槽 / {n(detail?.savedKvBytes??(detail?null:0))} B · 预算差额 {n(margin)} B
    </p>
    {settings.parallel===1?<p>单序列，无重复副本可节省。</p>:detail?.eligible===0?<p>前缀不足一个完整共享单位。</p>:null}
    <div className="row">
      <button type="button" disabled={locked||multi} onClick={()=>query("prefix",settings)}>查最小前缀</button>
      <button type="button" disabled={locked||multi} onClick={()=>query("context",settings)}>查最大上下文</button>
      <button type="button" onClick={inspectLedger}>查看账单</button>
    </div>
    {multi&&<p>多卡不适用单池前缀反查；最大上下文请使用 GPU 分片面板。</p>}
    {issue&&<p role="status">{issue}</p>}
    {prefix&&<div role="status" data-testid="minimum-prefix">
      {prefix.status==="bounded"?<>
        <p>最小前缀 {prefix.minimum.prefix} Token · 复验 {gap(prefix.minimum.capacity)}
        {prefix.previous? "；前一点 "+prefix.previous.prefix+" · "+gap(prefix.previous.capacity)+" · "+prefix.previous.limitingPools.join("/"):prefix.minimum.prefix===0?"；无需共享":"；前一点 "+(prefix.minimum.prefix-1)+" · 不可表示"}
        {prefix.next?"；后一点 "+prefix.next.prefix+" · "+gap(prefix.next.capacity):""}。</p>
        <button type="button" disabled={locked} onClick={()=>applyDraft("sharedPrefixTokens",String(prefix.minimum.prefix))}>填入临界值</button>
      </>:prefix.status==="no-feasible-prefix"?<p>完全共享仍无法通过：{settings.parallel===1?"单序列无重复块；":""}{prefix.maximumSharing.capacity.gpu.availableBytes<=prefix.maximumSharing.weightBytes?"权重已耗尽预算；":""}{prefix.maximumSharing.evidence.prefix?.unsharedPrefixTail?"框架粒度保留私有尾部；":""}{n(prefix.maximumSharing.evidence.slots)} 槽，{gap(prefix.maximumSharing.capacity)}，限制池 {prefix.maximumSharing.limitingPools.join("/") }。</p>:<p>无法判定：{prefix.detail}</p>}
      {"scope" in prefix&&prefix.scope==="memory-only"&&<p>仅核对内存；存储未验证。</p>}
      <p>这是假设的公共长度，实验不知道真实请求是否共享前缀。</p>
    </div>}
    {context&&<div role="status" data-testid="maximum-prefix-context">
      {context.status==="bounded"?<p>最大上下文 {context.max.context} Token · {gap(context.max.capacity)}；{context.next?"后一点 "+context.next.context+" · "+gap(context.next.capacity):"达到模型上限，无合法后继点"}。</p>:context.status==="no-feasible-context"?<p>下界 {context.first.context} 已失败：{gap(context.first.capacity)}。</p>:<p>无法判定：{context.detail}</p>}
      {"scope" in context&&context.scope==="memory-only"&&<p>仅核对内存；存储未验证。</p>}
    </div>}
    <details data-testid="prefix-layout"><summary onKeyDown={e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();const detail=e.currentTarget.parentElement;if(!e.repeat&&detail instanceof HTMLDetailsElement)detail.open=!detail.open;}}}>缓存布局</summary>
      <p>逻辑 Token {n(cacheDetail.logicalTokens)}；每物理槽 {n(cacheDetail.bytesPerTokenPerSequence)} B；末块填充 {n(cacheDetail.paddingSlots)} 槽。</p>
      <p>关闭共享：{n(detail?detail.independentSlots:cacheDetail.slots)} 槽，需求 {n(detail?detail.independentRequiredBytes:required)} B。</p>
      <p>当前配置：{n(cacheDetail.slots)} 槽，需求 {n(required)} B；实际分配以运行账单为准。</p>
      {detail&&<><div aria-hidden="true" style={{display:"flex",gap:4,flexWrap:"wrap",marginBlock:6}}>{[["共享",detail.eligible,"#234765"],["私有前缀尾",detail.unsharedPrefixTail,"#67422f"],["私有后缀",detail.privateSuffixPerSequence,"#275646"],["末段填充",detail.paddingPerSequence,"#51416c"]].filter(([,slots])=>Number(slots)>0).map(([label,,background])=><span key={label} style={{background:String(background),color:"#f2f6ff",borderRadius:4,padding:"2px 5px"}}>{label}</span>)}</div><ul aria-label="缓存段示意，非等比例">
        <li>共享段（仅保存一份）：{n(detail.eligible)} 槽；每单位 {detail.blockSize} Token</li>
        <li>{n(settings.parallel)} 条私有段（合并显示）：每条前缀尾部 {n(detail.unsharedPrefixTail)}，私有后缀 {n(detail.privateSuffixPerSequence)}，末段填充 {n(detail.paddingPerSequence)} 槽。</li>
      </ul><small>{detail.rule} · 示意非等比例；无真实命中、延迟或吞吐推断。</small></>}
    </details>
  </section>;
}
