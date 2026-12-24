const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {app,dialog,screen}=require("electron"),{start}=require("./main.cjs");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function main(){
 app.setPath("userData",fs.mkdtempSync(path.join(os.tmpdir(),"p32-pipeline-ui-")));app.commandLine.appendSwitch("disable-renderer-backgrounding");app.disableHardwareAcceleration();
 const win=await start({offline:true}),wc=win.webContents,js=s=>wc.executeJavaScript(s);
 const q=s=>"document.querySelector("+JSON.stringify(s)+")",panel=q("[data-testid=pipeline-panel]");
 const button=(s,scope="document")=>"Array.from("+scope+".querySelectorAll('button')).find(e=>!e.disabled&&e.getClientRects().length&&e.textContent.trim()==="+JSON.stringify(s)+")";
 async function wait(expr,label=expr){for(let i=0;i<400;i++){if(await js("Boolean("+expr+")"))return;await sleep(30);}throw Error("Timeout: "+label+" "+await js("document.body.innerText.slice(-2000)"));}
 async function click(expr){await wait(expr);await js("void ("+expr+").click()");await sleep(50);}
 async function select(expr,v){await wait(expr);await js("(()=>{const e="+expr+";Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,"+JSON.stringify(v)+");e.dispatchEvent(new Event('change',{bubbles:true}));})()");await sleep(50);}
 async function input(expr,v){await wait(expr);await js("(()=>{const e="+expr+";e.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,"+JSON.stringify(v)+");e.dispatchEvent(new Event('input',{bubbles:true}));e.blur();})()");await sleep(50);}
 const results=()=>js("Array.from("+panel+".querySelectorAll('article')).map(e=>e.innerText)");
 const ev={sha:process.env.P32_SHA||process.env.GITHUB_SHA||null,pid:process.pid,nativeDialogs:false,osImeTested:false,cases:[],windows:[]},out=path.resolve("dist/desktop-smoke");fs.mkdirSync(out,{recursive:true});
 await wait(q("[aria-controls=workbench-tools]"));await js("void(window.confirm=()=>true)");await click(button("实验工具"));await click(button("集群调度 · Simulation"));
 await select(q('[aria-label="集群参考工程"]'),"C06");await click(q("[data-testid=cluster-run]"));await wait("document.body.innerText.includes('3,705,032,704')");await click(button("从失败配置进入流水线"));await wait(panel+"?.getClientRects().length");await wait(panel+".innerText.includes('复制集群节点')");await click(button("运行双列比较",panel));await wait(panel+".querySelectorAll('article').length===2");ev.cases.push({id:"P32-02",fromC06:true});
 const ref=q('[aria-label="流水线参考工程"]'),run=q("[data-testid=pipeline-run]");
 await select(ref,"PP01");
 for(const [id,ends] of Object.entries({PP01:[34,34],PP02:[68,50],PP03:[136,84],PP04:[68,58],PP05:[130,97],PP06:[34,34],PP07:[82,82],PP10:[8560640,8560640],MAX:[null,null]})){
  await select(ref,id);await click(run);await wait(panel+".querySelectorAll('article').length===2",id);
  const actual=(await results()).map(x=>Number((x.match(/交付 ([\d,]+) · E/)?.[1]||"").replaceAll(",","")));
  if(id!=="MAX")assert.deepEqual(actual,ends,id);ev.cases.push({id,ends:actual});
  if(id==="PP02"){await input(q('[aria-label="观察逻辑步"]'),"20");await click(button("跳转",panel));assert.match((await results())[1],/B₍1₎.*\[16,32\)/);assert.match((await results())[1],/A₍1₎.*\[17,33\)/);}
  if(id==="PP05"){await input(q('[aria-label="观察逻辑步"]'),"40");await click(button("跳转",panel));assert.match((await results())[1],/6,144 B/);}
 }
 await select(ref,"PP08");await click(run);await wait(panel+".querySelectorAll('article').length===2");assert.match((await results())[1],/失败 2/);ev.cases.push({id:"PP08",failure:true});
 await select(ref,"PP02");await click(run);await wait(panel+".querySelectorAll('article').length===2");await click(button("保留当前配置",panel));await click(button("收录完整比较",panel));await wait(panel+".innerText.includes('流水线对照 · A')");
 const file=path.join(out,"p32-ui.llmlab");dialog.showSaveDialog=async()=>({canceled:false,filePath:file});await click(button("工程"));await click(button("保存 / 另存为"));await wait(q("[aria-controls=workbench-files]")+".getAttribute('aria-busy')==='false'");const saved=JSON.parse(fs.readFileSync(file,"utf8"));assert.equal(saved.schemaVersion,12);assert.equal(saved.pipeline.records.length,1);assert.equal(saved.pipeline.setups.length,1);await click(button("独立重算",panel));await wait(panel+".innerText.includes('consistent')");ev.cases.push({id:"PP09",schema:12,bytes:fs.statSync(file).size,recomputed:true});
 await select(ref,"MAX");await js("(()=>{const o=new MutationObserver(()=>{const b=Array.from(document.querySelectorAll('button')).find(x=>x.textContent.trim()==='取消'&&!x.disabled);if(b){o.disconnect();b.click();}});o.observe(document.body,{subtree:true,childList:true,attributes:true});})()");await click(run);await wait(panel+".innerText.includes('本次比较已取消')");assert.deepEqual(await results(),[]);ev.cases.push({id:"P32-24",cancelled:true});
 await click(run);await wait(panel+".querySelectorAll('article').length===2");
 const real=process.argv.includes("--p32-real-scale"),matrix=real?[[1040,760,1]]:[[1380,900,1],[1040,760,1],[1040,760,1.25],[960,680,1]];
 for(const [w,h,z] of matrix){win.setSize(w,h);wc.setZoomFactor(z);await sleep(150);if(real){let target=[w,h];for(let i=0;i<4;i++){const got=win.getSize();if(got[0]<=w&&got[1]<=h&&w-got[0]<=2&&h-got[1]<=2)break;target=[target[0]+w-got[0],target[1]+h-got[1]];win.setSize(...target);await sleep(150);}const got=win.getSize();assert(got[0]<=w&&w-got[0]<=2&&got[1]<=h&&h-got[1]<=2);}else assert.deepEqual(win.getSize(),[w,h]);win.show();win.focus();await sleep(150);
 const overflow=await js("document.documentElement.scrollWidth>document.documentElement.clientWidth");assert.equal(overflow,false);const scale=screen.getDisplayMatching(win.getBounds()).scaleFactor,dpr=await js("window.devicePixelRatio");if(real){assert.equal(scale,1.25);assert.equal(dpr,1.25);assert.equal(wc.getZoomFactor(),1);assert(!app.commandLine.hasSwitch("force-device-scale-factor"));}const image=await wc.capturePage();fs.writeFileSync(path.join(out,"p32-"+w+"-"+z+(real?"-real":"")+".png"),image.toPNG());ev.windows.push({target:[w,h],bounds:win.getSize(),zoom:wc.getZoomFactor(),systemScale:scale,dpr,overflow});}
 ev.pass=true;fs.writeFileSync(path.join(out,real?"p32-real-scale.json":"p32-pipeline-ui.json"),JSON.stringify(ev,null,2));console.log(JSON.stringify(ev));app.exit(0);
}
main().catch(e=>{console.error(e);app.exit(1);});
