const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");
const delay=ms=>new Promise(r=>setTimeout(r,ms));
module.exports=async({js,button,dialog,status,wait,shot,dir,out,pid,cdp,key})=>{
 const evidence={sha:process.env.P29_SHA||process.env.GITHUB_SHA||null,pid,actions:[],osImeTested:false,ime:[]};
 const q=selector=>"document.querySelector("+JSON.stringify(selector)+")";
 const named=(title,root="document")=>"Array.from("+root+".querySelectorAll('button')).find(e=>!e.disabled&&e.getClientRects().length&&e.textContent.trim()==="+JSON.stringify(title)+")";
 const go=async(expr,label,reverse=false,press="Space")=>{
  await wait(()=>js("Boolean("+expr+")"),label);
  for(let i=0;i<450;i++){
   if(await js("document.activeElement===("+expr+")")){
    evidence.actions.push({label,reverse,tabs:i,press,focusVisible:await js("document.activeElement.matches(':focus-visible')")});
    if(press)await key(press);await delay(80);return;
   }
   await key("Tab",reverse?8:0);
  }
  throw Error("unreachable by keyboard: "+label);
 };
 try{
  await dialog("打开",path.resolve("dist/phase29/b01.llmlab"),false,true);await status("idle");
  await cdp("Page.bringToFront");await cdp("Emulation.setFocusEmulationEnabled",{enabled:true});
  await go(q('[aria-controls="workbench-tools"]'),"工具",false,"Enter");
  await go(q('[data-testid=toggle-sweep]'),"批量实验");
  await go(named("多 GPU 方案对比"),"多卡模式");
  await go(named("读取正式来源"),"读取来源");
  const input=q('[aria-label="多卡上下文候选"]');
  await go(input,"上下文输入",false,null);await key("KeyA",2);
  if(process.argv.includes("--p29-manual-ime")){
   await cdp("Emulation.setFocusEmulationEnabled",{enabled:false});await cdp("Page.bringToFront");await delay(250);
   await js("(()=>{const e="+input+";window.__p29Ime=[];for(const type of ['compositionstart','compositionupdate','compositionend','input','keydown'])e.addEventListener(type,event=>{if(window.__p29Ime.length<100)window.__p29Ime.push({type,trusted:event.isTrusted,key:event.key??null,data:event.data??null,inputType:event.inputType??null,value:e.value,focused:document.hasFocus()&&document.activeElement===e});});})()");
   console.log("P29 MANUAL IME READY: type 实验 in 多卡上下文候选, then Tab");
   let ok=false;
   for(let i=0;i<900;i++){
    if(await js(input+".value==='实验'&&document.activeElement!=="+input)){ok=true;break}
    await delay(100);
   }
   evidence.ime=await js("window.__p29Ime");
   assert(ok,"manual IME did not complete");
   assert(evidence.ime.some(e=>e.type==="compositionstart"&&e.trusted&&e.focused));
   assert(evidence.ime.some(e=>e.type==="input"&&e.trusted&&e.inputType==="insertCompositionText"&&e.value==="实验"));
   assert(evidence.ime.some(e=>e.type==="keydown"&&e.trusted&&e.key==="Tab"));
   evidence.osImeTested=true;
   await cdp("Emulation.setFocusEmulationEnabled",{enabled:true});
   await go(input,"中文返回原输入",true,null);
   await key("KeyA",2);
  }
  for(const digit of "4096")await key(digit);
  assert.equal(await js(input+".value"),"4096");
  await go(named("双卡 12 点示例"),"示例候选",true);
  await go(named("预览多卡批次"),"预览",false,"Enter");
  await go(named("运行多卡批量实验"),"运行");
  await wait(()=>js("document.querySelector('[data-testid=multi-gpu-sweep-result]')?.innerText.includes('全部 12 · 通过 8 · 失败 4')"),"B01 complete");
  const min=q('[aria-label="最低上下文"]');await go(min,"筛选上下文",false,null);
  for(const d of "8192")await key(d);
  const par=q('[aria-label="最低并发"]');await go(par,"筛选并发",false,null);await key("2");
  await wait(()=>js("document.querySelector('[data-testid=multi-gpu-sweep-result]')?.innerText.includes('显示 3/12')"),"filter three");
  const root=q("[data-testid=multi-gpu-sweep-result]");
  const row=layers=>"Array.from("+root+".querySelectorAll('tr[data-coordinate]')).find(e=>e.dataset.coordinate==="+JSON.stringify(JSON.stringify([8192,2,...layers]))+")";
  await go(named("左",row([17,15])),"固定左侧");
  await go(named("右",row([20,12])),"固定右侧");
  await go(row([20,12])+".querySelector('th button')","选择可行坐标",true);
  await go(named("应用方案预览"),"应用预览",false,"Enter");
  await wait(()=>js("document.activeElement?.textContent==='确认应用'"),"confirmation focus");
  await key("Escape");
  await wait(()=>js("document.activeElement?.textContent==='应用方案预览'"),"Escape return focus");
  await go(named("交换左右"),"交换左右");
  const target=path.join(dir,"keyboard-report.json");
  await dialog("导出多卡 JSON 报告",target,false,false,null,()=>go(named("导出多卡 JSON 报告"),"键盘导出",false,"Enter"));
  await wait(()=>js("document.querySelector('[data-testid=multi-gpu-sweep-message]')?.innerText.includes('已导出')"),"keyboard report saved");
  const report=JSON.parse(await fs.readFile(target,"utf8"));assert.equal(report.stats.total,12);
  evidence.pass=true;await shot("keyboard","[data-testid=multi-gpu-sweep-result]","p29-");
  console.log("Phase 29 keyboard PASS",pid,"OS IME",evidence.osImeTested);
 }finally{await fs.writeFile(path.join(out,"p29-keyboard-"+pid+".json"),JSON.stringify(evidence,null,2))}
};
