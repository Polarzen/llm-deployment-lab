import { useEffect, useMemo, useRef, useState } from "react";
import {
  controlText, counts, difference, firstDifferences, firstProcessingChange, leftDefault, limits, parseControl,
  preview, rightDefault, sampleSizes, samplingVersion, start, step,
  type Distribution, type Field, type Params, type SampleSize, type Session, type Step,
} from "../src/sampling.ts";
import { type ScenarioId, scenarios } from "../src/sampling-scenarios.ts";

type Side="left"|"right";
const sides=["left","right"] as const;
const sideLabel={left:"左方案",right:"右方案"} as const;
const paramKeys=["temperature","topK","topP","penalty"] as const;
const labels:Record<Field,string>={temperature:"温度 Temperature",topK:"Top-K",topP:"Top-P",penalty:"重复惩罚 Repetition Penalty",seed:"种子 Seed",max:"新增上限 Max New Tokens"};
const help={temperature:"0 为贪心；正值控制集中程度，不改变分数排序。",topK:"0 不限；按排序严格保留前 K 项。",topP:"保留达到累计概率阈值的最短前缀。",penalty:"对本方案历史中出现过的 ID 调整一次分数。"};
const sceneNames={"weather-v1":"天气分布","repeat-v1":"重复与排序","story-v1":"多步合成序列"};
const reasons={unavailable:"当前不可选",greedy:"贪心未选", "top-k":"Top-K 剔除","top-p":"Top-P 剔除","zero-mass":"数值下溢为零"};
const stopName={eos:"EOS",limit:"长度上限"};
const num=(n:number|null|undefined,digits=8)=>n==null?"不适用":Number(n.toPrecision(digits)).toString();
const pct=(p:number|null|undefined)=>p==null?"不适用":p>0&&p<0.0001?"<0.01%":(p*100).toFixed(2)+"%";
type View={dist:Distribution;history:readonly number[];random:Step["random"];id?:number;stop?:Step["stop"]};
type Frozen={seed:number;n:SampleSize;where:string;left:ReturnType<typeof counts>|null;right:ReturnType<typeof counts>|null;source:Record<Side,View|null>};
const token=(s:Session,id:number|undefined)=>s.scenario.tokens.find(t=>t.id===id)?.label??"未选取";
const initial=()=>start(scenarios["weather-v1"]);
const controlKey=(side:Side|"shared",field:Field)=>side+"-"+field;

function Band({view,side,selected,onSelect}:{view:View|null;side:Side;selected:number;onSelect:(id:number)=>void}){
  const rows=view?.dist.rows??[];
  const pos=view?.random?.u;
  return <section className="sampling-band-group" data-testid={"sampling-band-"+side}><strong>{sideLabel[side]} · 累计区间 [0,1)</strong>
    {view?<><div className="sampling-band">
      {view.dist.order.map(id=>{
        const row=rows.find(x=>x.id===id);
        if(!row?.range)return null;
        return <button type="button" aria-label={row.label+" 区间"} aria-pressed={selected===id} key={id}
          data-start={row.range[0]} data-end={row.range[1]} data-testid={`sampling-segment-${side}-${id}`}
          onClick={()=>onSelect(id)} className={"sampling-token token-"+id+(view.id===id?" sampling-hit":"")}
          style={{left:row.range[0]*100+"%",width:(row.range[1]-row.range[0])*100+"%"}}>{row.label}</button>;
      })}
      {pos!==undefined&&<span className="sampling-needle" data-testid={"sampling-u-"+side} data-u={pos} style={{left:pos*100+"%"}}/>}
    </div><p>{pos===undefined?"贪心，不消耗随机数":(view.id===undefined?"下一次抽取预览 u = ":"本步 u = ")+num(pos,12)} · {view.id===undefined?"尚未抽取":("选中 "+rows.find(r=>r.id===view.id)?.label)}</p></>:<p>此侧已停止，无共同步骤。</p>}
  </section>;
}

