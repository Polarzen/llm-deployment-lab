const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const os=require("node:os");
const {app,dialog,screen}=require("electron");
const {start}=require("./main.cjs");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function main(){
 app.setPath("userData",fs.mkdtempSync(path.join(os.tmpdir(),"p30-routing-ui-")));
 app.commandLine.appendSwitch("disable-renderer-backgrounding");app.disableHardwareAcceleration();
 const win=await start({offline:true}),wc=win.webContents;
 const js=s=>wc.executeJavaScript(s);
 const q=s=>"document.querySelector("+JSON.stringify(s)+")";
 const panel="[data-testid=routing-panel]";
 const name=(s,root="document")=>"Array.from("+root+".querySelectorAll('button')).find(e=>!e.disabled&&e.getClientRects().length&&e.textContent.trim()==="+JSON.stringify(s)+")";
 async function wait(expr,label=expr){for(let i=0;i<250;i++){if(await js("Boolean("+expr+")"))return;await sleep(30);}throw Error("Timeout: "+label+" status="+await js("document.body.innerText.slice(-1400)"));}
 async function click(expr){await wait(expr);await js("void ("+expr+").click()");await sleep(45);}
 const button=(s,root)=>click(name(s,root));
 const out=path.resolve("dist/desktop-smoke");fs.mkdirSync(out,{recursive:true});
 const requireRealScale=process.argv.includes("--p30-real-scale");
 const forced=app.commandLine.hasSwitch("force-device-scale-factor")?app.commandLine.getSwitchValue("force-device-scale-factor"):null;
 if(requireRealScale){assert.equal(forced,null,"real DPI test must not force the device scale");assert.equal(screen.getDisplayMatching(win.getBounds()).scaleFactor,1.25,"Windows display must actually be set to 125%");}
 const evidence={sha:process.env.GITHUB_SHA||process.env.P30_SHA||null,pid:process.pid,nativeDialogs:false,osImeTested:false,forcedDeviceScale:forced,requireRealScale,windows:[],cases:[]};
 const fixture=kind=>path.resolve("dist/phase30/"+kind+".llmlab");
 async function openProject(file){dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});await button("工程");await button("打开");await wait(q("[aria-controls=workbench-files]")+".getAttribute('aria-busy')==='false'");}
 async function openRouting(){await button("实验工具");await button("多实例路由 · Simulation");await wait(q(panel)+"?.getClientRects().length");}
 async function select(expr,value){await wait(expr);await js("(()=>{const e="+expr+";Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,"+JSON.stringify(value)+");e.dispatchEvent(new Event('change',{bubbles:true}));})()");await sleep(35);}
 async function numeric(expr,value){await wait(expr);await js("(()=>{const e="+expr+";Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,"+JSON.stringify(String(value))+");e.dispatchEvent(new Event('input',{bubbles:true}));})()");await sleep(35);}
 const fieldset=i=>"document.querySelectorAll("+JSON.stringify(panel+" fieldset")+")["+i+"]";
 const selectAt=(i,j)=>fieldset(i)+".querySelectorAll('select')["+j+"]";
 const inputAt=(i,j)=>fieldset(i)+".querySelectorAll('input')["+j+"]";
 async function configure(kind){
   const file=fixture(kind);await openProject(file);await openRouting();
   const data=JSON.parse(fs.readFileSync(file.replace(/\.llmlab$/,'.json'),'utf8'));
   for(const [i,r] of data.rows.entries()){
     if(i>0)await button("复制配置",fieldset(0));
     await select(selectAt(i,0),r.engineDeviceId);await select(selectAt(i,1),r.modelDeviceId);
     await select(selectAt(i,2),r.model);await select(selectAt(i,3),r.engine);
     await numeric(inputAt(i,0),r.context);await numeric(inputAt(i,1),r.parallel);
     for(let j=0;j<r.shards.length;j++){await select(selectAt(i,4+j),r.shards[j].deviceId);await numeric(inputAt(i,2+j),r.shards[j].layers);}
   }
 }
 async function run(){await click(q("[data-testid=routing-run]"));await wait(q("[data-testid=routing-round-robin]"),"routing result");}
 const totals=async()=>Promise.all(["round-robin","least-requests","resource-aware"].map(k=>js(q("[data-testid=routing-"+k+"]")+".dataset.wait")));
 async function snap(label,w,h,z){
   win.setSize(w,h);wc.setZoomFactor(z);await sleep(150);
   if(requireRealScale){
     // Win32 rounds its physical frame to integral pixels at fractional DPI.
     // Adjust the request to keep the measured DIP envelope no larger than the target.
     let requested=[w,h];
     for(let i=0;i<4;i++){const actual=win.getSize();if(actual[0]<=w&&actual[1]<=h&&w-actual[0]<=2&&h-actual[1]<=2)break;requested=[requested[0]+w-actual[0],requested[1]+h-actual[1]];win.setSize(...requested);await sleep(150);}
     const [aw,ah]=win.getSize(),[minW,minH]=win.getMinimumSize();
     // At the application's minimum only, Win32 can clamp the frame up by 2 DIP.
     // The required 960x680@100% remains checked exactly in the normal matrix.
     const minEnvelope=w===960&&h===680&&minW>=960&&minH>=680&&minW<=962&&minH<=682;
     assert(aw<=w+(minEnvelope?2:0)&&ah<=h+(minEnvelope?2:0)&&w-aw<=2&&h-ah<=2,"actual DPI window must fit the target DIP envelope: "+aw+"x"+ah);
   }else assert.deepEqual(win.getSize(),[w,h]);
   const overflow=await js("document.documentElement.scrollWidth>document.documentElement.clientWidth");
   assert.equal(overflow,false);let captureError=null;try{win.show();win.focus();await sleep(250);const image=await wc.capturePage();assert(!image.isEmpty());fs.writeFileSync(path.join(out,"p30-"+label+".png"),image.toPNG());}catch(e){captureError=String(e);}
   const systemScale=screen.getDisplayMatching(win.getBounds()).scaleFactor;
   if(requireRealScale){assert.equal(systemScale,1.25);assert.equal(wc.getZoomFactor(),1);assert.equal(await js("window.devicePixelRatio"),1.25);}
   evidence.windows.push({label,targetBounds:[w,h],bounds:win.getSize(),zoom:wc.getZoomFactor(),systemScale,devicePixelRatio:await js("window.devicePixelRatio"),overflow,captureError});
 }
 await wait(q(".react-flow__node"));await js("void(window.confirm=()=>true)");
 await configure("dual");
 const invalidRequest=q('[aria-label="请求 2 inputTokens"]'),runButton=q("[data-testid=routing-run]");
 await numeric(invalidRequest,"1.5");
 await js(runButton+".focus()");await click(runButton);
 await wait(q(panel)+".innerText.includes('十进制安全整数')","P30-29 invalid request rejected");
 assert.equal(await js("Boolean("+q("[data-testid=routing-round-robin]")+")"),false);
 assert.equal(await js(invalidRequest+".getAttribute('aria-invalid')"),"true","invalid field must be marked");
 await wait("document.activeElement===("+invalidRequest+")","P30-29 exact invalid request focus");
 await numeric(invalidRequest,"1");await run();assert.deepEqual(await totals(),["0","0","0"]);
 evidence.cases.push({case:"P30-29",invalidRequestRejected:true,exactFieldFocus:true,recovered:true});
 const stepInput=q('[aria-label="路由绝对步"]');
 for(const invalid of ["0.5","-1","99999","1e0"]){await numeric(stepInput,invalid);assert.equal(await js(stepInput+".value"),"0","illegal logical step "+invalid+" must not change observation");assert.match(await js(q(panel)+".innerText"),/逻辑步必须是/);}assert.deepEqual(await totals(),["0","0","0"]);
 await numeric(stepInput,"1");assert.equal(await js(stepInput+".value"),"1");
 await button("初始");assert.equal(await js(stepInput+".value"),"0");
 evidence.cases.push({case:"P30-22-step",fractionRejected:true,integerAccepted:true,resultsUnchanged:true});
 // Synthetic DOM regression for the exact physical Enter shape observed in Windows IME.
 // This verifies propagation and application state, not OS input method behavior.
 const recordInput="Array.from("+q(panel)+".querySelectorAll('input')).find(e=>e.parentElement?.textContent.includes('记录名称'))";
 const imeGuard=await js("(()=>{const e="+recordInput+";e.focus();let leaked=0;const listener=()=>leaked++;document.addEventListener('keydown',listener);const before="+q(panel)+".innerText.match(/已保存路由历史（\\d+\\/4）/)?.[0];e.dispatchEvent(new KeyboardEvent('keydown',{key:'Process',code:'Enter',keyCode:229,isComposing:true,bubbles:true,cancelable:true}));document.removeEventListener('keydown',listener);return {leaked,before,after:"+q(panel)+".innerText.match(/已保存路由历史（\\d+\\/4）/)?.[0],result:!!"+q("[data-testid=routing-resource-aware]")+",requests:"+q(panel+" tbody")+".rows.length};})()");
 assert.equal(imeGuard.leaked,0);assert.equal(imeGuard.before,imeGuard.after);assert.equal(imeGuard.result,true);assert.equal(imeGuard.requests,5);
 evidence.cases.push({case:"P30-29-IME-GUARD",syntheticDom:true,processEnterBubblingBlocked:true,recordsAndRequestsUnchanged:true});
 assert.match(await js(q("[data-testid=routing-resource-aware]")+".innerText"),/Y|replica-1/);
 for(const [w,h,z] of (requireRealScale?[[1380,900,1],[1040,760,1],[960,680,1]]:[[1380,900,1],[1040,760,1],[1040,760,1.25],[960,680,1]]))await snap("R01-"+w+"-"+z,w,h,z);
 evidence.cases.push({case:"R01",waits:await totals()});
 await button("gpu",q(panel));await wait(q("#back-origin"));await click(q("#back-origin"));await wait(q(panel)+"?.getClientRects().length");assert.deepEqual(await totals(),["0","0","0"]);evidence.cases.push({case:"P30-21",cardRoundTrip:true});
 await button("R02");await run();assert.deepEqual(await totals(),["0","0","2"]);evidence.cases.push({case:"R02",waits:await totals()});
 const resource=q("[data-testid=routing-resource-aware]"),filter=q('[aria-label="请求筛选"]');
 const counts=()=>js("Array.from(document.querySelectorAll('.routing-side')).map(e=>e.querySelector('tbody').rows.length)");
 await select(filter,"waiting");const filtered=await counts();assert(filtered[0]>0&&filtered[0]<4&&filtered.every(n=>n===filtered[0]));await select(filter,"all");assert.deepEqual(await counts(),[4,4,4]);
 const queue=resource+".querySelector('[data-routing-queue]')";await wait(queue,"R02 active queue");const queueId=await js(queue+".dataset.routingQueue");await click(queue);assert(await js(resource+".innerText.includes("+JSON.stringify(queueId+" 详情")+")"));
 const inst=resource+".querySelector('[data-routing-instance]')";await click(inst);assert(await js(resource+".dataset.currentOrder!==undefined"));
 const peak=resource+".querySelector('[data-routing-card-event]')";const peakLabel=await js(peak+".textContent");await click(peak);assert.equal(await js(resource+".dataset.currentStep"),peakLabel.match(/t=(\d+)/)[1]);assert.equal(await js(resource+".dataset.currentOrder"),peakLabel.match(/#(\d+)/)[1]);assert.match(await js(resource+".innerText"),/权重.*B/);assert.deepEqual(await totals(),["0","0","2"]);
 evidence.cases.push({case:"P30-21-detail",queueLocator:true,instanceLocator:true,cardEventLocator:true,filterAligned:true,resultsUnchanged:true});
 await select(selectAt(0,3),"vllm");await button("R06");await run();assert.match(await js(q("[data-testid=routing-round-robin]")+".innerText"),/479,232 B/);evidence.cases.push({case:"R06",alignedShortage:479232});
 await button("返回工作区",q(panel));await configure("mixed");await button("R03");await run();assert.deepEqual(await totals(),["2","2","2"]);evidence.cases.push({case:"R03",waits:await totals()});
 await button("返回工作区",q(panel));await configure("shared");await button("R04");await run();assert.match(await js(q("[data-testid=routing-round-robin]")+".innerText"),/17,179,869,184/);evidence.cases.push({case:"R04",peak:17179869184});
 await button("返回工作区",q(panel));await configure("shared-pressure");await button("R04");await run();assert.deepEqual(await totals(),["2","2","2"]);await button("B",q("[data-testid=routing-round-robin]"));assert.match(await js(q("[data-testid=routing-round-robin]")+".innerText"),/缺 1 B/);evidence.cases.push({case:"R04-1B",waits:await totals()});
 await button("返回工作区",q(panel));await configure("shared-blocked");await button("R04");await click(q("[data-testid=routing-run]"));await wait(q(panel)+".innerText.includes('共同驻留预检 阻断')");assert.match(await js(q(panel)+".innerText"),/7,410,065,408/);assert.equal(await js("Boolean("+q("[data-testid=routing-round-robin]")+")"),false);evidence.cases.push({case:"R04-blocked",noPartial:true});
 await button("返回工作区",q(panel));await configure("overlap");await button("R05");await run();assert.deepEqual(await totals(),["2","2","2"]);assert.match(await js(q("[data-testid=routing-round-robin]")+".innerText"),/8,589,934,59/);
 const longName="多实例共享资源故障重派策略对照".repeat(5).slice(0,64);await numeric(q('[aria-label="记录名称"]'),longName);await button("收录当前比较");assert.match(await js(q(panel)+".innerText"),/历史（1\/4）/);assert(await js(q(panel)+".innerText.includes("+JSON.stringify(longName)+")"));assert.equal(await js("document.documentElement.scrollWidth>document.documentElement.clientWidth"),false);evidence.cases.push({case:"P30-29-long-name",length:longName.length,archived:true,noOverflow:true});
 // A controlled picker selection of a fixture directory forces a genuine IPC/filesystem write failure.
 const blocked=path.join(app.getPath("userData"),"blocked.llmlab");fs.mkdirSync(blocked);
 const marker=path.join(blocked,"original.txt");fs.writeFileSync(marker,"synthetic original data");
 const beforeResult=await totals(),originalSource=fs.readFileSync(fixture("overlap"),"utf8");
 assert(await js("Boolean("+q("[data-testid=scheduling-dirty]")+")"));
 dialog.showSaveDialog=async()=>({canceled:false,filePath:blocked});await button("工程");await button("保存 / 另存为");
 await wait(q("[aria-controls=workbench-files]")+".getAttribute('aria-busy')==='false' && "+q(".workbench-announcement")+"?.textContent.includes('previous file was not replaced')","controlled save error");
 assert.equal(fs.readFileSync(marker,"utf8"),"synthetic original data");
 assert.equal(fs.readFileSync(fixture("overlap"),"utf8"),originalSource);
 assert(await js("Boolean("+q("[data-testid=scheduling-dirty]")+")"));assert((await js(q(panel)+".innerText")).includes("历史（1/4）"));
 assert.deepEqual(await totals(),beforeResult);evidence.cases.push({case:"P30-25",controlledWriteFailure:true,originalPreserved:true,dirtyPreserved:true,comparisonPreserved:true});
 const save=path.join(out,"p30-ui-record.llmlab");dialog.showSaveDialog=async()=>({canceled:false,filePath:save});await button("工程");await button("保存 / 另存为");
 await wait(q("[aria-controls=workbench-files]")+".getAttribute('aria-busy')==='false'");const raw=JSON.parse(fs.readFileSync(save,"utf8"));assert.equal(raw.schemaVersion,10);assert.equal(raw.routing.records.length,1);assert.equal(raw.routing.records[0].name,longName);
 await button("返回工作区",q(panel));await openProject(save);await openRouting();await button("独立复算");await wait(q(panel)+".innerText.includes('一致 · 差异 0')");evidence.cases.push({case:"R09",opened:true,version:10,differences:0});
 await button("预览载入当前草稿");await button("取消",q("[aria-label='载入路由记录']"));await button("预览载入当前草稿");await button("确认载入草稿");await run();assert.deepEqual(await totals(),["2","2","2"]);evidence.cases.push({case:"R05",waits:await totals(),reloaded:true});
 await button("返回工作区",q(panel));await configure("fault");await button("R07");await run();assert.deepEqual(await totals(),["5","5","5"]);assert.match(await js(q("[data-testid=routing-round-robin]")+".innerText"),/尝试 4 · 重派 1 · 中断 1 · 交付 7 · 丢弃 2/);
 await select(filter,"retried");assert.deepEqual(await counts(),[1,1,1]);await select(filter,"all");evidence.cases.push({case:"R07",waits:await totals(),retriedFilter:true});
 await button("R08");await run();assert.match(await js(q("[data-testid=routing-round-robin]")+".innerText"),/完成 1 · 拒绝 1 · 失败 1/);await select(filter,"rejected");assert.deepEqual(await counts(),[1,1,1]);await select(filter,"failed");assert.deepEqual(await counts(),[1,1,1]);await select(filter,"all");evidence.cases.push({case:"R08",failed:1,rejected:1,rejectedFilter:true,failedFilter:true});
 await button("返回工作区",q(panel));await configure("four");await button("R10");await run();assert.equal(await js(q(panel+" tbody")+".querySelectorAll('tr').length"),32);
 await snap("R10-small",960,680,1);evidence.cases.push({case:"R10",requests:32,instances:4});
 await js("(()=>{const o=new MutationObserver(()=>{const b=Array.from(document.querySelectorAll('button')).find(x=>x.textContent.trim()==='停止计算'&&!x.disabled);if(b){o.disconnect();b.click();}});o.observe(document.body,{subtree:true,childList:true,attributes:true});})()");await click(q("[data-testid=routing-run]"));await wait(q(panel)+".innerText.includes('比较已取消')");assert.equal(await js("Boolean("+q("[data-testid=routing-round-robin]")+")"),false);evidence.cases.push({case:"P30-23",cancelNoPartial:true});
 fs.writeFileSync(path.join(out,"p30-routing-ui.json"),JSON.stringify(evidence,null,2));
 console.log(JSON.stringify(evidence));win.destroy();app.exit(evidence.windows.some(w=>w.captureError)?1:0);
}
main().catch(e=>{console.error(e);app.exit(1);});