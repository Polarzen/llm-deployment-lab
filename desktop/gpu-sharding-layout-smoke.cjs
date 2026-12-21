const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { mkdtempSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { app, screen } = require("electron");
const { start } = require("./main.cjs");

function nativeBranch(events, expected) {
  const start=events.findIndex(e=>e.type==="compositionstart");
  const end=events.findIndex(e=>e.type==="compositionend");
  const tab=events[end+1];
  if(start<0 || !events[start].trusted || end<=start || !events.every(e=>e.connected))return null;
  const updates=events.slice(start+1,end);
  if(updates.some(e=>e.type==="compositionstart" || !e.trusted))return null;
  const pinyin=updates.findIndex(e=>e.type==="compositionupdate" && /^shi[' ]?yan$/i.test(e.data));
  const input=events[end-1], last=events[end-2], finish=events[end];
  if(pinyin<0 || start+1+pinyin>=end-1 || input.type!=="input" || !input.inputEvent ||
     input.data!==expected || input.value!==expected || finish.data!==expected || finish.value!==expected ||
     tab?.type!=="keydown" || tab.key!=="Tab" || !tab.trusted || tab.composing!==false ||
     tab.value!==expected || end+2!==events.length)return null;
  if(finish.trusted)return "trusted-end";
  // Electron 45 on Windows may flag only the final compositionend as untrusted.
  return finish.trusted===false && last.type==="compositionupdate" && last.data===expected &&
    input.composing===true && input.inputType==="insertCompositionText" ? "chromium-untrusted-end" : null;
}

async function main() {
  assert.equal(process.platform, "win32");
  app.setPath("userData",mkdtempSync(path.join(os.tmpdir(),"llmlab-p27-layout-")));
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
  app.commandLine.appendSwitch("disable-features","CalculateNativeWinOcclusion");
  app.disableHardwareAcceleration();
  const win=await start({offline:true}), wc=win.webContents;
  const js=s=>wc.executeJavaScript(s);
  const wait=async (expr,label)=>{
    for(let i=0;i<160;i++) {
      const value=await js(expr);
      if(value)return value;
      await new Promise(resolve=>setTimeout(resolve,35));
    }
    throw Error("Phase 27 layout: "+label);
  };
  const q=s=>"document.querySelector("+JSON.stringify(s)+")";
  const named=label=>"[...document.querySelectorAll('button')].find(e=>!e.disabled&&e.textContent.trim()==="+JSON.stringify(label)+")";
  const click=expr=>js("void ("+expr+").click()");
  const set=async (name,value)=>{
    const expr=q('[name="'+name+'"]');
    await js(`(()=>{const e=${expr},s=e instanceof HTMLSelectElement;
      Object.getOwnPropertyDescriptor(s?HTMLSelectElement.prototype:HTMLInputElement.prototype,"value").set.call(e,${JSON.stringify(String(value))});
      e.dispatchEvent(new Event(s?"change":"input",{bubbles:true}));})()`);
  };
  const output=path.resolve("dist/desktop-smoke");
  await fs.mkdir(output,{recursive:true});
  const rows='[...document.querySelectorAll("#gpu-sharding [data-shard-device]")]';
  const ids=['gpu'];
  // The ordinary renderer opens on the reference topology; reloading it would display a modal.
  await wait("Boolean("+q('.react-flow__node[data-id=gpu]')+")","reference topology");
  const long="同名虚拟显卡 · 长名称 · ".repeat(5)+"验收";
  for(let i=1;i<4;i++){
    await click(named("GPU"));
    const id=await wait("(()=>{const id=document.querySelector('#located')?.dataset.selected;return id&&!"+JSON.stringify(ids)+".includes(id)&&id;})()","new selected GPU");
    ids.push(id);
    await set("label",long);await set("size",4);await click(named("应用设备"));
    await set("sourceNode","host");await set("targetNode",id);await click(named("连接设备"));
  }
  await click(q("[aria-controls=workbench-deploy]"));
  for(const id of ids){
    const checkbox=q("#gpu-sharding label[title="+JSON.stringify(id)+"] input[type=checkbox]");
    await wait(checkbox+"?.disabled===false","eligible card "+id);await click(checkbox);
    await wait(checkbox+"?.checked===true","selected "+id);
  }
  await click(named("均分层数"));
  assert.deepEqual(await js(rows+".map(e=>e.querySelector('input').value)"),["8","8","8","8"]);
  wc.debugger.attach("1.3");
  const cdp=(method,params)=>wc.debugger.sendCommand(method,params);
  await cdp("Emulation.setFocusEmulationEnabled",{enabled:true});
  const key=async (name,modifiers=0)=>{
    const code={Tab:9,Space:32,Enter:13,Escape:27}[name];
    const event={key:name==="Space"?" ":name,code:name,modifiers,windowsVirtualKeyCode:code,nativeVirtualKeyCode:code};
    await cdp("Input.dispatchKeyEvent",{type:"rawKeyDown",...event});
    if(name==="Space"||name==="Enter"){
      const text=name==="Space"?" ":"\r";
      await cdp("Input.dispatchKeyEvent",{type:"char",...event,text,unmodifiedText:text});
    }
    await cdp("Input.dispatchKeyEvent",{type:"keyUp",...event});
  };
  const frames=[], screenshots=new Map();
  const measure = () => js(`(()=>{const top=document.documentElement;
    const shown=[...document.querySelectorAll('#gpu-sharding [data-shard-device]')].map(e=>({
      id:e.dataset.shardDevice, width:e.getBoundingClientRect().width,
      scroll:e.scrollWidth, visibleName:e.querySelector('button').textContent}));
    return {css:[innerWidth,innerHeight],root:[top.clientWidth,top.scrollWidth],shown};})()`);
  for(const [w,h,zoom] of [[1380,900,1],[1040,760,1],[1040,760,1.25],[960,680,1]]){
    win.setSize(w,h);wc.setZoomFactor(zoom);
    await js("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    assert.deepEqual(win.getSize(),[w,h]);
    const [cw,ch]=win.getContentSize();
    await wait(`Math.abs(innerWidth-${cw/zoom})<=2 && Math.abs(innerHeight-${ch/zoom})<=2`,"DIP, zoom and viewport converge");
    const view=await measure();
    assert.equal(view.shown.length,4);assert(view.root[1]<=view.root[0]+1);
    assert(view.shown.every(r=>r.width>0 && r.scroll <= r.width+1));
    await js(q("#gpu-sharding")+".scrollIntoView({block:'nearest'})");
    const shot=`p27-layout-${w}x${h}-${zoom*100}.png`;
    const sameSize=screenshots.get(w+"x"+h);
    let pixels;
    for(let attempt=0;attempt<20;attempt++){
      // Chromium can report the new viewport before its compositor supplies the resized frame.
      await js("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
      pixels=(await wc.capturePage()).toPNG();
      if(pixels.length && (!sameSize || !pixels.equals(sameSize)))break;
      await new Promise(resolve=>setTimeout(resolve,80));
    }
    assert(pixels?.length&&(!sameSize||!pixels.equals(sameSize)),"new bitmap at the same DIP after page zoom changes");
    screenshots.set(w+"x"+h,pixels);
    await fs.writeFile(path.join(output,shot),pixels);
    frames.push({dip:win.getSize(),content:win.getContentSize(),scale:screen.getDisplayMatching(win.getBounds()).scaleFactor,
      zoom:wc.getZoomFactor(),view,shot});
  }
  win.focus();wc.focus();
  const second=q('#gpu-sharding [data-shard-device='+JSON.stringify(ids[1])+'] [aria-label^="上移"]');
  const firstInput=q('#gpu-sharding [data-shard-device='+JSON.stringify(ids[0])+'] input');
  await js(firstInput+".focus()");
  let reached=false;
  for(let i=0;i<80;i++){
    if(await js("document.activeElement===("+second+")")){reached=true;break;}
    await key("Tab");await new Promise(resolve=>setTimeout(resolve,12));
  }
  assert(reached);
  assert(await js("document.activeElement.matches(':focus-visible')"));
  const focusBefore=await js("document.activeElement.getAttribute('aria-label')");
  await key("Tab",8);
  await wait("document.activeElement!==("+second+")","Shift+Tab goes backward");
  await key("Tab");await wait("document.activeElement===("+second+")","Tab returns to move control");
  await key("Space");await wait(rows+"[0]?.dataset.shardDevice==="+JSON.stringify(ids[1]),"keyboard reorders the exact device");
  const down=q('#gpu-sharding [data-shard-device='+JSON.stringify(ids[1])+'] [aria-label^="下移"]');
  await js(down+".focus()");
  await wait("document.activeElement===("+down+")","move-back control receives focus");
  await key("Enter");
  await wait(rows+"[0]?.dataset.shardDevice==="+JSON.stringify(ids[0]),"Enter moves card back");
  const files=q('[aria-controls="workbench-files"]');
  const open=q('#workbench-files button');
  await js(files+".focus()");await key("Enter");
  await wait(files+".getAttribute('aria-expanded')==='true'","keyboard opens file menu");
  await key("Tab");await wait("document.activeElement===("+open+")","Tab enters file menu");
  await key("Escape");await wait("document.activeElement===("+files+") && "+files+".getAttribute('aria-expanded')==='false'","Escape closes the file menu and restores focus");

  const device=q('.react-flow__node[data-id="gpu"]');
  await js(device+".focus()");
  await wait("document.activeElement===("+device+")","canvas card receives focus");
  await key("Enter");
  const label=q('#device-config [name="label"]');
  await wait(label+"?.getClientRects().length","card name input is visible");
  const expectedName="实验";
  await js(`(()=>{const e=${label},events=[];
    const types=["compositionstart","compositionupdate","compositionend","input","keydown"];
    const capture=event=>{if(event.target===e&&events.length<128)events.push({
      data:event.data??null,inputType:event.inputType??null,inputEvent:event instanceof InputEvent,
      connected:e.isConnected&&e===(${label}),time:event.timeStamp,
      type:event.type,key:event.key??null,trusted:event.isTrusted,composing:event.isComposing??null,value:e.value});};
    for(const type of types)document.addEventListener(type,capture,true);
    window.__p27FinishInput=()=>{
      for(const type of types)document.removeEventListener(type,capture,true);
      const active=document.activeElement;
      return {inputEvents:events,labelValue:e.value,sameLabel:e.isConnected&&e===(${label}),
        finalFocus:active?.name??null,capacityFocused:active===document.querySelector('#device-config input[name=size]'),
        documentFocused:document.hasFocus()};
    };
    e.focus();e.select();})()`);
  const manualIme=process.env.LLMLAB_P27_MANUAL_IME==="1";
  if(manualIme)console.log("Use Microsoft Pinyin to type and commit 实验 in the focused card name field, then press Tab. Do not paste.");
  else {await wc.insertText(expectedName);await key("Tab");}
  for(let i=0;i<(manualIme?1200:60);i++){
    if(await js(`${label}?.value===${JSON.stringify(expectedName)} && document.activeElement!==(${label})`))break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  const evidence=await js("window.__p27FinishInput()");
  const {inputEvents,sameLabel,labelValue,capacityFocused,documentFocused}=evidence;
  const branch=manualIme?nativeBranch(inputEvents,expectedName):"automatic";
  const windowFocused=win.isFocused();
  const passed=sameLabel && labelValue===expectedName && capacityFocused &&
    inputEvents.some(e=>e.type==="input" && e.value===expectedName) &&
    (!manualIme || (branch!==null && documentFocused && windowFocused));
  const result={...evidence,branch,windowFocused,passed,osImeTested:manualIme&&passed,
    inputMethod:manualIme?"Windows IME":"Chromium Unicode insertion"};
  if(!passed)await fs.writeFile(path.join(output,"phase27-input-failed-"+Date.now()+".json"),JSON.stringify(result,null,2));
  assert(passed,"verified card name input and keyboard exit to capacity");
  await fs.writeFile(path.join(output,manualIme?"phase27-layout-ime.json":"phase27-layout.json"),JSON.stringify({
    platform:process.platform,frames,longSameNameCount:3,reorderKeys:["Tab","Shift+Tab","Space","Enter"],focusBefore,
    escapeReturnsFileMenuFocus:true,...result
  },null,2));
}
const deadline=setTimeout(()=>{console.error("Phase 27 Windows layout timed out");app.exit(1);},
  process.env.LLMLAB_P27_MANUAL_IME==="1"?180000:55000);
main().then(()=>{clearTimeout(deadline);app.quit();},error=>{clearTimeout(deadline);console.error(error);app.exit(1);});
