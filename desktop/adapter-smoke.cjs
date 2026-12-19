const { revealWorkbenchControl, toolEntry } = require("./workbench-smoke-nav.cjs");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const { app, dialog } = require("electron");
const { start } = require("./main.cjs");

app.disableHardwareAcceleration();
const restart = process.argv.includes("--adapter-restart");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const watchdog = setTimeout(() => { console.error("Phase 8 desktop timed out"); app.exit(1); }, 120000);
const layout = "wide-gqa-v1";

async function run() {
  const dir = path.resolve("dist/desktop-smoke");
  await fs.mkdir(dir, { recursive: true });
  console.log("P8_WINDOW_START");
  const win = await start({ offline: true });
  console.log("P8_WINDOW_READY");
  const view = win.webContents;
  const js = (source) => view.executeJavaScript(source);
  const el = (selector) => "document.querySelector(" + JSON.stringify(selector) + ")";
  const p = (side) => '[data-adapter-side="' + side + '"] ';
  const field = (name, side) => (side ? p(side) : "") + '[data-field="' + name + '"]';
  const out = (side, name) => p(side) + '[data-output="' + name + '"]';
  const test = (name) => '[data-testid="' + name + '"]';
  const open = "#open-adapter", close = "#close-adapter", root = "#adapter-panel";
  async function until(condition) {
    for (let i = 0; i < 100; i++) {
      if (await js("Boolean(" + condition + ")")) return;
      await sleep(45);
    }
    throw Error("Missing expected UI state: " + condition);
  }
  async function click(selector) {
    const e = el(selector);
    await revealWorkbenchControl(js,view,e);
    await until(e + "&&!" + e + ".disabled");
    await js("void " + e + ".click()");
  }
  async function button(name) {
    const e = "Array.from(document.querySelectorAll('button')).find(b=>!b.disabled&&b.textContent.trim()===" + JSON.stringify(name) + ")";
    await revealWorkbenchControl(js,view,e);
    await until(e); await js("void " + e + ".click()");
  }
  async function edit(selector, value) {
    const e = el(selector);
    await until(e + "&&!" + e + ".disabled");
    await js("(()=>{const e=" + e + ";e.focus();e.select();})()");
    if (value === "") {
      view.sendInputEvent({ type: "keyDown", keyCode: "Backspace" });
      view.sendInputEvent({ type: "keyUp", keyCode: "Backspace" });
    } else await view.insertText(String(value));
    await until(e + ".value===" + JSON.stringify(String(value)));
  }
  async function select(selector, value) {
    const e = el(selector);
    await until(e);
    await js("(()=>{const e=" + e + ";e.value=" + JSON.stringify(value) + ";e.dispatchEvent(new Event('change',{bubbles:true}));})()");
    await until(e + ".value===" + JSON.stringify(value));
  }
  async function value(selector, expected, attr = "data-value") {
    await until(el(selector) + "?.getAttribute(" + JSON.stringify(attr) + ")===" + JSON.stringify(String(expected)));
    return await js(el(selector) + ".getAttribute(" + JSON.stringify(attr) + ")");
  }
  async function readValue(selector) {
    await until(el(selector));
    const raw = await js(el(selector) + ".getAttribute('data-value')");
    return raw === "unknown" ? null : /^-?\d+$/.test(raw) ? Number(raw) : raw;
  }
  async function snapshot(name, selector) {
    if (selector) await js("void " + el(selector) + ".scrollIntoView({block:'start'})");
    await js("Promise.race([new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))),new Promise(r=>setTimeout(r,300))])");
    const shot = await view.capturePage();
    assert(!shot.isEmpty());
    await fs.writeFile(path.join(dir, "p8-" + name + ".png"), shot.toPNG());
  }
  const boundary = (point) => p("right") + '[data-boundary="' + point + '"]';
  const point = async (kind, b, peak, margin) => {
    await value(boundary(kind), b);
    await value(boundary(kind), peak, "data-peak-bytes");
    await value(boundary(kind), margin, "data-margin-bytes");
    return [await readValue(boundary(kind)), Number(await js(el(boundary(kind)) + ".dataset.peakBytes")), Number(await js(el(boundary(kind)) + ".dataset.marginBytes"))];
  };
  const result = {};
  dialog.showMessageBoxSync = () => 0;
  await js("void (window.confirm=()=>true)");
  await require("./adapter-preflight-smoke.cjs")({win,view,js,el,p,field,out,open,close,until,click,edit,select,value,dir,restart});
  await button("新建");
  console.log("P8_EMPTY_WORKSPACE");
  await until(el(test("simulation-status")) + ".textContent.includes('unconfigured')");
  await click(open);
  console.log("P8_OPEN");
  assert(await js("document.querySelector('main.app-review-hidden').inert"));
  assert.equal(await js("!window.projectFiles||!window.sweepFiles||!window.reviewFiles||Reflect.ownKeys(window).some(k=>typeof k==='string'&&/adapterFiles|classroomFiles/i.test(k))"), false);
  await value(out("left", "trainableParameters"), 6815744);
  await value(out("right", "trainableParameters"), 6815744);
  await value(out("left", "marginBytes"), -4465369088);
  await value(out("right", "marginBytes"), 3596083200);
  await value(out("right", "peakBytes"), 4456980480);
  await value(out("right", "dominantStage"), "forward-backward");
  await value(out("right", "status"), "within-budget");
  const pick = (side, keys) => Promise.all(keys.map((key) => readValue(out(side, key))));
  result.default = {
    left: await pick("left", ["trainableParameters", "peakBytes", "marginBytes", "dominantStage", "status"]),
    right: await pick("right", ["trainableParameters", "peakBytes", "marginBytes", "dominantStage", "status"]),
  };
  if (!restart) {
    console.log("P8_DEFAULT_BILL");
    await snapshot("default", root);
    console.log("P8_DEFAULT_SCREENSHOT");
    await click(p("right") + '[data-matrix="v_proj"]');
    await value(p("right") + '[data-matrix-detail="v_proj"] [data-output="matrixOutput"]', 1024);
    await snapshot("matrix", p("right") + '[data-matrix-detail="v_proj"]');
    await click(p("right") + "details[data-base]>summary");
    await value(out("right", "metadataBytes"), 354418688);
    await value(out("right", "blocks"), 88604672);
    await snapshot("encoding", p("right") + "details[data-base]");
    const line = "[data-phase] [data-budget-line]";
    assert.deepEqual(await js("Array.from(document.querySelectorAll(" + JSON.stringify(line) + "),e=>[e.dataset.value,e.style.left])").then(x => {
      assert.equal(x.length,4); assert.equal(new Set(x.map(z=>z[1])).size,1); return x.map(z=>z[0]);
    }), Array(4).fill("8053063680"));
    await select(field("unit"), "B");
    await value(out("right","marginBytes"),3596083200);
    await edit(field("rank","right"),32);
    await value(out("right","trainableParameters"),13631488);
    await value(out("left","trainableParameters"),6815744);
    await edit(field("rank","right"),"");
    await value(field("rank","right"),true,"aria-invalid");
    assert.equal(await js(el(out("right","peakBytes")) + "===null"),true);
    assert.equal(await js(el(p("right")+'[data-action="boundary"]') + ".disabled"),true);
    await value(out("left","peakBytes"),12518432768);
    await js("void "+el(field("rank","right"))+".focus()");
    assert(await js("document.activeElement===" + el(field("rank","right"))));
    await edit(field("rank","right"),"1e2");
    await value(field("rank","right"),true,"aria-invalid");
    await edit(field("rank","right"),16);
    await value(out("right","trainableParameters"),6815744);
    await value('[data-difference="peakBytes"]',-8061452288);
    await click('[data-action="swap"]');
    await value('[data-difference="peakBytes"]',8061452288);
    await click('[data-action="swap"]');
    await value('[data-difference="peakBytes"]',-8061452288);
    await click('[data-action="copy"]');
    await value('[data-difference="peakBytes"]',0);
    await edit(field("rank","right"),32);
    await value(out("left","trainableParameters"),6815744);
    await click('[data-action="reset"]');
    await click(p("right") + "details[data-advanced]>summary");
    await edit(field("updateWorkspaceMiB","right"),2048);
    await value(out("right","dominantStage"),"update");
    await value(out("right","peakBytes"),5708980224);
    await snapshot("update-peak",p("right")+'[data-phase="update"]');
    await click(field("updateWorkspaceMiBUnknown","right"));
    await value(out("right","peakBytes"),"unknown");
    await click(field("updateWorkspaceMiBUnknown","right"));
    assert.equal(await js(el(field("updateWorkspaceMiB","right"))+".value"),"2048");
    await value(out("right","dominantStage"),"update");
    await value(out("right","peakBytes"),5708980224);
    await edit(field("forwardWorkspaceMiB","right"),512);
    await click(field("forwardWorkspaceMiBUnknown","right"));
    await click(field("forwardWorkspaceMiBUnknown","right"));
    assert.equal(await js(el(field("forwardWorkspaceMiB","right"))+".value"),"512");
    await edit(field("forwardWorkspaceMiB","right"),"");
    await click(field("forwardWorkspaceMiBUnknown","right"));
    await click(field("forwardWorkspaceMiBUnknown","right"));
    await value(field("forwardWorkspaceMiB","right"),true,"aria-invalid");
    assert.equal(await js(el(field("forwardWorkspaceMiB","right"))+".value"),"");
    assert.equal(await js(el(out("right","peakBytes"))+"===null"),true);
    await value(out("left","peakBytes"),12518432768);
    await edit(field("forwardWorkspaceMiB","right"),256);
    await edit(field("updateWorkspaceMiB","right"),128);
    if(!await js(el(p("right")+"details[data-base]")+".open")) await click(p("right")+"details[data-base]>summary");
    await value(out("right","otherBytes"),262676480);
    assert.match(await js(el(out("right","otherBytes"))+".parentElement.textContent"),/未量化.*嵌入.*归一化/);
    assert.match(await js(el(field("otherBytes"))+".parentElement.textContent"),/预算.*其他占用/);
    assert.equal(await js(el(field("otherBytes"))+".value"),"0");
  }
  await edit(field("sequenceLength","right"),4096);
  await edit(field("microBatch","right"),4);
  await value(out("right","peakBytes"),8215076864);
  await value(out("right","marginBytes"),-162013184);
  await click(p("right")+'[data-action="boundary"]');
  await value(out("right","maxMicroBatch"),3);
  result.layerwise={current:await pick("right",["peakBytes","marginBytes","dominantStage"]),passing:await point("passing",3,7141335040,911728640),failing:await point("failing",4,8215076864,-162013184)};
  assert.equal(await js(el(field("microBatch","right"))+".value"),"4");
  if(!restart) await snapshot("before-recompute",p("right")+'[data-boundary-kind]');
  await select(field("activation","right"),"segment4");
  await value(out("right","peakBytes"),5396504576);
  await value(out("right","marginBytes"),2656559104);
  await click(p("right")+'[data-action="boundary"]');
  await value(out("right","maxMicroBatch"),11);
  result.segment4={current:await pick("right",["peakBytes","marginBytes","dominantStage"]),passing:await point("passing",11,7980195840,72867840),failing:await point("failing",12,8349294592,-296230912)};
  assert.equal(await js(el(field("microBatch","right"))+".value"),"4");
  if(!restart) await snapshot("recompute-boundary",p("right")+'[data-boundary-kind]');
  if(!await js(el(p("right")+"details[data-advanced]")+".open")) await click(p("right")+"details[data-advanced]>summary");
  await click(field("forwardWorkspaceMiBUnknown","right"));
  await value(out("right","status"),"insufficient-evidence");
  await value(out("right","peakBytes"),"unknown");
  await value(out("right","marginBytes"),"unknown");
  await value(out("right","lowerBoundBytes"),5128069120);
  await click(p("right")+'[data-action="boundary"]');
  await value(p("right")+"[data-boundary-kind]","unknown","data-boundary-kind");
  const unknownText=await js(el(out("right","status"))+".textContent");
  assert.match(unknownText,/工作区/);
  result.unknown=await pick("right",["peakBytes","marginBytes","lowerBoundBytes","status"]);
  if(!restart) await snapshot("unknown",out("right","status"));
  if (!restart) {
    win.setContentSize(1040,760);
    view.setZoomFactor(1.25);
    await until(el(root)+".scrollWidth<="+el(root)+".clientWidth+1");
    await until("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1");
    await js("void "+el(close)+".focus()");
    view.sendInputEvent({type:"keyDown",keyCode:"Tab"}); view.sendInputEvent({type:"keyUp",keyCode:"Tab"});
    await until(el(root)+".contains(document.activeElement)&&document.activeElement!=="+el(close));
    await snapshot("narrow",root);
    view.setZoomFactor(1);
    await click(close);
    await until("document.activeElement==="+el(toolEntry));
    await click(test("toggle-sweep"));
    assert.equal(await js(el(open)+".disabled"),true);
    await click(test("toggle-sweep"));
    await click(test("toggle-sampling"));
    await until(el(test("sampling-page")));
    await click(test("sampling-exit"));
    await click(open);
    await value(out("right","peakBytes"),4456980480);
    await click(close);
    const area = await fs.mkdtemp(path.join(dir,"adapter-isolation-"));
    const fixture = path.resolve("examples/phase2-migration/traced-ab-v2.llmlab");
    dialog.showOpenDialog = async () => ({canceled:false,filePaths:[fixture]});
    await button("打开");
    await until("Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='恢复 B')");
    const includeTrace=el('[aria-label="保存时附带轨迹"]');
    await revealWorkbenchControl(js,view,includeTrace);
    if(!await js(includeTrace+".checked"))await click('[aria-label="保存时附带轨迹"]');
    const before=path.join(area,"before.llmlab"),after=path.join(area,"after.llmlab");
    const saves=[before,after];
    dialog.showSaveDialog=async()=>({canceled:false,filePath:saves.shift()});
    await button("保存 / 另存为");
    for(let i=0;i<80&&saves.length===2;i++)await sleep(40);
    let bytes;
    for(let i=0;i<80&&!bytes;i++){try{bytes=await fs.readFile(before);}catch{await sleep(50);}}
    assert(bytes);
    await click(open);await value(out("right","marginBytes"),3596083200);await click(close);
    await button("保存 / 另存为");
    let restored;
    for(let i=0;i<80&&!restored;i++){try{restored=await fs.readFile(after);}catch{await sleep(50);}}
    assert.deepEqual(restored,bytes);
    await js("void ("+el(test("config-editor"))+".open=true)");
    await edit('[aria-label="草稿内容"]',"adapter-isolation-unsaved-draft");
    await click(open);await click(close);
    assert.equal(await js(el('[aria-label="草稿内容"]')+".value"),"adapter-isolation-unsaved-draft");
    await js("(()=>{const buttons=Array.from(document.querySelectorAll('button'));buttons.find(b=>b.textContent.trim()==='Run').click();buttons.find(b=>b.textContent.trim()==='Pause').click();})()");
    await until(el(test("simulation-status"))+".textContent.includes('paused')");
    assert.equal(await js(el(open)+".disabled"),true);
  } else await snapshot("restart",out("right","status"));

  // The independent process agrees with the same pure Node entry without injecting a bill or modifying the UI.
  const nodeScript = [
    "import { defaultAdapterPlan, DEFAULT_ADAPTER_BUDGET, estimateAdapterMemory, findMaxMicroBatch } from './src/adapter-memory.ts';",
    "const layout='wide-gqa-v1', l=defaultAdapterPlan(layout,'lora'),r=defaultAdapterPlan(layout,'qlora'), b=DEFAULT_ADAPTER_BUDGET;",
    "const e=p=>estimateAdapterMemory(layout,p,b), p0=e(l),p1=e(r);",
    "const d=x=>[x.trainableParameters,x.peakBytes,x.marginBytes,x.dominantStage,x.status], c=x=>[x.peakBytes,x.marginBytes,x.dominantStage];",
    "const point=x=>[x.microBatch,x.peakBytes,x.marginBytes];",
    "const conf=activation=>({...r,sequenceLength:4096,microBatch:4,activation});",
    "const cfg=activation=>{const p=conf(activation),f=findMaxMicroBatch(layout,p,b);return {current:c(e(p)),passing:point(f.passing),failing:point(f.failing)}};",
    "const u=e({...conf('segment4'),forwardWorkspaceMiB:null});",
    "console.log(JSON.stringify({default:{left:d(p0),right:d(p1)},layerwise:cfg('layerwise'),segment4:cfg('segment4'),unknown:[u.peakBytes,u.marginBytes,u.lowerBoundBytes,u.status]}));",
  ].join("\n");
  console.log("P8_COMPARE_NODE");
  const node = JSON.parse(execFileSync("node",["--input-type=module","-e",nodeScript],{ encoding:"utf8",windowsHide:true }));
  assert.deepEqual(result,node);
  const evidence=path.join(dir,restart?"phase8-restart.json":"phase8-results.json");
  await fs.writeFile(evidence,JSON.stringify(result,null,2)+"\n");
  if(restart) assert.deepEqual(await fs.readFile(evidence),await fs.readFile(path.join(dir,"phase8-results.json")));
  win.destroy();
  console.log(restart?"PHASE8_RESTART_PASS":"PHASE8_DESKTOP_PASS");
}
run().then(()=>{clearTimeout(watchdog);app.quit();}, error=>{console.error(error);clearTimeout(watchdog);app.exit(1);});
