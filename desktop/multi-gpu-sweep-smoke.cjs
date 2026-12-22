const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const os=require("node:os");
const {app,dialog,screen}=require("electron");
const {start}=require("./main.cjs");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function main(){
 app.setPath("userData",fs.mkdtempSync(path.join(os.tmpdir(),"p29-ui-")));
 app.commandLine.appendSwitch("disable-renderer-backgrounding");app.disableHardwareAcceleration();
 const win=await start({offline:true}),wc=win.webContents;
 const js=s=>wc.executeJavaScript(s);
 const q=s=>"document.querySelector("+JSON.stringify(s)+")";
 const panel="[data-testid=multi-gpu-sweep-panel]";
 const result="[data-testid=multi-gpu-sweep-result]";
 const name=(s,root="document")=>"Array.from("+root+".querySelectorAll('button')).find(e=>!e.disabled&&e.getClientRects().length&&e.textContent.trim()==="+JSON.stringify(s)+")";
 async function wait(expr,label=expr){
   for(let i=0;i<200;i++){if(await js("Boolean("+expr+")"))return;await sleep(30)}
   throw Error("Timeout: "+label);
 }
 async function click(expr){await wait(expr);await js("void ("+expr+").click()");await sleep(40)}
 const button=(s,root)=>click(name(s,root));
 const directory=path.resolve("dist/desktop-smoke");fs.mkdirSync(directory,{recursive:true});
 const evidence={sha:process.env.P29_SHA||process.env.GITHUB_SHA||null,process:process.pid,actions:[],windows:[],nativeDialogs:false};
 async function field(label,value){
   const input=q('[aria-label="'+label+'"]');
   await wait(input);
   await js("(()=>{const e="+input+";Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,"+JSON.stringify(value)+");e.dispatchEvent(new Event('input',{bubbles:true}));})()");
 }
 const fixture=f=>path.resolve("dist/phase29/"+f);
 async function openProject(file){
   dialog.showOpenDialog=async()=>({canceled:false,filePaths:[fixture(file)]});
   await button("工程");await button("打开");
   await wait(q("[aria-controls=workbench-files]")+".getAttribute('aria-busy')==='false'");
 }
 async function openSweep(){
   await button("实验工具");await button("批量实验 · Simulation");
   await button("多 GPU 方案对比");await wait(q(panel)+".getClientRects().length");
 }
 async function loadPlan(file){
   dialog.showOpenDialog=async()=>({canceled:false,filePaths:[fixture(file)]});
   await button("导入多卡计划");await wait(q("[data-testid=multi-gpu-sweep-message]")+".innerText.includes('已导入')");
   await button("预览多卡批次");await wait(q("[data-testid=multi-gpu-sweep-preview]"));
 }
 async function run(){
   await button("运行多卡批量实验");
   await wait(q(result)+"&&"+q(result)+".innerText.includes('complete')","complete grid");
 }
 async function capture(label,w,h,z){
   win.setSize(w,h);wc.setZoomFactor(z);await sleep(200);
   const bounds=win.getSize();assert.deepEqual(bounds,[w,h]);
   const overflow=await js("document.documentElement.scrollWidth>document.documentElement.clientWidth");
   assert.equal(overflow,false,"root overflow "+label);
   const image=await wc.capturePage();assert(!image.isEmpty());
   fs.writeFileSync(path.join(directory,"p29-"+label+".png"),image.toPNG());
   evidence.windows.push({label,bounds,zoom:wc.getZoomFactor(),systemScale:screen.getDisplayMatching(win.getBounds()).scaleFactor,overflow});
 }
 await wait(q(".react-flow__node"));
 await openProject("b01.llmlab");await openSweep();await loadPlan("b01.llmplan");await run();
 assert.match(await js(q(result)+".innerText"),/全部 12 · 通过 8 · 失败 4/);
 await field("最低上下文","8192");await field("最低并发","2");
 await wait(q(result)+".innerText.includes('显示 3/12')");
 const left=JSON.stringify([8192,2,17,15]),right=JSON.stringify([8192,2,20,12]);
 const row=key=>"Array.from("+q(result)+".querySelectorAll('tr[data-coordinate]')).find(r=>r.dataset.coordinate==="+JSON.stringify(key)+")";
 await click(name("左",row(left)));await click(name("右",row(right)));
 await wait(q("[data-testid=multi-gpu-comparison]")+".innerText.includes('951,326,592')");
 await click(row(right)+".querySelector('th button')");
 for(const [w,h,z] of [[1380,900,1],[1040,760,1],[1040,760,1.25],[960,680,1]])await capture("b01-"+w+"-"+z,w,h,z);
 await button("交换左右");await wait(q("[data-testid=multi-gpu-comparison]")+".innerText.includes('-951,326,592')");
 await button("定位设备");
 await wait(q("#located")+"&&"+q("#back-origin"),"device location");
 await click(q("#back-origin"));await wait(q(panel)+".getClientRects().length","return to coordinate");
 const saved=path.join(directory,"p29-ui-report.json");
 dialog.showSaveDialog=async()=>({canceled:false,filePath:saved});
 await button("导出多卡 JSON 报告");await wait(q("[data-testid=multi-gpu-sweep-message]")+".innerText.includes('已导出')");
 const report=JSON.parse(fs.readFileSync(saved,"utf8"));assert.equal(report.version,5);assert.equal(report.stats.total,12);
 evidence.actions.push({case:"B01",ready:report.stats.ready,failed:report.stats.failed,filter:3,export:report.stats.total,location:true});
 // A genuinely editable same-scene point must confirm and remain idle.
 await button("应用方案预览");await wait(q("[aria-label=应用多卡方案确认]"));
 await button("取消应用");assert.equal(await js("Boolean("+q("[aria-label=应用多卡方案确认]")+")"),false);
 await button("应用方案预览");await button("确认应用");
 await wait(q("[data-testid=simulation-status]")+".textContent==='idle'");
 await button("返回工作区");await button("Run");await wait(q("[data-testid=simulation-status]")+".textContent==='ready'");
 await button("Stop");await wait(q("[data-testid=simulation-status]")+".textContent==='idle'");
 evidence.actions.push({case:"B08",applied:true,manualRun:true,released:true});
 await openProject("b05.llmlab");await openSweep();await loadPlan("b05.llmplan");await run();
 assert.match(await js(q(result)+".innerText"),/全部 2 · 通过 1 · 失败 1/);
 evidence.actions.push({case:"B05",text:await js(q(result)+".innerText.slice(0,700)")});
 await button("返回工作区");
 await button("实验工具");await button("报告复核 · Simulation");
 dialog.showOpenDialog=async()=>({canceled:false,filePaths:[fixture("b09-left.json")]});
 await click(q("[data-testid=open-left]"));await wait(q("[data-testid=review-left]")+".innerText.includes('v5')");
 dialog.showOpenDialog=async()=>({canceled:false,filePaths:[fixture("b09-right.json")]});
 await click(q("[data-testid=open-right]"));await wait(q("[data-testid=multi-gpu-review-alignment]")+".innerText.includes('共同坐标 2')");
 assert.match(await js(q("[data-testid=multi-gpu-review-alignment]")+".innerText"),/并集 4/);
 await button("交换左右");await button("预览 JSON 摘要");
 const summary=path.join(directory,"p29-ui-comparison.json");dialog.showSaveDialog=async()=>({canceled:false,filePath:summary});
 await button("另存 json");await wait(q("[data-testid=review-message]")+".innerText.includes('已保存')");
 assert.equal(JSON.parse(fs.readFileSync(summary,"utf8")).version,3);
 evidence.actions.push({case:"B09",common:2,union:4,summary:true});
 await button("返回工作区");
 await openProject("b04-four.llmlab");await openSweep();await loadPlan("large.llmplan");await run();
 assert.match(await js(q(result)+".innerText"),/全部 64/);
 await capture("four-64-960",960,680,1);
 evidence.actions.push({case:"B04/large",rows:64});
 fs.writeFileSync(path.join(directory,"p29-ui.json"),JSON.stringify(evidence,null,2));
 console.log("Phase 29 Electron UI PASS");
}
main().then(()=>app.exit(0),error=>{console.error(error);app.exit(1)});
