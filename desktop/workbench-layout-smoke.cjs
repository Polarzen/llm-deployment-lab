const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { mkdtempSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { app, clipboard, screen } = require("electron");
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
  const evalPage = async expression => {
    const program=expression.startsWith("window.")?expression+";return {};":"return {value:("+expression+")};";
    const message=await wc.executeJavaScript("(()=>{try{"+program+"}catch(e){return {error:String(e)}}})()");
    if(message.error)throw new Error(message.error+" in desktop probe: "+expression);
    return message.value;
  };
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
  let navigationTrace=[];
  const tabTo = async (expression,label) => {
    const focus=[];
    for(let step=0;step<400;step++){
      const target=await evalPage("(()=>{const a=document.activeElement;return {reached:a==="+expression+",focus:a?.id||a?.name||a?.getAttribute('aria-label')||a?.textContent.trim().slice(0,48)||a?.tagName};})()");
      focus.push(target.focus);
      if(target.reached){navigationTrace.push({label,method:"keyboard",keys:Array(step).fill("Tab"),focus});return step;}
      key("Tab");
      await pause(6);
    }
    throw new Error("Cannot reach by Tab: "+label);
  };
  const press = async (expression, label) => {const tabs=await tabTo(expression,label);key("Space");navigationTrace.push({label,method:"keyboard",key:"Space",activation:true});return tabs;};
  const mouse = async (expression,label) => {
    let previous=null,point=null;
    // Wait until the canvas is finished fitting/measuring before sending a
    // physical click. During a fit, a valid center moves between frames.
    for(let attempt=0;attempt<120;attempt++){
      const hit=await evalPage(`(()=>{const el=${expression};if(!el)return null;const r=el.getBoundingClientRect();const x=r.left+r.width/2,y=r.top+r.height/2;return el.contains(document.elementFromPoint(x,y))?{x,y}:null})()`);
      if(hit&&previous&&Math.abs(hit.x-previous.x)<0.25&&Math.abs(hit.y-previous.y)<0.25){point=hit;break;}
      previous=hit;await pause(30);
    }
    assert(point,"stable real pointer target: "+label);
    const {x,y}=Object.fromEntries(Object.entries(point).map(([key,val])=>[key,Math.round(val*wc.getZoomFactor())]));
    navigationTrace.push({label,method:"pointer",x,y,activation:true});
    wc.sendInputEvent({type:"mouseMove",x,y});
    for(const type of ["mouseDown","mouseUp"])wc.sendInputEvent({type,x,y,button:"left",clickCount:1});
  };
  const mouseInPane = async (target,label) => {
    for(let i=0;i<15;i++){
      const hit=await evalPage("(()=>{const e="+target+",p=e?.closest('[data-workbench-section]');if(!p)return null;const b=p.getBoundingClientRect(),r=e.getBoundingClientRect();const x=Math.floor(r.left+r.width/2),y=Math.floor(r.top+r.height/2);return {ready:e.contains(document.elementFromPoint(x,y)),x:Math.floor(b.left+b.width/2),y:Math.floor(b.top+b.height/2),deltaY:y<b.top?160:-160};})()");
      if(!hit||hit.ready)break;
      wc.sendInputEvent({type:"mouseWheel",x:hit.x,y:hit.y,deltaY:hit.deltaY});
      navigationTrace.push({label,method:"pointer",wheel:hit.deltaY});
      await pause(85);
    }
    await mouse(target,label);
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
      // sendInputEvent queues events. Observe a trusted press and actual pointer capture
      // before moving, and dispatch the documented left-button modifier while held.
      // Keep the same native drag and size assertion; do not substitute a DOM resize.
      await evalPage("window.__workbenchDragDown=null;window.addEventListener("+JSON.stringify("pointerdown")+",e=>{window.__workbenchDragDown={id:e.pointerId,trusted:e.isTrusted,button:e.button,buttons:e.buttons,target:"+control+"?.contains(e.target)}} ,{once:true,capture:true})");
      wc.sendInputEvent({type:"mouseMove",...point});
      wc.sendInputEvent({type:"mouseDown",...point,button:"left",clickCount:1,modifiers:["leftbuttondown"]});
      const moved={...point,[axis]:point[axis]-direction*30};
      const captured=control+".hasPointerCapture(window.__workbenchDragDown.id)";
      try{
        await until("window.__workbenchDragDown?.trusted===true && window.__workbenchDragDown.target && window.__workbenchDragDown.button===0 && (window.__workbenchDragDown.buttons&1)===1 && "+captured,label+" native press and capture");
        wc.sendInputEvent({type:"mouseMove",...moved,button:"left",modifiers:["leftbuttondown"]});
        await until(dimension+"<"+max,label+" real pointer drag while held");
      }finally{
        wc.sendInputEvent({type:"mouseUp",...moved,button:"left",clickCount:1});
      }
      await until("!("+captured+") && "+dimension+"<"+max,label+" drag persists after release");
      await evalPage("window.__workbenchDragDown=null");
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
  async function checkSectionRoutes(){
    const section=id=>q("#workbench-"+id);
    const toggle=id=>q('[aria-controls="workbench-'+id+'"]');
    const visible=async id=>until(section(id)+" && !"+section(id)+".hidden",id+" visible");
    const go=async id=>{await mouse(toggle(id),"select "+id+" partition");await visible(id);};
    const revision=q(".diagnosis")+".dataset.revision";
    const original=await evalPage(revision);
    const routeMatrix=[];
    const partitions=["device","deploy","diagnosis","resources"];
    for(const [fromIndex,from] of partitions.entries()){
      for(const [toIndex,to] of partitions.entries()){
        if(from===to)continue;
        await go(from);
        await go(to);
        await go(from);
        await until("document.activeElement==="+toggle(from),"pointer start on same source "+from);
        const modifiers=toIndex<fromIndex?["shift"]:[];
        const steps=[],focus=[from];
        for(let i=fromIndex;i!==toIndex;){
          i+=Math.sign(toIndex-fromIndex);
          key("Tab",modifiers);
          steps.push(modifiers.length?"Shift+Tab":"Tab");
          await until("document.activeElement==="+toggle(partitions[i]),"section focus "+partitions[i]);
          focus.push(partitions[i]);
        }
        key("Space");
        await visible(to);
        assert.equal(await evalPage(toggle(to)+".getAttribute('aria-pressed')"),"true");
        assert.equal(await evalPage(section(to)+".querySelector('h2,h3')?.getClientRects().length>0"),true);
        routeMatrix.push({from,to,pointerActivations:1,keyboardActivations:1,keys:[...steps,"Space"],focus});
      }
    }
    await go("device");
    assert.equal(await evalPage(revision),original);
    return routeMatrix;
  }
  async function checkSectionRetention(){
    const section=id=>q("#workbench-"+id);
    const toggle=id=>q('[aria-controls="workbench-'+id+'"]');
    const visible=async id=>until(section(id)+" && !"+section(id)+".hidden",id+" visible");
    const go=async id=>{await mouse(toggle(id),"select "+id+" partition");await visible(id);};
    const scroll=id=>evalPage(section(id)+".scrollTop");
    const draft={
      device:q('#device-config [name="label"]'),
      context:q('[name="context"]'),
      metadata:q('[name="modelJson"]'),
      virtual:q('[aria-label="草稿内容"]'),
      faultId:q('[name="faultId"]'),
      faultParameter:q('[name="faultParameter"]'),
    };
    const values={device:"GPU candidate",context:"0x2000",metadata:'{"model":',virtual:"context=4097",faultId:"draft-pressure",faultParameter:"4096"};
    const geometry={};
    const exerciseScroll=async id=>{
      const el=section(id);
      const point=await evalPage("(()=>{const e="+el+",r=e.getBoundingClientRect(),x=Math.floor(r.left+r.width/2),y=Math.floor(r.top+r.height/2);return e.contains(document.elementFromPoint(x,y))?{x,y}:null})()");
      assert(point,id+" scroll surface is visible");
      if(await scroll(id)===0){
        wc.sendInputEvent({type:"mouseWheel",...point,deltaY:-220});
        await until(el+".scrollTop>0",id+" real pane scroll");
      }
      return scroll(id);
    };
    const open=async selector=>{
      const summary=q(selector+" > summary");
      await tabTo(summary,"reach "+selector);
      await mouse(summary,"open "+selector);
      await until(q(selector)+".open",selector+" expanded");
    };
    const revision=q(".diagnosis")+".dataset.revision";
    const original=await evalPage(revision);
    const firstNode=q(".react-flow__node:has([data-role=gpu])");
    const gpuId=await evalPage(firstNode+".dataset.id");
    await evalPage("window.p25CanvasProbe=[]; for(const event of ['mousedown','mouseup','click'])document.addEventListener(event,e=>{window.p25CanvasProbe.push([event,e.target?.closest('.react-flow__node')?.dataset.id??null,e.clientX,e.clientY]);},{capture:true,once:true});");
    await mouse(firstNode,"select the reference GPU on canvas");
    await until(q("#located")+"?.dataset.selected==="+JSON.stringify(gpuId),"selected reference GPU").catch(async error=>{console.error(JSON.stringify({gpuId,input:navigationTrace.at(-1),events:await evalPage("(window.p25CanvasProbe)"),selection:await evalPage(q("#located")+"?.dataset.selected??null")}));throw error;});
    const bottom=q(".split-foot");
    await tabTo(bottom,"bottom height splitter");
    const oldHeight=await evalPage(q("#workspace-foot")+".getBoundingClientRect().height");
    key("End");
    await until(q("#workspace-foot")+".getBoundingClientRect().height>"+oldHeight,"maximize footer for scroll checks");
    await selectText(draft.device,"device name draft",values.device);
    geometry.device=await exerciseScroll("device");

    await go("deploy");
    await selectText(draft.context,"valid pending deployment","4500");
    const preflight=q('[data-testid="framework-preflight"]');
    await until(preflight+"?.querySelector('details > summary')","valid candidate preview");
    const detailsSummary=preflight+".querySelector('details > summary')";
    await tabTo(detailsSummary,"reach valid candidate details");
    await mouse(detailsSummary,"expand valid candidate");
    await until(preflight+".querySelector('details').open","expanded valid preview");
    const validPreview=await evalPage(preflight+".innerText");
    assert.match(validPreview,/4096\s*→\s*4500/);
    assert.equal(await evalPage(preflight+".querySelectorAll('[data-conflict]').length"),0);
    for(const id of ["diagnosis","resources","device","deploy"])await go(id);
    assert.equal(await evalPage(preflight+".innerText"),validPreview,"valid expanded preview survives section navigation");
    assert.equal(await evalPage(revision),original);

    await go("deploy");
    await selectText(draft.context,"unapplied deployment input",values.context);
    await selectText(draft.metadata,"unsubmitted metadata",values.metadata);
    await open('[data-testid="config-editor"]');
    await selectText(draft.virtual,"unsaved virtual file",values.virtual);
    await until(q('[data-testid="config-editor"]')+"?.dataset.pending==='true'","unwritten virtual draft");
    geometry.deploy=await exerciseScroll("deploy");

    await go("diagnosis");
    await open('[data-testid="fault-panel"]');
    await selectText(draft.faultId,"unstaged fault ID",values.faultId);
    await selectText(draft.faultParameter,"unstaged fault value",values.faultParameter);
    geometry.diagnosis=await exerciseScroll("diagnosis");

    await go("resources");
    await open('[data-testid="phase3-resources"]');
    await tabTo(q('[data-testid="phase3-resources"] [aria-label="K/V 布局"]'),"resource profile setting");
    geometry.resources=await exerciseScroll("resources");
    assert(Object.values(geometry).every(top=>top>0),"all four sections exercised nonzero scroll");
    for(const id of ["device","deploy","diagnosis","resources"]){
      await go(id);
      await until("Math.abs("+section(id)+".scrollTop-"+geometry[id]+")<=1",id+" restores independent scroll offset");
      assert(await evalPage("Array.from(document.querySelectorAll('[data-workbench-section][hidden]')).every(e=>e.inert&&!e.getClientRects().length)"));
    }
    assert.equal(await evalPage(q("#located")+".dataset.selected"),gpuId);
    for(const [field,expected] of Object.entries(values))assert.equal(await evalPage(draft[field]+".value"),expected,field+" survives throughout");
    assert.equal(await evalPage(q('[data-testid="config-editor"]')+".dataset.pending"),"true");
    assert.equal(await evalPage(revision),original,"no navigation commits drafts");
    return {gpuId,geometry,values,revisionUnchanged:true,hiddenInert:true,validPreview};
  }
  async function checkLongText(){
    const realClipboard=process.env.GITHUB_ACTIONS==="true"&&process.env.RUNNER_ENVIRONMENT==="github-hosted";
    const selectAndCopy=async (field,label,value)=>{
      await selectText(field,label,value);
      key("A",["control"]);
      await until("(()=>{const e="+field+";return e.selectionStart===0&&e.selectionEnd===e.value.length;})()",label+" full keyboard selection");
      assert.equal(await evalPage(field+".value"),value);
      if(realClipboard){
        win.focus();wc.focus();
        key("C",["control"]);
        let actual;
        for(let i=0;i<80;i++){
          actual=await clipboard.readText();
          if(actual===value)break;
          await pause(25);
        }
        assert.equal(actual,value,label+" native Windows clipboard");
      }
      return value.length;
    };
    const project=q('[aria-label="项目名称"]');
    const original=await evalPage(project+".value");
    const projectLength=await selectAndCopy(project,"80-character project name","P25-Project-"+"项".repeat(68));
    assert.equal(projectLength,80);
    assert.equal(await evalPage(project+".title"),await evalPage(project+".value"));
    await selectText(project,"restore project name",original);
    const node=q(".react-flow__node:has([data-role=gpu])");
    const id=await evalPage(node+".dataset.id");
    await press(node,"keyboard select canvas GPU");
    await until(q("#located")+"?.dataset.selected==="+JSON.stringify(id)+" && document.activeElement==="+q("#located"),"keyboard opens the same GPU attributes");
    assert.equal(await evalPage(q('[aria-controls="workbench-device"]')+".getAttribute('aria-pressed')"),"true");
    const name="P25-GPU-"+"卡".repeat(112);
    const device=q('#device-config [name="label"]');
    const deviceLength=await selectAndCopy(device,"120-character device name",name);
    assert.equal(deviceLength,120);
    await press(button("应用设备"),"apply exact long device name");
    await until(q('#located .identity button')+"?.getAttribute('aria-label').includes('P25-GP…卡卡卡')","applied long GPU label");
    await tabTo(q('#located .identity button'),"complete GPU identity");
    await mouse(q('#located .identity button'),"show long name and full device ID");
    const full=q('#located .identity-body:not([hidden])');
    await until(full+"?.textContent==="+JSON.stringify("gpu · "+name+" · ID "+id),"display unchanged full GPU identity");
    const layout=await evidence("long-identities");
    assert(layout.documentWidth<=layout.viewport[0],"long identity cannot overflow the page");
    return {projectLength,deviceLength,id,selection:true,nativeClipboard:realClipboard,documentWidth:layout.documentWidth,viewport:layout.viewport};
  }
  const cases=[];
  let completed=false;
  const sha=execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim();
  try{
    for(const [w,h,zoom,limit] of [[1380,900,1,.18],[1040,760,1,.22],[1040,760,1.25,.25],[960,680,1,null]]){
      win.setSize(w,h); wc.setZoomFactor(zoom); const reloaded=once(wc,"did-finish-load");wc.reload();await reloaded;
      await until(q('[name=context]')+"?.value==='4096'","default deployment");
      await until("Math.abs(innerWidth-"+win.getContentSize()[0]/zoom+")<=2","viewport settled");
      win.focus();wc.focus();
      const tag=w+"x"+h+"-"+Math.round(zoom*100);
      await until("document.querySelectorAll('.react-flow__node').length===7 && document.querySelectorAll('.react-flow__edge').length===6","reference canvas painted before the default capture");
      // Reload can resolve before the Windows compositor presents the new renderer.
      await wc.executeJavaScript("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
      let initial;
      for(let attempt=0;attempt<25;attempt++){
        initial=await evidence(tag+"-default");
        if((await fs.stat(path.join(out,"p25-"+stamp+"-"+tag+"-default.png"))).size>25000)break;
        await pause(65);
      }
      assert((await fs.stat(path.join(out,"p25-"+stamp+"-"+tag+"-default.png"))).size>25000,"default screenshot has a presented reference workbench");
      navigationTrace=[];
      const pathCounts={};
      if(!before){
        const initialState=()=>evalPage("(()=>{const find=s=>document.querySelector(s), value=s=>find(s)?.value;\nconst run=[...document.querySelectorAll(\".workbench-run button\")].find(b=>b.textContent.trim()===\"Run\");\nconst r=run.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;\nreturn {project:value('[aria-label=\"项目名称\"]'),scene:find('[data-testid=scenario-active]').textContent.trim(),\nsummary:find('.workbench-applied small').textContent,status:find('[data-testid=simulation-status]').textContent,\nengine:value('[name=engine]'),model:value('[name=model]'),context:value('[name=context]'),parallel:value('[name=parallel]'),\nlayers:value('[name=gpuLayers]'),precision:value('[name=precision]'),nodes:document.querySelectorAll('.react-flow__node').length,\nedges:document.querySelectorAll('.react-flow__edge').length,events:document.querySelectorAll('.events li').length,\nhistory:find('.diagnosis').dataset.count,revision:find('.diagnosis').dataset.revision,gpu:find('#deployment-ledger').dataset.gpuAllocated,capacities:[...find('#deployment-ledger').querySelectorAll(':scope > div')].map(row=>row.textContent),\nrunHit:!run.disabled&&run.contains(document.elementFromPoint(x,y))};})()");
        await until("document.querySelectorAll('.react-flow__edge').length===6","reference topology positioned");
        const observed=await initialState();
        assert.deepEqual([observed.scene,observed.status,observed.engine,observed.context,observed.parallel,observed.layers,observed.precision],["A","idle","llama.cpp","4096","1","32","fp16"]);
        assert.match(observed.summary,/合成 GQA\s*·\s*4B/);
        assert.deepEqual([observed.nodes,observed.edges,observed.events,observed.history,observed.gpu,observed.runHit],[7,6,0,"0","0",true]);
        assert.equal(observed.project,"单机参考实验");
        assert.equal(observed.model,"gqa");
        assert(observed.capacities.some(row=>row.endsWith("0.00 GiB / 8.00 GiB")));
        assert(observed.capacities.some(row=>row.endsWith("0.00 GiB / 16.00 GiB")));
        if(w===1380){
          pathCounts.longText=await checkLongText();
          const clean=once(wc,"did-finish-load");wc.reload();await clean;
          await status("idle");
          await until("document.querySelectorAll('.react-flow__edge').length===6","reference restored after long-text fixture");
        }
        if(w===1380){
          const timeline="Array.from(document.querySelectorAll('.events li button')).map(b=>b.textContent.trim())";
          const gpu=q("#deployment-ledger")+".dataset.gpuAllocated";
          const current=q('[data-testid=scenario-active]')+".textContent.trim()";
          // Observe idle and paused across multiple 260 ms timer intervals.
          await pause(600);
          assert.deepEqual(await initialState(),observed);
          await press(button("Run"),"Run directly from the default reference by keyboard");
          await status("running");
          await status("ready");
          assert.equal(await evalPage(gpu),"8536870912");
          await press(button("Stop"),"stop the keyboard-started reference run");
          await status("idle");
          const firstReset=once(wc,"did-finish-load");wc.reload();await firstReset;
          await status("idle");
          await until("document.querySelectorAll('.react-flow__edge').length===6","fresh baseline after keyboard-only Run");
          assert.deepEqual(await initialState(),observed);
          pathCounts.defaultKeyboardRun={activations:1,actualAllocationBytes:8536870912};
          await mouse(button("Step"),"step from default reference");
          await status("paused");
          const first=await evalPage(timeline);
          assert.equal(first.length,1);
          await pause(600);
          assert.deepEqual(await evalPage(timeline),first,"pause does not dispatch a deferred tick");
          assert.equal(await evalPage(state+".textContent"),"paused");
          assert.equal(await evalPage(gpu),"0");
          await mouse(button("Step"),"step exactly one logical event");
          await until(timeline+".length===2","second event");
          const second=await evalPage(timeline);
          assert.deepEqual(second.slice(0,1),first);
          assert.notEqual(second[0],second[1]);
          await mouse(button("Resume"),"resume single-stepped simulation");
          await status("ready");
          const terminal=await evalPage(timeline);
          assert.deepEqual(terminal.slice(0,2),second);
          assert.equal(new Set(terminal).size,terminal.length);
          assert.equal(await evalPage(gpu),"8536870912");
          await mouse(button("Stop"),"release reference resources");
          await status("idle");
          await until(gpu+"==='0'","stop releases ledger");
          await mouse(button("Run"),"one activation starts the reference");
          await status("running");
          await mouse(button("Pause"),"pause the running reference");
          await status("paused");
          const paused=await evalPage(timeline);
          await pause(600);
          assert.deepEqual(await evalPage(timeline),paused);
          assert.equal(await evalPage(state+".textContent"),"paused");
          await mouse(button("Reset"),"reset the paused reference");
          await status("idle");
          await pause(600);
          assert.deepEqual(await evalPage(timeline),[]);
          assert.equal(await evalPage(gpu),"0");
          assert.equal(await evalPage(current),"A");
          await mouse(button("Run"),"start a new scheduled tick");
          await status("running");
          await mouse(button("Reset"),"invalidate an outstanding tick");
          await status("idle");
          const resetRevision=await evalPage(q(".diagnosis")+".dataset.revision");
          await pause(600);
          assert.equal(await evalPage(q(".diagnosis")+".dataset.revision"),resetRevision);
          assert.deepEqual(await evalPage(timeline),[]);
          assert.equal(await evalPage(gpu),"0");
          pathCounts.runControls={scenario:"A",first,second,paused,terminal,runActivations:1,resetEvents:0,stoppedGpuBytes:0};
          const renewed=once(wc,"did-finish-load");wc.reload();await renewed;await status("idle");
        }
        initial.initialState=observed;
        if(w===1040&&zoom===1){
          pathCounts.sections=await checkSectionRetention();
          const renewed=once(wc,"did-finish-load");wc.reload();await renewed;await status("idle");
          pathCounts.sectionRoutes=await checkSectionRoutes();
          const reset=once(wc,"did-finish-load");wc.reload();await reset;await status("idle");
        }
      }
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
      pathCounts.run=await press(button("Run"),"Run");await status("failed");
      const failed=await evidence(tag+"-failed");
      assert.match(failed.diagnostic??"",/483,807,232/);
      const result={dip:win.getSize(),content:win.getContentSize(),scale:screen.getDisplayMatching(win.getBounds()).scaleFactor,zoom,limit,pathCounts,initial,draft,failed,navigationTrace};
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
        const diagnosisAction=w===1380?mouse:press;
        await diagnosisAction(q("#workbench-failure"),"current diagnosis");
        await until(q("#workbench-diagnosis:not([hidden])"),"visible diagnosis");
        const historyIds="Array.from(document.querySelectorAll('[data-history]')).map(e=>e.dataset.history)";
        const historyBeforeBrowse=await evalPage(historyIds);
        assert.equal(historyBeforeBrowse.length,2);
        await diagnosisAction(q("#compare-repair"),"compare repair");
        await press(q('[data-repair-option="gpuLayers"]'),"GPU layer repair");
        await selectText(q("#repair-layers"),"GPU layers","30");
        const severity=q('[data-testid="timeline"] select[aria-label="\u4e25\u91cd\u6027"]');
        await tabTo(severity,"severity filter");key("End");
        await until(severity+"?.value==='\u9519\u8bef'","error-only filter");
        await (w===1380?mouseInPane:press)(q("#inspect-event"),"check evidence");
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
        // React Flow's edge store commits after the device detail panel mounts.
        const containsGPU="Array.from(document.querySelectorAll('.located-edge')).some(e=>e.dataset.relation==='CONTAINS'&&e.dataset.from==="+JSON.stringify(hostId)+"&&e.dataset.to==="+JSON.stringify(gpuId)+")";
        await until(containsGPU,"highlighted CONTAINS edge for the current host and GPU");
        assert.equal(await evalPage(containsGPU),true);
        await evidence(tag+"-located");
        await press(q("#back-origin"),"back to check");
        await until("document.activeElement==="+q("#event-locate"),"returned to selected event");
        await until(q(".react-flow__viewport")+".style.transform==="+JSON.stringify(viewBefore),"restored topology viewport");
        await press(q("#back-event"),"back to diagnosis");
        await until("document.activeElement==="+q("#inspect-event"),"returned to diagnosis origin");
        assert.equal(await evalPage(q("#repair-layers")+".value"),"30");
        assert.deepEqual(await evalPage(historyIds),historyBeforeBrowse,"event and device inspection cannot replace history");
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
        await (w===1380?mouseInPane:press)(q("#repair-runtime-ledger"),"show actual ledger");
        await until("document.activeElement==="+q("#deployment-ledger"),"actual ledger opens in resource pane");
        await press(button("返回本次修复"),"return from actual ledger");
        await until("document.activeElement==="+q("#repair-runtime-ledger"),"repair source restored");
        const historyAfterRepair=await evalPage(historyIds);
        assert.equal(historyAfterRepair.length,2);
        assert.equal(historyAfterRepair[0],historyBeforeBrowse[1]);
        await press(button("Stop"),"stop model");
        await status("idle");
        assert.deepEqual(await evalPage(historyIds),historyAfterRepair);
        assert.equal(await evalPage(q("#compare-repair")+"===null"),true,"historical failure alone cannot offer repair");
        await press(q("#restore-repair"),"request restore");
        await press(q("#confirm-restore-repair"),"restore the original configuration");
        await status("idle");
        assert.match(await evalPage(q(".workbench-applied")+"?.textContent"),/32/);
        await press(button("Run"),"rerun original configuration");
        await status("failed");
        assert.match(await evalPage(q("#outcome")+"?.textContent"),/483,807,232/);
        const historyAfterRerun=await evalPage(historyIds);
        assert.equal(historyAfterRerun.length,2);
        assert.equal(historyAfterRerun[0],historyAfterRepair[1]);
        assert.notEqual(historyAfterRerun[1],historyAfterRepair[1]);
        result.repair={device,gpuBytes:8506632960,restored:true,originalFailure:true,history:{beforeBrowse:historyBeforeBrowse,afterRepair:historyAfterRepair,afterRerun:historyAfterRerun}};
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
          // Hold only the next reveal callback to deterministically put another
          // real keyboard focus in the same panel before the locator settles.
          await wc.executeJavaScript("("+(()=>{const target=document.querySelector("#workbench-failure");
            target.addEventListener("click",()=>{
              const nextFrame=window.requestAnimationFrame;
              const probe=window.__phase25SamePanel={callback:null};
              window.requestAnimationFrame=function(callback){
                if(!probe.callback){probe.callback=callback;return -1028;}
                return nextFrame.call(window,callback);
              };
              setTimeout(()=>{window.requestAnimationFrame=nextFrame;},0);
            },{capture:true,once:true});
          }).toString()+")()");
          await mouse(q("#workbench-failure"),"open diagnosis before same-scene focus race");
          await until("window.__phase25SamePanel?.callback && "+q('#workbench-diagnosis:not([hidden])'),"held same-scene diagnosis reveal");
          await tabTo(q("#compare-repair"),"user reaches a different diagnosis control first");
          await wc.executeJavaScript("window.__phase25SamePanel.callback(performance.now()); true");
          assert.equal(await evalPage("document.activeElement==="+q("#compare-repair")),true,"deferred reveal cannot replace newer focus in the same scene");
          result.shell.newerFocusSurvivesReveal=true;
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
          const keyboardPaths=[];
          for(const [name,entry,panel,exit] of tools){
            await press(tool,"keyboard tools: "+name);
            await until(tool+"?.getAttribute('aria-expanded')==='true'","keyboard menu: "+name);
            await press(q(entry),"keyboard open: "+name);
            await until(q(panel)+"?.getClientRects().length && ("+exit+")?.getClientRects().length","keyboard tool and exit: "+name);
            await press(exit,"keyboard leave: "+name);
            await until("!"+q(panel)+"?.getClientRects().length && document.activeElement==="+tool,"keyboard returned: "+name);
            keyboardPaths.push({name,in:2,out:1});
          }
          const schedule=q('[data-testid="request-scheduling"]');
          await mouse(schedule+".querySelector('summary')","open request scheduling");
          await until(schedule+".open","visible schedule after one pointer activation");
          await mouse(schedule+".querySelector('summary')","collapse request scheduling");
          await until("!"+schedule+".open","request schedule collapsed");
          assert.equal(await evalPage(revision),navBefore);
          await press(schedule+".querySelector('summary')","keyboard open request scheduling");
          await until(schedule+".open","visible schedule by keyboard");
          await press(schedule+".querySelector('summary')","keyboard collapse request scheduling");
          await until("!"+schedule+".open","keyboard schedule collapsed");
          await press(button("跳到事件"),"jump from workbench to event timeline");
          await until("document.activeElement==="+q('[data-testid="timeline"] h2'),"visible timeline keyboard heading");
          const eventFilter=q('[data-testid="timeline"] select[aria-label="严重性"]');
          await tabTo(eventFilter,"interact with timeline filter");
          await mouse(eventFilter,"select visible event timeline filter directly");
          await until("document.activeElement==="+eventFilter,"timeline pointer leaves filter operable");
          key("Escape");
          assert.equal(await evalPage(revision),navBefore);
          result.mousePaths={tools:mousePaths,scheduling:{in:1,out:1},timeline:{in:1},disabledReasons:true,backgroundInert:true,revisionUnchanged:true};
          result.keyboardPaths={tools:keyboardPaths,scheduling:{in:1,out:1},timeline:{in:1}};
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
      assert.equal(original.sha,sha,"restart requires evidence from the same commit");
      assert.equal(original.completed,true,"restart requires a complete successful first workbench run");
      assert.notEqual(original.pid,process.pid);
      const observable=rows=>rows.map(row=>({zoom:row.zoom,focus:row.failed.active,original:row.failed.diagnostic?.match(/483,807,232/)?.[0],repair:row.repair&&{hasDevice:typeof row.repair.device==="string"&&row.repair.device.length>0,gpuBytes:row.repair.gpuBytes,restored:row.repair.restored,originalFailure:row.repair.originalFailure}}));
      assert.deepEqual(observable(cases),observable(original.cases));
    }
    completed=true;
  }finally{
    await fs.writeFile(path.join(out,"phase25-"+stamp+".json"),JSON.stringify({sha,pid:process.pid,completed,versions:process.versions,windows:require("node:os").release(),cases},null,2)+"\n");
    win.destroy();
  }
}
main().then(()=>app.exit(0),error=>{console.error(error);app.exit(1)});
