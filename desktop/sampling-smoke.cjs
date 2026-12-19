const { revealWorkbenchControl } = require("./workbench-smoke-nav.cjs");
const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");
const {app,dialog}=require("electron");
const {start}=require("./main.cjs");
app.disableHardwareAcceleration();
const restart=process.argv.includes("--sampling-restart");
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const timeout=setTimeout(()=>{console.error("Sampling smoke timed out");app.exit(1);},120000);
async function run(){
  const dir=path.resolve("dist/desktop-smoke");
  await fs.mkdir(dir,{recursive:true});
  const place=await fs.mkdtemp(path.join(dir,"sampling-check-"));
  const win=await start({offline:true}),view=win.webContents;
  const js=s=>view.executeJavaScript(s);
  const q=id=>"document.querySelector("+JSON.stringify("[data-testid="+id+"]")+")";
  const tx=id=>q(id)+"?.textContent";
  async function until(s){for(let i=0;i<100;i++){if(await js("Boolean("+s+")"))return;await sleep(70);}throw Error("Expected DOM state: "+s);}
  async function click(id){const x=q(id);await revealWorkbenchControl(js,view,x);await until(x+"&&!"+x+".disabled");await js(x+".click()");}
  const contains=(id,v)=>until(tx(id)+"?.includes("+JSON.stringify(v)+")");
  async function button(name){
    const e="Array.from(document.querySelectorAll('button')).find(b=>!b.disabled&&b.textContent.trim()==="+JSON.stringify(name)+")";
    await revealWorkbenchControl(js,view,e);
    await until(e);await js(e+".click()");
  }
  async function select(id,value){
    const x=q(id);await until(x);
    await js("(()=>{const x="+x+";x.value="+JSON.stringify(value)+";x.dispatchEvent(new Event('change',{bubbles:true}));})()");
  }
  async function text(id,value){
    const x=q(id);await until(x+"&&!"+x+".disabled");
    await js("(()=>{const x="+x+";x.focus();x.select();})()");
    if(value===""){view.sendInputEvent({type:"keyDown",keyCode:"Backspace"});view.sendInputEvent({type:"keyUp",keyCode:"Backspace"});}
    else await view.insertText(value);
  }
  const attr=(id,name)=>js(q(id)+"?.getAttribute("+JSON.stringify(name)+")");
  async function floating(id,name,value){
    await until("Math.abs(Number("+q(id)+".getAttribute("+JSON.stringify(name)+"))-"+value+")<=1e-12");
    assert(Math.abs(Number(await attr(id,name))-value)<=1e-12);
  }
  const result={};
  const read=async p=>{for(let i=0;i<120;i++){try{return await fs.readFile(p);}catch{await sleep(40);}}throw Error("Expected file.");};
  async function snap(name,id){
    if(id)await js("void "+q(id)+"?.scrollIntoView({block:'start'})");
    await js("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))");
    await sleep(110);
    const image=await view.capturePage();assert(!image.isEmpty());
    await fs.writeFile(path.join(dir,"p7-"+name+".png"),image.toPNG());
  }
  async function keyboard(id,key){
    await js("void "+q(id)+".focus()");
    view.sendInputEvent({type:"keyDown",keyCode:key});view.sendInputEvent({type:"keyUp",keyCode:key});
  }
  const initial=()=>click("sampling-default");
  async function startScene(scene,seed,max){
    await initial();await select("sampling-scenario",scene);
    if(seed!==1000)await text("sampling-shared-seed",String(seed));
    if(max!==12)await text("sampling-shared-max",String(max));
  }
  const by=(side,n)=>q("sampling-point-"+side+"-"+n);
  async function ids(side,n){
    return await js("Array.from({length:"+n+"},(_,i)=>Number(document.querySelector('[data-testid=sampling-point-"+side+"-'+(i+1)+']')?.dataset.id))");
  }
  await until(q("toggle-sampling"));
  if(!restart){
    // Try entry with a blank local workspace and no opened file.
    dialog.showMessageBoxSync=()=>0;
    await js("void (window.confirm=()=>true)");
    await button("新建");
    await contains("simulation-status","unconfigured");
  }
  await click("toggle-sampling");await contains("sampling-page","合成 Token");
  assert(await js("Boolean(document.querySelector('main.app-review-hidden').inert)"));
  // A: use the native slider with the keyboard, followed by text editing and actual sampling.
  await floating("sampling-p-left-0","data-probability",.5);
  await floating("sampling-p-right-0","data-probability",16/22);
  if(!restart){
    await keyboard("sampling-range-right-temperature","Right");
    await until(q("sampling-right-temperature")+".value==='0.51'");
    await text("sampling-right-temperature","1.00");
    await floating("sampling-p-right-0","data-probability",.5);
    await text("sampling-right-temperature","0.50");
  }
  await click("sampling-step");
  await contains("sampling-picked-left","雨");await contains("sampling-picked-right","云");
  const u=2678429223/4294967296;
  await floating("sampling-u-left","data-u",u);await floating("sampling-u-right","data-u",u);
  await floating("sampling-segment-left-0","data-end",.5);
  await floating("sampling-segment-right-0","data-end",16/22);
  result.a={u:Number(await attr("sampling-u-left","data-u")),left:Number(await attr("sampling-segment-left-0","data-end")),right:Number(await attr("sampling-segment-right-0","data-end"))};
  if(!restart){
    await click("sampling-token-0");await contains("sampling-why-left","原始 logit");await contains("sampling-why-right","完整区间");
    const aligned=await js("(()=>{const band="+q("sampling-band-left")+".querySelector('.sampling-band').getBoundingClientRect();const mark="+q("sampling-u-left")+".getBoundingClientRect();return Math.abs((mark.left-band.left)/band.width-"+u+")<0.008;})()");
    assert.equal(aligned,true);await contains("sampling-interval-explained","仅在右侧命中");
    await snap("temperature","sampling-bars");
    await text("sampling-shared-seed","");await until(q("sampling-shared-seed")+".getAttribute('aria-invalid')==='true'");
    assert(await js(q("sampling-step")+".disabled"));
    await contains("sampling-status","已生成 1 步");
    await click("sampling-cancel-draft");await contains("sampling-status","已生成 1 步");
    await text("sampling-right-temperature","2.00");await click("sampling-step");
    await contains("sampling-picked-right","雨");
    // B and C use the exact same general controls.
    await initial();await text("sampling-right-temperature","1.00");
    await text("sampling-left-topP","0.65");await text("sampling-right-topP","0.65");await text("sampling-right-topK","2");
    await floating("sampling-p-left-0","data-probability",2/3);await floating("sampling-p-right-0","data-probability",1);
    await click("sampling-token-1");await contains("sampling-why-right","Top-P 剔除");await snap("kp","sampling-details");
    await startScene("repeat-v1",1000,12);await text("sampling-right-temperature","1.00");await text("sampling-right-penalty","2.00");
    await click("sampling-token-3");await contains("sampling-why-right","-2");await snap("penalty","sampling-details");
    await text("sampling-right-topK","2");await text("sampling-right-topP","0.65");await text("sampling-right-temperature","0.00");
    assert(await js(q("sampling-right-topP")+".disabled"));
    await click("sampling-step");await contains("sampling-picked-right","出发");
    assert.equal((await attr("sampling-u-right","data-u"))??null,null);
    await text("sampling-right-temperature","1.00");assert.equal(await js(q("sampling-right-topP")+".value"),"0.65");
  }
  // D: fixed distribution consumes no main step. Its three exact counts come from independent vectors.
  await initial();await click("sampling-stats");
  await contains("sampling-frozen","N 1000");
  const counts=async()=>Promise.all([0,1,2,3].map(i=>attr("sampling-frequency-left-"+i,"data-count").then(Number)));
  assert.deepEqual(await counts(),[498,236,117,149]);
  result.d=await counts();
  if(!restart){
    await snap("frequency","sampling-observe");
    await select("sampling-n","10000");await contains("sampling-frozen","N 10000");
    assert.equal((await counts()).reduce((a,b)=>a+b,0),10000);
    await select("sampling-n","1000");assert.deepEqual(await counts(),result.d);
    await click("sampling-step");await contains("sampling-picked-left","雨");
  }
  // E: live playback, not a replacement sampler.
  await startScene("story-v1",1500,12);
  await click("sampling-sequence-tab");
  await click("sampling-play");if(!restart){assert(await js(q("sampling-play")+".disabled"));}
  await until(by("left",1));
  if(!restart){
    await click("sampling-pause");
    const t=await js(tx("sampling-status"));
    await sleep(520);assert.equal(await js(tx("sampling-status")),t);
    await click("sampling-history-0");await contains("sampling-status","查看第 0 步");
    await click("sampling-play");
  }
  await contains("sampling-sequence-left","停止：EOS");await contains("sampling-sequence-right","停止：EOS");
  assert.deepEqual(await ids("left",5),[1,3,4,6,7]);assert.deepEqual(await ids("right",5),[0,2,4,6,7]);
  await contains("sampling-differences","首次基础/历史条件差异 2");
  await contains("sampling-sequence-left","小狗追着月亮。");await contains("sampling-sequence-right","小猫看见月亮。");
  result.e={left:await ids("left",5),right:await ids("right",5),stop:"EOS"};
  if(!restart){
    await snap("fork","sampling-sequence-left");
    await click("sampling-point-left-5");await contains("sampling-details","EOS");await snap("eos","sampling-details");
    await startScene("story-v1",1500,3);await click("sampling-sequence-tab");await click("sampling-play");
    await contains("sampling-sequence-left","停止：长度上限");
    await initial();await click("sampling-copy");await click("sampling-step");
    await contains("sampling-picked-left","雨");await contains("sampling-picked-right","雨");
    await click("sampling-swap");await contains("sampling-status","已生成 0 步");
    await keyboard("sampling-exit","Tab");
    await until("document.activeElement!=="+q("sampling-exit"));
    assert(await js("document.activeElement!=="+q("sampling-exit")));
    await click("sampling-distribution-tab");
    win.setContentSize(1040,760);view.setZoomFactor(1.25);
    await until(q("sampling-page")+".scrollWidth<="+q("sampling-page")+".clientWidth+1");
    await keyboard("sampling-step","Tab");
    await until("document.activeElement==="+q("sampling-play"));
    await snap("narrow","sampling-bars");
    view.setZoomFactor(1);
    // Change parameters while playing; timers from the former round cannot advance the new run.
    await initial();await click("sampling-play");await text("sampling-right-temperature","1.20");
    await sleep(540);await contains("sampling-status","已生成 0 步");
    await click("sampling-play");await click("sampling-exit");
    await sleep(500);assert(await js("document.activeElement===document.querySelector(\'[aria-controls=workbench-tools]\')"));
    // Real A/B with historical trace remains byte-identical across entering and returning.
    const fixture=path.resolve("examples/phase2-migration/traced-ab-v2.llmlab");
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[fixture]});
    await button("打开");
    await until("Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='恢复 B')");
    await js("(()=>{const x=document.querySelector('main > header input[type=checkbox]');if(!x.checked)x.click();})()");
    const before=path.join(place,"before.llmlab"),after=path.join(place,"after.llmlab");
    const saves=[before,after];
    dialog.showSaveDialog=async()=>({canceled:false,filePath:saves.shift()});
    await button("保存 / 另存为");const original=await read(before);
    await click("toggle-sampling");await click("sampling-step");await click("sampling-exit");
    await button("保存 / 另存为");
    assert.deepEqual(await read(after),original);
    // The original editor stays mounted; its unsaved text is not erased by entering the lab.
    await js("void ("+q("config-editor")+".open=true)");
    await js("(()=>{const x=document.querySelector('[aria-label=草稿内容]');x.focus();x.select();})()");
    await view.insertText("sampling-isolation-unsaved-draft");
    await until("document.querySelector('[aria-label=草稿内容]').value==='sampling-isolation-unsaved-draft'");
    await click("toggle-sampling");await click("sampling-step");await click("sampling-exit");
    assert.equal(await js("document.querySelector('[aria-label=草稿内容]').value"),"sampling-isolation-unsaved-draft");
    await js("(()=>{const all=Array.from(document.querySelectorAll('button'));all.find(b=>b.textContent.trim()==='Run').click();all.find(b=>b.textContent.trim()==='Pause').click();})()");
    await contains("simulation-status","paused");
    assert.equal(await js(q("toggle-sampling")+".disabled"),true);
  }else await snap("restart","sampling-sequence-left");
  const target=path.join(dir,restart?"phase7-restart.json":"phase7-results.json");
  await fs.writeFile(target,JSON.stringify(result,null,2)+"\n");
  if(restart)assert.deepEqual(await read(target),await read(path.join(dir,"phase7-results.json")));
  win.destroy();console.log(restart?"PHASE7_RESTART_PASS":"PHASE7_DESKTOP_PASS");
}
run().then(()=>{clearTimeout(timeout);app.quit();},e=>{console.error(e);clearTimeout(timeout);app.exit(1);});
