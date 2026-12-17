const assert = require("node:assert/strict");
const { dialog, screen } = require("electron");
const path = require("node:path");
const { readFile } = require("node:fs/promises");

module.exports = async ({win,content,profile,js,el,all,until,get,val,text,key,focus,focusIs,named,edit,change,choose,visibleFocus,shot,revision,save})=>{
  const raw={pid:process.pid,electron:process.versions.electron,platform:process.platform,viewports:[],focus:[]};
  const business=[];
  const panel="[data-testid=request-scheduling]", result="[data-testid=scheduling-result]";
  const fixed="[data-testid=schedule-fixed]", continuous="[data-testid=schedule-continuous]";
  const prefix="[aria-label='实验公共前缀']";
  const check=async (selector,attr,value)=>{
    await until(el(selector)+"?.getAttribute("+JSON.stringify(attr)+")==="+JSON.stringify(String(value)),selector+" "+attr+" "+value);
    assert.equal(await get(selector,attr),String(value));
  };
  async function apply(engine) {
    await choose("[name=engine]",engine);
    const register='[data-register="'+engine+'"]';
    await named("定位登记操作系统");
    await until(el(register)+"?.getClientRects().length",engine+" registration");
    await change("登记 "+engine);
    await named("返回推理框架");
    await choose("[name=model]","lab:moe-mla-4b");
    await edit("[name=context]",8192);
    await edit("[name=parallel]",2);
    await edit("[name=sharedPrefixTokens]",384);
    await change("应用部署");
  }
  async function show(){
    await focus(panel+" > summary");
    key("Space");
    await until(el(panel)+".open", "scheduling opens with the keyboard");
  }
  async function compare(a,b,w){
    await named("比较调度");
    await check(fixed,"data-last",a);
    await check(continuous,"data-last",b);
    await check(fixed,"data-wait",w);
  }
  async function readSides() {
    return js("["+el(fixed)+","+el(continuous)+"].map(n=>({"+
      "summary:n.querySelector('h3 + p').textContent,"+
      "table:Array.from(n.querySelectorAll('tbody tr'),r=>[r.dataset.status,...Array.from(r.cells,c=>c.textContent)]),"+
      "active:n.dataset.active.split(',').filter(Boolean),ended:n.dataset.finished,"+
      "bill:n.querySelector('[data-testid=schedule-bill]').textContent,"+
      "events:Array.from(n.querySelectorAll('details[open] li'),e=>e.textContent)}))");
  }
  async function timeline() {
    await named("回到开始");
    const steps=[];
    for(let t=0;t<=6;t++){
      if(t>0)await named("下一步");
      await check(result,"data-step",t);
      const [fixedState,continuousState]=await readSides();
      steps.push({t,fixed:fixedState,continuous:continuousState});
    }
    assert.match(steps[0].fixed.bill,/8,589,824,000 B/);
    assert.deepEqual(steps[1].fixed.active,["A"]);
    assert.deepEqual(steps[1].continuous.active,["A","C"]);
    assert(steps[1].fixed.events.some(x=>x.includes("完成并释放")));
    assert(steps[1].continuous.events.some(x=>x.includes("C 本步准入")));
    assert.equal(steps[5].continuous.events.length,0);
    assert(steps[6].fixed.events.some(x=>x.includes("局部占用 0 B")));
    return steps;
  }
  const startWidths=[[1380,900,1],[1040,760,1],[1040,760,1.25]];
  for(const [i,[width,height,zoom]] of startWidths.entries()){
    win.setSize(width,height);
    content.setZoomFactor(zoom);
    await named("参考实验");
    await until(el("[name=engine]")+"?.value==='llama.cpp'");
    await apply("sglang");
    const rev=await revision();
    const layout=await js("(()=>{const q=s=>document.querySelector(s).getBoundingClientRect();return [q('.layout').bottom,q('.scheduling-slot').top,q('.scheduling-slot').bottom,q('.foot').top,q('.foot').height]})()");
    assert(layout[0]<=layout[1]+1&&layout[2]<=layout[3]+1&&layout[4]>=125,JSON.stringify(layout));
    await show();
    await named("载入四请求示例");
    await compare(6,4,5);
    await check(continuous,"data-remaining",110592);
    await named("下一步");
    await check(result,"data-step",1);
    await check(fixed,"data-active","A");
    await check(continuous,"data-active","A,C");
    await check("[data-testid=schedule-step-delta]","data-remaining-delta",-287834112);
    const controls=all(continuous+" tr button")+".find(x=>x.textContent==='C')";
    await until(controls);
    await js("void "+controls+".setAttribute('data-p19-request','C')");
    await focus("[data-p19-request='C']");
    key("Space");
    await until(el(fixed+" [data-testid=schedule-selected]")+"?.textContent.includes('等待当前批次结束')");
    await named("上一步");
    await check(result,"data-step",0);
    await edit("[aria-label='逻辑步 t']",1);
    await named("跳转");
    await check(result,"data-step",1);
    await shot("view-"+i,result+" > h3");
    const focusEvidence=await js("(()=>{const e=document.activeElement,r=e.getBoundingClientRect();return {control:e.name||e.getAttribute('aria-label')||e.innerText,focusVisible:e.matches(':focus-visible'),rect:r.toJSON(),viewport:[innerWidth,innerHeight],scroll:[scrollX,scrollY]}})()");
    raw.focus.push(focusEvidence);
    raw.viewports.push({outer:win.getBounds(),content:win.getContentBounds(),osScale:screen.getDisplayMatching(win.getBounds()).scaleFactor,pageZoom:content.getZoomFactor(),css:focusEvidence.viewport});
    const baselineTimeline=await timeline();
    await edit(prefix,0);
    await until("!"+el(result),"invalidated by prefix");
    await compare(8,8,12);
    assert.match(await text("[data-testid=schedule-step-delta]"),/各请求准入、完成或拒绝均一致/);
    assert.match(await text(continuous),/14,045,184 B/);
    await edit(prefix,381);
    await compare(6,4,5);
    await check(continuous,"data-remaining",0);
    await edit("[aria-label='C 输入 Token']","1e3");
    await named("比较调度");
    assert.match(await text(panel+" [role=alert]"),/C/);
    await until("!"+el(result));
    await edit("[aria-label='C 输入 Token']",8191);
    await named("恢复部署前缀");
    await check(prefix,"aria-label","实验公共前缀");
    assert.equal(await val(prefix),"384");
    await compare(6,4,5);
    assert.equal(await revision(),rev);
    assert.equal(await get("#deployment-ledger","data-gpu-allocated"),"0");
    const data = await save("scheduling-"+i);
    assert(!data.includes("batch-scheduling-v1"));
    const filePath=path.join(profile,"scheduling-"+i+".llmlab");
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[filePath]});
    await named("打开");
    await until("!"+el(panel)+".open");
    await show();
    await until("!"+el(result));
    await named("载入四请求示例");
    await compare(6,4,5);
    await apply("vllm");
    await until("!"+el(result),"previous framework result invalidated");
    await named("重新读取部署");
    await edit(prefix,381);
    await compare(8,8,12);
    assert.match(await text(continuous),/479,232 B/);
    await edit(prefix,384);
    await compare(6,4,5);
    await named("到结束");
    await check(result,"data-step",6);
    await check(continuous,"data-finished","true");
    await named("退出并清空实验");
    await focusIs(panel+" > summary");
    await readFile(filePath);
    business.push({fixed:6,continuous:4,serial:8,vllm381Gap:479232,sharedRemaining:110592,gpuAllocated:0,timeline:baselineTimeline});
  }
  // Exercise the UI cap in the narrow, zoomed window with real input.
  await show();
  await named("重置实验");
  await edit(prefix,0);
  const editor=panel+" [aria-label='编辑请求表']";
  for(let i=1;i<=32;i++){
    await named("新增请求");
    await until(all(editor+" tbody tr")+".length==="+i,"request editor row "+i);
  }
  assert.equal(await js(all(panel+" button")+".find(b=>b.textContent==='新增请求').disabled"),true);
  await edit("[aria-label='F1 到达步']",4096);
  await edit("[aria-label='F1 输出 Token']",512);
  await named("比较调度");
  await check(fixed,"data-last",4608);
  await check(continuous,"data-last",4608);
  await named("到结束");
  await check(result,"data-step",4608);
  const tail=continuous+" tbody tr:last-child button";
  await focus(tail);
  assert(await visibleFocus(tail));
  key("Space");
  await until(el(continuous+" [data-testid=schedule-selected]")+"?.textContent.includes('F1 · 完成')");
  const cap=await js("["+el(fixed)+","+el(continuous)+"].map(n=>({rows:n.querySelectorAll('tbody tr').length,tail:Array.from(n.querySelector('tbody tr:last-child').cells,c=>c.textContent),summary:n.querySelector('h3 + p').textContent,finished:n.dataset.finished}))");
  for(const side of cap){
    assert.equal(side.rows,32);
    assert.deepEqual([side.tail[0],...side.tail.slice(2)],["F1","4096","4096","4608","0"]);
    assert.match(side.summary,/完成 32 · 拒绝 0 · 输出 543 Token/);
    assert.equal(side.finished,"true");
  }
  await shot("maximum-workload", tail);
  business.push({maximumWorkload:cap,end:4608});
  return {business,raw};
};
