const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { mkdtempSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { app, screen } = require("electron");
const { start } = require("./main.cjs");
const { execFileSync } = require("node:child_process");
const { once } = require("node:events");
const before = process.argv.includes("--baseline");
const restart = process.argv.includes("--workbench-restart");
const stamp = before ? "baseline" : restart ? "restart" : "current";
const out = path.resolve("dist/desktop-smoke");
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function main() {
  app.setPath("userData", mkdtempSync(path.join(tmpdir(), "llmlab-p25-")));
  app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
  app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
  app.disableHardwareAcceleration();
  await fs.mkdir(out, {recursive:true});
  const win = await start({offline:true});
  const wc = win.webContents;
  const evalPage = expression => wc.executeJavaScript(expression);
  const q = selector => "document.querySelector("+JSON.stringify(selector)+")";
  const button = caption => "Array.from(document.querySelectorAll('button')).find(b=>!b.disabled&&b.getClientRects().length&&b.textContent.trim()==="+JSON.stringify(caption)+")";
  const until = async (expression,label) => {
    for(let attempt=0;attempt<220;attempt++){
      if(await evalPage("Boolean("+expression+")"))return;
      await pause(30);
    }
    throw new Error("Window state not reached: "+label);
  };
  const key = (keyCode,modifiers=[]) => {
    for (const type of ["keyDown","keyUp"]) wc.sendInputEvent({type,keyCode,modifiers});
  };
  const tabTo = async (expression,label) => {
    for(let step=0;step<400;step++){
      if(await evalPage("document.activeElement==="+expression))return step;
      key("Tab");
      await pause(6);
    }
    throw new Error("Cannot reach by Tab: "+label);
  };
  const press = async (expression, label) => {const tabs=await tabTo(expression,label);key("Space");return tabs;};
  const mouse = async (expression,label) => {
    const point=await evalPage(`(()=>{const el=${expression};if(!el)return null;const r=el.getBoundingClientRect();const x=r.left+r.width/2,y=r.top+r.height/2;return el.contains(document.elementFromPoint(x,y))?{x,y}:null})()`);
    assert(point,"real pointer hit target: "+label);
    const {x,y}=Object.fromEntries(Object.entries(point).map(([key,val])=>[key,Math.round(val*wc.getZoomFactor())]));
    wc.sendInputEvent({type:"mouseMove",x,y});
    for(const type of ["mouseDown","mouseUp"])wc.sendInputEvent({type,x,y,button:"left",clickCount:1});
  };
  const selectText = async (expression,label,value) => {await tabTo(expression,label);key("A",["control"]);await wc.insertText(value);await until(expression+"?.value==="+JSON.stringify(value),label);};
  const apply = '\u5e94\u7528\u90e8\u7f72';
  const state = q('[data-testid="simulation-status"]');
  const status = name => until(state+"?.textContent.includes("+JSON.stringify(name)+")",name);
  const evidence = async name => {
    const observation=await evalPage(`(()=>{
      const rect=selector=>{const el=document.querySelector(selector);return el?.getBoundingClientRect().toJSON()??null};
      const surface=rect('.layout');
      const hit=selector=>{const el=document.querySelector(selector);if(!el?.getClientRects().length)return false;
        const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
        return r.width>0&&r.height>0&&x>=0&&x<innerWidth&&y>=0&&y<innerHeight&&el.contains(document.elementFromPoint(x,y))};
      return {viewport:[innerWidth,innerHeight],documentWidth:document.documentElement.scrollWidth,
        topCssPx:surface?.top,topRatio:surface?.top/innerHeight,canvas:rect('.canvas'),
        failureAtFirstPaint:hit('#workbench-failure'),deviceAtFirstPaint:hit('#workbench-failure-device'),evidenceAtFirstPaint:hit('#workbench-failure-evidence'),
        failureText:document.querySelector('#workbench-failure')?.textContent??null,
        active:document.activeElement?.id||document.activeElement?.name||document.activeElement?.textContent.trim().slice(0,60),
        diagnostic:document.querySelector('#outcome')?.innerText??null};
    })()`);
    await fs.writeFile(path.join(out,"p25-"+stamp+"-"+name+".png"),(await wc.capturePage()).toPNG());
    return observation;
  };
  async function accessibility(){
    const declared=new Map([["工程","expanded"],["实验工具","expanded"],["设备","pressed"],["部署","pressed"],["诊断","pressed"],["资源","pressed"]]);
    const d=wc.debugger, wasAttached=d.isAttached();
    if(!wasAttached)d.attach();
    let nodes;
    try{({nodes}=await d.sendCommand("Accessibility.getFullAXTree"));}
    finally{if(!wasAttached)d.detach();}
    const ax={};
    for(const [name,state] of declared){
      const n=nodes.find(n=>!n.ignored&&n.role?.value==="button"&&n.name?.value===name);
      assert(n,"AX role and accessible name: "+name);
      const p=n.properties.find(p=>p.name===state);
      assert(p,name+" AX "+state);
      ax[name]=String(p.value.value);
    }
    assert.equal(ax["部署"],"true");
    assert.equal(ax["工程"],"false");
    const contrast=await evalPage("("+(()=>{
      const luminance=c=>c.match(/[\d.]+/g).slice(0,3).map(Number).map(x=>{x/=255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4;}).reduce((r,x,i)=>r+x*[.2126,.7152,.0722][i],0);
      const ratio=(a,b)=>{const values=[luminance(a),luminance(b)].sort((a,b)=>b-a);return (values[0]+.05)/(values[1]+.05)};
      const colors=s=>getComputedStyle(document.querySelector(s));
      const nav=colors("[aria-controls=workbench-device]"), adjacent=colors(".workbench-sections");
      const us=colors("[aria-controls=workbench-deploy]"), fg=colors(".workbench-applied small"), bg=colors(".workbench-toolbar");
      return {buttonText:ratio(nav.color,nav.backgroundColor), selectedText:ratio(us.color,us.backgroundColor),summaryText:ratio(fg.color,bg.backgroundColor),boundary:ratio(nav.borderTopColor,adjacent.backgroundColor)};
    }).toString()+")()");
    assert(contrast.buttonText>=4.5&&contrast.selectedText>=4.5&&contrast.summaryText>=4.5&&contrast.boundary>=3,JSON.stringify(contrast));
    return {ax,contrast};
  }
  async function splitters(){
    const sections=[[".split-palette","x",1],[".split-inspector","x",-1],[".split-shell","x",1],[".split-foot","y",-1],[".split-scheduling","y",-1]];
    const observed=[];
    const revision=q(".diagnosis")+".dataset.revision";
    const beforeRevision=await evalPage(revision);
    for(const [selector,axis,direction] of sections){
      if(selector===".split-scheduling"){
        await press(q("[data-testid=request-scheduling] > summary"),"open scheduling splitter");
        await until(q("[data-testid=request-scheduling]")+".open","scheduling expanded");
      }
      const control=q(selector), label=selector;
      const dimension="(()=>{const e="+control+";const p=document.getElementById(e.getAttribute('aria-controls'));return p.getBoundingClientRect()."+(axis==="x"?"width":"height")+";})()";
      await tabTo(control,label);
      const original=await evalPage(dimension);
      key("Home");await until(dimension+"<"+original,label+" minimum");
      const min=await evalPage(dimension);
      const grow=axis==="x"?(direction===1?"Right":"Left"):(direction===1?"Down":"Up");
      key(grow);await until(dimension+">"+min,label+" small increment");
      const small=await evalPage(dimension);
      key(grow,["shift"]);await until(dimension+">"+small,label+" large increment");
      const large=await evalPage(dimension);
      assert(large-small>small-min,label+" Shift increment larger");
      key("End");await until(dimension+">"+large,label+" maximum");
      const max=await evalPage(dimension);
      const hit=()=>evalPage("(()=>{const e="+control+",r=e.getBoundingClientRect(),x=Math.floor(r.left+r.width/2),y=Math.floor(r.top+r.height/2);return e.contains(document.elementFromPoint(x,y))?{x,y}:null;})()");
      const point=await hit();assert(point,label+" pointer can hit handle");
      wc.sendInputEvent({type:"mouseMove",...point});
      wc.sendInputEvent({type:"mouseDown",...point,button:"left",clickCount:1});
      const moved={...point,[axis]:point[axis]-direction*30};
      wc.sendInputEvent({type:"mouseMove",...moved,buttons:["left"]});
      wc.sendInputEvent({type:"mouseUp",...moved,button:"left",clickCount:1});
      await until(dimension+"<"+max,label+" real pointer drag");
      const dragged=await evalPage(dimension);
      const reset=await hit();assert(reset,label+" reset hit");
      for(const clickCount of [1,2])for(const type of ["mouseDown","mouseUp"])wc.sendInputEvent({type,...reset,button:"left",clickCount});
      await until("Math.abs("+dimension+"-"+original+")<2",label+" double-click reset");
      observed.push({label,original,min,small,large,max,dragged,reset:await evalPage(dimension)});
    }
    await press(q("[data-testid=request-scheduling] > summary"),"collapse scheduling splitter");
    await until("!"+q("[data-testid=request-scheduling]")+".open","scheduling collapsed");
    assert.equal(await evalPage(revision),beforeRevision);
    return observed;
  }
  const cases=[];
  try{
    for(const [w,h,zoom,limit] of [[1380,900,1,.18],[1040,760,1,.22],[1040,760,1.25,.25],[960,680,1,null]]){
      win.setSize(w,h); wc.setZoomFactor(zoom); const reloaded=once(wc,"did-finish-load");wc.reload();await reloaded;
      await until(q('[name=context]')+"?.value==='4096'","default deployment");
      await until("Math.abs(innerWidth-"+win.getContentSize()[0]/zoom+")<=2","viewport settled");
      win.focus();wc.focus();
      const tag=w+"x"+h+"-"+Math.round(zoom*100);
      const initial=await evidence(tag+"-default");
      const pathCounts={};
      if(!before){
        pathCounts.openDeployment=await press(q('[aria-controls="workbench-deploy"]'),"deployment tab");
        if(zoom===1.25)pathCounts.accessibility=await accessibility();
        if(limit!==null)assert(initial.topRatio<=limit,JSON.stringify({tag,top:initial.topRatio,limit}));
        assert(initial.documentWidth<=initial.viewport[0],"default root overflow");
      }
      const field=q("[name=context]");
      pathCounts.editContext=await tabTo(field,"context");
      key("A",["control"]);await wc.insertText("8192");
      await until(field+"?.value==='8192'","context draft");
      const draft=await evidence(tag+"-draft");
      if(!before){
        await press(q('[aria-controls="workbench-resources"]'),"resources");
        assert.equal(await evalPage(field+".value"),"8192");
        await press(q('[aria-controls="workbench-deploy"]'),"return to deployment");
        assert.equal(await evalPage(field+".value"),"8192");
        assert.match(await evalPage(q(".workbench-applied")+"?.textContent"),/4096.*8192/);
        await press(button("Run"),"run with unapplied draft");
        await status("ready");
        assert.equal(await evalPage(q("#deployment-ledger")+".dataset.gpuAllocated"),"8536870912");
        await press(button("Stop"),"stop without applying draft");
        await status("idle");
        assert.equal(await evalPage(field+".value"),"8192");
      }
      pathCounts.apply=await press(button(apply),apply);
      pathCounts.run=await tabTo(button("Run"),"Run");key("Space");await status("failed");
      const failed=await evidence(tag+"-failed");
      assert.match(failed.diagnostic??"",/483,807,232/);
      const result={dip:win.getSize(),content:win.getContentSize(),scale:screen.getDisplayMatching(win.getBounds()).scaleFactor,zoom,limit,pathCounts,initial,draft,failed};
      cases.push(result);
      if(!before&&!restart&&w===1380)result.splitters=await splitters();
      if(!before&&limit===null){
        for(const id of ["device","deploy","diagnosis","resources"]){
          const control=q('[aria-controls="workbench-'+id+'"]');
          await press(control,id+" at minimum window");
          await until(control+"?.getAttribute('aria-pressed')==='true'",id+" selected");
          const hiddenLive=await evalPage("Array.from(document.querySelectorAll('[data-workbench-section][hidden]')).every(p=>p.inert&&!p.getClientRects().length)");
          assert(hiddenLive,"hidden regions cannot be operated");
        }
        const tool=q('[aria-controls="workbench-tools"]');
        await press(tool,"open independent tools menu");
        await until(tool+"?.getAttribute('aria-expanded')==='true'","tool menu opened");
        key("Tab"); key("Escape");
        await until(tool+"?.getAttribute('aria-expanded')==='false' && document.activeElement==="+tool,"Escape restores menu focus");
        await press(tool,"show independent tools");
        await press(q("#open-adapter"),"open the adjustment tool");
        await until(q("#close-adapter"),"independent tool open");
        await press(q("#close-adapter"),"return to production workbench");
        await until("document.activeElement==="+tool,"close tool restores visible entry");
        result.minimum={allRegions:true,escape:true,returnFromTool:true};
      }
      if(!before&&limit!==null){
        assert.equal(failed.active,"Run","terminal updates must leave Run focus");
        assert(failed.failureAtFirstPaint&&failed.deviceAtFirstPaint&&failed.evidenceAtFirstPaint,"failure summary, location and evidence must be immediately operable");
        assert.match(failed.failureText??"",/483,807,232 B/);
        if(w===1380){
          const summary="Array.from(document.querySelectorAll('.workbench-run button')).find(b=>b.textContent.includes('\u5f53\u524d\u8bca\u65ad'))";
          await mouse(summary,"visible current diagnosis");
          await until(q("#workbench-diagnosis:not([hidden])"),"visible diagnosis");
        }else await press(q('[aria-controls="workbench-diagnosis"]'),"diagnosis");
        await press(q("#compare-repair"),"compare repair");
        await press(q('[data-repair-option="gpuLayers"]'),"GPU layer repair");
        await selectText(q("#repair-layers"),"GPU layers","30");
        const severity=q('[data-testid="timeline"] select[aria-label="\u4e25\u91cd\u6027"]');
        await tabTo(severity,"severity filter");key("End");
        await until(severity+"?.value==='\u9519\u8bef'","error-only filter");
        await press(q("#inspect-event"),"check evidence");
        await until(q("#hidden-event")+"?.textContent.includes('#5')","check #5 hidden by filter");
        await evidence(tag+"-hidden-event");
        await press(q("#hidden-event"),"explicitly lift event filter");
        await until(q('[data-current-event="5"]'),"selected check #5");
        const viewBefore=await evalPage(q(".react-flow__viewport")+".style.transform");
        const gpuId=await evalPage(q(".react-flow__node:has([data-role=gpu])")+".dataset.id");
        const hostId=await evalPage(q(".react-flow__node:has([data-role=host])")+".dataset.id");
        await press(q("#event-locate"),"locate GPU");
        await until(q('#workbench-device:not([hidden]) #located[data-selected]'),"visible GPU");
        const device=await evalPage(q("#located")+".dataset.selected");
        assert.equal(device,gpuId);
        assert.equal(await evalPage("Array.from(document.querySelectorAll('.located-edge')).some(e=>e.dataset.relation==='CONTAINS'&&e.dataset.from==="+JSON.stringify(hostId)+"&&e.dataset.to==="+JSON.stringify(gpuId)+")"),true);
        await evidence(tag+"-located");
        await press(q("#back-origin"),"back to check");
        await until("document.activeElement==="+q("#event-locate"),"returned to selected event");
        await until(q(".react-flow__viewport")+".style.transform==="+JSON.stringify(viewBefore),"restored topology viewport");
        await press(q("#back-event"),"back to diagnosis");
        await until("document.activeElement==="+q("#inspect-event"),"returned to diagnosis origin");
        assert.equal(await evalPage(q("#repair-layers")+".value"),"30");
        await evidence(tag+"-returned");
        await press(q('[aria-controls="workbench-deploy"]'),"edit illegal draft");
        await selectText(field,"illegal equivalent context","0x2000");
        await press(q('[aria-controls="workbench-diagnosis"]'),"verify repair conflict");
        assert.equal(await evalPage(q("#repair-review")+"?.disabled"),true);
        await press(q('[aria-controls="workbench-deploy"]'),"review preserved draft");
        assert.equal(await evalPage(field+".value"),"0x2000");
        await selectText(field,"restore valid context text","8192");
        await press(q('[aria-controls="workbench-diagnosis"]'),"resume valid repair");
        await press(q("#repair-review"),"review GPU repair");
        await press(q("#repair-confirm"),"confirm GPU repair");
        await status("ready");
        assert.equal(await evalPage(q("#deployment-ledger")+".dataset.gpuAllocated"),"8506632960");
        await press(q("#repair-runtime-ledger"),"show actual ledger");
        await until("document.activeElement==="+q("#deployment-ledger"),"actual ledger opens in resource pane");
        await press(button("返回本次修复"),"return from actual ledger");
        await until("document.activeElement==="+q("#repair-runtime-ledger"),"repair source restored");
        await press(button("Stop"),"stop model");
        await press(q("#restore-repair"),"request restore");
        await press(q("#confirm-restore-repair"),"restore the original configuration");
        await status("idle");
        assert.match(await evalPage(q(".workbench-applied")+"?.textContent"),/32/);
        await press(button("Run"),"rerun original configuration");
        await status("failed");
        assert.match(await evalPage(q("#outcome")+"?.textContent"),/483,807,232/);
        result.repair={device,gpuBytes:8506632960,restored:true,originalFailure:true};
        if(w===1380&&!restart){
          await press(button("Reset"),"isolate Shell continuity test"); await status("idle");
          const revision=q(".diagnosis")+".dataset.revision", revisionBefore=Number(await evalPage(revision));
          const shell=q(".xterm-helper-textarea");
          const type=line=>{for(const char of line)wc.sendInputEvent({type:"char",keyCode:char})};
          await tabTo(shell,"terminal input");type("config set context ");
          key("Tab");await until("document.activeElement!=="+shell,"keyboard can leave xterm");
          await tabTo(q("[aria-controls=workbench-resources]"),"resources while command is partial");key("Space");
          await tabTo(shell,"resume terminal input");type("4097");key("Return");
          await until(revision+"==="+JSON.stringify(String(revisionBefore+1)),"one Shell commit");
          await until(q(".workbench-applied")+"?.textContent.includes('4097')","complete Shell command applies 4097");
          key("Up");
          await evidence(tag+"-shell-continuity");
          assert.equal(Number(await evalPage(revision)),revisionBefore+1,"navigation and history recall write nothing");
          result.shell={tabExits:true,resumed:true,revisionDelta:1,appliedContext:4097};
          await press(q('[aria-controls="workbench-deploy"]'),"set asynchronous test case");
          await selectText(field,"failing configuration for focus check","8192");
          await press(button(apply),apply);
          await press(button("Run"),"begin busy focus check");
          await tabTo(shell,"continue typing in Shell while simulation runs");
          await status("running"); type("hel");
          await status("failed");
          assert.equal(await evalPage("document.activeElement==="+shell),true,"terminal update cannot steal Shell focus");
          await evidence(tag+"-shell-focus-on-failure");
          result.shell.focusSurvivesTerminal=true;
          const navBefore=await evalPage(revision);
          const tool=q('[aria-controls="workbench-tools"]');
          const tools=[
            ["批量实验",'[data-testid="toggle-sweep"]','[data-testid="sweep-panel"]:not([hidden])',button("返回工作区")],
            ["报告复核",'[data-testid="toggle-review"]','[data-testid="report-review"]',button("返回工作区")],
            ["采样实验室",'[data-testid="toggle-sampling"]','[data-testid="sampling-page"]',q('[data-testid="sampling-exit"]')],
            ["微调资源","#open-adapter","#adapter-panel",q("#close-adapter")],
          ];
          const mousePaths=[];
          for(const [name,entry,panel,exit] of tools){
            await mouse(tool,"open tools: "+name);
            await until(tool+"?.getAttribute('aria-expanded')==='true'","tools menu: "+name);
            await mouse(q(entry),"select tool: "+name);
            await until(q(panel)+"?.getClientRects().length","visible tool: "+name);
            if(name==="批量实验"){
              await mouse(tool,"show unavailable sibling tools during batch work");
              for(const [sel,hint] of [['[data-testid="toggle-review"]','tool-review-hint'],['[data-testid="toggle-sampling"]','tool-sampling-hint'],['#open-adapter','tool-adapter-hint']]){
                assert.equal(await evalPage(q(sel)+".disabled"),true);
                assert.equal(await evalPage(q(sel)+".getAttribute('aria-describedby')"),hint);
                assert.match(await evalPage(q('#'+hint)+".innerText"),/请先退出批量实验/);
              }
              await mouse(tool,"hide tool menu to return via batch panel");
            }else assert(await evalPage(q('main.app-review-hidden')+"?.inert"),"independent tool cannot expose background controls: "+name);

            await mouse(exit,"leave tool: "+name);
            await until("!"+q(panel)+"?.getClientRects().length","workbench restored after "+name);
            await until("document.activeElement==="+tool,"focus restored after "+name);
            mousePaths.push({name,in:2,out:1});
          }
          const schedule=q('[data-testid="request-scheduling"]');
          await mouse(schedule+".querySelector('summary')","open request scheduling");
          await until(schedule+".open","visible schedule after one pointer activation");
          await mouse(schedule+".querySelector('summary')","collapse request scheduling");
          await until("!"+schedule+".open","request schedule collapsed");
          assert.equal(await evalPage(revision),navBefore);
          result.mousePaths={tools:mousePaths,scheduling:{in:1,out:1},disabledReasons:true,backgroundInert:true,revisionUnchanged:true};
          // The native file/replacement prompts are separately covered in the production test.
          await evalPage("window.__originalConfirm=window.confirm; window.confirm=()=>true; document.querySelector('.xterm').dataset.previousProject='yes'");
          await press(q('[aria-controls="workbench-files"]'),"file menu before new project");
          await press(button("新建"),"new project with prior partial shell input");
          await status("unconfigured");
          await until(q('.xterm:not([data-previous-project])'),"the shell is recreated for the new workspace");
          await evalPage("window.confirm=window.__originalConfirm; delete window.__originalConfirm");
          await tabTo(shell,"new workspace shell");type("pwd");key("Return");
          try {
            const lines="Array.from(document.querySelectorAll('.xterm-rows > div')).map(e=>e.textContent.trim())";
            await until(lines+".includes('/')","the first new command runs without the previous partial input");
          } catch(error) {
            console.error("Shell rows:",await evalPage(q('.xterm-rows')+"?.textContent??null"));
            throw error;
          }
          result.shell.newProjectClearsInput=true;

        }
      }
    }
    if(restart){
      const original=JSON.parse(await fs.readFile(path.join(out,"phase25-current.json"),"utf8"));
      assert.notEqual(original.pid,process.pid);
      const observable=rows=>rows.map(row=>({zoom:row.zoom,focus:row.failed.active,original:row.failed.diagnostic?.match(/483,807,232/)?.[0],repair:row.repair&&{hasDevice:typeof row.repair.device==="string"&&row.repair.device.length>0,gpuBytes:row.repair.gpuBytes,restored:row.repair.restored,originalFailure:row.repair.originalFailure}}));
      assert.deepEqual(observable(cases),observable(original.cases));
    }
  }finally{
    const sha=execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim();
    await fs.writeFile(path.join(out,"phase25-"+stamp+".json"),JSON.stringify({sha,pid:process.pid,versions:process.versions,windows:require("node:os").release(),cases},null,2)+"\n");
    win.destroy();
  }
}
main().then(()=>app.exit(0),error=>{console.error(error);app.exit(1)});
