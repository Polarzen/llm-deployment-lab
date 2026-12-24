const assert=require("node:assert/strict"),path=require("node:path"),fs=require("node:fs/promises");
module.exports=async({js,button,dialog,status,wait,shot,dir,out,readNativeSave,restart,getPid,cdp,key})=>{
 const e={sha:process.env.P31_SHA||process.env.GITHUB_SHA||null,first:getPid(),nativeDialogs:true,osImeTested:false,checks:[],keyboard:[]};
 const q=s=>"document.querySelector("+JSON.stringify(s)+")",panel=q("[data-testid=cluster-panel]"),named=(s,scope=panel)=>"Array.from("+scope+".querySelectorAll('button')).find(x=>!x.disabled&&x.getClientRects().length&&x.textContent.trim()==="+JSON.stringify(s)+")";
 const source=path.resolve("examples/phase30-reference/history-v10.llmlab"),original=await fs.readFile(source,"utf8"),saved=path.join(dir,"phase31-native.llmlab"),cancelled=path.join(dir,"phase31-cancelled.llmlab");
 async function open(){await button("实验工具");await button("集群调度 · Simulation");await wait(()=>js(panel+"?.getClientRects().length"),"cluster panel");}
 async function go(expr,label,reverse=false,press="Space"){
  await wait(()=>js("Boolean("+expr+")"),label);
  for(let n=0;n<360;n++){
   if(await js("document.activeElement===("+expr+")")){e.keyboard.push({label,tabs:n,reverse,press});if(press)await key(press);await new Promise(r=>setTimeout(r,70));return;}
   await key("Tab",reverse?8:0);
  }throw new Error("keyboard unreachable "+label);
 }
 async function select(expr,value){await js("(()=>{const x="+expr+";Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(x,"+JSON.stringify(value)+");x.dispatchEvent(new Event('change',{bubbles:true}));})()");}
 async function focus(){await cdp("Page.bringToFront");await cdp("Emulation.setFocusEmulationEnabled",{enabled:true});}
 async function run(){await button("运行四策略比较");await wait(()=>js(panel+".querySelectorAll('article').length===4"),"four columns");}
 try{
  await dialog("打开",source);await status("idle");await open();await focus();
  await go(named("从当前空闲场景创建节点"),"从当前场景创建节点");await wait(()=>js(panel+".innerText.includes('节点 H1')"),"source H1");
  await go(named("复制"),"复制第二节点");await wait(()=>js(panel+".innerText.includes('节点 H2')"),"copy H2");
  await go(named("新增单向链路"),"新增方向");
  const direction=q('[aria-label="方向起点"]');await go(direction,"方向键编辑起点",false,null);const originalDirection=await js(direction+".value");await key("ArrowDown");await key("ArrowUp");assert.equal(await js(direction+".value"),originalDirection);e.checks.push("direction ArrowDown/ArrowUp keyboard round trip");
  await go(named("复制至反向"),"反向方向",true);
  await go(named("添加离线"),"添加离线");
  await go(named("删除故障"),"删除离线",true,"Enter");
  await select(q('[aria-label="集群参考工程"]'),"C07");await wait(()=>js(panel+".innerText.includes('H3')"),"C07 setup");
  await go(q("[data-testid=cluster-run]"),"键盘运行四策略",false,"Enter");await wait(()=>js(panel+".querySelectorAll('article').length===4"),"four results");
  assert.match(await js(panel+".innerText"),/终态 12/);
  await go(named("保留当前配置"),"保留配置",true,"Enter");
  await go(named("收录完整比较"),"收录记录",false,"Enter");await wait(()=>js(panel+".innerText.includes('集群对照 · A')"),"record retained");
  await shot("native-before","[data-testid=cluster-panel]","p31-");
  await dialog("保存 / 另存为",cancelled,true);assert.equal(await fs.stat(cancelled).then(()=>true,()=>false),false);
  await dialog("保存 / 另存为",saved);const text=await readNativeSave(saved,"cluster v11 file");
  const a=JSON.parse(text);assert.equal(a.schemaVersion,11);assert.equal(a.preClusterSchemaVersion,10);assert.equal(a.cluster.setups.length,1);assert.equal(a.cluster.records.length,1);assert.equal(a.routing.records.length,2);assert.equal(a.scheduling.records.length,1);
  assert.equal(await fs.readFile(source,"utf8"),original);e.checks.push("v11 + old v10/v9/v8; native cancel no file; original unchanged");
  await restart();e.second=getPid();assert.notEqual(e.first,e.second);await dialog("打开",saved);await status("idle");await open();
  assert.equal(await js(panel+".querySelectorAll('article').length"),0);assert.equal(await js(panel+".innerText.includes('consistent')"),false);
  await button("独立重算");await wait(()=>js(panel+".innerText.includes('consistent')"),"recomputed");
  await focus();await go(named("预览载入"),"预览载入",false,"Enter");await wait(()=>js("Boolean("+q("[aria-label=载入集群历史预览]")+")"),"preview dialog");
  await key("Escape");await wait(()=>js("!"+q("[aria-label=载入集群历史预览]")),"escape cancel");
  await go(named("预览载入"),"第二次预览",false,"Enter");await go(named("确认载入"),"确认载入",false,"Enter");await run();
  assert.match(await js(panel+".innerText"),/终态 12/);assert.equal(await fs.readFile(saved,"utf8"),text);await shot("native-reopened","[data-testid=cluster-panel]","p31-");
  e.checks.push("independent process idle; history not auto-verified; recompute, cancel, confirmed reload; saved original unchanged");
  if(process.argv.includes("--p31-manual-ime")){
    const input=q('[aria-label="集群记录名称"]');await focus();await js("(()=>{const x="+input+";x.scrollIntoView({block:'center'});x.focus();x.select();window.__p31Ime=[];for(const type of ['compositionstart','compositionupdate','compositionend','input','keydown'])x.addEventListener(type,v=>{if(window.__p31Ime.length<1000)window.__p31Ime.push({type,trusted:v.isTrusted,key:v.key??null,code:v.code??null,keyCode:v.keyCode??null,composing:v.isComposing??null,data:v.data??null,inputType:v.inputType??null,value:x.value,focused:document.hasFocus()&&document.activeElement===x});});})()");
    console.log("P31 MANUAL IME READY: 输入 实验，组合期间按 Enter，再 Tab；90秒");
    let ok=false;for(let i=0;i<900;i++){if(await js(input+".value==='实验'&&document.activeElement!=="+input)){ok=true;break;}await new Promise(r=>setTimeout(r,100));}
    e.ime=await js("window.__p31Ime");assert(ok,"manual IME did not complete");
    assert(e.ime.some(v=>v.type==="compositionstart"&&v.trusted&&v.focused));assert(e.ime.some(v=>v.type==="input"&&v.trusted&&v.inputType==="insertCompositionText"&&v.value==="实验"));
    assert(e.ime.some(v=>v.type==="keydown"&&v.trusted&&v.key==="Tab"));
    e.imeCompositionEnterObserved=e.ime.some(v=>v.type==="keydown"&&v.trusted&&(v.key==="Enter"||v.code==="Enter"||v.keyCode===13)&&v.composing);
    assert(e.imeCompositionEnterObserved,"real composition Enter not captured");
    assert.equal(await js(panel+".querySelectorAll('article').length"),4);assert.equal(await js(panel+".innerText.includes('实验 · A')"),false);
    await button("收录完整比较");await wait(()=>js(panel+".innerText.includes('实验 · A')"),"manual name retained");e.osImeTested=true;e.imeNoAccidentalAction=true;await shot("manual-ime","[data-testid=cluster-panel]","p31-");
  }
  e.pass=true;console.log("Phase 31 native PASS",e.first,e.second,e.osImeTested);
 }finally{await fs.writeFile(path.join(out,"p31-native-"+e.first+".json"),JSON.stringify(e,null,2));}
};
