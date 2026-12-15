const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");
const {app,dialog}=require("electron");
const {start}=require("./main.cjs");
app.disableHardwareAcceleration();
const restart=process.argv.includes("--classroom-restart");
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const timeout=setTimeout(()=>{console.error("Phase 6 smoke timed out");app.exit(1);},120000);
async function run(){
  const dir=path.resolve("dist/desktop-smoke");
  await fs.mkdir(dir,{recursive:true});
  const place=await fs.mkdtemp(path.join(dir,"classroom-portable-"));
  const queue=[],saves=[];
  let pendingSave;
  dialog.showOpenDialog=async()=>{
    const file=queue.shift();
    return file?{canceled:false,filePaths:[file]}:{canceled:true,filePaths:[]};
  };
  dialog.showSaveDialog=async()=>{
    const file=saves.shift();
    if(file==="hold")return await new Promise(resolve=>{pendingSave=resolve;});
    return file?{canceled:false,filePath:file}:{canceled:true};
  };
  const win=await start({offline:true}),view=win.webContents;
  const js=s=>view.executeJavaScript(s);
  const query=id=>"document.querySelector("+JSON.stringify("[data-testid="+id+"]")+")";
  const text=id=>query(id)+"?.textContent";
  async function until(s){
    for(let i=0;i<120;i++){if(await js("Boolean("+s+")"))return;await sleep(75);}
    throw Error("Expected DOM state: "+s);
  }
  async function click(id){
    const q=query(id);await until(q+"&&!"+q+".disabled");
    await js(q+".click()");
    if(id.startsWith("open-")||id==="classroom-open"||id.startsWith("classroom-save")||id==="classroom-check")
      await until(q+"&&!"+q+".disabled");
  }
  async function select(id,value){
    await until(query(id));
    await js("(()=>{const x="+query(id)+";x.value="+JSON.stringify(value)+";x.dispatchEvent(new Event('change',{bubbles:true}));})()");
  }
  async function fill(id,value){
    await until(query(id));
    await js("(()=>{const x="+query(id)+";x.focus();x.select();})()");
    await view.insertText(value);
  }
  const contains=(id,value)=>until(text(id)+"?.includes("+JSON.stringify(value)+")");
  const button=async(name)=>{
    const expr="Array.from(document.querySelectorAll('button')).find(b=>!b.disabled&&b.textContent.trim()==="+JSON.stringify(name)+")";
    await until(expr);await js(expr+".click()");
  };
  async function snap(name,id){
    if(id)await js(query(id)+"?.scrollIntoView({block:'start'})");
    await js("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))");await sleep(200);
    const shot=await view.capturePage();assert(!shot.isEmpty());
    await fs.writeFile(path.join(dir,"p6-"+name+".png"),shot.toPNG());
  }
  async function pick(id,file){queue.push(file);await click(id);}
  async function pair(left,right){await pick("open-left",left);await pick("open-right",right);}
  async function save(id,file){saves.push(file);await click(id);await contains("classroom-info","已保存");}
  async function mode(id){await click("mode-"+id);}
  const report=n=>path.resolve("examples/report-review",n+".json");
  const manifest=n=>path.resolve("examples/classroom",n+".json");
  const pairs=[
    ["a-gpu-margin","pressure-left","pressure-right","gpu-margin","8472","both"],
    ["b-sparse-proof","sparse-left","phase4-b-context","sparse-proof","8473","right"],
    ["c-bound-kind","model-limit","phase4-b-context","bound-kind","32768","left"],
    ["d-partial-coverage","partial","pressure-left","partial-coverage","8473","left"],
  ];
  const stateBefore=path.join(place,"before.llmlab"),stateAfter=path.join(place,"after.llmlab");
  const completeFile=async(p)=>{
    for(let i=0;i<100;i++){try{return await fs.readFile(p);}catch{await sleep(40);}}
    throw Error("Expected output: "+path.basename(p));
  };
  if(!restart){
    queue.push(path.resolve("examples/phase2-migration/traced-ab-v2.llmlab"));
    await button("打开");await sleep(350);
    await js("(()=>{const x=document.querySelector('main > header input[type=checkbox]');if(!x.checked)x.click();})()");
    saves.push(stateBefore);await button("保存 / 另存为");
    const state=JSON.parse((await completeFile(stateBefore)).toString("utf8"));
    assert(state.a&&state.b&&(state.a.trace||state.b.trace));
  }
  await click("toggle-review");
  async function answer(i,wrong=false){
    const row=pairs[i], lesson=row[3];
    await select("classroom-locate",wrong?"8471":row[4]);
    await select("classroom-selection-side",row[5]);
    if(lesson==="gpu-margin"){
      await fill("classroom-answer-delta","-1");
      await fill("classroom-answer-budgetDelta","-1");
      await fill("classroom-answer-demandDelta","0");
    }else{
      await select("classroom-answer-side","left");
      if(lesson==="sparse-proof")await fill("classroom-answer-value","8473");
      if(lesson==="bound-kind"){
        await fill("classroom-answer-value","32768");await fill("classroom-answer-margin","6898167808");
      }
      if(lesson==="partial-coverage"){
        await fill("classroom-answer-commonExecuted","2");await select("classroom-can-prove","no");
      }
    }
    await click("classroom-check");
    await contains("classroom-outcome",wrong?"需要重试":"本次回答符合证据");
  }
  async function portable(i){
    const [name,l,r]=pairs[i];
    const folder=path.join(place,"copy-"+i);
    await fs.mkdir(folder);
    const files=["worksheet.json","first-data.json","second-data.json"].map(n=>path.join(folder,n));
    await Promise.all([manifest(name),report(l),report(r)].map((p,k)=>fs.copyFile(p,files[k])));
    return files;
  }
  async function student(i,withMismatch=false){
    const [m,l,r]=await portable(i);
    await mode("review");await mode("student");
    await pick("classroom-open",m);
    await contains("classroom-student","待选报告");
    if(withMismatch){
      await snap("awaiting","classroom-student");
      await pair(r,l);
      await contains("classroom-student","输入不匹配");
      await snap("mismatch","classroom-student");
      await click("classroom-swap");
    }else{
      await pick("open-right",r);
      await contains("classroom-student","待选报告");
      await pick("open-left",l);
    }
    await contains("classroom-ready","可以作答");
    return {m,l,r};
  }
  async function teacher(i){
    const [name,l,r,lesson,value]=pairs[i];
    await mode("review");await pair(report(l),report(r));await mode("teacher");
    await select("classroom-lesson",lesson);
    if(i===0)await select("classroom-focus",value);
    await click("classroom-prepare");
    await contains("classroom-teacher-preview","讲义指纹");
    if(i===0)await snap("teacher","classroom-teacher-preview");
    const target=path.join(place,"teacher-"+i+".json");
    await save("classroom-save-manifest",target);
    assert.deepEqual(JSON.parse(await fs.readFile(target,"utf8")),JSON.parse(await fs.readFile(manifest(name),"utf8")));
    if(i===0){
      saves.push("hold");
      await js(query("classroom-save-manifest")+".click()");
      for(let j=0;!pendingSave&&j<80;j++)await sleep(30);
      assert(pendingSave);
      const stale=path.join(place,"stale.json");
      await button("清除预览");
      pendingSave({canceled:false,filePath:stale});pendingSave=null;
      await sleep(180);await assert.rejects(fs.stat(stale));
    }
  }
  if(restart){
    await mode("student");
    assert.equal(await js("!!"+query("classroom-ready")),false);
    assert.equal(await js("!!"+query("review-alignment")),false);
    await student(0);await answer(0);
    await click("classroom-preview-json");
    await contains("classroom-evidence-preview","llmlab-classroom-evidence");
    const json=path.join(dir,"phase6-restart.json");
    await save("classroom-save-evidence",json);
    assert.deepEqual(await fs.readFile(json),await fs.readFile(path.join(dir,"phase6-evidence.json")));
    await snap("restart","classroom-ready");
    for(let i=1;i<4;i++){
      await student(i);await answer(i);await click("classroom-preview-json");
      await contains("classroom-evidence-preview","llmlab-classroom-evidence");
      const fresh=path.join(dir,"phase6-restart-"+i+".json");
      await save("classroom-save-evidence",fresh);
      assert.deepEqual(await fs.readFile(fresh),await fs.readFile(path.join(dir,"phase6-evidence-"+i+".json")));
    }
  }else{
    for(let i=0;i<pairs.length;i++)await teacher(i);
    const files=await student(0,true);
    await answer(0,true);
    await answer(0);
    await click("classroom-preview-json");
    await contains("classroom-evidence-preview","llmlab-classroom-evidence");
    const output=path.join(dir,"phase6-evidence.json");
    await save("classroom-save-evidence",output);
    await snap("evidence","classroom-evidence-preview");
    const data=JSON.parse(await fs.readFile(output,"utf8"));
    assert.equal(data.answer.delta,-1);assert.equal(data.outcome,"correct");
    await click("classroom-preview-md");
    await contains("classroom-evidence-preview","课堂证据单");
    const md=path.join(dir,"phase6-evidence.md");
    await save("classroom-save-evidence",md);
    const words=await fs.readFile(md,"utf8");
    assert.deepEqual(JSON.parse(words.split("\x60\x60\x60text\n")[1].split("\x60\x60\x60")[0]),data);
    const original=await fs.readFile(files.m);
    const wrongBytes=path.join(place,"rewritten.json");
    await fs.writeFile(wrongBytes,(await fs.readFile(files.l,"utf8")).replaceAll("\n","\r\n"));
    await pick("open-left",wrongBytes);await contains("classroom-student","输入不匹配");
    assert.equal(await js("!!"+query("classroom-ready")),false);
    await pick("open-left",files.l);await contains("classroom-ready","可以作答");
    await answer(0);
    const exactly=path.join(place,"exactly.json"), oversized=path.join(place,"oversized.json");
    await fs.writeFile(exactly,Buffer.concat([original,Buffer.alloc(16384-original.length,32)]));
    await fs.writeFile(oversized,Buffer.concat([original,Buffer.alloc(16385-original.length,32)]));
    await pick("classroom-open",exactly);await contains("classroom-ready","可以作答");
    await pick("classroom-open",oversized);await contains("classroom-info","16 KiB");
    const invalid=path.join(place,"invalid.json");
    await fs.writeFile(invalid,Buffer.from([0xff,0xfe,0x61]));
    await pick("classroom-open",invalid);await contains("classroom-info","UTF-8");
    const linked=path.join(place,"linked.json");
    await fs.link(files.m,linked);
    await pick("classroom-open",linked);await contains("classroom-info","无法读取");
    await fs.unlink(linked);
    await pick("classroom-open","https://example.invalid/foreign.json");await contains("classroom-info","无法读取");
    await click("classroom-open"); // Cancel once; there is no subsequent dialog.
    await contains("classroom-ready","可以作答");
    const oldOpen=dialog.showOpenDialog;
    let pendingOpen;
    dialog.showOpenDialog=()=>new Promise(resolve=>{pendingOpen=resolve;});
    const opening=js("window.classroomFiles.open()");
    for(let j=0;!pendingOpen&&j<80;j++)await sleep(30);
    assert(pendingOpen);
    await click("classroom-clear");
    pendingOpen({canceled:false,filePaths:[files.m]});
    assert.equal((await opening).status,"stale");
    dialog.showOpenDialog=oldOpen;
    await pick("classroom-open",files.m);await contains("classroom-ready","可以作答");
    await answer(0);
    await click("classroom-preview-json");
    await contains("classroom-evidence-preview","llmlab-classroom-evidence");
    saves.push(files.m.toUpperCase());await click("classroom-save-evidence");
    await contains("classroom-info","未改变");
    assert.deepEqual(await fs.readFile(files.m),original);
    saves.push(files.m.toUpperCase());
    const blockedSummary=await js("window.reviewFiles.save('json')");
    assert.equal(blockedSummary.status,"error","Ordinary comparison must not overwrite the active classroom manifest.");
    saves.push(files.m);
    const validReport=JSON.stringify(await fs.readFile(files.l,"utf8"));
    await assert.rejects(js("window.sweepFiles.report('json',"+validReport+")"),/previous file was not replaced/);
    assert.deepEqual(await fs.readFile(files.m),original);
    const target=path.join(place,"failed-save.json");
    const keep=Buffer.from("previous target");
    await fs.writeFile(target,keep);
    const rename=fs.rename;
    fs.rename=async (from,to)=>{if(to===target)throw Error("injected write failure");return rename(from,to);};
    try{
      saves.push(target);await click("classroom-save-evidence");
      await contains("classroom-info","未改变");
      assert.deepEqual(await fs.readFile(target),keep);
    }finally{fs.rename=rename;}
    assert.equal((await fs.readdir(place)).filter(n=>n.endsWith(".tmp")).length,0);
    await click("classroom-save-evidence"); // Cancel writing; old target remains.
    assert.deepEqual(await fs.readFile(target),keep);
    await click("classroom-reference");
    await answer(0);
    await contains("classroom-outcome","已看参考");
    await snap("one-byte","classroom-ready");
    for(let i=1;i<4;i++){
      await student(i);
      await answer(i);
      if(i===1){await contains("classroom-absolute","-57,344 B");await contains("classroom-absolute","未采样");}
      if(i===2){await contains("classroom-absolute","6,898,167,808 B");await contains("classroom-absolute","10,281,701,376 B");}
      if(i===3)await contains("classroom-absolute","未运行");
      await snap(["","sparse","model-bound","partial"][i],"classroom-ready");
      await click("classroom-preview-json");
      await contains("classroom-evidence-preview","llmlab-classroom-evidence");
      const output=path.join(dir,"phase6-evidence-"+i+".json");
      await save("classroom-save-evidence",output);
      const evidence=JSON.parse(await fs.readFile(output,"utf8"));
      assert.equal(evidence.outcome,"correct");
      assert.equal(evidence.lesson,pairs[i][3]);
      assert.deepEqual(evidence.answer,[
        null,{side:"left",value:8473},{side:"left",value:32768,margin:6898167808},
        {side:"left",commonExecuted:2,canProve:false},
      ][i]);
    }
    win.setContentSize(1040,760);
    view.setZoomFactor(1.25);
    assert.equal(await js("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1"),true);
    const reachable=["classroom-clear","classroom-locate","classroom-check","review-row-8473","review-scroll"];
    for(const id of reachable)assert.equal(await js(query(id)+".tabIndex>=0"),true,id);
    await js(query("classroom-open")+".focus()");
    view.sendInputEvent({type:"keyDown",keyCode:"Tab"});
    view.sendInputEvent({type:"keyUp",keyCode:"Tab"});
    await until("document.activeElement==="+query("classroom-clear"));
    await js(query("review-scroll")+".focus()");
    view.sendInputEvent({type:"keyDown",keyCode:"Right"});
    view.sendInputEvent({type:"keyUp",keyCode:"Right"});
    await until(query("review-scroll")+".scrollLeft>0");
    await js(query("review-scroll")+".scrollLeft="+query("review-scroll")+".scrollWidth");
    await until(query("review-scroll")+".scrollLeft+"+query("review-scroll")+".clientWidth>="+query("review-scroll")+".scrollWidth-2");
    await snap("narrow","review-scroll");
    view.setZoomFactor(1);
    await mode("review");
    await pair(path.join(dir,"pinned-qwen3-0.6b.json"),path.join(dir,"pinned-qwen3-4b.json"));
    await mode("teacher");await click("classroom-prepare");
    await contains("classroom-teacher-preview","讲义指纹");
    const pinned=path.join(place,"pinned-manifest.json");
    await save("classroom-save-manifest",pinned);
    await mode("student-reuse");await pick("classroom-open",pinned);
    await contains("classroom-ready","可以作答");
    await snap("pinned","classroom-student");
    await button("返回工作区");await until("!!"+query("simulation-status"));
    saves.push(stateAfter);await button("保存 / 另存为");
    assert.deepEqual(await completeFile(stateAfter),await completeFile(stateBefore));
    assert.equal((await fs.readdir(place)).filter(n=>n.endsWith(".tmp")).length,0);
  }
  win.destroy();console.log(restart?"PHASE6_RESTART_PASS":"PHASE6_DESKTOP_PASS");
}
run().then(()=>{clearTimeout(timeout);app.quit();},e=>{console.error(e);clearTimeout(timeout);app.exit(1);});
