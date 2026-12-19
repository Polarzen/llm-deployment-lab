const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs/promises");
const {dialog} = require("electron");

module.exports = async ({win,content,profile,restart,js,el,all,until,get,val,text,key,reveal,visibleFocus,tabTo,shot,revision,state,save}) => {
  const focus=[], runs=[], viewports=[];
  const raw = {pid:process.pid,electron:process.versions.electron,focus,runs,viewports};
  const selector=(name)=>"[name="+name+"]";
  const current="[data-testid=shared-prefix-summary]";
  const settle=()=>js("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))");
  async function focusAt(s,label) {
    win.focus();content.focus();
    try {await tabTo(s);assert(await visibleFocus(s));}catch(error){console.error(label,await js("(()=>{const e=document.activeElement,r=e.getBoundingClientRect();return {focus:e.matches(\":focus-visible\"),rect:r.toJSON(),viewport:[innerWidth,innerHeight],scroll:[scrollX,scrollY]}})()"));throw error;}
    focus.push({label,...await js("(()=>{const e=document.activeElement,r=e.getBoundingClientRect();return {tag:e.tagName,name:e.name||e.innerText,rect:[r.left,r.top,r.right,r.bottom],viewport:[innerWidth,innerHeight],scroll:[scrollX,scrollY],inspector:document.querySelector('#inspector').scrollTop}})()")});
  }
  async function button(label, keyName="Space"){
    const attr="data-p18-target";
    const target=all("button")+".find(e=>e.textContent.trim()==="+JSON.stringify(label)+")";
    await until(target,label);
    await js("void ("+target+").setAttribute("+JSON.stringify(attr)+","+JSON.stringify(label)+")");
    const selector="["+attr+"="+JSON.stringify(label)+"]";
    // Phase 25 nests file commands and some cross-panel controls behind visible routes.
    await reveal(selector);
    await until(el(selector)+"?.getClientRects().length && !"+el(selector)+".disabled",label+" visible and enabled");
    await focusAt(selector,label);
    key(keyName);await settle();
  }
  async function choose(name,value){
    const s=selector(name);await focusAt(s,name);
    const delta=await js("(()=>{const e="+el(s)+";return Array.from(e.options).findIndex(o=>o.value==="+JSON.stringify(value)+")-e.selectedIndex})()");
    for(let i=0;i<Math.abs(delta);i++)key(delta<0?"Up":"Down");
    await until(el(s)+".value==="+JSON.stringify(value));
  }
  async function edit(name,value){
    const s=selector(name);await focusAt(s,name);
    await js("void "+el(s)+".select()");
    await content.insertText(String(value));
    await until(el(s)+".value==="+JSON.stringify(String(value)));
  }
  async function check(p, slots, margin){
    await until(el(current)+"?.dataset.slots==="+JSON.stringify(String(slots)));
    assert.equal(await get(current,"data-prefix"),String(p));
    assert.equal(await get(current,"data-margin"),String(margin));
  }
  async function apply(){
    const before=await revision();
    await button("应用部署","Space");
    await until(el(".diagnosis")+".dataset.revision!=="+JSON.stringify(before),"deployment applied");
  }
  let index=0;
  async function capture(label,terminal,slots,required,eligible){
    await state(terminal);
    const file=path.join(profile,"p18-"+label+"-"+(++index)+".llmlab");
    dialog.showSaveDialog=async()=>({canceled:false,filePath:file});
    await button("保存 / 另存为");
    await until(el(".message")+".textContent.includes("+JSON.stringify(path.basename(file))+")");
    const opened=JSON.parse(await fs.readFile(file,"utf8"));
    const t=opened.a.trace;
    const e=t.expected.events.find(x=>x.type==="KV_CACHE_ESTIMATED");
    const budget=t.expected.events.find(x=>x.type==="RESOURCE_CHECK_COMPLETED").after.capacity.gpu;
    assert.equal(e.diagnostic.inputs.slots,slots);
    assert.equal(e.diagnostic.inputs.prefix?.eligible??0,eligible);
    assert.equal(budget.requiredBytes,required);
    const allocation=t.expected.allocations.filter(a=>a.kind==="MODEL_WEIGHTS"||a.kind==="KV_CACHE").reduce((s,a)=>s+a.allocatedBytes,0);
    assert.equal(allocation,terminal==="ready"?required:0);
    const business={terminal,slots,required,eligible,allocation,budget:budget.availableBytes,rule:e.diagnostic.inputs.rule,prefix:e.diagnostic.inputs.prefix??null,schema:opened.schemaVersion};
    return {business,file,trace:t};
  }
  let last;
  const forward=[];
  async function forwardCheck(label, context, slots, terminal, prefix){
    await edit("context",context);
    await apply();await button("Run");
    const record=await capture(label,terminal,slots,8_000_000_000+36_864*slots,prefix);
    await button(terminal==="ready"?"Stop":"Reset");await state("idle");
    assert.equal(await get("#deployment-ledger","data-gpu-allocated"),"0");
    forward.push({label,context,...record.business,afterRelease:0});
  }
  for(const [tag,w,h,z] of [["normal",1380,900,1],["narrow",1040,760,1],["scaled",1040,760,1.25]]){
    win.setContentSize(w,h);content.setZoomFactor(z);
    await button("参考实验");
    await until(el(selector("engine"))+".value==='llama.cpp'");
    const include="[aria-label='保存时附带轨迹']";
    await focusAt(include,"include trace");key("Space");await until(el(include)+".checked");
    const vp=await js("({width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth})");
    assert.equal(vp.width,vp.scrollWidth);
    viewports.push({tag,window:win.getBounds(),content:win.getContentBounds(),zoom:content.getZoomFactor(),...vp});
    await choose("engine","sglang");
    await button("定位登记操作系统");
    await button("登记 sglang");
    await button("返回推理框架");
    await choose("model","lab:moe-mla-4b");
    assert.match(await text("[data-testid=model-architecture]"),/1\.6B/);
    assert.match(await js(el(selector("model"))+".selectedOptions[0].textContent"),/4B/);
    await edit("context",8192);
    await edit("parallel",2);
    await focusAt(selector("sharedPrefixTokens"),"prefix");
    const reverseGroup=[["form:has([name=engine]) button:not([type])","应用部署"],[selector("precision"),"precision"],[selector("gpuLayers"),"gpuLayers"],[selector("parallel"),"parallel"]];
    for(const [control,field] of reverseGroup){
      key("Tab",["shift"]);
      await visibleFocus(control);
      focus.push({label:"Shift+Tab",target:field});
    }
    await check(0,16384,-14045184);
    if(tag==="normal"){
      const origin=await revision();
      await edit("sharedPrefixTokens",8193);
      const conflict='[data-conflict="sharedPrefixTokens"]';
      await until(el(conflict)+"?.getClientRects().length","invalid prefix is visible next to the draft");
      assert.equal(await js(all(".toolbar button")+".find(b=>b.textContent==='Run').disabled"),true);
      await focusAt(conflict+" button","prefix conflict location entry");
      key("Space");
      await visibleFocus(selector("sharedPrefixTokens"));
      assert.equal(await val(selector("sharedPrefixTokens")),"8193");
      assert.equal(await val(selector("context")),"8192");
      assert.equal(await revision(),origin);
      focus.push({label:"Space",target:"sharedPrefixTokens",conflict:true,revisionUnchanged:true});
      await edit("sharedPrefixTokens",0);
      await check(0,16384,-14045184);
    }
    await apply();
    await button("Run");
    const records=[await capture(tag,"failed",16384,8603979776,0)];
    await button("Reset");await state("idle");
    await button("查最小前缀");
    assert.match(await text("[data-testid=minimum-prefix]"),/381 Token[\s\S]*380/);
    await button("填入临界值");
    await until(el(selector("sharedPrefixTokens"))+".value==='381'");
    assert.equal(await js("document.activeElement.name"),"sharedPrefixTokens");
    await check(381,16003,0);
    await apply();await button("Run");
    records.push(await capture(tag,"ready",16003,8589934592,381));
    await button("Stop");await state("idle");
    assert.equal(await get("#deployment-ledger","data-gpu-allocated"),"0");
    await choose("engine","vllm");
    await button("定位登记操作系统");await button("登记 vllm");await button("返回推理框架");
    await check(381,16016,-479232);
    await edit("sharedPrefixTokens",384);
    await check(384,16000,110592);
    await apply();await button("Run");
    records.push(await capture(tag,"ready",16000,8589824000,384));
    await button("Stop");await state("idle");
    await edit("sharedPrefixTokens",4096);
    await button("查最大上下文");
    assert.match(await text("[data-testid=maximum-prefix-context]"),/10048 Token[\s\S]*10049/);
    await focusAt("[data-testid=prefix-layout] summary","cache layout");
    key("Return");await until(el("[data-testid=prefix-layout]")+".open");
    await shot(tag+"-layout","[data-testid=prefix-layout]");
    await apply();await button("Run");
    last=await capture(tag,"ready",12288,8452984832,4096);records.push(last);
    await shot(tag+"-outcome","#outcome");
    await button("Stop");await state("idle");
    if(tag==="normal"){
      await forwardCheck("vllm-bound",10048,16000,"ready",4096);
      await forwardCheck("vllm-next",10049,16032,"failed",4096);
    }
    await choose("engine","sglang");
    await button("查最大上下文");
    assert.match(await text("[data-testid=maximum-prefix-context]"),/10049 Token[\s\S]*10050/);
    await shot(tag+"-boundary","[data-testid=maximum-prefix-context]");
    if(tag==="normal"){
      await forwardCheck("sglang-bound",10049,16002,"ready",4096);
      await forwardCheck("sglang-next",10050,16004,"failed",4096);
    }
    await choose("engine","vllm");await edit("context",4097);await edit("parallel",3);await edit("sharedPrefixTokens",31);
    await until(el(current)+"?.dataset.slots==='12304'");
    const layout=el("[data-testid=prefix-layout]");
    await focusAt("[data-testid=prefix-layout] summary","nonaligned layout");
    key("Space");await until(layout+".open");
    assert.match(await js(layout+".innerText"),/12,336[\s\S]*12,304[\s\S]*前缀尾部 15[\s\S]*末段填充 15/);
    await shot(tag+"-nonaligned","[data-testid=prefix-layout]");
    await choose("engine","sglang");await edit("parallel",65536);await edit("sharedPrefixTokens",4097);
    await until(el(current)+"?.dataset.slots==='4097'");
    await focusAt("[data-testid=prefix-layout] summary","grouped 65,536 requests");key("Space");await until(layout+".open");
    assert.match(await js(layout+".innerText"),/65,536 条私有段/);
    assert.equal(await js(layout+".querySelectorAll('li').length"),2);
    await shot(tag+"-grouped","[data-testid=prefix-layout]");
    runs.push({tag,rows:records.map(r=>r.business),traces:records.map(r=>r.trace)});
  }
  dialog.showOpenDialog=async()=>({canceled:false,filePaths:[last.file]});
  await button("打开");
  await until(el("[data-testid=timeline]")+".innerText.includes('已导入')");
  await state("idle");
  assert.equal(await val(selector("sharedPrefixTokens")),"4096");
  await button("隔离重放轨迹");
  assert.match(await text("[data-testid=trace-verdict]"),/重放一致/);
  await shot("replay","[data-testid=trace-verdict]");
  await until(el("[aria-label=\'保存时附带轨迹\']")+".checked");
  await edit("sharedPrefixTokens",0);
  await forwardCheck("reopened-zero-prefix",8192,16384,"failed",0);
  return {business:{forward,runs:runs.map(({tag,rows})=>({tag,rows})),contextLimits:[10048,10049],replay:true},raw:{...raw,restart}};
};
