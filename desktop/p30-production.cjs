const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs/promises");
module.exports=async({js,button,dialog,status,wait,shot,dir,out,readNativeSave,restart,getPid,cdp,key})=>{
 const evidence={sha:process.env.P30_SHA||process.env.GITHUB_SHA||null,first:getPid(),nativeDialogs:true,osImeTested:false,checks:[]};
 const p="[data-testid=routing-panel]",q=s=>"document.querySelector("+JSON.stringify(s)+")";
 const source=path.resolve("dist/phase30/dual.llmlab"),history=path.resolve("dist/phase30/history-v10.llmlab");
 const original=await fs.readFile(source,"utf8"),historyOriginal=await fs.readFile(history,"utf8");
 const saved=path.join(dir,"phase30-native.llmlab"),cancelled=path.join(dir,"phase30-cancelled.llmlab");
 const openRouting=async()=>{await button("实验工具");await button("多实例路由 · Simulation");await wait(()=>js(q(p)+"?.getClientRects().length"),"routing panel");};
 const select=async(expr,value)=>{await js("(()=>{const e="+expr+";Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,"+JSON.stringify(value)+");e.dispatchEvent(new Event('change',{bubbles:true}));})()");await wait(()=>js(expr+".value==="+JSON.stringify(value)),"selected "+value);};
 const named=(title,root="document")=>"Array.from("+root+".querySelectorAll('button')).find(e=>!e.disabled&&e.getClientRects().length&&e.textContent.trim()==="+JSON.stringify(title)+")";
 const keyboard=[];
 const go=async(expr,label,reverse=false,press="Space")=>{await wait(()=>js("Boolean("+expr+")"),label);for(let n=0;n<360;n++){if(await js("document.activeElement===("+expr+")")){keyboard.push({label,tabs:n,reverse,press,focusVisible:await js("document.activeElement.matches(':focus-visible')")});if(press)await key(press);await new Promise(r=>setTimeout(r,70));return;}await key("Tab",reverse?8:0);}throw Error("keyboard unreachable "+label);};
 const run=async()=>{await button("比较三策略");await wait(()=>js("Boolean("+q("[data-testid=routing-resource-aware]")+")"),"route result");};
 const resultWait=()=>js(q("[data-testid=routing-resource-aware]")+".dataset.wait");
 try{
   await dialog("打开",source);await status("idle");await openRouting();
   await cdp("Page.bringToFront");await cdp("Emulation.setFocusEmulationEnabled",{enabled:true});
   await go(named("复制配置"),"复制实例");const second="document.querySelectorAll("+JSON.stringify(p+" fieldset")+")["+1+"]";
   await go(second+".querySelectorAll('select')[0]","引擎选择",false,null);await key("ArrowDown");await key("ArrowDown");await wait(()=>js(second+".querySelectorAll('select')[0].value==='replica-1'"),"keyboard replica");
   await go(second+".querySelectorAll('select')[4]","GPU选择",false,null);await key("ArrowDown");await wait(()=>js(second+".querySelectorAll('select')[4].value==='virtual-gpu-1'"),"keyboard GPU");
   const target=q('[aria-label="请求 1 目标模型"]');await go(target,"请求目标",false,null);const old=await js(target+".value");await key("ArrowUp");await key("ArrowDown");assert.equal(await js(target+".value"),old);
   await go(named("添加请求"),"添加请求");const last="Array.from("+q(p)+".querySelectorAll('tbody tr')).at(-1)";await go(named("删",last),"删除请求",true,"Enter");
   await go(named("添加离线事件"),"添加离线");await go(named("删除离线"),"删除离线",true,"Enter");
   const bad=q('[aria-label="请求 2 inputTokens"]');
   const numeric=async(expr,value)=>{await js("(()=>{const e="+expr+";Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,"+JSON.stringify(value)+");e.dispatchEvent(new Event('input',{bubbles:true}));})()");await wait(()=>js(expr+".value==="+JSON.stringify(value)),"numeric edit");};
   await numeric(bad,"1.5");
   await go(q("[data-testid=routing-run]"),"错误请求比较",false,"Enter");
   await wait(()=>js("document.activeElement===("+bad+") && "+bad+".getAttribute('aria-invalid')==='true'"),"exact invalid request focused");
   assert.equal(await js("Boolean("+q("[data-testid=routing-resource-aware]")+")"),false);
   await numeric(bad,"1");evidence.checks.push("P30-29 invalid request rejected, exact field focused by keyboard");
   await go(q("[data-testid=routing-run]"),"执行比较",false,"Enter");await wait(()=>js("Boolean("+q("[data-testid=routing-resource-aware]")+")"),"keyboard result");
   await go(named("播放回看"),"播放");await key("Space");await wait(()=>js("Boolean("+named("播放回看")+")"),"pause");assert.equal(await resultWait(),"0");await go(named("收录当前比较"),"收录");
   await wait(()=>js(q(p)+".innerText.includes('历史（1/4）')"),"archived");
   await shot("native-first",p,"p30-");
   await dialog("保存 / 另存为",cancelled,true);assert.equal(await fs.stat(cancelled).then(()=>true,()=>false),false);
   await dialog("保存 / 另存为",saved);const savedText=await readNativeSave(saved,"routing v10 native save");
   const parsed=JSON.parse(savedText);assert.equal(parsed.schemaVersion,10);assert.equal(parsed.priorSchemaVersion,8);assert.equal(parsed.routing.records.length,1);
   assert.equal(await fs.readFile(source,"utf8"),original);
   evidence.checks.push("R01 saved; cancelled file absent; original unchanged");
   await restart();evidence.second=getPid();assert.notEqual(evidence.first,evidence.second);
   await dialog("打开",saved);await status("idle");await openRouting();
   assert(!await js("Boolean("+q("[data-testid=routing-round-robin]")+")"));assert(!await js(q(p)+".innerText.includes('一致 · 差异')"));
   await button("独立复算");await wait(()=>js(q(p)+".innerText.includes('一致 · 差异 0')"),"independent recomputation");
   await cdp("Page.bringToFront");await cdp("Emulation.setFocusEmulationEnabled",{enabled:true});
   const preview=named("预览载入当前草稿");await go(preview,"预览载入",false,"Enter");await wait(()=>js("document.activeElement?.textContent==='确认载入草稿'"),"preview focused");await key("Escape");await wait(()=>js("document.activeElement===("+preview+")"),"Escape restored focus");await go(preview,"再次预览",false,"Enter");await go(named("确认载入草稿"),"确认载入",false,"Enter");await run();assert.equal(await resultWait(),"0");
   await shot("native-reopened",p,"p30-");assert.equal(await fs.readFile(saved,"utf8"),savedText);
   evidence.checks.push("second process idle, not auto-verified, independently verified, cancel and reload");
   await button("返回工作区");await dialog("打开",history);await status("idle");await openRouting();
   const recordButtons=()=>js("Array.from("+q(p)+".querySelectorAll('button')).filter(b=>b.textContent.trim()==='独立复算').length");
   assert.equal(await recordButtons(),2);
   for(let i=0;i<2;i++){
     await js("void(Array.from("+q(p)+".querySelectorAll('button')).filter(b=>b.textContent.trim()==='独立复算')["+i+"].click())");
     await wait(()=>js(q(p)+".innerText.includes('一致 · 差异 0')"),"v9 wrapped record "+i);
   }
   const historyCopy=path.join(dir,"history-v10-copy.llmlab");await dialog("保存 / 另存为",historyCopy);const h=JSON.parse(await readNativeSave(historyCopy,"history copy"));
   assert.equal(h.schemaVersion,10);assert.equal(h.priorSchemaVersion,9);assert.equal(h.baseSchemaVersion,8);assert.equal(h.routing.records.length,2);assert.equal(h.scheduling.records.length,1);assert.equal(await fs.readFile(history,"utf8"),historyOriginal);
   evidence.checks.push("prior v9 / base v8, old scheduling and two route records coexist");
   if(process.argv.includes("--p30-manual-ime")){
     await button("返回工作区");await dialog("打开",saved);await status("idle");await openRouting();await button("预览载入当前草稿");await button("确认载入草稿");await run();
     const input="Array.from("+q(p)+".querySelectorAll('input')).find(e=>e.parentElement?.textContent.includes('记录名称'))";
     const before=await js("({requests:"+q(p)+".querySelectorAll('tbody')[0].rows.length,records:"+q(p)+".querySelectorAll('h3')[0]?.textContent,history:"+q(p)+".innerText.match(/已保存路由历史（\\d+\\/4）/)?.[0],wait:"+q("[data-testid=routing-resource-aware]")+".dataset.wait})");
     await cdp("Page.bringToFront");await js("(()=>{const e="+input+";e.scrollIntoView({block:'center'});e.focus();e.select();window.__p30Ime=[];for(const type of ['compositionstart','compositionupdate','compositionend','input','keydown'])e.addEventListener(type,v=>{if(window.__p30Ime.length<1000)window.__p30Ime.push({type,trusted:v.isTrusted,key:v.key??null,code:v.code??null,keyCode:v.keyCode??null,composing:v.isComposing??null,data:v.data??null,inputType:v.inputType??null,value:e.value,focused:document.hasFocus()&&document.activeElement===e});});})()");
     console.log("P30 MANUAL IME READY: 输入 实验 然后 Tab，等待 90 秒");
     let ok=false;for(let i=0;i<900;i++){if(await js(input+".value==='实验'&&document.activeElement!=="+input)){ok=true;break;}await new Promise(r=>setTimeout(r,100));}
     evidence.ime=await js("window.__p30Ime");assert(ok,"manual IME did not complete");assert(evidence.ime.some(e=>e.type==="compositionstart"&&e.trusted&&e.focused));assert(evidence.ime.some(e=>e.type==="input"&&e.trusted&&e.inputType==="insertCompositionText"&&e.value==="实验"));assert(evidence.ime.some(e=>e.type==="keydown"&&e.trusted&&e.key==="Tab"));
     assert.equal(await js(q(p)+".querySelectorAll('tbody')[0].rows.length"),before.requests);assert.equal(await resultWait(),before.wait);assert.equal(await js(q(p)+".innerText.match(/已保存路由历史（\\d+\\/4）/)?.[0]"),before.history);assert.equal(await js("Boolean("+q(p+" [role=dialog]")+")"),false);
     evidence.imeCompositionEnterObserved=evidence.ime.some(e=>e.type==="keydown"&&e.trusted&&(e.key==="Enter"||e.code==="Enter"||e.keyCode===13)&&e.composing);evidence.imeNoAccidentalAction=true;
     await go(named("收录当前比较"),"人工输入后主动收录",false,"Enter");await wait(()=>js(q(p)+".innerText.includes('历史（2/4）') && "+q(p)+".innerText.includes('实验 · 场景')"),"intentional archive");evidence.osImeTested=true;await shot("manual-ime",p,"p30-");
   }
   evidence.keyboard=keyboard;evidence.pass=true;console.log("Phase 30 native PASS",evidence.first,evidence.second,evidence.osImeTested);
 }finally{await fs.writeFile(path.join(out,"p30-native-"+evidence.first+".json"),JSON.stringify(evidence,null,2));}
};