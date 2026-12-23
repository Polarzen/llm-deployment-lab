const assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {app,dialog,screen}=require("electron"),{start}=require("./main.cjs");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function main(){
 app.setPath("userData",fs.mkdtempSync(path.join(os.tmpdir(),"p31-cluster-ui-")));
 app.commandLine.appendSwitch("disable-renderer-backgrounding");app.disableHardwareAcceleration();
 const win=await start({offline:true}),wc=win.webContents,js=s=>wc.executeJavaScript(s);
 const q=s=>"document.querySelector("+JSON.stringify(s)+")",panel=q("[data-testid=cluster-panel]");
 const button=(s,scope="document")=>"Array.from("+scope+".querySelectorAll('button')).find(e=>!e.disabled&&e.getClientRects().length&&e.textContent.trim()==="+JSON.stringify(s)+")";
 async function wait(expr,label=expr){for(let i=0;i<260;i++){if(await js("Boolean("+expr+")"))return;await sleep(30);}throw new Error("Timeout: "+label+" "+await js("document.body.innerText.slice(-1800)"));}
 async function click(expr){await wait(expr);await js("void ("+expr+").click()");await sleep(50);}
 async function select(expr,value){await wait(expr);await js("(()=>{const e="+expr+";Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,"+JSON.stringify(value)+");e.dispatchEvent(new Event('change',{bubbles:true}));})()");await sleep(50);}
 async function input(expr,value){await wait(expr);await js("(()=>{const e="+expr+";e.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,"+JSON.stringify(value)+");e.dispatchEvent(new Event('input',{bubbles:true}));e.blur();})()");await sleep(50);}
 const results=()=>js("Array.from("+panel+".querySelectorAll('article')).map(e=>e.innerText)");
 const ev={sha:process.env.GITHUB_SHA||process.env.P31_SHA||null,pid:process.pid,nativeDialogs:false,osImeTested:false,cases:[],windows:[]};
 const out=path.resolve("dist/desktop-smoke");fs.mkdirSync(out,{recursive:true});
 await wait(q("[aria-controls=workbench-tools]"));await js("void(window.confirm=()=>true)");
 await click(button("实验工具"));await click(button("集群调度 · Simulation"));await wait(panel+"?.getClientRects().length");
 const ref=q('[aria-label="集群参考工程"]'),run=q("[data-testid=cluster-run]");
 await click(button("添加空白节点",panel));await wait(panel+".innerText.includes('搭建标准虚拟主机')");await click(button("搭建标准虚拟主机",panel));await wait(panel+".innerText.includes('gpu-0')");await click(button("复制",panel));await wait(panel+".innerText.includes('编辑/定位 H2')");ev.cases.push({id:"P31-02-blank",blankBuiltThroughWorkspace:true,localCopy:true});
 await select(ref,"C01");await click(button("编辑/定位 H1",panel));const bad=q('[aria-label="gpu-0 容量 B"]');await input(bad,"0x2000");await click(button("编辑/定位 H2",panel));await click(run);await wait(panel+".innerText.includes('尚未正确应用')","blocked hidden node draft");assert.deepEqual(await results(),[]);await wait(bad+"?.value==='0x2000'","invalid raw restored");await input(bad,"8589934592");await click(run);await wait(panel+".querySelectorAll('article').length===4","recovered draft");ev.cases.push({id:"P31-02-draft",hiddenInvalidBlocked:true,rawRetained:true,recovered:true});
 await select(ref,"MAX");await js("(()=>{const o=new MutationObserver(()=>{const b=Array.from(document.querySelectorAll('button')).find(x=>x.textContent.trim()==='取消比较'&&!x.disabled);if(b){o.disconnect();b.click();}});o.observe(document.body,{subtree:true,childList:true,attributes:true});})()");await click(run);await wait(panel+".innerText.includes('比较已取消')","cancel");assert.deepEqual(await results(),[]);ev.cases.push({id:"P31-23",cancelNoPartial:true});
 const expected={C01:[10,10,10,10],C02:[2,2,7,2],C03:[9,9,9,9],C04:[10,10,10,10],C05:[4,4,4,4],C07:[12,12,12,12],C08:[10,10,10,10],C09:[12,12,12,12],C10:[135808,135808,135808,135808],MAX:[4096,4096,4096,4096]};
 for(const [id,ends] of Object.entries(expected)){
  await select(ref,id);await click(run);await wait(panel+".querySelectorAll('article').length===4",id);
  const actual=(await results()).map(x=>Number(x.match(/终态 (\d+)/)?.[1]));
  assert.deepEqual(actual,ends,id);ev.cases.push({id,ends:actual});
  if(id==="C01"){
   const axis=q('[aria-label="逻辑步"]');await input(axis,"7");assert.equal(await js(axis+".value"),"7");assert.match((await results())[0],/当前交付 1.*回传 1/);
   for(const val of ["1.5","-1","1e3","99999"]){await input(axis,val);assert.equal(await js(axis+".value"),"7");}
   ev.cases.push({id:"P31-22",invalidStepRejected:true,validStep:true});
  }
  if(id==="C02"){
   await select(q('[aria-label="主策略列"]'),"resource-aware");await select(q('[aria-label="第二策略列"]'),"network-cost");assert.equal((await results()).length,2);await select(q('[aria-label="主策略列"]'),"all");assert.equal((await results()).length,4);
   await click(button("返回配置",panel));await input(q('[aria-label="H1→H2 B/步"]'),"4");await click(run);await wait(panel+".querySelectorAll('article').length===4","asymmetric rerun");assert.deepEqual((await results()).map(x=>Number(x.match(/终态 (\d+)/)?.[1])),[2,2,8,2]);ev.cases.push({id:"C02-change",twoColumns:true,asymmetricEnd:8});
  }
  if(id==="C03"){
   await input(q('[aria-label="逻辑步"]'),"6");assert.match((await results())[0],/当前交付 0.*计算 0.*返回队列 1.*回传 1/);ev.cases.push({id:"C03-observed",currentDeliveries:0,compute:0,returnQueue:1,returning:1});
  }
  if(id==="C08"){
   await click(button("返回配置",panel));await input(q('[aria-label="离线步"]'),"5");await click(run);await wait(panel+".querySelectorAll('article').length===4","compute fault rerun");assert.deepEqual((await results()).map(x=>Number(x.match(/终态 (\d+)/)?.[1])),[15,15,15,15]);assert.match((await results())[0],/发送 52 B/);ev.cases.push({id:"C08-compute",end:15,sent:52});
  }
  if(id==="C09"){
   await click(button("保留当前配置",panel));const longName="多主机资源调度链路故障交付对照".repeat(6).slice(0,64);await input(q('[aria-label="集群记录名称"]'),longName);await click(button("收录完整比较",panel));await wait(panel+".innerText.includes("+JSON.stringify(longName+" · A")+")");
   const blocked=path.join(app.getPath("userData"),"blocked.llmlab");fs.mkdirSync(blocked);const marker=path.join(blocked,"original.txt");fs.writeFileSync(marker,"synthetic original");const before=await results();dialog.showSaveDialog=async()=>({canceled:false,filePath:blocked});await click(button("工程"));await click(button("保存 / 另存为"));await wait(q("[aria-controls=workbench-files]")+".getAttribute('aria-busy')==='false'&&"+q(".workbench-announcement")+"?.textContent.includes('previous file was not replaced')","controlled save failure");assert.equal(fs.readFileSync(marker,"utf8"),"synthetic original");assert.deepEqual(await results(),before);assert(await js(panel+".innerText.includes("+JSON.stringify(longName+" · A")+")"));ev.cases.push({id:"P31-25-write",originalPreserved:true,comparisonPreserved:true});
   const file=path.join(out,"p31-ui.llmlab");dialog.showSaveDialog=async()=>({canceled:false,filePath:file});
   await click(button("工程"));await click(button("保存 / 另存为"));await wait(q("[aria-controls=workbench-files]")+".getAttribute('aria-busy')==='false'");
   assert(fs.existsSync(file));const saved=JSON.parse(fs.readFileSync(file,"utf8"));assert.equal(saved.schemaVersion,11);assert.equal(saved.cluster.records.length,1);assert.equal(saved.cluster.setups.length,1);assert.equal(saved.cluster.records[0].name,longName);
   await click(button("独立重算",panel));await wait(panel+".innerText.includes('consistent')");ev.cases.push({id:"C09-save",schema:11,bytes:fs.statSync(file).size,recomputed:true,longNameLength:longName.length});
   await click(button("返回配置",panel));const modified=q('[aria-label="H1→H3 B/步"]');await input(modified,"4");await click(button("预览载入",panel));await wait(panel+".querySelector('[role=dialog]')?.innerText.includes('8/1 → 4/1')","preview changed direction");await click(button("取消",panel+".querySelector('[role=dialog]')"));await click(button("预览载入",panel));await click(button("确认载入",panel+".querySelector('[role=dialog]')"));assert.equal(await js(modified+".value"),"4");await click(run);await wait(panel+".querySelectorAll('article').length===4");assert.deepEqual((await results()).map(x=>Number(x.match(/终态 (\d+)/)?.[1])),[14,14,14,14]);ev.cases.push({id:"P31-27",previewChanged:true,retainedCurrentBandwidth:true,newEnd:14});
  }
 }
 await select(ref,"C06");await click(run);await wait(panel+".innerText.includes('3,705,032,704')");assert.deepEqual(await results(),[]);ev.cases.push({id:"C06",blocked:true,shortage:3705032704});
 await select(ref,"MAX");await click(run);await wait(panel+".querySelectorAll('article').length===4");
 const real=process.argv.includes("--p31-real-scale");const matrix=real?[[1040,760,1]]:[[1380,900,1],[1040,760,1],[1040,760,1.25],[960,680,1]];
 for(const [w,h,z] of matrix){
  win.setSize(w,h);wc.setZoomFactor(z);await sleep(200);if(real){let target=[w,h];for(let i=0;i<4;i++){const got=win.getSize();if(got[0]<=w&&got[1]<=h&&w-got[0]<=2&&h-got[1]<=2)break;target=[target[0]+w-got[0],target[1]+h-got[1]];win.setSize(...target);await sleep(150);}const got=win.getSize();assert(got[0]<=w&&w-got[0]<=2&&got[1]<=h&&h-got[1]<=2,"actual 125% DIP envelope "+got);}else assert.deepEqual(win.getSize(),[w,h]);win.show();win.focus();await sleep(150);
  const overflow=await js("document.documentElement.scrollWidth>document.documentElement.clientWidth");assert.equal(overflow,false);
  const scale=screen.getDisplayMatching(win.getBounds()).scaleFactor,dpr=await js("window.devicePixelRatio");
  if(real){assert.equal(scale,1.25);assert.equal(dpr,1.25);assert.equal(wc.getZoomFactor(),1);assert(!app.commandLine.hasSwitch("force-device-scale-factor"));}
  const image=await wc.capturePage();assert(!image.isEmpty());fs.writeFileSync(path.join(out,"p31-"+w+"-"+z+(real?"-real":"")+".png"),image.toPNG());
  ev.windows.push({target:[w,h],bounds:win.getSize(),zoom:wc.getZoomFactor(),systemScale:scale,dpr,overflow});
 }
 await click(button("冻结 A 并复制 B"));await wait(q("[data-testid=scenario-active]")+".textContent.startsWith('B')","scene B");
 await click(button("实验工具"));await click(button("集群调度 · Simulation"));await wait(panel+"?.getClientRects().length");assert.equal((await results()).length,0);await select(ref,"MAX");
 await js("(()=>{const o=new MutationObserver(()=>{const b=Array.from(document.querySelectorAll('button')).find(x=>x.textContent.trim()==='取消比较'&&!x.disabled);const a=Array.from(document.querySelectorAll('button')).find(x=>x.textContent.trim()==='场景 A');if(b&&a){o.disconnect();a.click();}});o.observe(document.body,{subtree:true,childList:true,attributes:true});})()");await click(run);await wait(q("[data-testid=scenario-active]")+".textContent.startsWith('A')","scene switched while running");await click(button("实验工具"));await click(button("集群调度 · Simulation"));await wait(panel+"?.getClientRects().length");assert.equal((await results()).length,0);assert(await js(panel+".innerText.includes('已保留配置和历史')"));ev.cases.push({id:"P31-23-scene",oldAsyncResultDiscarded:true,sceneIsolation:true});
 ev.pass=true;fs.writeFileSync(path.join(out,real?"p31-real-scale.json":"p31-cluster-ui.json"),JSON.stringify(ev,null,2));console.log(JSON.stringify(ev));app.exit(0);
}
main().catch(e=>{console.error(e);app.exit(1);});
