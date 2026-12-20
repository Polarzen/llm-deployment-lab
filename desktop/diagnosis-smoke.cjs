const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { mkdtempSync, readFileSync, realpathSync, statSync } = require("node:fs");
const fs = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { app, dialog } = require("electron");
const { start } = require("./main.cjs");

const identity = process.argv.includes("--identity");
const scheduling = process.argv.includes("--scheduling");
const sharedPrefix = process.argv.includes("--shared-prefix");
const architectures = process.argv.includes("--architectures");
const frameworks = process.argv.includes("--frameworks");
const restart = process.argv.includes("--diagnosis-restart");
const repairOptions = process.argv.includes("--repair-options");
const workbenchBlank = process.argv.includes("--workbench-blank");
const phase = workbenchBlank ? "phase25-blank" : repairOptions ? "phase24" : scheduling ? "phase19" : sharedPrefix ? "phase18" : architectures ? "phase17" : frameworks ? "phase16" : identity ? "phase14" : "phase13";
const folder = path.resolve("dist/desktop-smoke");
const file = path.join(folder, restart ? phase + "-restart.json" : phase + "-results.json");
const checkout = createHash("sha256")
  .update(realpathSync(process.cwd()))
  .digest("hex")
  .slice(0, 24);
const pointer = path.join(tmpdir(), "llmlab-" + phase + "-" + checkout + ".json");
const prefix = "llmlab-" + phase + "-profile-";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function newProfile() {
  assert(!app.commandLine.hasSwitch("user-data-dir"));
  if (!restart) return mkdtempSync(path.join(tmpdir(), prefix));
  const saved = JSON.parse(readFileSync(pointer, "utf8"));
  assert(Number.isSafeInteger(saved.pid) && saved.pid > 0 && saved.pid !== process.pid);
  assert.equal(path.resolve(path.dirname(saved.profile)), path.resolve(tmpdir()));
  assert(path.basename(saved.profile).startsWith(prefix) && statSync(saved.profile).isDirectory());
  assert.deepEqual(
    JSON.parse(readFileSync(path.join(saved.profile, phase + "-marker.json"), "utf8")),
    { checkout, pid: saved.pid },
  );
  return saved.profile;
}
async function run() {
  const profile = newProfile();
  app.setPath("userData", profile);
  app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
  if (!app.commandLine.hasSwitch("disable-features"))
    app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
  app.disableHardwareAcceleration();
  if (!restart) await fs.rm(pointer, { force: true });
  await fs.mkdir(folder, { recursive: true });
  await fs.rm(file, { force: true });
  if (identity) require("electron").nativeTheme.themeSource = "light";
  const win = await start({ offline: true });
  const content = win.webContents;
  const js = async (code) => {
    try {
      return await content.executeJavaScript(code);
    } catch (error) {
      let context;
      try {
        context = await content.executeJavaScript(`({
          focus: document.activeElement?.outerHTML.slice(0, 180),
          state: document.querySelector(".diagnosis")?.getAttribute("data-revision"),
          controls: Array.from(document.querySelectorAll("button, select, input"))
            .filter(el=>el.getClientRects().length)
            .slice(0, 30).map(el=>[el.id || el.name || el.innerText, el.disabled])
        })`);
      } catch (captureError) {
        context = String(captureError);
      }
      console.error("Renderer evaluation failed", { code, context, error });
      throw error;
    }
  };
  const el = (s) => "document.querySelector(" + JSON.stringify(s) + ")";
  const all = (s) => "Array.from(document.querySelectorAll(" + JSON.stringify(s) + "))";
  const get = (s, key) => js(el(s) + "?.getAttribute(" + JSON.stringify(key) + ")??null");
  const val = (s) => js(el(s) + "?.value");
  async function until(expression, label = expression) {
    for (let i = 0; i < 180; i++) {
      if (await js("Boolean(" + expression + ")")) return;
      await sleep(30);
    }
    console.log(
      await js(
        "JSON.stringify([document.activeElement.outerHTML.slice(0,120),document.activeElement.matches(':focus-visible'),getComputedStyle(document.activeElement).outline,document.activeElement.getBoundingClientRect(),[innerWidth,innerHeight],...['.canvas','.react-flow__viewport','.react-flow__node.located.selected'].map(s=>document.querySelector(s)?.getBoundingClientRect())])",
      ),
    );
    await shot("debug", ".canvas");
    throw Error("Window state not reached: " + label);
  }
  const waitAttr = (s, k, v) =>
    until(
      el(s) + "?.getAttribute(" + JSON.stringify(k) + ")===" + JSON.stringify(String(v)),
      s + " " + k + "=" + v,
    );
  const focusIs = (s) => until("document.activeElement===" + el(s), "focus " + s);
  const text = async (s) => {
    await reveal(s);
    await until(el(s) + "?.getClientRects().length", s);
    return js(el(s) + ".innerText");
  };
  function key(keyCode, modifiers = []) {
    for (const type of ["keyDown", "keyUp"]) content.sendInputEvent({ type, keyCode, modifiers });
  }
  async function reveal(s) {
    const id=await js(el(s)+"?.closest('[data-workbench-section][hidden],.workbench-popup[hidden]')?.id??null");
    if(!id)return;
    const tab='[aria-controls="'+id+'"]';
    await focus(tab);key("Space");
    await until(el(tab)+"?.matches('[aria-pressed=true],[aria-expanded=true]')","opened "+id);
  }
  async function ready(s) {
    await reveal(s);
    await until(el(s) + "?.getClientRects().length && !" + el(s) + ".disabled", s);
    win.focus();
    content.focus();
  }
  async function focus(s) {
    await ready(s);
    await js("void " + el(s) + ".focus()");
    await focusIs(s);
  }
  async function press(s) {
    await focus(s);
    if(!s.endsWith(" summary")){key("Space");return;}
    // This legacy setup opens the real details element via its native activation handler.
    // It is not counted as pointer/keyboard evidence; Phase 25 covers those routes separately.
    await js("void "+el(s)+".click()");
  }
  async function named(label) {
    const raw=all("button")+".find(b=>b.textContent.trim()==="+JSON.stringify(label)+")";
    const group=await js("("+raw+")?.closest('[hidden].workbench-popup,[hidden][data-workbench-section]')?.id??null");
    if(group){await focus('[aria-controls="'+group+'"]');key("Space");await until("!"+el("#"+group)+".hidden","opened "+group);}
    const target =
      "(" +
      all("button") +
      ".find(b=>b.getClientRects().length&&!b.disabled&&b.innerText.trim()===" +
      JSON.stringify(label) +
      "))";
    await until(target, "visible named button " + label);
    win.focus();
    content.focus();
    await js("void " + target + ".focus()");
    await until("document.activeElement===" + target, "focused named button " + label);
    key("Space");
  }
  async function edit(s, v) {
    await focus(s);
    // Select the real input text before sending native editing events. The hosted
    // Windows runner did not reliably route Ctrl+A immediately after focus.
    await js("void " + el(s) + ".select()");
    if (v === "") key("Backspace");
    else await content.insertText(String(v));
    await until(el(s) + "?.value===" + JSON.stringify(String(v)), s + " draft");
  }
  async function choose(s, target) {
    await focus(s);
    const delta = await js(
      "(()=>{const e=" +
        el(s) +
        ";return Array.from(e.options).findIndex(o=>o.value===" +
        JSON.stringify(target) +
        ")-e.selectedIndex})()",
    );
    for (let i = 0; i < Math.abs(delta); i++) key(delta < 0 ? "Up" : "Down");
    await until(el(s) + "?.value===" + JSON.stringify(target));
  }
  async function visibleFocus(s) {
    await focusIs(s);
    const condition =
      "document.activeElement===" +
      el(s) +
      " && (()=>{const e=document.activeElement,r=e.getBoundingClientRect(),c=getComputedStyle(e);" +
      "const ring=e.id==='located'?c.outlineStyle==='solid'&&parseFloat(c.outlineWidth)>=2:e.matches(':focus-visible');" +
      "return ring&&r.bottom>0&&r.top<innerHeight&&r.right>0&&r.left<innerWidth})()";
    await until(condition, "visible keyboard focus: " + s);
    // Use the observed visible-focus sample, not a second check racing scroll.
    return true;
  }
  async function tabTo(s) {
    await reveal(s);
    for (let i = 0; i < 250; i++) {
      if (await js("document.activeElement===" + el(s))) {
        if (sharedPrefix && !(await js("document.activeElement.matches(':focus-visible')"))) {
          // A prior action can leave this button focused in pointer modality.
          // Re-enter with actual keyboard events before verifying its focus ring.
          key("Tab", ["shift"]);
          await until("document.activeElement!==" + el(s), "keyboard leaves pre-focused control");
          key("Tab");
          await focusIs(s);
        }
        assert(await visibleFocus(s), s);
        return;
      }
      await js("window.lastTabTarget=document.activeElement;void 0");
      key("Tab");
      await until("document.activeElement!==window.lastTabTarget", "keyboard tab movement");
    }
    throw Error("Keyboard tab order missed " + s);
  }
  async function shot(name, s, phasePrefix) {
    await reveal(s);
    await until(el(s) + "?.getClientRects().length", name);
    await js("void " + el(s) + ".scrollIntoView({block:'center',inline:'nearest'})");
    await js("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))");
    const image = await content.capturePage();
    assert(!image.isEmpty());
    await fs.writeFile(
      path.join(folder, (phasePrefix ?? (workbenchBlank ? "p25-blank-" : repairOptions ? "p24-baseline-" : scheduling ? "p19-" : sharedPrefix ? "p18-" : architectures ? "p17-" : frameworks ? "p16-" : identity ? "p14-" : "p13-")) + (restart ? "restart-" : "") + name + ".png"),
      image.toPNG(),
    );
  }
  const revision = () => get(".diagnosis", "data-revision");
  const state = (s) =>
    until(el("[data-testid=simulation-status]") + ".textContent===" + JSON.stringify(s), s);
  const change = async (name) => {
    const prev = await revision();
    await named(name);
    await until(el(".diagnosis") + ".dataset.revision!==" + JSON.stringify(prev), name + " commit");
  };
  const typeNumber = edit;
  const save = async (name) => {
    const filePath = path.join(profile, name + ".llmlab");
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    await named("保存 / 另存为");
    await until(el(".message") + ".textContent.includes(" + JSON.stringify(name + ".llmlab") + ")");
    return fs.readFile(filePath, "utf8");
  };
  await until(
    el(".diagnosis") + "?.dataset.count==='0' && " + all(".react-flow__node") + ".length===7",
    "empty session",
  );
  await js("void (window.confirm=()=>true)");
  if (frameworks || architectures || sharedPrefix || scheduling) {
    const {business,raw,phase20,phase21,phase22}=await (scheduling ? require("./request-scheduling-smoke.cjs") : sharedPrefix ? require("./prefix-smoke.cjs") : architectures ? require("./architectures-smoke.cjs") : require("./frameworks-smoke.cjs"))({win,content,profile,folder,restart,js,el,all,until,get,val,text,key,focus,focusIs,press,named,reveal,edit,change,choose,visibleFocus,tabTo,shot,revision,state,waitAttr,save});
    await fs.writeFile(file,JSON.stringify(business,null,2)+"\n");
    await fs.writeFile(path.join(folder,phase+(restart?"-restart-process.json":"-normal-process.json")),JSON.stringify(raw,null,2)+"\n");
    if(phase20) {
      const extraFile=path.join(folder,restart?"phase20-restart.json":"phase20-results.json");
      await fs.writeFile(extraFile,JSON.stringify(phase20.business,null,2)+"\n");
      await fs.writeFile(path.join(folder,restart?"phase20-restart-process.json":"phase20-normal-process.json"),JSON.stringify(phase20.raw,null,2)+"\n");
      if(restart)assert.deepEqual(await fs.readFile(extraFile),await fs.readFile(path.join(folder,"phase20-results.json")));
    }
    if(phase21) {
      const extraFile=path.join(folder,restart?"phase21-restart.json":"phase21-results.json");
      await fs.writeFile(extraFile,JSON.stringify(phase21.business,null,2)+"\n");
      await fs.writeFile(path.join(folder,restart?"phase21-restart-process.json":"phase21-normal-process.json"),JSON.stringify(phase21.raw,null,2)+"\n");
      if(restart)assert.deepEqual(await fs.readFile(extraFile),await fs.readFile(path.join(folder,"phase21-results.json")));
    }
    if(phase22) {
      const extraFile=path.join(folder,restart?"phase22-restart.json":"phase22-results.json");
      await fs.writeFile(extraFile,JSON.stringify(phase22.business,null,2)+"\n");
      await fs.writeFile(path.join(folder,restart?"phase22-restart-process.json":"phase22-normal-process.json"),JSON.stringify(phase22.raw,null,2)+"\n");
      if(restart)assert.deepEqual(await fs.readFile(extraFile),await fs.readFile(path.join(folder,"phase22-results.json")));
    }
    if(restart)assert.deepEqual(await fs.readFile(file),await fs.readFile(path.join(folder,phase+"-results.json")));
    else {
      await fs.writeFile(path.join(profile,phase+"-marker.json"),JSON.stringify({checkout,pid:process.pid}));
      await fs.writeFile(pointer,JSON.stringify({profile,pid:process.pid}));
    }
    win.destroy();console.log(phase+" PASS",process.pid);return;
  }
  const extra = identity
    ? await require("./identity-smoke.cjs")({
        win,
        content,
        profile,
        folder,
        restart,
        js,
        el,
        all,
        until,
        get,
        val,
        text,
        key,
        focus,
        focusIs,
        press,
        named,
        edit,
        change,
        choose,
        visibleFocus,
        tabTo,
        shot,
        revision,
        state,
        waitAttr,
        save,
      })
    : null;
  if (restart) await shot("fresh", ".diagnosis");
  await named("新建");
  await until(all(".react-flow__node") + ".length===0");
  const roles = ["host", "cpu", "gpu", "ram", "os", "engine", "model"],
    ids = {};
  for (const [i, label] of [
    "虚拟主机",
    "CPU",
    "GPU",
    "RAM",
    "操作系统",
    "引擎",
    "模型",
  ].entries()) {
    if(workbenchBlank && label==="GPU"){
      const drag=await js("(()=>{const r=document.querySelector('.canvas').getBoundingClientRect();return {x:r.x+r.width*.4,y:r.y+r.height*.4};})()");
      const debug=content.debugger;
      debug.attach();
      try {
        const data={items:[{mimeType:"application/x-llmlab-device",data:"gpu"}],dragOperationsMask:1};
        for(const type of ["dragEnter","dragOver","drop"])await debug.sendCommand("Input.dispatchDragEvent",{type,...drag,data});
      }finally{debug.detach();}
    }else await change(label);
    const node = ".react-flow__node:has([data-role=" + roles[i] + "])";
    await until(el(node));
    ids[roles[i]] = await get(node, "data-id");
    assert.equal(await get("#located", "data-selected"), ids[roles[i]]);
    if (i === 4) {
      await change("windows");
      await change("登记 llama.cpp");
    }
  }
  assert.equal(new Set(Object.values(ids)).size, 7);
  const links = [
    ...["cpu", "gpu", "ram", "os"].map((role) => ["CONTAINS", "host", role]),
    ["RUNS_ON", "engine", "os"],
    ["LOADS", "engine", "model"],
  ];
  for (const [kind, from, to] of links.slice(0, 5)) {
    await choose("[name=edgeType]", kind);
    await choose("[name=sourceNode]", ids[from]);
    await choose("[name=targetNode]", ids[to]);
    await change("连接设备");
  }
  for (const [name, value] of Object.entries({
    engineDeviceId: ids.engine,
    modelDeviceId: ids.model,
    model: "gqa",
    engine: "llama.cpp",
    precision: "fp16",
    parallel: "1",
    gpuLayers: "32",
  }))
    assert.equal(await val("[name=" + name + "]"), value);
  await typeNumber("[name=context]", workbenchBlank?4096:8192);
  await change("应用部署");
  await shot("built", "[name=context]");
  const rev = await revision();
  await named("Run");
  await until(el(".message") + ".textContent.includes('INVALID')");
  const short = await text("#preflight");
  assert(short.includes("引擎 → 模型") && !short.includes(ids.model));
  await press("#preflight .identity button");
  await waitAttr("#preflight .identity button", "aria-expanded", true);
  const rejected = await text("#preflight");
  assert(
    rejected.includes(ids.engine) && rejected.includes(ids.model) && rejected.includes("LOADS"),
  );
  assert.equal(await revision(), rev);
  assert.equal(await get(".diagnosis", "data-count"), "0");
  assert.equal(await js(all(".events li") + ".length"), 0);
  await shot("loads", "#preflight");
  await press("#repair-link");
  await until(el("[name=edgeType]") + ".value==='LOADS'");
  assert.equal(await val("[name=sourceNode]"), ids.engine);
  assert.equal(await val("[name=targetNode]"), ids.model);
  await press("#back-link");
  await focusIs("#repair-link");
  await until(all(".react-flow__edge")+".length===5","unchanged visible connections after viewport settles");
  assert.equal(await js(el("[name=linkId]")+".options.length"),5);
  assert.equal(await revision(),rev);
  await press("#repair-link");
  await change("连接设备");
  await until(all(".react-flow__edge") + ".length===6");
  const edges = await js(
    all(".react-flow__edge") +
      ".map(e=>[e.dataset.edgeId,e.dataset.relation,e.dataset.from,e.dataset.to])",
  );
  for (const [kind, from, to] of links)
    assert(
      edges.some(([id, k, f, t]) => id && k === kind && f === ids[from] && t === ids[to]),
      JSON.stringify(edges),
    );
  assert.equal(new Set(edges.map((e) => e[0])).size, 6);
  if(workbenchBlank){
    const doc=JSON.parse(await save("phase25-empty-connected"));
    assert.equal(doc.a.workspace.deployment.context,4096);
    await named("Run");await state("ready");
    assert.equal(await get("#deployment-ledger","data-gpu-allocated"),"8536870912");
    await named("Stop");await state("idle");
    assert.equal(await get("#deployment-ledger","data-gpu-allocated"),"0");
    const osEntry=doc.a.workspace.environments.find(item=>item.deviceId===ids.os);
    assert(osEntry.software.some(entry=>entry.id==="llama.cpp"));
    osEntry.software=[];
    doc.a.workspace.name="Phase 25 W03 · OS 未登记";
    const noSoftware=path.join(profile,"phase25-os-unregistered.llmlab");
    const fixtureText=JSON.stringify(doc);
    const {decodeExperiment}=await import("../src/experiment.ts");
    assert.equal(decodeExperiment(fixtureText).name,doc.a.workspace.name);
    await fs.writeFile(noSoftware,fixtureText);
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[noSoftware]});
    await named("打开");
    await until(el('[aria-label="项目名称"]')+"?.value==="+JSON.stringify(doc.a.workspace.name),"opened stopped missing-software fixture");
    const osRevision=await revision();
    await named("Run");
    await until(el(".message")+".textContent.includes('INVALID')","unregistered OS blocks run");
    assert.equal(await revision(),osRevision);
    await press("#preflight button");
    await focusIs('[data-register="llama.cpp"]');
    assert.equal(await get("#located","data-selected"),ids.os);
    await shot("os","[data-register='llama.cpp']");
    await change("登记 llama.cpp");
    await named("返回推理框架");
    await focusIs("[name=engine]");
    await named("Run");await state("ready");await named("Stop");await state("idle");
    await fs.writeFile(file,JSON.stringify({pid:process.pid,ids,edges,missing:"LOADS",unchangedOnRefusal:true,unchangedOnBack:true,draggedGPU:ids.gpu,context:4096,readyGpuBytes:8536870912,released:true,software:{osId:ids.os,registered:"llama.cpp",noChangeOnRefusal:true,returned:true}},null,2)+"\n");
    win.destroy();console.log(phase+" PASS",process.pid);return;
  }
  const baseline = await save("before");
  const editor = "[data-testid=config-editor]";
  await press(editor + " summary");
  await until(el(editor) + ".open");
  await edit(editor + " textarea", phase + "-unsaved");
  await edit("[name=label]", "draft-model");
  await named("Run");
  await state("running");
  await until(all(".events button") + ".length>=1");
  await named("Pause");
  await state("paused");
  assert.equal(await get(".diagnosis", "data-count"), "0");
  await press(".events button");
  await waitAttr("[data-current-event]", "data-current-event", 1);
  await named("Resume");
  await state("failed");
  assert.equal(await get("[data-current-event]", "data-current-event"), "1");
  await press("#check-bill summary");
  await until(el("#check-bill") + ".open");
  const failure = await text("#outcome"),
    failedRevision = await revision();
  for (const part of [
    "GPU 显存不足",
    "483,807,232 B",
    "检查 #5",
    "终态 #6",
    "GPU_MEMORY_EXCEEDED",
    "9,073,741,824 B",
    "8,589,934,592 B",
    "未新增分配",
    "存储未验证",
  ])
    assert(failure.includes(part), part);
  await press("#check-bill summary");
  await until("!" + el("#check-bill") + ".open");
  await shot("failure", "#outcome");
  await choose('[aria-label="严重性"]', "错误");
  await press("#inspect-event");
  await visibleFocus("#hidden-event");
  await press("#hidden-event");
  await waitAttr("[data-current-event]", "data-current-event", 5);
  await named("跟随最新事件");
  await waitAttr("[data-current-event]", "data-current-event", 6);
  const gpuEdge = edges.find((e) => e[3] === ids.gpu)[0];
  async function locate() {
    await focus("[data-current-event]");
    await tabTo("#event-locate");
    key("Space");
    await visibleFocus("#located");
    assert.equal(await get("#located", "data-selected"), ids.gpu);
    await until(el(".located-edge") + "?.dataset.edgeId===" + JSON.stringify(gpuEdge));
    assert.equal(await get(".react-flow__node.located.selected", "data-id"), ids.gpu);
    await until(
      "(()=>{const a=" +
        el(".canvas") +
        ".getBoundingClientRect(),b=" +
        el(".react-flow__node.located.selected") +
        ".getBoundingClientRect();return b.width>20&&b.left>=a.left&&b.right<=a.right&&b.top>=a.top&&b.bottom<=a.bottom})()",
      "GPU in viewport",
    );
    const ledger = await text("[data-ledger]");
    assert(ledger.includes("已分配 0 B") && ledger.includes("容量 8,589,934,592 B"));
    return ledger;
  }
  const ledger = await locate();
  await shot("ledger", "[data-ledger]");
  await press("#related");
  await visibleFocus("[data-current-event]");
  await until(el('[aria-label="设备"]') + ".value===" + JSON.stringify(ids.gpu));
  assert.deepEqual(await js(all(".events button") + ".map(b=>b.innerText)"), [
    "5. RESOURCE_CHECK_COMPLETED",
    "6. GPU_MEMORY_EXCEEDED",
  ]);
  await choose('[aria-label="严重性"]', "警告");
  await until("!" + el("[data-current-event]") + "&&!" + el(".events li"));
  await named("清除筛选");
  await until(
    el('[aria-label="设备"]') + '.value==="" && ' + all(".events button") + ".length===6",
    "restored all events",
  );
  await js("void " + el(".react-flow__node:has([data-role=model])") + ".click()");
  await waitAttr("#located", "data-selected", ids.model);
  assert.equal(await val("[name=label]"), "draft-model");
  assert.equal(await val(editor + " textarea"), phase + "-unsaved");
  assert.equal(await revision(), failedRevision);
  await focusIs("#located");
  await named("Reset");
  await state("idle");
  assert.equal(await save("after"), baseline);
  win.setBounds({ x: 12, y: 12, width: 1040, height: 760 });
  content.setZoomFactor(1.25);
  await until(
    "innerWidth<=832 && document.documentElement.scrollWidth<=innerWidth",
    "no page overflow",
  );
  const narrow = {
    bounds: win.getBounds(),
    content: win.getContentSize(),
    zoom: content.getZoomFactor(),
    width: await js("innerWidth"),
    scrollWidth: await js("document.documentElement.scrollWidth"),
  };
  console.log("DIP", win.getBounds(), win.getContentSize(), content.getZoomFactor());
  assert.deepEqual(win.getSize(), [1040, 760]);
  assert.equal(content.getZoomFactor(), 1.25);
  await named("Run");
  await state("failed");
  await waitAttr(".diagnosis", "data-count", 2);
  await shot("narrow-failure", "#outcome");
  await press("#inspect-event");
  await visibleFocus("[data-current-event]");
  assert.equal(await get("[data-current-event]", "data-current-event"), "5");
  await tabTo("#event-locate");
  key("Space");
  await visibleFocus("#located");
  key("Tab");
  await visibleFocus("#back-origin");
  key("Space");
  await visibleFocus("#event-locate");
  await named("跟随最新事件");
  await waitAttr("[data-current-event]", "data-current-event", 6);
  await focus("[data-current-event]");
  await locate();
  await tabTo("#edit-target");
  key("Space");
  await visibleFocus("[name=size]");
  await press("#repair-capacity");
  await visibleFocus("#device-config [name=size]");
  assert.equal(await get("#located", "data-selected"), ids.gpu);
  assert.equal(await get(".react-flow__node.located.selected", "data-id"), ids.gpu);
  const repairEvidence = await text("#capacity-repair-evidence");
  for (const part of ["当前虚拟容量 8,589,934,592 B", "模拟需求 9,073,741,824 B",
    "检查时可用 8,589,934,592 B", "检查时缺口 483,807,232 B"])
    assert(repairEvidence.includes(part), part);
  await shot("topology-repair", "#capacity-repair-evidence");
  const repairRevision = await revision();
  await press("#apply-capacity-retry");
  await until(el(".toolbar .message[role=status]") + '?.textContent.includes("容量未变更")');
  assert.equal(await revision(), repairRevision);
  const context = await val("[name=context]");
  await edit("[name=context]", Number(context) + 1);
  await until(el("#apply-capacity-retry") + ".disabled", "pending deployment edit blocks retry");
  assert.equal(await revision(), repairRevision);
  await edit("[name=context]", context);
  const modelSelect = "select[name=model]";
  const originalModel = await val(modelSelect);
  const alternateModel = await js(
    "Array.from(" + el(modelSelect) + ".options).find(o=>o.value!==" + JSON.stringify(originalModel) + ")?.value",
  );
  assert(alternateModel, "a second model metadata option is available");
  await choose(modelSelect, alternateModel);
  await until(el("#apply-capacity-retry") + ".disabled", "model-only deployment draft blocks retry");
  assert.equal(await revision(), repairRevision);
  await choose(modelSelect, originalModel);
  await until("!" + el("#apply-capacity-retry") + ".disabled", "restoring the applied model allows retry");
  if (repairOptions) {
    await edit("[name=context]","0x2000");
    await until(el("#apply-capacity-retry")+"?.disabled===true","invalid equivalent context blocks quick retry");
    assert.equal(await val("[name=context]"),"0x2000");
    assert.equal(await revision(),repairRevision);
    await edit("[name=context]",context);
    await until(el("#apply-capacity-retry")+"?.disabled===false","valid context allows quick retry");
  }
  await typeNumber("#device-config [name=size]", 12);
  await press("#apply-capacity-retry");
  await state("ready");
  assert.equal(await js("!" + el("#apply-capacity-retry")), true);
  await press("#check-bill summary");
  await until(el("#check-bill") + ".open");
  const success = await text("#outcome");
  assert(success.includes("SIMULATED_SERVICE_READY") && success.includes("存储未验证"));
  if ((await get("#comparison button", "aria-expanded")) !== "true")
    await press("#comparison button");
  await waitAttr("#comparison button", "aria-expanded", true);
  const diff = await text("#changes");
  for (const part of [
    "+4,294,967,296 B",
    "-483,807,232 B",
    "+3,811,160,064 B",
    "12,884,901,888 B",
    "9,073,741,824 B",
  ])
    assert(diff.includes(part), part);
  const pair = await js(all("[data-history]") + ".map(e=>e.dataset.history)");
  assert.deepEqual(pair, ["2", "3"]);
  for (const n of pair)
    assert.equal(
      await get('[data-history="' + n + '"] [data-account=gpu]', "data-device"),
      ids.gpu,
    );
  const commits = await text('[data-history="3"] [data-account=gpu]');
  assert(
    commits.includes("MODEL_WEIGHTS 8,000,000,000 B") &&
      commits.includes("KV_CACHE 1,073,741,824 B"),
  );
  const owners = await js(all("[data-ledger] [data-owner]") + ".map(e=>e.dataset.owner)");
  assert.deepEqual(owners, [ids.engine, ids.engine]);
  if (extra) {
    const owner = '[data-history="3"] [data-account=gpu] [data-owner] .identity button';
    await press(owner);
    await waitAttr(owner, "aria-expanded", true);
    extra.raw.ownerEvidence = await text(
      '[data-history="3"] [data-account=gpu] [data-owner] .identity-body',
    );
    assert([ids.engine, ids.gpu, "历史运行 3"].every((id) => extra.raw.ownerEvidence.includes(id)));
    await shot("history-owner", owner);
    await press(owner);
    await waitAttr(owner, "aria-expanded", false);
  }
  assert(await js("document.documentElement.scrollWidth<=innerWidth"));
  await shot("narrow-comparison", "#changes > section");
  win.setSize(1380, 900);
  content.setZoomFactor(1);
  await until("innerWidth>1000");
  await shot("comparison", "#changes > section");
  await named("Stop");
  await state("idle");
  const released = await text("[data-ledger]");
  assert(released.includes("已分配 0 B"));
  assert.equal(await text('[data-history="3"] [data-account=gpu]'), commits);
  let repairOptionsEvidence;
  if (repairOptions) {
    const clickKey = async (selector, code="Space") => { await ready(selector); await tabTo(selector); key(code); };
    const repairTab = (id) => '[data-repair-option="'+id+'"]';
    const open = async () => {
      await clickKey("#compare-repair");
      await focusIs("#repair-title").catch(async error => {
        console.error("Phase 24 open diagnostic",await js("JSON.stringify({message:document.querySelector('.message')?.textContent, panel:!!document.querySelector('#repair-title'), active:document.activeElement?.id})"));
        throw error;
      });
    };
    const option = (id) => clickKey(repairTab(id));
    const readyOrFailed = async label=> {
      await until(el("#outcome")+'?.innerText.includes('+JSON.stringify(label)+')',label);
    };
    const enterNumber = async (selector,value) => {
      // Screenshots can scroll a still-focused field out of the viewport.
      // Re-enter it with native reverse/forward traversal.
      if (await js("document.activeElement==="+el(selector))) {
        key("Tab",["shift"]);
        await until("document.activeElement!=="+el(selector),"leave the previous input");
      }
      await tabTo(selector);
      key("A",["control"]);
      await content.insertText(String(value));
      await until(el(selector)+'?.value==='+JSON.stringify(String(value)), "native input "+selector);
    };
    const configureSize = async (w,h,zoom) => {
      win.setSize(w,h);
      content.setZoomFactor(zoom);
      await until(
        "Math.abs(innerWidth-"+(win.getContentSize()[0]/zoom)+")<=2 && document.documentElement.scrollWidth<=innerWidth",
        "renderer caught up with window resize and page zoom"
      );
      return {dip:win.getSize(),content:win.getContentSize(),scale:require("electron").screen.getDisplayMatching(win.getBounds()).scaleFactor,zoom,viewport:await js("[innerWidth,innerHeight]")};
    };
    const conditions = [];
    const evidence = async (key,selector) => shot(key,selector,"p24-");
    await typeNumber("#device-config [name=size]", 8);
    await change("应用设备");
    await named("Run");
    await state("failed");
    await readyOrFailed("483,807,232 B");
    conditions.push(await configureSize(1380,900,1));
    const deviceSize = "#device-config [name=size]";
    const deviceLabel = "#device-config [name=label]";
    const selectDevice = async kind => {
      await js("void "+el(".react-flow__node:has([data-role="+kind+"])")+".click()");
      await waitAttr("#located","data-selected",ids[kind]);
      // Canvas selection also queues focus on the inspector. Do not race the
      // real locator focus when the next step starts editing the new device.
      await focusIs("#located");
    };
    const capacityRevision = await revision();
    await open();
    assert(await js("!"+el('.repair-options [aria-pressed="true"]')));
    const minimumCapacity = await text("#repair-original-summary [data-repair-shortfall=gpu]");
    for (const part of ["ID "+ids.gpu,"最小新增容量 483,807,232 B","总容量 9,073,741,824 B"])
      assert(minimumCapacity.includes(part),part);
    assert((await text(repairTab("context"))).includes("8192 → 4500"));
    await option("capacity");
    await enterNumber("#repair-gib",12);
    await clickKey("#repair-review");
    await focusIs("#repair-confirm");
    await edit(deviceSize,9);
    await until(el("#repair-confirm")+"?.disabled===true","target device draft blocks repair confirmation");
    await edit(deviceSize,8);
    await until(el("#repair-confirm")+"?.disabled===false","applied device capacity allows repair confirmation");
    await edit("[name=context]","0x2000");
    await until(el("#repair-confirm")+"?.disabled===true","invalid equivalent context blocks repair confirmation");
    assert.equal(await val("[name=context]"),"0x2000");
    assert.equal(await revision(),capacityRevision);
    await edit("[name=context]",8192);
    await until(el("#repair-confirm")+"?.disabled===false","valid context allows repair confirmation");
    await selectDevice("ram");
    const ramLabel = await val(deviceLabel);
    await edit(deviceLabel,ramLabel+" draft");
    await selectDevice("gpu");
    await clickKey("#repair-confirm");
    await state("ready");
    assert.equal(await val(deviceSize),"12");
    await named("Stop");
    await state("idle");
    const stoppedRevision = await revision();
    await until(el("#restore-repair"),"applied expansion can be restored");
    await edit(deviceSize,13);
    await until("!"+el("#restore-repair"),"target device draft blocks restore");
    await edit(deviceSize,12);
    await until(el("#restore-repair"),"equivalent device draft allows restore");
    await edit("[name=context]","0x2000");
    await until("!"+el("#restore-repair"),"invalid equivalent context blocks restore");
    assert.equal(await val("[name=context]"),"0x2000");
    assert.equal(await revision(),stoppedRevision);
    await edit("[name=context]",8192);
    await until(el("#restore-repair"),"valid context allows restore");
    await clickKey("#restore-repair");
    await focusIs("#confirm-restore-repair");
    key("Space");
    await until("!"+el("#repair-result"));
    assert.equal(await val(deviceSize),"8");
    await selectDevice("ram");
    assert.equal(await val(deviceLabel),ramLabel+" draft");
    await edit(deviceLabel,ramLabel);
    await selectDevice("gpu");
    await named("Run");
    await state("failed");
    await readyOrFailed("483,807,232 B");
    const restoredRevision = await revision();
    await open();
    await option("context");
    const tokens = await text("#repair-comparison");
    for(const wanted of ["4500","4501","110,592 B","20,480 B"]) assert(tokens.includes(wanted),wanted);
    await evidence("context-bound","#repair-comparison h3");
    await option("precision");
    assert((await text("#repair-comparison")).includes("5,073,741,824 B"));
    await option("q8_0-f16");
    assert((await text("#repair-comparison")).includes("232,148,992 B"));
    await option("q8_0-q8_0");
    assert((await text("#repair-comparison")).includes("19,509,248 B"));
    assert.equal(await revision(),restoredRevision);
    await clickKey("#repair-review");
    await focusIs('#repair-confirm');
    await clickKey('#repair-comparison button[id=repair-confirm] + button');
    await focusIs('#repair-review');
    const back='[id="repair-comparison"] > button';
    await clickKey(back);
    await focusIs("#compare-repair");
    assert.equal(await revision(),restoredRevision);
    conditions.push(await configureSize(1040,760,1));
    await open();
    await option("gpuLayers");
    await enterNumber("#repair-layers",31);
    const failedOption = await text(".repair-compare");
    assert(failedOption.includes("200,252,800 B"));
    assert(await js("!"+el("#repair-review")));
    await evidence("31-layers-fails",".repair-compare");
    await enterNumber("#repair-layers",30);
    const layerOption = await text(".repair-compare");
    assert(layerOption.includes("83,301,632 B")&&layerOption.includes("567,108,864 B"));
    await choose(modelSelect,alternateModel);
    await until(el("#repair-review")+".disabled","model-only draft conflict");
    await evidence("draft-blocked","#repair-review");
    await choose(modelSelect,originalModel);
    await until("!"+el("#repair-review")+".disabled","applied model restored");
    assert.equal(await revision(),restoredRevision);
    conditions.push(await configureSize(1040,760,1.25));
    await clickKey("#repair-review");
    await focusIs("#repair-confirm");
    key("Space");
    await state("ready").catch(async error=>{
      console.error("Phase 24 commit diagnostic",await js("JSON.stringify({message:document.querySelector('.message')?.textContent, alert:document.querySelector('#repair-comparison [role=alert]')?.textContent, receipt:document.querySelector('#repair-result')?.textContent})"));
      throw error;
    });
    const outcome = await text("#repair-result");
    assert(outcome.includes("预计与实际的已检查字节和分配一致"));
    assert(outcome.includes("567,108,864 B"));
    await evidence("recheck","#repair-result");
    await named("Stop");
    await state("idle");
    await clickKey("#restore-repair");
    await focusIs("#confirm-restore-repair");
    key("Space");
    await until(el('[name=gpuLayers]')+'?.value==="32"');
    await state("idle");
    await evidence("restored",".toolbar");
    await named("Run");await state("failed");
    await readyOrFailed("483,807,232 B");
    await open();await option("q8_0-q8_0");await clickKey("#repair-review");await focusIs("#repair-confirm");key("Space");
    await state("ready");
    assert((await text("#repair-result")).includes("预计与实际的已检查字节和分配一致"));
    await named("Stop");await state("idle");await clickKey("#restore-repair");
    await focusIs("#confirm-restore-repair");key("Space");
    await until("!"+el("#repair-result"));
    await named("Run");await state("failed");await readyOrFailed("483,807,232 B");
    await open();await option("context");await clickKey("#repair-review");await focusIs("#repair-confirm");key("Space");
    await state("ready");
    assert.equal(await val("[name=context]"),"4500");
    const contextOutcome = await text("#repair-result");
    assert(contextOutcome.includes("预计与实际的已检查字节和分配一致"));
    assert(await js("document.documentElement.scrollWidth<=innerWidth"));
    await evidence("context-recheck","#repair-result");
    const completedViewports = [];
    async function stopAndRestore() {
      await named("Stop");await state("idle");
      await clickKey("#restore-repair");await focusIs("#confirm-restore-repair");key("Space");
      await until("!"+el("#repair-result"));
      await state("idle");
    }
    for (const [width,height] of [[1380,900],[1040,760]]) {
      await stopAndRestore();
      assert.equal(await val("[name=context]"),"8192");
      const condition=await configureSize(width,height,1);
      await named("Run");await state("failed");await readyOrFailed("483,807,232 B");
      await open();await option("context");await clickKey("#repair-review");
      await focusIs("#repair-confirm");key("Space");
      await state("ready");
      assert.equal(await val("[name=context]"),"4500");
      assert((await text("#repair-result")).includes("预计与实际的已检查字节和分配一致"));
      assert(await js("document.documentElement.scrollWidth<=innerWidth"));
      await evidence("context-"+width,"#repair-result");
      completedViewports.push(condition);
    }
    await stopAndRestore();
    await js("void "+el(".react-flow__node:has([data-role=ram])")+".click()");
    await waitAttr("#located","data-selected",ids.ram);
    await typeNumber("#device-config [name=size]",0.5);
    await change("应用设备");
    await named("Run");await state("failed");
    await open();await option("gpuLayers");await enterNumber("#repair-layers",30);
    const transferFailure=await text(".repair-compare");
    assert(transferFailure.includes("83,301,632 B")&&transferFailure.includes("30,237,952 B"));
    assert(await js("!"+el("#repair-review")));
    await evidence("ram-transfer-failure",".repair-compare");
    // The real close handler restores focus on the next frame. Do not start
    // editing the deployment until that focus restoration has completed.
    const returnToDiagnosis=async()=>{
      await clickKey(back);
      await until("!"+el("#repair-comparison"),"repair comparison closed");
      await focusIs("#compare-repair");
    };
    // The original implementation hid parallel bounds until clicking a row.
    await returnToDiagnosis();
    await edit("[name=context]",4096);
    await edit("[name=parallel]",3);
    await change("应用部署");
    await named("Run");await state("failed");
    await open();
    assert(await js("!"+el('.repair-options [aria-pressed="true"]')));
    const parallelList = await text(repairTab("parallel"));
    assert(parallelList.includes("3 → 1"),parallelList);
    await evidence("review-parallel-list",".repair-options");
    await returnToDiagnosis();
    await edit("[name=parallel]",1);
    await change("应用部署");
    const faultPanel = '[data-testid="fault-panel"]';
    if (!(await js(el(faultPanel) + ".open"))) {
      await js("void " + el(faultPanel + " summary") + ".click()");
      await until(el(faultPanel) + ".open", "open virtual fault controls");
    }
    assert.equal(await val("[name=faultTarget]"), ids.gpu);
    await edit("[name=faultId]","phase24-nine-gib");
    await edit("[name=faultParameter]","9663676416");
    await change("添加虚拟故障");
    await named("Run");await state("failed");
    await open();
    const pressureSummary = await text("#repair-original-summary [data-repair-shortfall=gpu]");
    for(const part of [
      "检查时可用 0 B","需求 8,536,870,912 B","缺口 8,536,870,912 B",
      "最小新增容量 9,610,612,736 B","总容量 18,200,547,328 B",
    ]) assert(pressureSummary.includes(part),part);
    await evidence("review-pressure-minimum","#repair-original-summary [data-repair-shortfall=gpu]");
    await option("capacity");
    await enterNumber("#repair-gib",(18200547328-1)/1073741824);
    await until("!"+el("#repair-review"),"one byte below the minimum remains blocked");
    assert((await text(".repair-compare")).includes("缺口 1 B"));
    await enterNumber("#repair-gib",18200547328/1073741824);
    await until(el("#repair-review")+"?.disabled===false","the exact threshold is usable");
    assert((await text(".repair-compare")).includes("余量 0 B"));
    repairOptionsEvidence={tokens,failedOption,layerOption,outcome,contextOutcome,conditions,completedViewports,transferFailure,parallelList,pressureSummary};
  }
  const raw = {
    repairOptionsEvidence,
    additional: extra?.business,
    ids,
    edges,
    gpuEdge,
    owners,
    rejected,
    failure,
    ledger,
    repairEvidence,
    success,
    diff,
    pair,
    commits,
    released,
  };
  const processEvidence = {
    pid: process.pid,
    time: new Date().toISOString(),
    ...extra?.raw,
    raw,
    narrow,
    failedRevision,
    preflightRevision: rev,
    comparedBytes: Buffer.byteLength(baseline),
  };
  await fs.writeFile(
    path.join(folder, restart ? phase + "-restart-process.json" : phase + "-normal-process.json"),
    JSON.stringify(processEvidence, null, 2),
  );
  const map = [
    ...Object.entries(ids).map(([k, v]) => [v, k]),
    ...edges.map(([id, k, f, t]) => [id, k + ":" + f + ">" + t]),
  ];
  let normalized = JSON.stringify(raw);
  for (const [id, role] of map.reverse()) normalized = normalized.replaceAll(id, role);
  await fs.writeFile(file, JSON.stringify(JSON.parse(normalized), null, 2) + "\n");
  if (restart)
    assert.deepEqual(
      await fs.readFile(file),
      await fs.readFile(path.join(folder, phase + "-results.json")),
    );
  else {
    await fs.writeFile(
      path.join(profile, phase + "-marker.json"),
      JSON.stringify({ checkout, pid: process.pid }),
    );
    await fs.writeFile(pointer, JSON.stringify({ profile, pid: process.pid }));
  }
  win.destroy();
  console.log(phase + " PASS", process.pid);
}
const watchdog = setTimeout(
  () => {
    console.error("Phase 13 desktop timeout");
    app.exit(1);
  },
  identity || frameworks || architectures || scheduling || repairOptions ? 300000 : 120000,
);
run().then(
  () => {
    clearTimeout(watchdog);
    app.quit();
  },
  (error) => {
    console.error(error);
    clearTimeout(watchdog);
    app.exit(1);
  },
);