export function SamplingPanel({onClose}:{onClose:()=>void}){
  const [session,setSession]=useState(initial);
  const current=useRef(session);
  const epoch=useRef(0);
  const [draft,setDraft]=useState<Partial<Record<string,string>>>({});
  const [errors,setErrors]=useState<Partial<Record<string,string>>>({});
  const [playing,setPlaying]=useState(false);
  const [position,setPosition]=useState<number|null>(null);
  const [selected,setSelected]=useState(0);
  const [sampleSize,setSampleSize]=useState<SampleSize>(1000);
  const [frozen,setFrozen]=useState<Frozen>();
  const [viewTab,setViewTab]=useState<"distribution"|"statistics"|"sequence">("distribution");
  const [detail,setDetail]=useState(false);
  const [byRank,setByRank]=useState(false);
  const [precision,setPrecision]=useState(8);
  const [notice,setNotice]=useState("");
  const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const close=useRef<HTMLButtonElement>(null);
  useEffect(()=>{close.current?.focus();return()=>{++epoch.current;clearTimeout(timer.current);};},[]);
  const invalid=Object.values(errors).some(Boolean);
  const stopped=Boolean(session.left.stop&&session.right.stop);
  const pause=()=>{++epoch.current;clearTimeout(timer.current);setPlaying(false);};
  const replace=(next:Session)=>{current.current=next;setSession(next);};
  function advance(){
    try{const next=step(current.current);replace(next);if(next.left.stop&&next.right.stop)setPlaying(false);}
    catch{pause();setNotice("计算未完成；保留最后一个有效步骤，可修正输入后重试。");}
  }
  useEffect(()=>{
    if(!playing||invalid||stopped||position!==null)return;
    const issued=epoch.current;
    timer.current=setTimeout(()=>{if(epoch.current===issued)advance();},400);
    return ()=>clearTimeout(timer.current);
  },[session,playing,invalid,position,stopped]);
  function restart(next:Session,message:string){
    pause();replace(next);setPosition(null);setFrozen(undefined);setDetail(false);setSelected(0);setNotice(message);
  }
  function update(side:Side|"shared",field:Field,text:string){
    pause();
    const key=controlKey(side,field);
    setDraft(d=>({...d,[key]:text}));
    try{
      const n=parseControl(field,text), before=current.current;
      const l={...before.left.params},r={...before.right.params};
      let seed=before.seed,max=before.max;
      const old=field==="seed"?seed:field==="max"?max:side==="right"?r[field]:l[field];
      if(n!==old){
        if(field==="seed") seed=n;
        else if(field==="max")max=n;
        else if(side==="left")l[field]=n;
        else if(side==="right")r[field]=n;
        restart(start(before.scenario,seed,max,l,r),"条件已更新，本轮从同一初始条件重新开始。");
      }
      setErrors(x=>({...x,[key]:undefined}));
    }catch(e){
      setErrors(x=>({...x,[key]:e instanceof Error?e.message:"不合法"}));
      setNotice("有无效草稿，已暂停。图表保留上一次有效结果。");
    }
  }
  function clearDrafts(){
    pause();setDraft({});setErrors({});setNotice("已恢复有效输入；轨迹和随机状态未改变。");
  }
  const shown=position??session.tick;
  const views=useMemo(()=>{
    const get=(side:Side):View|null=>{
      if(shown>0)return session[side].steps[shown-1]??null;
      const baseline=start(session.scenario,session.seed,session.max,session.left.params,session.right.params);
      return preview(baseline,side);
    };
    return {left:get("left"),right:get("right")};
  },[shown,session]);
  const compared=views.left&&views.right?difference(views.left,views.right):null;
  const first=firstDifferences(session);
  const leftView=views.left,rightView=views.right;
  const processing=leftView&&rightView?firstProcessingChange(leftView.dist,rightView.dist):null;
  const sharedDraw=leftView&&rightView&&leftView.random&&rightView.random&&leftView.random.u===rightView.random.u;
  const targeted=sharedDraw&&rightView?.id!==undefined&&leftView?.id!==undefined&&leftView.id!==rightView.id?
    {left:leftView.dist.rows.find(r=>r.id===rightView.id),right:rightView.dist.rows.find(r=>r.id===rightView.id),u:rightView.random?.u}:null;
  const variants=paramKeys.filter(k=>session.left.params[k]!==session.right.params[k]);
  function stats(n:SampleSize=sampleSize,reuse=false){
    if(invalid)return;
    try{
      const source=reuse&&frozen?frozen.source:views;
      const seed=reuse&&frozen?frozen.seed:session.seed;
      const repeat=(side:Side)=>source[side]?counts(source[side].dist,seed,n):null;
      setFrozen({seed,n,source,where:reuse&&frozen?frozen.where:shown===0?"初始预览":String(shown),left:repeat("left"),right:repeat("right")});
      setViewTab("statistics");
    }catch{setNotice("固定分布抽样未完成；主序列未改变。");}
  }
  const input=(side:Side|"shared",field:Field,n:number,defaultValue:number,disabled=false)=>{
    const key=controlKey(side,field), label=labels[field], value=draft[key]??controlText(field,n);
    return <div className="sampling-control" key={key}>
      <label htmlFor={"sampling-"+key}>{label}</label>
      <div className="sampling-inputs">
        {side!=="shared"&&<input type="range" min={limits[field][0]} max={limits[field][1]} step={1} value={n}
          data-testid={"sampling-range-"+key} aria-label={label+" 滑块"} aria-valuetext={controlText(field,n)}
          disabled={disabled} onChange={e=>update(side,field,controlText(field,Number(e.target.value)))}/>}
        <input id={"sampling-"+key} data-testid={"sampling-"+key} type="text" inputMode={field==="seed"||field==="max"||field==="topK"?"numeric":"decimal"}
          aria-invalid={Boolean(errors[key])} aria-describedby={errors[key]?"sampling-error-"+key:undefined}
          maxLength={20} disabled={disabled} value={value} onChange={e=>update(side,field,e.target.value)}/>
        <button type="button" disabled={disabled} aria-label={"重置 "+label} onClick={()=>update(side,field,controlText(field,defaultValue))}>↺</button>
      </div>{errors[key]?<small id={"sampling-error-"+key} role="alert">输入无效：{errors[key]}；仍用 {controlText(field,n)} 显示。</small>:
       <small>{field!=="seed"&&field!=="max"?help[field]+" ":""}默认 {controlText(field,defaultValue)}。</small>}
    </div>;
  };
  function history(n:number){pause();setPosition(n);setFrozen(undefined);}
  const detailsFor=(side:Side)=>{
    const v=views[side],row=v?.dist.rows.find(r=>r.id===selected);
    if(!v||!row)return <p>没有该步证据。</p>;
    return <section className="sampling-card" data-testid={"sampling-why-"+side}>
      <h3>{sideLabel[side]} · {row.label} #{row.id}</h3>
      <dl className="sampling-dl">
        <dt>原始 logit / 基础概率</dt><dd>{num(row.original,precision)} / {num(row.base,precision)}</dd>
        <dt>历史命中 / 惩罚后分数</dt><dd>{row.hit?"命中":"未命中"} / {num(row.penalized,precision)}</dd>
        <dt>温度后分数 / 概率</dt><dd>{num(row.scaled,precision)} / {num(row.temperatureP,precision)}</dd>
        <dt>K 后概率 / 累计</dt><dd>{num(row.afterK,precision)} / {num(row.cumK,precision)}</dd>
        <dt>P 保留量 / 最终概率</dt><dd>{num(v.dist.pMass,precision)} / {num(row.final,precision)}</dd>
        <dt>完整区间</dt><dd>{row.range?`[${num(row.range[0],precision)}, ${num(row.range[1],precision)})`:"不适用"}</dd>
        <dt>结果</dt><dd>{v.id===row.id?"本步已选":row.why?reasons[row.why]:v.id===undefined?"预览，未抽取":"候选，未命中此区间"}</dd>
      </dl>
      <p>给定前缀 [{session.scenario.prefix.join(", ")}] · 本步历史 [{v.history.join(", ")}] · 匹配位置 {v.history.flatMap((id,i)=>id===selected?[i+1]:[]).join(", ")||"无"}。</p>
      {v.dist.greedy?<p>贪心：不执行温度除法、K、P 或随机选取。100% 不是模型置信度。</p>:
      <p>K 实际保留 {v.dist.kCount} 项，P 截点第 {v.dist.pCut} 项（阈值按两侧设置读取）。</p>}
    </section>;
  };
  const plotted=[...session.scenario.tokens];
  if(byRank&&views.left)plotted.sort((a,b)=>(views.left?.dist.rows.find(r=>r.id===b.id)?.final??-1)-(views.left?.dist.rows.find(r=>r.id===a.id)?.final??-1)||a.id-b.id);
  const exit=()=>{pause();onClose();};
  return <main className="sampling-page" data-testid="sampling-page">
    <header className="sampling-header"><button ref={close} data-testid="sampling-exit" onClick={exit}>返回工作区</button>
      <h1>采样实验室 <span className="pill">Simulation</span></h1>
      <p>合成 Token 与有限转移表；不加载模型、不测真实性能。规则 {samplingVersion}。</p></header>
    <section className="sampling-card">
      <div className="sampling-row">
        <label>合成场景 <select data-testid="sampling-scenario" value={session.scenario.id}
          onChange={e=>{const key=e.target.value as ScenarioId;const s=current.current;restart(start(scenarios[key],s.seed,s.max,s.left.params,s.right.params),"已更换合成场景；旧轨迹已清除。");clearDrafts();}}>
          {Object.entries(sceneNames).map(([key,label])=><option value={key} key={key}>{label} · {key}</option>)}</select></label>
        {input("shared","seed",session.seed,1000)}{input("shared","max",session.max,12)}
      </div>
      <div className="sampling-row">
        <button data-testid="sampling-step" disabled={invalid||stopped} onClick={()=>{pause();setPosition(null);advance();}}>同步采样</button>
        <button data-testid="sampling-play" disabled={invalid||stopped||playing} onClick={()=>{setPosition(null);setPlaying(true);}}>连续生成 / 继续</button>
        <button data-testid="sampling-pause" disabled={!playing} onClick={pause}>暂停</button>
        <button data-testid="sampling-prev" disabled={shown===0} onClick={()=>history(shown-1)}>上一步</button>
        <button data-testid="sampling-next" disabled={shown>=session.tick} onClick={()=>history(shown+1)}>下一步</button>
        <button data-testid="sampling-latest" onClick={()=>{pause();setPosition(null);setFrozen(undefined);}}>回到最新</button>
        <button data-testid="sampling-restart" onClick={()=>{const s=current.current;restart(start(s.scenario,s.seed,s.max,s.left.params,s.right.params),"已从头重跑。");clearDrafts();}}>从头重跑</button>
        <button data-testid="sampling-default" onClick={()=>{restart(initial(),"已恢复默认。");clearDrafts();setViewTab("distribution");setSampleSize(1000);}}>恢复默认</button>
        {invalid&&<button data-testid="sampling-cancel-draft" onClick={clearDrafts}>取消无效草稿</button>}
      </div>
      <p role="status" data-testid="sampling-status">查看第 {shown} 步 / 已生成 {session.tick} 步 · {playing?"连续生成中":"已暂停或待操作"}。{notice}</p>
    </section>
    <section className="sampling-card" data-testid="sampling-quick">
      <div className="sampling-pair">{sides.map(s=><div key={s} data-testid={"sampling-picked-"+s}><strong>{sideLabel[s]}：{views[s]?.id===undefined?"尚未抽取":token(session,views[s]?.id)}</strong>
        <p>{views[s]?.dist.rows.map(r=>r.final===null?null:`${r.label} ${pct(r.final)}`).filter(Boolean).join(" · ")||"该侧此步已结束"}</p></div>)}</div>
    </section>
    <section className="sampling-pair">
      {sides.map(side=><fieldset key={side} className="sampling-card"><legend>{sideLabel[side]}</legend>
        {paramKeys.map(k=>input(side,k,session[side].params[k],(side==="left"?leftDefault:rightDefault)[k],
          session[side].params.temperature===0&&(k==="topK"||k==="topP")))}
        {session[side].params.temperature===0&&<p>贪心时跳过 Top-K、Top-P 和随机；恢复正温度时保留先前设置。</p>}
        <small>基础熵 {num(views[side]?.dist.baseEntropy)} bit · 最终熵 {num(views[side]?.dist.finalEntropy)} bit · 候选 {views[side]?.dist.count??"无"} → {views[side]?.dist.order.length??"无"}。</small>
      </fieldset>)}
    </section>
    <section className="sampling-card">
      <div className="sampling-row">
        <button data-testid="sampling-copy" onClick={()=>{const s=current.current;restart(start(s.scenario,s.seed,s.max,s.left.params,s.left.params),"两侧已采用左方案，从头对照。");clearDrafts();}}>两侧相同：复制左到右</button>
        <button data-testid="sampling-swap" onClick={()=>{const s=current.current;restart(start(s.scenario,s.seed,s.max,s.right.params,s.left.params),"已交换参数，从头对照。");clearDrafts();}}>交换参数</button>
        <button data-testid="sampling-why" aria-expanded={detail} onClick={()=>setDetail(v=>!v)}>为什么</button>
        <label>显示精度 <select value={precision} onChange={e=>setPrecision(Number(e.target.value))}><option value={8}>8 位</option><option value={15}>15 位</option></select></label>
        <label>候选排序 <select value={String(byRank)} onChange={e=>setByRank(e.target.value==="true")}><option value="false">ID 顺序</option><option value="true">按左侧概率</option></select></label>
      </div>
      <p data-testid="sampling-differences">右减左 · 参数差异 {variants.map(k=>labels[k]).join("、")||"无"} · 当前最早变化阶段 {processing??"无"} · 首次分布差异 {first.distribution??"无"} · 首次选取差异 {first.selection??"无"} · 首次基础/历史条件差异 {first.conditions??"无"}。</p>
      {leftView&&rightView&&<p>最终熵差 {num(rightView.dist.finalEntropy-leftView.dist.finalEntropy)} bit · 此时段候选数差 {rightView.dist.order.length-leftView.dist.order.length} 个。</p>}
      {targeted&&<p data-testid="sampling-interval-explained">同一个 u={num(targeted.u,12)}。{targeted.right?.label}在左侧的区间终点为 {num(targeted.left?.range?.[1],12)}，在右侧为 {num(targeted.right?.range?.[1],12)}；本步仅在右侧命中此词元。</p>}
      <p>{!compared?"此处没有共同步骤。":compared.base||compared.hits||compared.prefix?
        "两侧已有不同前缀或候选；后续差异不能只归因于参数。":variants.length>1?"同时修改多项，不能认定唯一原因。":
        variants.length===1?"固定其他条件：查看本步区间和随机标记，数值解释仅适用于此合成输入。":"当前条件相同。"}</p>
    </section>
    <section className="sampling-card" data-testid="sampling-observe">
      <div className="sampling-row" aria-label="观察方式">
        <button data-testid="sampling-distribution-tab" aria-pressed={viewTab==="distribution"} onClick={()=>setViewTab("distribution")}>当前分布</button>
        <button data-testid="sampling-stats-tab" aria-pressed={viewTab==="statistics"} onClick={()=>setViewTab("statistics")}>抽样频率</button>
        <button data-testid="sampling-sequence-tab" aria-pressed={viewTab==="sequence"} onClick={()=>setViewTab("sequence")}>连续序列</button>
        <label>独立重复次数 <select data-testid="sampling-n" value={sampleSize} onChange={e=>{const n=Number(e.target.value) as SampleSize;setSampleSize(n);if(frozen)stats(n,true);}}>
          {sampleSizes.map(n=><option value={n} key={n}>{n}</option>)}</select></label>
        <button data-testid="sampling-stats" disabled={invalid} onClick={()=>stats()}>重复抽取本步</button>
      </div>
      {viewTab==="distribution"&&<>
        <p>基础 / 最终概率同用 0–100% 刻度。差额为右减左，单位百分点。</p>
        <div className="sampling-bars" data-testid="sampling-bars">
          <strong>Token / ID</strong><strong>左方案</strong><strong>右方案</strong><strong>差额 pp</strong>
          {plotted.map(t=>{
            const left=views.left?.dist.rows.find(r=>r.id===t.id),right=views.right?.dist.rows.find(r=>r.id===t.id);
            const both=left?.final!=null&&right?.final!=null;
            return <div className="sampling-barline" key={t.id}>
              <button data-testid={"sampling-token-"+t.id} aria-pressed={selected===t.id} onClick={()=>{setSelected(t.id);setDetail(true);}}>{t.label} #{t.id}</button>
              {sides.map(s=>{
                const r=s==="left"?left:right;
                return <div key={s} data-testid={`sampling-p-${s}-${t.id}`} data-probability={r?.final??undefined}
                  className={selected===t.id?"sampling-highlight":undefined}>
                  <span>{pct(r?.base)} → {pct(r?.final)} {r?.why?reasons[r.why]:""}</span>
                  <span className="sampling-meter"><i style={{width:(r?.base??0)*100+"%"}}/></span>
                  <span className="sampling-meter final"><i style={{width:(r?.final??0)*100+"%"}}/></span>
                </div>;
              })}
              <span>{both?num(((right.final??0)-(left.final??0))*100,precision):"不适用"}</span>
            </div>;
          })}
        </div><div className="sampling-pair">{sides.map(side=><Band key={side} view={views[side]} side={side} selected={selected} onSelect={id=>{setSelected(id);setDetail(true);}}/>)}</div>
      </>}
      {viewTab==="statistics"&&<>{!frozen?<p>选中要冻结的步骤，然后点击「重复抽取本步」。主序列不推进。</p>:<>
        <p data-testid="sampling-frozen">冻结位置 {frozen.where} · Seed {frozen.seed} · N {frozen.n} · 独立有放回重复抽取，有限样本频率不等于理论概率。</p>
        <div className="sampling-pair">{sides.map(s=><section className="sampling-card" key={s}>
          <h3>{sideLabel[s]}</h3>
          {frozen.source[s]?.dist.greedy&&<p>贪心无需随机数。</p>}
          {frozen[s]?<div className="sampling-scroll" tabIndex={0} aria-label={sideLabel[s]+"频率表"}>
            <table><thead><tr><th>Token</th><th>理论</th><th>观察</th><th>次数</th><th>期望次数</th><th>偏差 pp</th></tr></thead>
              <tbody>{frozen[s]?.map(r=><tr key={r.id} data-testid={`sampling-frequency-${s}-${r.id}`} data-count={r.count}>
                <th>{token(session,r.id)}</th><td>{r.available?pct(r.p):"不适用"}<span className="sampling-meter"><i style={{width:r.p*100+"%"}}/></span></td>
                <td>{pct(r.frequency)}<span className="sampling-meter final"><i style={{width:r.frequency*100+"%"}}/></span></td>
                <td>{r.count}</td><td>{r.available?num(r.expected):"不适用"}</td><td>{r.available?num(r.deltaPP):"不适用"}</td>
              </tr>)}</tbody></table>
          </div>:<p>该侧无对应步骤。</p>}
        </section>)}</div>
        {frozen.left&&frozen.right&&<p data-testid="sampling-count-deltas">观察次数差（右减左）：{frozen.left.map(l=>token(session,l.id)+" "+((frozen.right?.find(r=>r.id===l.id)?.count??0)-l.count)).join(" · ")}。</p>}
        </>}</>}
      {viewTab==="sequence"&&<div className="sampling-pair">{sides.map(s=><section className="sampling-card" key={s} data-testid={"sampling-sequence-"+s}>
        <h3>{sideLabel[s]}</h3>
        <p>给定前缀：{session.scenario.prefix.map(id=>token(session,id)).join(" ")||"空"}。</p>
        <p>新增：{session[s].steps.filter(x=>x.id!==session.scenario.eos).map(x=>token(session,x.id)).join("")||"未生成"}。</p>
        <p>停止：{session[s].stop?stopName[session[s].stop as "eos"|"limit"]:"尚未结束"}。</p>
        <div className="sampling-row">{session[s].steps.map(x=><button type="button" key={x.n} aria-pressed={shown===x.n}
          data-id={x.id} data-testid={`sampling-point-${s}-${x.n}`} onClick={()=>{history(x.n);setSelected(x.id);setDetail(true);}}>
          {x.n} {token(session,x.id)} #{x.id}{first.selection===x.n?" · 首次分叉":""}</button>)}</div>
      </section>)}</div>}
    </section>
    <div className="sampling-row" aria-label="步骤时间线">{Array.from({length:session.tick+1},(_,i)=><button key={i} data-testid={"sampling-history-"+i}
      aria-pressed={shown===i} onClick={()=>history(i)}>{i===0?"初始":`第 ${i} 步`}</button>)}</div>
    {detail&&<section className="sampling-card" data-testid="sampling-details">
      <div className="sampling-row"><strong>查看各步原值与解释</strong>{session.scenario.tokens.map(t=><button key={t.id} aria-pressed={selected===t.id} onClick={()=>setSelected(t.id)}>{t.label} #{t.id}</button>)}</div>
      <p>{sides.map(s=>views[s]?.id===undefined?"":`${sideLabel[s]}选中 ${token(session,views[s]?.id)}`).join(" · ")}</p>
      <div className="sampling-pair">{sides.map(s=><div key={s}>{detailsFor(s)}</div>)}</div>
      <details><summary>公式和语义</summary><p>正分重复惩罚除以 r，负分乘 r；温度除分数；exp(s−max) 后归一；先 K 后 P。Top-P 的累计阈值不是 u 抽取标记。熵 H = −Σ p log₂ p，单位 bit；只描述本步分布。</p></details>
    </section>}
    <details className="sampling-card"><summary>复现设置</summary><p>{samplingVersion} · {session.scenario.id} · 左右各自从 Seed {session.seed} 开始 · 上限 {session.max} · 当前 {shown} · 重复 N={sampleSize} · 方向右减左。</p>
      <p>左 {JSON.stringify(session.left.params)} · 右 {JSON.stringify(session.right.params)}（小数参数以百分之一刻度保存）</p>
    </details>
  </main>;
}
