const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const path=require("node:path");
const {app,dialog}=require("electron");
const {start}=require("./main.cjs");
app.disableHardwareAcceleration();
const restart=process.argv.includes("--review-restart");
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const timeout=setTimeout(()=>app.exit(1),120000);
async function run(){
  const dir=path.resolve("dist/desktop-smoke");
  await fs.mkdir(dir,{recursive:true});
  const fixtures=path.resolve("examples/report-review");
  const pick=name=>path.join(fixtures,name+".json");
  const input=["pressure-left","pressure-right"];
  const queue=input.map(pick);
  const saves=[];
  dialog.showOpenDialog=async()=>{const file=queue.shift();return file?{canceled:false,filePaths:[file]}:{canceled:true,filePaths:[]};};
  dialog.showSaveDialog=async()=>{const file=saves.shift();return file?{canceled:false,filePath:file}:{canceled:true};};
  const before=await Promise.all(input.map(name=>fs.readFile(pick(name))));
  const win=await start({offline:true}),view=win.webContents;
  const js=s=>view.executeJavaScript(s);
  async function until(s){for(let i=0;i<120;i++){if(await js(s))return;await pause(90);}throw Error("Expected: "+s);}
  async function click(id){
    const selector=JSON.stringify("[data-testid="+id+"]");
    await until("document.querySelector("+selector+")&&!document.querySelector("+selector+").disabled");
    await js("document.querySelector("+selector+").click()");
    if(id.startsWith("open-"))await until("!document.querySelector("+selector+").disabled");
  }
  const button=(name)=>js("Array.from(document.querySelectorAll('button')).find(b=>!b.disabled&&b.textContent.trim()==="+JSON.stringify(name)+").click()");
  async function lesson(name,answer){
    await js("document.querySelector('[data-testid=review-lessons]').open=true");
    await button(name);
    await js("(()=>{const x=document.querySelector('[aria-label="+JSON.stringify("练习答案")+"]');x.focus();x.select();})()");
    await view.insertText(answer);
    await button("检查答案");
    await until("document.querySelector('[data-testid=review-feedback]').textContent.startsWith('正确')");
  }
  const shots=new Set();
  const snap=async(name)=>{
    await js("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
    await pause(260);
    const img=await view.capturePage(),bytes=img.toPNG();
    assert(!img.isEmpty());const sha=require("node:crypto").createHash("sha256").update(bytes).digest("hex");
    assert(!shots.has(sha),"Screenshot must change");shots.add(sha);
    await fs.writeFile(path.join(dir,"p5-"+name+".png"),bytes);
  };
  await until("!!document.querySelector('[data-testid=toggle-review]')");
  const checkpoints=await fs.mkdtemp(path.join(dir,"review-state-"));
  const stateFile=path.join(checkpoints,"before.llmlab");
  const stateAfter=path.join(checkpoints,"after.llmlab");
  const waitFile=async(p)=>{
    for(let i=0;i<80;i++){try{return JSON.parse(await fs.readFile(p,"utf8"));}catch{await pause(40);}}
    throw Error("Workspace checkpoint was not saved");
  };
  let projectBefore;
  if(!restart){
    const fixture=path.resolve("examples/phase2-migration");
    const candidates=(await fs.readdir(fixture)).filter(p=>p.endsWith(".llmlab"));
    if(candidates.length){
      queue.unshift(path.join(fixture,candidates.find(f=>f.includes("v2"))??candidates[0]));
      await button("打开");
      await pause(350);
    }
    saves.push(stateFile);
    await button("保存 / 另存为");
    projectBefore=await waitFile(stateFile);
  }
  const controlBefore=await js("document.querySelector('[data-testid=simulation-status]').textContent");
  await click("toggle-review");
  await until("!!document.querySelector('[data-testid=report-review]')");
  assert.equal(await js("!!document.querySelector('[data-testid=review-alignment]')"),false);
  await click("open-left");
  await until("document.querySelector('[data-testid=review-left]').textContent.includes('phase3-resource-v1')");
  assert.equal(await js("!!document.querySelector('[data-testid=review-alignment]')"),false);
  await click("open-right");
  await until("document.querySelector('[data-testid=review-alignment]')?.textContent.includes('3')");
  await js("(()=>{const row=document.querySelector('[data-testid=review-row-8472]');row.focus();row.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));})()");
  await until("document.querySelector('[data-testid=review-detail]')?.textContent.includes('-1 B')");
  if(!restart)await lesson("一字节差异","-1");
  await snap(restart?"restart":"8472");
  const json=path.join(dir,restart?"phase5-restart.json":"phase5-comparison.json");
  saves.push(json);
  await button("预览 JSON 摘要");
  await until("!!document.querySelector('[data-testid=review-preview]')");
  await button("另存 json");
  await until("document.querySelector('[data-testid=review-message]').textContent.includes('已保存')");
  const canonical=JSON.parse(await fs.readFile(json,"utf8"));
  assert.equal(canonical.firstNumericDifference,8471);
  assert.equal(canonical.firstConclusionChange,8472);
  if(restart){
    assert.deepEqual(canonical,JSON.parse(await fs.readFile(path.join(dir,"phase5-comparison.json"),"utf8")));
  }else{
    await snap("preview");
    const md=path.join(dir,"phase5-comparison.md");
    saves.push(md);
    await button("预览 Markdown 摘要");
    await button("另存 md");
    await until("document.querySelector('[data-testid=review-message]').textContent.includes('已保存')");
    assert.match(await fs.readFile(md,"utf8"),/direction: right minus left/i);
    saves.push(pick("pressure-left"));
    await button("预览 JSON 摘要");
    await button("另存 json");
    await until("document.querySelector('[data-testid=review-message]').textContent.includes('Cannot save')");
    const bad=path.join(dir,"phase5-invalid.json");
    await fs.writeFile(bad,Buffer.from([0xff,0xfe,0x61]));
    queue.push(bad);
    await click("open-right");
    await until("document.querySelector('[data-testid=review-message]').textContent.includes('UTF-8')");
    assert(await js("!!document.querySelector('[data-testid=review-row-8472]')"));
    await snap("invalid-replacement");
    const sandbox=await fs.mkdtemp(path.join(dir,"review-files-"));
    const sameLeft=path.join(sandbox,"left","same.json"),sameRight=path.join(sandbox,"right","same.json");
    await fs.mkdir(path.dirname(sameLeft),{recursive:true});
    await fs.mkdir(path.dirname(sameRight),{recursive:true});
    await fs.copyFile(pick("pressure-left"),sameLeft);
    await fs.copyFile(pick("pressure-right"),sameRight);
    queue.push(sameLeft,sameRight);
    await click("open-left");await click("open-right");
    await until("document.querySelector('[data-testid=review-row-8472]')?.closest('tr').children[7].textContent==='-1 B'");
    const hardlink=path.join(sandbox,"linked.json");
    await fs.link(sameRight,hardlink);
    queue.push(hardlink);await click("open-right");
    await until("document.querySelector('[data-testid=review-message]').textContent.includes('unlinked')");
    await fs.unlink(hardlink);
    const oversized=path.join(sandbox,"oversized.json");
    await fs.writeFile(oversized,Buffer.alloc(1048577,32));
    queue.push(oversized);await click("open-right");
    await until("document.querySelector('[data-testid=review-message]').textContent.includes('exceeds 1 MiB')");
    queue.push(path.resolve("examples/phase4-redacted-summary.json"));await click("open-right");
    await until("document.querySelector('[data-testid=review-message]').textContent.includes('structure')");
    await click("open-right"); // Dialog cancellation.
    assert(await js("!!document.querySelector('[data-testid=review-row-8472]')"));
    saves.push(sameLeft.toUpperCase());
    await button("预览 JSON 摘要");await button("另存 json");
    await until("document.querySelector('[data-testid=review-message]').textContent.includes('Cannot save')");
    assert.deepEqual(await fs.readFile(sameLeft),before[0]);
    assert.deepEqual(await fs.readFile(sameRight),before[1]);
    const held=dialog.showOpenDialog;
    let finishDialog;
    dialog.showOpenDialog=()=>new Promise(resolve=>{finishDialog=resolve;});
    const opening=js("window.reviewFiles.open('right')");
    for(let i=0;i<80&&!finishDialog;i++)await pause(20);
    assert(finishDialog);
    await js("window.reviewFiles.clear('right')");
    finishDialog({canceled:false,filePaths:[sameRight]});
    assert.equal((await opening).status,"stale");
    dialog.showOpenDialog=held;
    queue.push(sameRight);await click("open-right");
    await until("document.querySelector('[data-testid=review-row-8472]')?.closest('tr').children[7].textContent==='-1 B'");
    await button("交换左右");
    await until("!!document.querySelector('[data-testid=review-row-8472]')");
    await click("review-row-8472");
    await until("document.querySelector('[data-testid=review-row-8472]')?.closest('tr').children[7].textContent==='1 B'");
    await button("交换左右");
    queue.push(pick("partial"));
    await click("open-right");
    await until("document.querySelector('[data-testid=review-right]').textContent.includes('cancelled')");
    await snap("partial");
    queue.push(pick("sparse-left"),pick("phase4-b-context"));
    await click("open-left");
    await until("document.querySelector('[data-testid=review-left]').textContent.includes('原报告未证明')");
    await click("open-right");
    await until("document.querySelector('[data-testid=review-right]').textContent.includes('8472')");
    await lesson("稀疏样本","左侧");
    await snap("sparse");
    queue.push(pick("model-limit"));
    await click("open-left");
    await until("document.querySelector('[data-testid=review-left]').textContent.includes('报告上限：32768')");
    await lesson("两类边界","左侧");
    await snap("model-limit");
    win.setSize(1040,760);view.setZoomFactor(1.25);
    await until("document.querySelector('[data-testid=review-scroll]').scrollWidth>document.querySelector('[data-testid=review-scroll]').clientWidth");
    const far=await js("(()=>{const p=document.querySelector('[data-testid=review-scroll]');p.scrollLeft=p.scrollWidth;return {end:p.scrollLeft,expected:p.scrollWidth-p.clientWidth,overflow:document.scrollingElement.scrollWidth-document.scrollingElement.clientWidth};})()");
    assert(far.end>0&&Math.abs(far.end-far.expected)<3&&far.overflow<3,JSON.stringify(far));
    await js("document.querySelector('[data-testid=review-scroll]').scrollIntoView({block:'center'})");
    await snap("narrow");
    await button("返回工作区");
    await until("!document.querySelector('[data-testid=report-review]')");
    assert.equal(await js("document.querySelector('[data-testid=simulation-status]').textContent"),controlBefore);
    saves.push(stateAfter);
    await button("保存 / 另存为");
    assert.deepEqual(await waitFile(stateAfter),projectBefore);
  }
  const after=await Promise.all(input.map(name=>fs.readFile(pick(name))));
  assert.deepEqual(before,after);
  console.log(restart?"PHASE5_RESTART_PASS":"PHASE5_DESKTOP_PASS");
}
run().then(()=>{clearTimeout(timeout);app.exit(0);},e=>{clearTimeout(timeout);console.error(e);app.exit(1);});
