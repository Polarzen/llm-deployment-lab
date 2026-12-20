const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { mkdtempSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { app, dialog, screen } = require("electron");
const { start } = require("./main.cjs");

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const osScale = process.env.LLMLAB_P26_WINDOWS_SCALE;
const manualIme = process.env.LLMLAB_P26_MANUAL_IME === "1";
assert(!manualIme || osScale !== undefined, "Manual IME evidence requires an explicit Windows system scale");
assert(osScale === undefined || ["100", "125"].includes(osScale), "LLMLAB_P26_WINDOWS_SCALE must be 100 or 125");
const out = path.resolve("dist/desktop-smoke", osScale ? "system-" + osScale : ".");
const readScale = win => screen.getDisplayMatching(win.getBounds()).scaleFactor;
async function main() {
  assert.equal(process.platform, "win32");
  app.setPath("userData", mkdtempSync(path.join(tmpdir(), "llmlab-p26-layout-")));
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
  app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
  app.disableHardwareAcceleration();
  const win = await start({ offline:true });
  const wc = win.webContents;
  const run = script => wc.executeJavaScript(script);
  const q = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const tid = id => q(`[data-testid="${id}"]`);
  const named = name => `[...document.querySelectorAll("button")].find(e=>!e.disabled&&e.getClientRects().length&&e.textContent.trim()===${JSON.stringify(name)})`;
  async function until(expression,label) {
    for (let i=0;i<150;i++) {
      if(await run(`Boolean(${expression})`))return;
      await pause(30);
    }
    const context=await run(`(()=>{const panel=${tid("request-scheduling")};
      return {focus:document.activeElement?.textContent?.trim().slice(0,80),requests:panel?.dataset.experimentRequests,
        alerts:[...panel?.querySelectorAll('[role="alert"]')??[]].map(node=>node.textContent)};})()`);
    throw new Error("Did not reach: "+label+" "+JSON.stringify(context));
  }
  function key(keyCode,modifiers=[]) {
    for(const type of ["keyDown","keyUp"])wc.sendInputEvent({type,keyCode,modifiers});
  }
  function click(expression) { return run(`void (${expression})?.click()`); }
  async function setInput(name,value) {
    const expr=q(`[name="${name}"]`);
    await run(`(()=>{const e=${expr},isSelect=e instanceof HTMLSelectElement;const proto=isSelect?HTMLSelectElement.prototype:HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto,"value").set.call(e,${JSON.stringify(String(value))});
      e.dispatchEvent(new Event(isSelect?"change":"input",{bubbles:true}));})()`);
  }
  const keys=[];
  async function tabTo(expression,label) {
    for(let i=0;i<250;i++) {
      if(await run(`document.activeElement===(${expression})`)){
        assert(await run("document.activeElement.matches(':focus-visible')"),"visible focus for "+label);
        keys.push({label,tabs:i});return;
      }
      key("Tab");await pause(9);
    }
    throw new Error("Unreachable via Tab: "+label);
  }
  async function activate(expression,label,activation="Space") {
    await tabTo(expression,label);key(activation);keys.at(-1).activation=activation;
  }
  async function setup() {
    await click(q("[aria-controls=workbench-deploy]"));
    await setInput("engine","sglang");
    await click(named("定位登记操作系统"));await click(named("登记 sglang"));await click(named("返回推理框架"));
    await setInput("model","lab:moe-mla-4b");await setInput("context",8192);
    await setInput("parallel",2);await setInput("sharedPrefixTokens",384);
    await click(named("应用部署"));
    await until(tid("shared-prefix-summary")+'?.dataset.prefix==="384"',"applied offline fixture");
  }
  try {
    await fs.mkdir(out,{recursive:true});
    if(manualIme)assert.equal(readScale(win),Number(osScale)/100,"Set actual Windows display scaling before running manual IME");
    await setup();
    win.focus();wc.focus();
    const scheduling=tid("request-scheduling"), list=tid("schedule-records");
    await activate(scheduling+"?.querySelector('summary')","请求调度入口","Enter");
    await until(scheduling+"?.open","scheduling opens by keyboard");
    await activate(tid("schedule-sample"),"载入四请求示例");
    await until(scheduling+'?.dataset.experimentRequests==="4"',"four rows by keyboard");
    await activate(tid("schedule-compare"),"比较调度");
    await until(tid("scheduling-result"),"current comparison");
    await activate(tid("schedule-save-record"),"打开实验保存表单");
    const recordName=manualIme ? "实验" : "键盘验收 · 中文输入";
    const nameField=q('[aria-label="实验名称"]');
    const archiveButton=named("收录到工程");
    await tabTo(nameField,"实验名称输入");
    let imeEvidence=null;
    if(manualIme){
      // Only observe the requested field and submit button. Never inject composition.
      await run(`void (()=>{const input=${nameField}, submit=${archiveButton};
        const events=[];
        const capture=e=>{
          if(e.target!==input&&e.target!==submit)return;
          if(events.length>=256)return;
          events.push({type:e.type,target:e.target===input?"name":"archive",trusted:e.isTrusted,
            composing:e.isComposing??null,key:e.type==="keydown"?e.key:null,data:e.data??null,
            inputType:e.inputType??null,value:input.value,visibleFocus:e.target.matches(":focus-visible")});
        };
        const types=["compositionstart","compositionupdate","compositionend","input","keydown"];
        for(const type of types)document.addEventListener(type,capture,true);
        window.__phase26ImeStop=()=>{for(const type of types)document.removeEventListener(type,capture,true);return events;};
      })()`);
      console.log("Windows IME: switch to Microsoft Pinyin, use shiyan and choose 实验. Then press Tab until 收录到工程 has focus, and press Enter. Do not paste or click.");
      const saved=list+"?.innerText.includes("+JSON.stringify(recordName)+")";
      const deadline=Date.now()+120000;
      while(Date.now()<deadline && !(await run(`Boolean(${saved})`)))await pause(100);
      const events=await run("window.__phase26ImeStop()");
      imeEvidence={kind:"manual-windows-ime",name:recordName,events,saved:await run(`Boolean(${saved})`)};
      await fs.writeFile(path.join(out,"phase26-ime-events.json"),JSON.stringify(imeEvidence,null,2));
      const start=events.findIndex(e=>e.type==="compositionstart"&&e.target==="name"&&e.trusted);
      const update=events.findIndex((e,i)=>i>start&&e.type==="compositionupdate"&&e.target==="name"&&e.trusted);
      // Chromium can mark compositionend untrusted even after native composition.
      // Require the native lifecycle, the committed text and the actual keyboard submit.
      const end=events.findIndex((e,i)=>i>update&&e.type==="compositionend"&&e.target==="name");
      const tab=events.findIndex((e,i)=>i>end&&e.type==="keydown"&&e.target==="name"&&e.trusted&&e.key==="Tab"&&e.value===recordName);
      const enter=events.findIndex((e,i)=>i>tab&&e.type==="keydown"&&e.target==="archive"&&e.trusted&&e.key==="Enter"&&e.visibleFocus);
      assert(start>=0&&update>start&&end>update&&tab>end&&enter>tab,"native composition then Tab and Enter on visible archive control");
      assert(events.some((e,i)=>i>start&&i<tab&&e.type==="input"&&e.target==="name"&&e.trusted&&e.value===recordName),
        "native input delivered the committed Chinese text");
      assert(imeEvidence.saved,"real IME text was saved to the experiment list");
    }else{
      // Chromium text insertion verifies Unicode handling, not an OS-level IME.
      await wc.insertText(recordName);
      await until(nameField+"?.value==="+JSON.stringify(recordName),"Unicode name");
      await activate(archiveButton,"收录到工程");
      await until(list+"?.innerText.includes("+JSON.stringify(recordName)+")","saved record appears");
    }
    const row=named(recordName);
    await tabTo(row,"新记录行");
    key("Tab",["shift"]);
    // Input delivery and Chromium focus updates are asynchronous on Windows.
    // Require a different in-document control before sending the forward Tab.
    await until(`document.hasFocus() && document.activeElement !== document.body
      && document.activeElement !== (${row}) && document.activeElement.matches(":focus-visible")`,
      "Shift+Tab moves to a different visible focus target");
    const before=await run("document.activeElement.textContent.trim()");
    key("Tab");await until("document.activeElement===("+row+")","Shift+Tab followed by Tab returns to row");
    key("Space");
    await activate(tid("schedule-reproduce"),"按原条件复算");
    await until(tid("schedule-record-review")+'?.innerText.includes("已复核一致")',"review evidence");
    await activate(tid("schedule-load-record"),"载入到当前场景");
    await until("document.activeElement==="+tid("schedule-load-confirm"),"preview focus");
    key("Escape");
    await until("document.activeElement==="+tid("schedule-load-record"),"cancel restores focus");
    assert(await run("Boolean("+tid("scheduling-result")+")"),"cancel preserves active result");
    const rename=named("重命名");
    const renameForm=q('[aria-label="重命名记录"]');
    const renameField=q('[aria-label="重命名记录"] input');
    const renameCancel=q('[aria-label="重命名记录"] button[type="button"]');
    const renameSubmit=q('[aria-label="重命名记录"] button:not([type="button"])');
    const openRename=async()=>{
      await activate(rename,"重命名");
      await until("document.activeElement==="+renameField,"rename field focus");
    };
    const expectRenameExit=async label=>{
      await until("!"+renameForm+" && document.activeElement===("+rename+")",label);
      assert(await run(list+"?.innerText.includes("+JSON.stringify(recordName)+")"),"rename exit preserves the record");
    };
    await openRename();key("Escape");
    await expectRenameExit("rename Escape returns focus");
    await openRename();await activate(renameCancel,"取消重命名");
    await expectRenameExit("rename Cancel returns focus");
    await openRename();await activate(renameSubmit,"确认改名");
    await expectRenameExit("rename submit returns focus");
    const sizes=[];
    const matrix = osScale === "125" ? [[1040,760,1]] : osScale === "100"
      ? [[1380,900,1],[1040,760,1],[960,680,1]]
      : [[1380,900,1],[1040,760,1],[1040,760,1.25],[960,680,1]];
    for(const [width,height,zoom] of matrix){
      if(osScale) assert.equal(readScale(win), Number(osScale)/100, "Set actual Windows display scaling before running");
      wc.setZoomFactor(zoom);
      const resizeAttempts=[];
      win.setSize(width,height);
      if(osScale){
        // A fractional DPI can round HWND edges independently. Test nearby
        // requests on the same display instead of oscillating between two sizes.
        const initial=win.getBounds();
        const display=screen.getDisplayMatching(initial);
        const paint=()=>run("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
        const record=(method,requested)=>{
          const actual=win.getBounds();
          const matched=screen.getDisplayMatching(actual).id===display.id;
          resizeAttempts.push({method,requested,actual,sameDisplay:matched});
          return matched&&actual.width===width&&actual.height===height;
        };
        await paint();
        let exact=record("setSize",{width,height});
        const offsets=[0,-1,1,-2,2,-3,3];
        const pairs=offsets.flatMap(dx=>offsets.map(dy=>[dx,dy]))
          .sort((a,b)=>Math.abs(a[0])+Math.abs(a[1])-Math.abs(b[0])-Math.abs(b[1]));
        for(const [originX,originY] of [[0,0],[1,0],[0,1],[1,1]]){
          if(exact)break;
          for(const [dx,dy] of pairs){
            const bounds={x:initial.x+originX,y:initial.y+originY,width:width+dx,height:height+dy};
            const area=display.workArea;
            if(bounds.x<area.x||bounds.y<area.y||
              bounds.x+bounds.width>area.x+area.width||bounds.y+bounds.height>area.y+area.height)continue;
            win.setBounds(bounds);
            await paint();
            exact=record("setBounds",bounds);
            if(exact)break;
          }
        }
        if(!exact){
          await fs.writeFile(path.join(out,`p26-layout-${width}x${height}-resize-failure.json`),
            JSON.stringify({size:[width,height],systemScale:readScale(win),zoom:wc.getZoomFactor(),resizeAttempts},null,2));
          assert.fail(`No exact ${width}×${height} DIP window on the target display after ${resizeAttempts.length} requests`);
        }
      }
      const [cw,ch]=win.getContentSize();
      await until("Math.abs(innerWidth-"+cw/zoom+")<=2 && Math.abs(innerHeight-"+ch/zoom+")<=2","viewport convergence");
      await run("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
      const rowSize={requested:[width,height],window:win.getBounds(),content:win.getContentBounds(),
        displayScale:screen.getDisplayMatching(win.getBounds()).scaleFactor,zoom:wc.getZoomFactor()};
      if(osScale)rowSize.resizeAttempts=resizeAttempts;
      rowSize.page=await run(`(()=>{const list=${list}, root=document.documentElement;
        return {viewport:[innerWidth,innerHeight],documentWidth:root.scrollWidth,archiveWidth:list.getBoundingClientRect().width,
          recordCount:list.querySelectorAll("li > button").length, localScroll:${scheduling}.scrollHeight>${scheduling}.clientHeight,
          queueWidth:document.querySelector('[aria-label="编辑请求表"]').clientWidth};})()`);
      assert.deepEqual([rowSize.window.width,rowSize.window.height],[width,height],"exact outer window DIP");
      if(osScale){
        assert.equal(rowSize.displayScale,Number(osScale)/100);
        assert.equal(rowSize.zoom,1);
        await tabTo(row,"记录行："+width+"×"+height);
        await tabTo(tid("schedule-reproduce"),"复算入口："+width+"×"+height);
        await activate(tid("schedule-load-record"),"载入确认："+width+"×"+height);
        await until("document.activeElement==="+tid("schedule-load-confirm"),"confirmation at this size");
        key("Escape");
        await until("document.activeElement==="+tid("schedule-load-record"),"return focus at this size");
        await tabTo(q('[aria-label="编辑请求表"]'),"请求队列："+width+"×"+height);
      }
      assert(rowSize.page.documentWidth<=rowSize.page.viewport[0]+1,"root does not overflow");
      assert(rowSize.page.archiveWidth>0&&rowSize.page.recordCount===1&&rowSize.page.queueWidth>0,"list and queue exist");
      await run(`${list}.scrollIntoView({block:"start"})`);
      const file=path.join(out,`p26-layout-${width}x${height}-${Math.round(zoom*100)}.png`);
      await fs.writeFile(file,(await wc.capturePage()).toPNG());sizes.push(rowSize);
    }
    // Full renderer -> preload -> IPC -> Windows filesystem; only the
    // picker selection is controlled to force a deterministic write failure.
    win.setSize(1380,900);wc.setZoomFactor(1);
    const block=path.join(app.getPath("userData"),"blocked.llmlab");
    await fs.mkdir(block);
    const marker=path.join(block,"original.txt");
    await fs.writeFile(marker,"original data");
    const originalPicker=dialog.showSaveDialog;
    const fileMenu=q("[aria-controls=workbench-files]");
    const fileBusy=fileMenu+"?.getAttribute('aria-busy')";
    const dirty=tid("scheduling-dirty");
    const review=tid("schedule-record-review");
    const selectedBefore=await run(review+"?.textContent");
    const originalList=await run(list+".textContent");
    // Make the current queue observably different, then verify that the
    // confirmed load replaces only the experiment inputs and never runs it.
    await click(q('[aria-label="删除 D"]'));
    await until(scheduling+'?.dataset.experimentRequests==="3"',"temporarily remove the fourth request");
    await click(tid("schedule-compare"));
    await until(tid("scheduling-result"),"changed queue has a comparison");
    const formalPrefix=tid("shared-prefix-summary")+"?.dataset.prefix";
    const temporaryPrefix=q('[aria-label="实验公共前缀"]');
    await tabTo(temporaryPrefix,"临时公共前缀");
    key("A",["control"]);await wc.insertText("4");
    await until(scheduling+'?.dataset.experimentPrefix==="4" && !'+tid("scheduling-result")+" && !"+tid("schedule-save-record"),
      "changing temporary S invalidates the result and the save command");
    assert.equal(await run(formalPrefix),"384","temporary S does not mutate applied deployment S");
    await click(tid("schedule-compare"));
    await until(tid("scheduling-result"),"recompute with temporary S=4");
    const sourceBefore=await run(tid("schedule-source")+"?.textContent");
    await click(tid("schedule-load-record"));
    await until(tid("schedule-load-confirm"),"reopened load preview");
    await click(named("确认载入"));
    await until(scheduling+'?.dataset.experimentRequests==="4" && !'+tid("scheduling-result"),"record inputs loaded without running");
    assert.equal(await run(tid("schedule-source")+"?.textContent"),sourceBefore);
    assert.equal(await run(formalPrefix),"384","loading saved inputs does not mutate applied deployment S");
    assert.equal(await run(review+"?.textContent"),selectedBefore);
    assert.equal(await run(list+".textContent"),originalList);
    assert(await run("document.activeElement==="+tid("schedule-load-record")),"confirmed load returns focus");
    await click(tid("schedule-compare"));
    await until(tid("scheduling-result"),"loaded inputs compare only after explicit action");
    const currentResult=`(${tid("scheduling-result")} || ${tid("prefill-result")})`;
    const editNumeric=async(label,value)=>{
      const input=q('[aria-label="'+label+'"]');
      await tabTo(input,label);key("A",["control"]);await wc.insertText(value);
      await until(input+"?.value==="+JSON.stringify(value)+" && !"+currentResult+" && !"+tid("schedule-save-record"),
        label+" invalidates current comparison and save command");
    };
    const compareAgain=async(label)=>{
      await click(tid("schedule-compare"));
      await until(currentResult+" && "+tid("schedule-save-record"),label);
    };
    await editNumeric("A 到达步","1");
    await compareAgain("changed request accepts a fresh comparison");
    const view=q('[aria-label="对照视角"]');
    await tabTo(view,"对照视角");
    key("End");key("Enter");
    await until(scheduling+'?.dataset.experimentMode==="prefill"',"prefill view by keyboard");
    await compareAgain("prefill comparison before editing budget");
    await editNumeric("每步预算 T","5");
    await compareAgain("updated budget accepts a fresh comparison");
    await click(tid("schedule-locate-deployment"));
    await setInput("context",4096);
    await click(named("应用部署"));
    await until(scheduling+"?.textContent.includes('部署来源已变化') && !"+currentResult+" && !"+tid("schedule-save-record")+
      " && "+tid("schedule-compare")+"?.disabled","applied deployment change invalidates current comparison");
    await setInput("context",8192);
    await click(named("应用部署"));
    await click(named("重新读取部署"));
    await compareAgain("new comparison after rereading applied deployment");
    const save=async()=>{
      if(await run(fileMenu+"?.getAttribute('aria-expanded')")!=="true")await click(fileMenu);
      await click(named("保存 / 另存为"));
    };
    let saveFailedPreserved=false, staleSavePreserved=false;
    try {
      assert(await run("Boolean("+dirty+")"),"record starts with unpersisted edits");
      dialog.showSaveDialog=async()=>({canceled:false,filePath:block});
      await save();
      await until(fileBusy+"==='false' && "+q(".workbench-announcement")+"?.textContent.includes('previous file was not replaced')","failed filesystem write is shown");
      assert(await run("Boolean("+dirty+")"),"failed save must not clear the dirty state");
      assert.equal(await run(review+"?.textContent"),selectedBefore);
      assert.equal(await run(list+".textContent"),originalList);
      assert.equal(await fs.readFile(marker,"utf8"),"original data");
      assert.equal((await fs.readdir(app.getPath("userData"))).some(name=>/^\.llmlab-.*\.tmp$/.test(name)),false);
      saveFailedPreserved=true;

      const dest=path.join(app.getPath("userData"),"delayed.llmlab");
      let completeSelection;
      dialog.showSaveDialog=()=>new Promise(resolve=>{completeSelection=resolve;});
      await save();
      await until(fileBusy+"==='true'","save still pending");
      for(let i=0;!completeSelection&&i<80;i++)await pause(25);
      assert(completeSelection,"the existing file picker must have been reached");
      await click(named("重命名"));
      const rename=q('form[aria-label="重命名记录"] input');
      await run(`(()=>{const e=${rename};Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,"保存期间改名");
        e.dispatchEvent(new Event("input",{bubbles:true}));})()`);
      await click(named("确认改名"));
      await until(list+"?.innerText.includes('保存期间改名')","edit after save start");
      completeSelection({canceled:false,filePath:dest});
      await until(fileBusy+"==='false' && "+q(".workbench-announcement")+"?.textContent.includes('已保存')","earlier snapshot written");
      assert.equal(JSON.parse(await fs.readFile(dest,"utf8")).scheduling.records[0].name,recordName);
      assert(await run("Boolean("+dirty+") && "+list+"?.innerText.includes('保存期间改名')"),"earlier save response cannot clear later edits");
      staleSavePreserved=true;
    } finally { dialog.showSaveDialog=originalPicker; }
    // Keep the real IPC and filesystem read; delay only the picker result
    // until the active scene has changed. An obsolete result must not even ask
    // to replace the newly selected workspace.
    const originalOpenPicker=dialog.showOpenDialog;
    let lateSameSceneEditPreserved=false;
    try {
      const userData=app.getPath("userData");
      const olderFile=path.join(userData,"delayed.llmlab");
      const savedFile=path.join(userData,"before-pending-open.llmlab");
      try {
        dialog.showSaveDialog=async()=>({canceled:false,filePath:savedFile});
        await save();
        await until(fileBusy+"==='false' && !"+dirty,"current rename is persisted before open");
      } finally {dialog.showSaveDialog=originalPicker;}
      let completeSameSceneOpen;
      dialog.showOpenDialog=()=>new Promise(resolve=>{completeSameSceneOpen=resolve;});
      if(await run(fileMenu+"?.getAttribute('aria-expanded')")!=="true")await click(fileMenu);
      await click(named("打开"));
      for(let i=0;!completeSameSceneOpen&&i<80;i++)await pause(25);
      assert(completeSameSceneOpen,"project picker opened from a clean scene");
      await click(named("重命名"));
      const lateRename=q('form[aria-label="重命名记录"] input');
      await run(`(()=>{const e=${lateRename};Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,"打开期间改名");
        e.dispatchEvent(new Event("input",{bubbles:true}));})()`);
      await click(named("确认改名"));
      await until("Boolean("+dirty+") && "+list+"?.innerText.includes('打开期间改名')","same-scene edit during open");
      await run("void (()=>{window.__sameSceneOpenPrompt=null;window.confirm=message=>{window.__sameSceneOpenPrompt=message;return false;};})()");
      const earlierDisk=await fs.readFile(olderFile);
      const savedDisk=await fs.readFile(savedFile);
      completeSameSceneOpen({canceled:false,filePaths:[olderFile]});
      await until(fileBusy+"==='false'","delayed open completed in same scene");
      assert.match(await run("window.__sameSceneOpenPrompt"),/调度实验改动尚未写入/);
      assert(await run("Boolean("+dirty+") && "+list+"?.innerText.includes('打开期间改名')"),"cancelling replacement preserves the later edit");
      assert.deepEqual(await fs.readFile(olderFile),earlierDisk);
      assert.deepEqual(await fs.readFile(savedFile),savedDisk);
      lateSameSceneEditPreserved=true;
    } finally {dialog.showOpenDialog=originalOpenPicker;}
    try {
      await click(named("冻结 A 并复制 B"));
      const scenario=tid("scenario-active");
      await until(scenario+"?.textContent.startsWith('B')","copied B is active");
      let finishOpen;
      dialog.showOpenDialog=()=>new Promise(resolve=>{finishOpen=resolve;});
      if(await run(fileMenu+"?.getAttribute('aria-expanded')")!=="true")await click(fileMenu);
      await click(named("打开"));
      for(let i=0;!finishOpen&&i<80;i++)await pause(25);
      assert(finishOpen,"native project picker was reached");
      await click(named("场景 A"));
      await until(scenario+"?.textContent.startsWith('A')","switched to frozen A while opening");
      // Return a cloneable primitive from executeJavaScript, not the
      // function value assigned to window.confirm.
      await run("void (()=>{window.__unexpectedReplacementPrompts=0;window.confirm=()=>{window.__unexpectedReplacementPrompts++;return true;};})()");
      const pathBefore=await fs.readFile(path.join(app.getPath("userData"),"delayed.llmlab"));
      finishOpen({canceled:false,filePaths:[path.join(app.getPath("userData"),"delayed.llmlab")]});
      await until(fileBusy+"==='false'","obsolete file open completed");
      assert.equal(await run("window.__unexpectedReplacementPrompts"),0);
      assert(await run(scenario+"?.textContent.startsWith('A')"),"obsolete file must not replace active A");
      assert(await run("Boolean("+dirty+")"),"scene switch and obsolete open must preserve unsaved record");
      assert.deepEqual(await fs.readFile(path.join(app.getPath("userData"),"delayed.llmlab")),pathBefore);
    } finally { dialog.showOpenDialog=originalOpenPicker; }
    await fs.writeFile(path.join(out,"phase26-layout.json"),JSON.stringify({
      process:process.pid,platform:process.platform,requestedSystemScale:osScale??null,sizes,tabNavigation:keys,shiftTabPrevious:before,
      inputAndSourceInvalidatedSave:{row:true,budget:true,source:true},prefixEditInvalidatedSave:true,temporaryPrefix:4,appliedPrefix:384,
      keyboardCancelRestoredFocus:true,confirmedLoadPreservedSource:true,saveFailedPreserved,staleSavePreserved,staleOpenPreserved:true,lateSameSceneEditPreserved,unicodeInsertion:!manualIme,osImeExercised:imeEvidence!==null,imeEvidence:imeEvidence&&"phase26-ime-events.json",
    },null,2));
    console.log("Phase 26 Windows layout and keyboard PASS");
  } finally {win.destroy();}
}
main().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
