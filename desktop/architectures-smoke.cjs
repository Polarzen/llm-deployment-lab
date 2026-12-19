const assert = require("node:assert/strict");
const path = require("node:path");
const { dialog } = require("electron");
const {revealWorkbenchControl}=require("./workbench-smoke-nav.cjs");

module.exports = async ({win,content,profile,restart,js,el,all,until,get,val,text,key,focus,choose,named,edit,change,visibleFocus,tabTo,shot,revision,state,save}) => {
  const engine="[name=engine]", model="[name=model]", arch="[data-testid=model-architecture]";
  const preview="[data-testid=framework-estimate]", focusLog=[], layouts=[], runs=[];
  const raw={pid:process.pid,electron:process.versions.electron,focus:focusLog,layouts,identity:[],runs};
  const stable=()=>js("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))");
  const log=async (stage,selector)=>{
    await visibleFocus(selector);
    const row=await js("(()=>{const e=document.activeElement,r=e.getBoundingClientRect();return {role:e.tagName,label:e.name||e.innerText,rect:[r.left,r.top,r.width,r.height],view:[innerWidth,innerHeight]}})()");
    focusLog.push({stage,selector,...row});
  };
  const markButton=async (label,tag)=>{
    const s='[data-p17-key="'+tag+'"]';
    const expr=all("button")+".find(e=>e.getClientRects().length&&!e.disabled&&e.innerText.trim()==="+JSON.stringify(label)+")";
    await revealWorkbenchControl(js,content,all("button")+".find(e=>!e.disabled&&e.textContent.trim()==="+JSON.stringify(label)+")");
    await until(expr,label);
    await js("void ("+expr+").setAttribute('data-p17-key',"+JSON.stringify(tag)+")");
    return s;
  };
  const activate=async (label,tag,tab=false)=>{
    const s=await markButton(label,tag);
    if(tab) await tabTo(s); else await focus(s);
    await log(tag,s); key("Space"); await stable();
  };
  const reOpen=async ()=>{
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[path.join(profile,"phase17-saved.llmlab")]});
    await named("打开");
    await until(el("[data-testid=timeline]")+".innerText.includes('已导入')");
    await state("idle");
    assert.equal(await val(model),"lab:moe-mla-4b");
    await named("隔离重放轨迹");
    assert.match(await text("[data-testid=trace-verdict]"),/重放一致/);
  };
  if(restart) await reOpen();
  const outcomes = [];
  for(const [tag,w,h,zoom] of [["normal",1380,900,1],["narrow",1040,760,1],["scaled",1040,760,1.25]]){
    await named("参考实验");
    await until(el(engine)+"?.value==='llama.cpp' && "+el(".diagnosis")+"?.dataset.count==='0'");
    win.setContentSize(w,h);
    content.setZoomFactor(zoom);
    await stable();
    await edit("[name=context]",8192);
    await choose(engine,"sglang");
    await log(tag+" engine",engine);
    await activate("定位登记操作系统",tag+"-locate");
    await log(tag+" register","[data-register=sglang]");
    await change("登记 sglang");
    await activate("返回推理框架",tag+"-back");
    await log(tag+" engine return",engine);
    await tabTo(model);
    await log(tag+" model",model);
    const controls=await js("(()=>{const e=document.activeElement,r=e.getBoundingClientRect();return {width:innerWidth,height:innerHeight,docWidth:document.documentElement.scrollWidth,selectorRight:r.right}})()");
    assert.equal(controls.width,controls.docWidth);
    assert(controls.selectorRight<=controls.width+1);
    layouts.push({tag,requested:[w,h],window:win.getBounds(),content:win.getContentBounds(),zoom:content.getZoomFactor(),...controls});
    raw.identity.push({engine:await val("[name=engineDeviceId]"),model:await val("[name=modelDeviceId]")});
    const local=[];
    for(const [id,margin,terminal] of [["gqa",-483807232,"failed"],["lab:moe-gqa-4b",-483807232,"failed"],["lab:moe-mla-4b",287944704,"ready"]]){
      await choose(model,id);
      assert.equal(await get(arch,"data-model"),id);
      await until(el(preview)+"?.dataset.margin==="+JSON.stringify(String(margin)));
      await activate("应用部署",tag+"-apply");
      await activate("Run",tag+"-run");
      await state(terminal);
      assert.match(await text("#outcome"),terminal==="failed"?/0 B/:/SGLang/);
      local.push({id,margin,terminal});
      if(id==="lab:moe-gqa-4b") await shot(tag+"-moe-gqa","#outcome");
      if(id!=="lab:moe-mla-4b"){
        await activate("Reset",tag+"-reset");
        await state("idle");
      }
    }
    assert.match(await text(arch),/1\.6B/);
    const comparison=await markButton("上次 / 本次对照 · 只读",tag+"-compare");
    await focus(comparison);
    await log(tag+" comparison",comparison);
    key("Space");
    await until(el("[data-testid=diagnosis-cache-delta]")+"?.dataset.bytes==='-771751936'");
    await shot(tag+"-cache-delta","[data-testid=diagnosis-cache-delta]");
    await focus(arch+" details summary");
    await log(tag+" geometry",arch+" details summary");
    key("Space");
    await until(el(arch+" details")+".open");
    await shot(tag+"-mla",arch);
    if(tag==="scaled"&&!restart) {
      await focus("[aria-label='保存时附带轨迹']");
      key("Space");
      await until(el("[aria-label='保存时附带轨迹']")+".checked");
      const saved=JSON.parse(await save("phase17-saved"));
      assert.equal(saved.schemaVersion,5);
    }
    await activate("Stop",tag+"-stop");
    await state("idle");
    const before=await revision();
    const reference="[data-testid=deepseek-v3-reference]";
    await focus(reference+" summary");
    await log(tag+" reference",reference+" summary");
    key("Space");
    await until(el(reference)+".open");
    assert.match(await text(reference),/575,668,224 B/);
    await shot(tag+"-reference",reference);
    key("Space");
    assert.equal(await revision(),before);
    await choose(model,"gqa");
    assert.equal(await val("[name=context]"),"8192");
    await edit("[name=context]", "8193");
    const beforeAdapter = await revision();
    await focus("#open-adapter");
    await log(tag+" adapter entry", "#open-adapter");
    key("Space");
    await until(el("#adapter-panel")+"?.getClientRects().length");
    assert(await js(el("main")+".inert"));
    await tabTo("#close-adapter");
    await log(tag+" adapter return","#close-adapter");
    key("Space");
    await until("!"+el("#adapter-panel"));
    await log(tag+" adapter restored",'[aria-controls="workbench-tools"]');
    assert.equal(await val(model),"gqa");
    assert.equal(await val("[name=context]"),"8193");
    assert.equal(await revision(),beforeAdapter);
    await choose(engine,"deepinfer");
    assert.match(await text("[data-testid=framework-preflight]"),/DeepSeek-V4\.1-Flash|资料未列出/);
    await activate("返回已应用框架",tag+"-close-deepinfer");
    assert.equal(await val("[name=context]"),"8193");
    assert.equal(await revision(),beforeAdapter);
    outcomes.push({tag,adapterIsolated:true,referenceReadOnly:true});
    runs.push({tag,rows:local});
  }
  dialog.showOpenDialog=async()=>({canceled:false,filePaths:[path.resolve("examples/phase2-migration/traced-ab-v2.llmlab")]});
  await named("打开");
  await until(el("[data-testid=timeline]")+".innerText.includes('已导入')");
  await choose(engine,"sglang");
  await activate("定位登记操作系统","version-locate");
  await change("登记 sglang");
  await activate("返回推理框架","version-return");
  await choose(model,"lab:moe-mla-4b");
  await change("应用部署");
  const versions=async expected=>{
    if(await get("[data-testid=toggle-sweep]","aria-expanded")!=="true") await named("批量实验 · Simulation");
    await until("document.body.innerText.includes("+JSON.stringify(expected)+")");
  };
  await versions("来源 v2，拟写出 v5");
  await named("返回工作区");
  dialog.showSaveDialog=async()=>({canceled:true,filePath:undefined});
  await named("保存 / 另存为");
  await versions("来源 v2，拟写出 v5");
  await named("返回工作区");
  const resaved=JSON.parse(await save("phase17-converted"));
  assert.equal(resaved.schemaVersion,5);
  await versions("来源 v5，拟写出 v5");
  return {business:{runs,outcomes,cacheDelta:-771751936,saveSource:[2,2,5]},raw};
};
