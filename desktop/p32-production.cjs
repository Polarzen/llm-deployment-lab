const assert=require("node:assert/strict"),path=require("node:path"),fs=require("node:fs/promises");
module.exports=async({js,button,dialog,status,wait,shot,dir,out,readNativeSave,restart,getPid,cdp,key})=>{
 const e={sha:process.env.P32_SHA||process.env.GITHUB_SHA||null,first:getPid(),nativeDialogs:true,osImeTested:false,checks:[],keyboard:[]};
 const q=s=>"document.querySelector("+JSON.stringify(s)+")",panel=q("[data-testid=pipeline-panel]"),named=(s,scope=panel)=>"Array.from("+scope+".querySelectorAll('button')).find(x=>!x.disabled&&x.getClientRects().length&&x.textContent.trim()==="+JSON.stringify(s)+")";
 const source=path.resolve("examples/phase31-reference/C09.llmlab"),original=await fs.readFile(source,"utf8"),saved=path.join(dir,"phase32-native.llmlab"),cancelled=path.join(dir,"phase32-cancelled.llmlab");
 async function open(){await button("实验工具");await button("流水线推理 · Simulation");await wait(()=>js(panel+"?.getClientRects().length"),"pipeline panel");}
 async function go(expr,label,reverse=false,press="Space"){await wait(()=>js("Boolean("+expr+")"),label);for(let n=0;n<450;n++){if(await js("document.activeElement===("+expr+")")){e.keyboard.push({label,tabs:n,reverse,press});if(press)await key(press);await new Promise(r=>setTimeout(r,70));return;}await key("Tab",reverse?8:0);}throw Error("keyboard unreachable "+label);}
 async function select(expr,value){await js("(()=>{const x="+expr+";Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(x,"+JSON.stringify(value)+");x.dispatchEvent(new Event('change',{bubbles:true}));})()");}
 async function focus(){await cdp("Page.bringToFront");await cdp("Emulation.setFocusEmulationEnabled",{enabled:true});}
 async function run(){await button("运行双列比较");await wait(()=>js(panel+".querySelectorAll('article').length===2"),"two columns");}
 try{
  await dialog("打开",source);await status("idle");await wait(()=>js("document.querySelector('[data-testid=scheduling-file-version]')?.textContent.includes('v11')"),"opened baseline v11");await open();await focus();
  await select(q('[aria-label="流水线参考工程"]'),"PP02");await wait(()=>js(panel+".innerText.includes('第 17–32 层')"),"PP02 setup");
  await go(named("均分全模型和本地卡"),"均分",false,"Space");
  await go(q('[aria-label="H1 卡 1 层数"]'),"层数输入",false,null);await key("Tab");await key("Tab",8);
  await go(q('[aria-label="H1 每层逻辑步 u"]'),"逻辑步键盘",false,null);
  const direction=q('[data-testid=pipeline-panel] [aria-label="方向起点"]');await go(direction,"方向键选择",false,null);const originalDirection=await js(direction+".value");await key("ArrowDown");await key("ArrowUp");assert.equal(await js(direction+".value"),originalDirection);e.checks.push("direction ArrowDown/ArrowUp keyboard");
  await go(q("[data-testid=pipeline-run]"),"键盘运行",false,"Enter");await wait(()=>js(panel+".querySelectorAll('article').length===2"),"two results");
  const names=await js(panel+".querySelectorAll('article')[1].innerText");assert.match(names,/交付 50/);
  await go(named("保留当前配置"),"保留配置",true,"Enter");await go(named("收录完整比较"),"收录记录",false,"Enter");await wait(()=>js(panel+".innerText.includes('流水线对照 · A')"),"record retained");
  await shot("native-before","[data-testid=pipeline-panel]","p32-");
  await dialog("保存 / 另存为",cancelled,true);assert.equal(await fs.stat(cancelled).then(()=>true,()=>false),false);
  await dialog("保存 / 另存为",saved);const text=await readNativeSave(saved,"pipeline v12 file");const a=JSON.parse(text);
  assert.equal(a.schemaVersion,12);assert.equal(a.prePipelineSchemaVersion,11);assert.equal(a.preClusterSchemaVersion,10);assert.equal(a.priorSchemaVersion,9);assert.equal(a.baseSchemaVersion,8);assert.equal(a.pipeline.setups.length,1);assert.equal(a.pipeline.records.length,1);assert.equal(a.cluster.records.length,2);assert.equal(a.routing.records.length,2);assert.equal(a.scheduling.records.length,1);
  assert.equal(await fs.readFile(source,"utf8"),original);e.checks.push("v12 + v11/v10/v9/v8; native cancel no file; original unchanged");
  await restart();e.second=getPid();assert.notEqual(e.first,e.second);await dialog("打开",saved);await status("idle");await open();
  assert.equal(await js(panel+".querySelectorAll('article').length"),0);assert.equal(await js(panel+".innerText.includes('consistent')"),false);
  await button("独立重算");await wait(()=>js(panel+".innerText.includes('consistent')"),"recomputed");await focus();
  await go(named("预览载入"),"预览载入",false,"Enter");await wait(()=>js("Boolean("+q('[aria-label="流水线载入预览"]')+")"),"preview dialog");await key("Escape");await wait(()=>js("!"+q('[aria-label="流水线载入预览"]')),"escape cancel");
  await go(named("预览载入"),"再次预览",false,"Enter");await go(named("确认载入"),"确认载入",false,"Enter");await run();assert.match(await js(panel+".querySelectorAll('article')[1].innerText"),/交付 50/);assert.equal(await fs.readFile(saved,"utf8"),text);await shot("native-reopened","[data-testid=pipeline-panel]","p32-");
  e.checks.push("independent process idle; history not auto-verified; recompute, cancel, confirmed reload; saved original unchanged");
  if(process.argv.includes("--p32-manual-ime")){
    const input=q('[aria-label="流水线记录名称"]');await focus();await js("(()=>{const x="+input+";x.scrollIntoView({block:'center'});x.focus();x.select();window.__p32Ime=[];for(const type of ['compositionstart','compositionupdate','compositionend','input','keydown'])x.addEventListener(type,v=>{if(window.__p32Ime.length<1000)window.__p32Ime.push({type,trusted:v.isTrusted,key:v.key??null,code:v.code??null,keyCode:v.keyCode??null,composing:v.isComposing??null,data:v.data??null,inputType:v.inputType??null,value:x.value,focused:document.hasFocus()&&document.activeElement===x});});})()");
    console.log("P32 MANUAL IME READY: 输入 实验，组合期间按 Enter，再 Tab；90秒");
    let ok=false;for(let i=0;i<900;i++){if(await js(input+".value==='实验'&&document.activeElement!=="+input)){ok=true;break;}await new Promise(r=>setTimeout(r,100));}
    e.ime=await js("window.__p32Ime");assert(ok,"manual IME did not complete");assert(e.ime.some(v=>v.type==="compositionstart"&&v.trusted&&v.focused));assert(e.ime.some(v=>v.type==="input"&&v.trusted&&v.inputType==="insertCompositionText"&&v.value==="实验"));assert(e.ime.some(v=>v.type==="keydown"&&v.trusted&&v.key==="Tab"));
    e.imeCompositionEnterObserved=e.ime.some(v=>v.type==="keydown"&&v.trusted&&(v.key==="Enter"||v.code==="Enter"||v.keyCode===13)&&v.composing);assert(e.imeCompositionEnterObserved,"real composition Enter not captured");assert.equal(await js(panel+".querySelectorAll('article').length"),2);assert.equal(await js(panel+".innerText.includes('实验 · A')"),false);
    await button("收录完整比较");await wait(()=>js(panel+".innerText.includes('实验 · A')"),"manual name retained");e.osImeTested=true;e.imeNoAccidentalAction=true;await shot("manual-ime","[data-testid=pipeline-panel]","p32-");
  }
  if(!process.argv.includes("--p32-manual-ime")){const history=path.resolve("examples/phase32-reference/PP09.llmlab"),before=await fs.readFile(history,"utf8"),copy=path.join(dir,"phase32-history-copy.llmlab");await dialog("打开",history);await status("idle");await open();await wait(()=>js(panel+".innerText.includes('PP05 慢链路')"),"two saved histories");assert.equal(await js(panel+".innerText.includes('consistent')"),false);const reviews="Array.from("+panel+".querySelectorAll('button')).filter(x=>x.textContent.trim()==='独立重算')";assert.equal(await js(reviews+".length"),2);await js("void "+reviews+"[0].click()");await wait(()=>js(panel+".innerText.includes('consistent')"),"first history");await js("void "+reviews+"[1].click()");await wait(()=>js(panel+".innerText.includes('consistent')"),"second history");assert.equal(await js(q('[data-testid=pipeline-panel] [aria-label="H1→H2 B/步"]')+".value"),"256");await dialog("保存 / 另存为",copy);const copied=JSON.parse(await readNativeSave(copy,"two-history native v12"));assert.equal(copied.pipeline.records.length,2);assert.deepEqual(copied.pipeline.records.map(r=>r.expected.map(x=>x.end)),[[68,50],[130,97]]);assert.equal(await fs.readFile(history,"utf8"),before);e.checks.push("two histories from native v12; both manually recomputed; current slow direction retained; original unchanged");}
  e.pass=true;console.log("Phase 32 native PASS",e.first,e.second,e.osImeTested);
 }finally{await fs.writeFile(path.join(out,"p32-native-"+e.first+".json"),JSON.stringify(e,null,2));}
};
