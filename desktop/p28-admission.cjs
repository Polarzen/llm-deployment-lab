// Test-only build. Substitute only the initial reference workspace, never the scheduling logic.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const dir = path.resolve("dist/p28-admission");
async function build() {
  await require("esbuild").build({
    entryPoints: ["desktop/renderer.tsx"], bundle:true, platform:"browser", format:"iife",
    loader:{".llmplan":"text",".llmlab":"text"}, jsx:"automatic", target:"chrome130",
    outfile:path.join(dir,"renderer.js"), define:{"process.env.NODE_ENV":'"production"'},
    plugins:[{name:"admission-scenarios",setup(b){
      b.onResolve({filter:/reference-workspace\.ts$/},a=>a.importer.endsWith("renderer.tsx")?
        {path:path.resolve("desktop/p28-admission-fixture.js")}:undefined);
    }}],
  });
  fs.copyFileSync("desktop/index.html",path.join(dir,"index.html"));
}
async function run() {
  const {app,BrowserWindow,ipcMain,session}=require("electron");
  app.setPath("userData",fs.mkdtempSync(path.join(require("node:os").tmpdir(),"p28-admission-")));
  app.disableHardwareAcceleration();
  await app.whenReady();
  const isolated=session.fromPartition("p28-admission");
  isolated.enableNetworkEmulation({offline:true});
  isolated.webRequest.onBeforeRequest((d,cb)=>cb({cancel:!d.url.startsWith("file:")}));
  const win=new BrowserWindow({show:false,focusable:false,skipTaskbar:true,width:1380,height:900,
    webPreferences:{session:isolated,sandbox:true,contextIsolation:true,nodeIntegration:false,
      backgroundThrottling:false,preload:path.resolve("desktop/preload.cjs")}});
  let focused=false;
  win.on("focus",()=>{focused=true;});
  ipcMain.on("project:scheduling-dirty",(event)=>{event.returnValue=event.sender===win.webContents;});
  const js=x=>win.webContents.executeJavaScript(x);
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  const panel="document.querySelector('[data-testid=request-scheduling]')";
  const results=[];
  for(const [scenario,pattern] of Object.entries({
    partial:/llama\.cpp.*31\/32/,residual:/engine.*g1.*residual/,busy:/idle/,
    unsupported:/llama\.cpp.*vLLM/,empty:/已应用的部署/
  })){
    await win.loadFile(path.join(dir,"index.html"),{query:{scenario}});
    if(!win.isVisible())win.showInactive();
    for(let i=0;i<100 && !(await js("Boolean("+panel+")"));i++) await sleep(50);
    await js(panel+".querySelector('summary').click()");
    await sleep(200);
    const state=await js(`(()=>{const p=${panel};return {
      reason:p.querySelector('[role=status]')?.textContent,
      blocked:p.querySelector('[data-testid=schedule-compare]').disabled,
      recovery:p.querySelector('[data-testid=schedule-locate-deployment]').textContent,
      visible:p.getClientRects().length>0
    }})()`);
    console.log(scenario,state);
    assert.match(state.reason,pattern);
    assert(state.blocked&&state.visible&&win.isVisible()&&!focused&&!win.isFocusable());
    await js(panel+".querySelector('[data-testid=schedule-locate-deployment]').click()");
    await sleep(250);
    assert(await js("Boolean(document.querySelector('[name=engine]')?.getClientRects().length)"));
    assert(!focused);
    assert(await js("window.admissionLedgerUnchanged()"));
    results.push({scenario,...state,deploymentVisible:true,workspaceUnchanged:true});
    fs.writeFileSync(path.join(dir,"results.json"),JSON.stringify({sha:process.env.P28_SHA,
      fixture:"initial workspace via dispatch",focused,results},null,2));
  }
  app.exit(0);
}
if(process.versions.electron)run().catch(e=>{console.error(e);require("electron").app.exit(1)});
else build().catch(e=>{console.error(e);process.exitCode=1});
