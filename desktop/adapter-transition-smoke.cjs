const { revealWorkbenchControl, toolEntry } = require("./workbench-smoke-nav.cjs");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require("node:fs");
const fs = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { app, dialog } = require("electron");
const { start } = require("./main.cjs");

// The restart is a different Electron process on the SAME disposable profile.
// If a regression writes localStorage or profile state, the next process must see it.
const restart = process.argv.includes("--transition-restart");
const dir = path.resolve("dist/desktop-smoke");
mkdirSync(dir, { recursive: true });
const profileRef = path.join(dir, ".phase10-test-profile");
const prefix = "llmlab-p10-smoke-";
const profile = restart ? readFileSync(profileRef, "utf8") : mkdtempSync(path.join(tmpdir(), prefix));
assert.equal(path.dirname(profile).toLowerCase(), path.resolve(tmpdir()).toLowerCase());
assert(path.basename(profile).startsWith(prefix) && existsSync(profile));
if (!restart) writeFileSync(profileRef, profile);
app.setPath("userData", profile);
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
if (!app.commandLine.hasSwitch("disable-features")) {
  app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
}
app.disableHardwareAcceleration();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const watchdog = setTimeout(() => { console.error("Phase 10 desktop timed out"); app.exit(1); }, 180000);
const attr = (name, value) => "[" + name + "=" + JSON.stringify(String(value)) + "]";
const action = name => attr("data-action", "sequence-" + name);
const row = i => attr("data-sequence-row", i);
const field = name => attr("data-field", name);
const pane = "[data-adapter-sequence]";
const side = name => attr("data-adapter-side", name);
const first = "[data-sequence-first]";
const max = "[data-sequence-maximum]";

// Independent expectations from Node core results. Do not import the
// renderer's labels or read evidence values from its data attributes.
function expectedVisible(result, selected) {
  const firstLabels = {
    "starts-over": "起始即超预算",
    "first-over": "首次超预算",
    "first-uncertain": "首次越界位置未定",
    "insufficient-evidence": "有未定位置，未发现已确认的超限",
    "all-within": "全程未超预算",
  };
  const statusLabels = {
    "within-budget": "预算内",
    "exact-budget": "恰满",
    "over-budget": "超预算",
    "at-least-over-budget": "至少超预算",
    "insufficient-evidence": "证据不足",
  };
  const objectLabels = {
    resident: "R 共享驻留",
    "old-workspace": "W 旧更新工作区",
    "new-activation": "A 新保存激活",
    scratch: "S 额外暂存",
  };
  const reasonLabels = {
    "Extra update workspace was not specified": "旧更新工作区大小未设定",
    "Saved activation strategy was not specified": "新节点的保存激活策略未设定",
    "Transition scratch size was not specified": "交接暂存大小未设定",
  };
  const bytes = (n, signed = false) => n === null ? "未知" :
    (n < 0 ? "−" : n > 0 && signed ? "+" : "") + Math.abs(n).toLocaleString("en-US") + " B";
  const pos = p => p.kind === "node" ? "节点 " + p.index : "切换 " + p.fromIndex + " → " + p.toIndex;
  const boundary = result.boundaries[selected - 2];
  return {
    heading: boundary ? "当前切换 " + boundary.fromIndex + " → " + boundary.toIndex : "当前切换",
    noBoundary: boundary ? null :
      result.boundaries.length === 0 ? "只有一个节点；没有相邻切换。" : "首行没有前驱；请选择后续节点。",
    orders: ["release-first", "allocate-first"].map(order => {
      const { first, maximum, positions } = result.paths[order];
      const lines = [firstLabels[first.kind]];
      if (first.firstOver) {
        const p = pos(first.firstOver);
        const label = first.kind === "first-uncertain" ? "最早确定超限：" : "已定位：";
        lines.push(label + p + "；" + (first.excessIsLowerBound ? "至少超出 " : "超出 ") + bytes(first.excessBytes) + " 定位" + p);
      }
      if (first.firstUnknown) {
        const p = pos(first.firstUnknown);
        lines.push("最早未定：" + p + " 定位" + p);
      }
      const exact = maximum.peakBytes !== null;
      const labels = (exact ? maximum.peakPositions : maximum.lowerBoundPositions).map(pos);
      return {
        first: lines,
        maximum: [
          exact ? "全路径最大值与最小预算差" : "全路径最大值未知，保留最大下界",
          (exact ? "峰值位置：" : "下界来源：") + labels.join("、"),
        ],
        maximumStatus: statusLabels[maximum.status],
        maximumBytes: [bytes(maximum.peakBytes), bytes(maximum.lowerBoundBytes), bytes(maximum.marginBytes,true),
          maximum.minimumExcessBytes === null ? null : bytes(maximum.minimumExcessBytes)],
        maximumLinks: labels.map(p => "定位" + p),
        positions: "查看 " + positions.length + " 个路径位置",
        objects: boundary ? boundary.orders[order].steps.map(step => step.objects.map(object => {
          const source = object.sourceIndex === null ? "" : "（节点 " + object.sourceIndex + "）";
          if (object.bytes === null && !Object.hasOwn(reasonLabels, object.missing)) {
            throw Error("Unmapped Node missing reason: " + object.missing);
          }
          const reason = object.bytes === null ? "；缺项：" + reasonLabels[object.missing] : "";
          return objectLabels[object.kind] + "：" + bytes(object.bytes) + source + reason;
        })) : [],
      };
    }),
  };
}

async function run() {
  await fs.mkdir(dir, { recursive: true });
  console.log("P10_WINDOW_START");
  const win = await start({ offline: true });
  console.log("P10_WINDOW_READY");
  const view = win.webContents;
  const js = source => view.executeJavaScript(source);
  const el = s => "document.querySelector(" + JSON.stringify(s) + ")";
  const els = s => "Array.from(document.querySelectorAll(" + JSON.stringify(s) + "))";
  const exists = async s => js("Boolean(" + el(s) + ")");
  async function until(expression) {
    for (let i = 0; i < 120; i++) {
      if (await js("Boolean(" + expression + ")")) return;
      await sleep(40);
    }
    throw Error("Expected UI state: " + expression);
  }
  async function click(s) {
    await revealWorkbenchControl(js,view,el(s));
    await until(el(s) + "&&!" + el(s) + ".disabled");
    await js("void " + el(s) + ".click()");
  }
  async function pointer(s) {
    await until(el(s) + "&&!" + el(s) + ".disabled");
    const position=await js("(()=>{const e="+el(s)+";e.scrollIntoView({block:'center',inline:'nearest'});const r=e.getBoundingClientRect();const x=Math.round(r.x+r.width/2),y=Math.round(r.y+r.height/2);return [x,y,e.contains(document.elementFromPoint(x,y))]})()");
    assert.equal(position[2],true,"native hit-test "+s);
    const [x,y]=position;
    view.sendInputEvent({type:"mouseMove",x,y});
    view.sendInputEvent({type:"mouseDown",x,y,button:"left",clickCount:1});
    view.sendInputEvent({type:"mouseUp",x,y,button:"left",clickCount:1});
  }
  async function button(label) {
    const e = els("button") + ".find(b=>!b.disabled&&b.textContent.trim()===" + JSON.stringify(label) + ")";
    await until(e);
    await js("void " + e + ".click()");
  }
  function key(keyCode, modifiers = []) {
    for (const type of ["keyDown", "keyUp"]) view.sendInputEvent({ type, keyCode, modifiers });
  }
  async function edit(s, value) {
    await until(el(s) + "&&!" + el(s) + ".disabled");
    await js("(()=>{const e=" + el(s) + ";e.focus();e.select();})()");
    if (value === "") key("Backspace");
    else await view.insertText(String(value));
    await until(el(s) + "?.value===" + JSON.stringify(String(value)));
  }
  async function select(s, value) {
    await until(el(s));
    await js("(()=>{const e=" + el(s) + ";e.value=" + JSON.stringify(value) + ";e.dispatchEvent(new Event('change',{bubbles:true}));})()");
    await until(el(s) + "?.value===" + JSON.stringify(value));
  }
  // The strategy regression must exercise the native select, not dispatch a synthetic change.
  async function selectStrategy(s, value) {
    await until(el(s) + "&&!" + el(s) + ".disabled");
    await js("void " + el(s) + ".focus()");
    await until("document.activeElement===" + el(s));
    key("Space");
    key(value === "unknown" ? "End" : "Home");
    key("Enter");
    await until(el(s) + "?.value===" + JSON.stringify(value));
    await until("document.activeElement===" + el(s));
  }
  async function get(s, name) {
    await until(el(s));
    return js(el(s) + ".getAttribute(" + JSON.stringify(name) + ")");
  }
  async function expectAttr(s, name, expected) {
    await until(el(s) + "?.getAttribute(" + JSON.stringify(name) + ")===" + JSON.stringify(String(expected)));
  }
  async function shot(name, s) {
    if (s) await js("void " + el(s) + ".scrollIntoView({block:'center'})");
    await js("Promise.race([new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))),new Promise(r=>setTimeout(r,300))])");
    const screenshot = await view.capturePage();
    assert(!screenshot.isEmpty());
    await fs.writeFile(path.join(dir, "p10-" + (restart ? "restart-" : "") + name + ".png"), screenshot.toPNG());
  }

  const shell = "[data-adapter-transition]";
  const tx = name => shell + " " + attr("data-action", "transition-" + name);
  const control = name => shell + " " + field(name);
  const pick = i => click(row(i) + " " + action("select"));
  const tally = () => js(els("[data-sequence-row]") + ".length");
  const expectTally = async count => {
    await until(els("[data-sequence-row]")+".length==="+count);
    assert.equal(await tally(),count);
  };
  const boundary = shell + " [data-transition-boundary]";
  const pathCard = order => shell + " " + attr("data-transition-path",order);
  const card = order => boundary + " " + attr("data-transition-order",order);
  const orders = ["release-first","allocate-first"];
  const peak = (base,scope) => base + " " + attr("data-peak-scope",scope);
  const output = (base,key) => base + " " + attr("data-transition-output",key);
  const amount = raw => {
    if(raw === null || raw === undefined || raw === "unknown" || raw === "") return null;
    assert.match(raw,/^-?\d+$/);
    const n = Number(raw);
    assert(Number.isSafeInteger(n));
    return n;
  };
  const getAmount = async (base,key,optional=false) => {
    const q = output(base,key);
    if (optional && !await exists(q)) return null;
    const raw = await get(q,"data-value");
    const value = amount(raw);
    const text = await js(el(q)+".textContent");
    if (value !== null) assert(text.includes(Math.abs(value).toLocaleString("en-US")+" B"), text);
    else assert.match(text,/未知/);
    if(key==="marginBytes"&&value!==null&&value!==0) assert(text.includes((value<0?"−":"+")+Math.abs(value).toLocaleString("en-US")+" B"),text);
    return value;
  };
  async function readPeak(base) {
    const vals=await Promise.all(["peakBytes","lowerBoundBytes","marginBytes","minimumExcessBytes"].map((k,i)=>getAmount(base,k,i===3)));
    const [peakBytes,lowerBoundBytes,marginBytes,minimumExcessBytes]=vals;
    const status = await get(base,"data-status");
    return {peakBytes,lowerBoundBytes,marginBytes,minimumExcessBytes,status};
  }
  async function capture() {
    const out={boundary:{
      fromIndex:amount(await get(boundary,"data-from-index")),
      toIndex:amount(await get(boundary,"data-to-index")),
      source:await readPeak(peak(boundary,"source")),
      target:await readPeak(peak(boundary,"target")),
      orders:{},
    },paths:{}};
    const range = boundary+" [data-transition-range]";
    out.boundary.range = {
      lowerBytes:await getAmount(range,"lowerBytes"),
      upperBytes:await getAmount(range,"upperBytes"),
      savingsBytes:await getAmount(range,"savingsBytes"),
      status:await get(range,"data-status"),
    };
    for (const order of orders) {
      const sel=card(order);
      const steps=[];
      const peakSteps=[],lowerBoundSteps=[];
      for(let index=0;index<5;index++){
        const step=sel+" "+attr("data-transition-step",index);
        const bytes=await getAmount(step,"bytes");
        const lowerBoundBytes=await getAmount(step,"lowerBoundBytes");
        if(await get(step,"data-peak")==="true") peakSteps.push(index);
        if(await get(step,"data-lower-bound-peak")==="true") lowerBoundSteps.push(index);
        const objects=await js(els(step+" [data-transition-object]")+
          ".map(e=>[e.dataset.transitionObject,e.dataset.value,e.dataset.sourceIndex,e.dataset.missing,e.textContent])");
        steps.push({index,operation:await get(step,"data-operation"),bytes,lowerBoundBytes,objects:objects.map(([kind,bytes,idx,missing,visible])=>{
          const raw=amount(bytes);
          if(raw===null) assert.match(visible,/未知/);
          else assert(visible.includes(raw.toLocaleString("en-US")+" B"),visible);
          return {kind,bytes:raw,sourceIndex:amount(idx),missing:missing||null};
        })});
      }
      out.boundary.orders[order]={
        ...await readPeak(peak(sel,"boundary")),steps,peakSteps,lowerBoundSteps,
        local:await readPeak(peak(sel,"local")),
        onlyTransitionOver:(await get(sel,"data-only-transition-over"))==="true",
      };
      const p=pathCard(order);
      const f=p+" [data-transition-first]";
      const m=p+" [data-transition-maximum]";
      const [kind,over,unknown,excess,isLower]=await Promise.all(["data-kind","data-first-over","data-first-unknown","data-excess","data-lower-bound"].map(k=>get(f,k)));
      out.paths[order]={
        first:{kind,firstOver:over||null,firstUnknown:unknown||null,excessBytes:amount(excess),excessIsLowerBound:isLower==="true"},
        maximum:{
          ...await readPeak(peak(m,"path")),
          peakPositions:(await get(m,"data-peak-positions")).split(",").filter(Boolean),
          lowerBoundPositions:(await get(m,"data-lower-bound-positions")).split(",").filter(Boolean),
        },
      };
    }
    return out;
  }
  // Use data attributes only to find the widgets. All the evidence read here
  // comes from text actually painted by the renderer, not encoded values.
  const readVisible = (root, orderNames) => {
    const find = (base, selector) => base.querySelector(selector);
    const all = (base, selector) => [...base.querySelectorAll(selector)];
    const visible = element => {
      if (!element?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
        throw Error("Transition evidence is not rendered: " + element?.outerHTML);
      }
      return element.innerText.replace(/\s+/g, " ").trim();
    };
    const shell = find(document, root);
    const heading = visible(find(shell, "h4[tabindex='-1']"));
    const noBoundary = find(shell, "[data-transition-no-boundary]");
    return {
      heading,
      noBoundary: noBoundary ? visible(noBoundary) : null,
      orders: orderNames.map(order => {
        const path = find(shell, '[data-transition-path="' + order + '"]');
        const card = find(shell, '[data-transition-order="' + order + '"]');
        const first = find(path, "[data-transition-first]");
        const maximum = find(path, "[data-transition-maximum]");
        return {
          first: all(first, ":scope > p").map(visible),
          maximum: all(maximum, ":scope > p").map(visible),
          maximumStatus: visible(find(maximum, '[data-peak-scope="path"] > strong')),
          maximumBytes: ["peakBytes","lowerBoundBytes","marginBytes","minimumExcessBytes"].map(field => {
            const element = find(maximum,'[data-transition-output="' + field + '"]');
            return element ? visible(element) : null;
          }),
          maximumLinks: all(maximum, "button").map(visible),
          positions: visible(find(path, "details > summary")),
          objects: card ? all(card, "[data-transition-step]").map(step =>
            all(step, "[data-transition-object]").map(visible)) : [],
        };
      }),
    };
  };
  const visibleResults = {};
  const recordVisible = async name => {
    visibleResults[name] = await js("(" + readVisible + ")(" + JSON.stringify(shell) + "," + JSON.stringify(orders) + ")");
  };
  const expectRowFocus = async index => {
    await expectAttr(row(index), "data-selected", true);
    await expectAttr(row(index) + " " + action("select"), "aria-pressed", true);
    await until("document.activeElement===" + el(row(index) + " " + action("select")));
  };
  const verifyExact = async(amounts,status) => {
    await expectAttr(boundary+" [data-transition-range]","data-status",status);
    for (let i=0;i<orders.length;i++)
      assert.equal(await getAmount(peak(card(orders[i]),"boundary"),"peakBytes"),amounts[i]);
  };
  const replace = async () => {await click(action("example"));await click(action("confirm"));};
  function checkpoint(name){console.log("P10_"+name);}
  dialog.showMessageBoxSync=()=>0;
  await js("void(window.confirm=()=>true)");
  await button("新建");
  await click("#open-adapter");
  assert.equal(await exists(pane),false);
  await click(action("create")+attr("data-side","right"));
  await expectTally(1);
  await expectAttr(tx("toggle"),"aria-expanded","false");
  await click(tx("toggle"));
  await until("!"+el(boundary));
  assert.match(await js(el(shell)+".textContent"),/没有相邻切换|无前驱|没有前驱/);
  await click(action("return"));
  await click(action("example"));
  await expectAttr(first,"data-first-over",3);
  await expectAttr(tx("toggle"),"aria-expanded","false");
  assert.equal(await exists(control("scratchMiB")),false);
  await pick(6);
  await click(tx("toggle"));
  await expectAttr(tx("toggle"),"aria-expanded","true");
  await until(el(control("scratchUnknown"))+" && "+el(control("scratchMiB")));
  assert.equal(await js(el(control("scratchUnknown"))+".checked"),true);
  assert.equal(await js(el(control("scratchMiB"))+".value"),"");
  await expectAttr(boundary,"data-to-index",6);
  await pointer(tx("scratch-example"));
  await until(el(control("scratchMiB"))+".value==='320'");
  const results={whole:await capture()};
  await recordVisible("whole");
  await verifyExact([7957127168,8091344896],"order-dependent");
  for (const order of orders)
    assert.equal(results.whole.paths[order].first.firstOver,"transition:2:3");
  const charts=await js(els(boundary+" [data-transition-step]")+
    ".map(e=>{const t=e.querySelector('.ad-transition-track');return [t.dataset.incomplete,parseFloat(t.querySelector('[data-transition-budget-line]').style.left),Array.from(t.querySelectorAll('i')).map(i=>[i.dataset.component,parseFloat(i.style.width)])]})");
  assert.equal(charts.length,10);
  assert.equal(new Set(charts.map(c=>c[1])).size,1);
  for(const [i,chart] of charts.entries()){
    const step=results.whole.boundary.orders[orders[Math.floor(i/5)]].steps[i%5];
    assert.equal(chart[0],"false");
    assert.deepEqual(chart[2].map(part=>part[0]),step.objects.map(o=>o.kind));
    for(const [j,part] of chart[2].entries()) assert(Math.abs(part[1]/chart[1]-step.objects[j].bytes/8053063680)<0.000001);
  }
  await shot("order-over",boundary);
  checkpoint("ORDER");
  await click(pathCard("release-first")+" "+attr("data-position","transition:2:3"));
  await expectAttr(boundary,"data-to-index",3);
  await expectAttr(row(3),"data-selected","true");
  await shot("path",pathCard("release-first"));
  await pick(6);
  for (const [s,l,h,status] of [[0,7621582848,7755800576,"both-within"],[256,7890018304,8024236032,"both-within"],[448,8091344896,8225562624,"both-over"]]) {
    await edit(control("scratchMiB"),s);
    await verifyExact([l,h],status);
    if(s===256) await shot("both-within",boundary);
  }
  await edit(control("scratchMiB"),"");
  await until("!"+el(boundary));
  await expectAttr(first,"data-first-over",3);
  await expectAttr(control("scratchMiB"),"aria-invalid","true");
  await click(control("scratchUnknown"));
  await expectAttr(boundary,"data-to-index",6);
  await click(control("scratchUnknown"));
  await until("!"+el(boundary));
  assert.equal(await js(el(control("scratchMiB"))+".value"),"");
  await edit(control("scratchMiB"),271);
  await click(control("scratchUnknown"));
  await click(control("scratchUnknown"));
  assert.equal(await js(el(control("scratchMiB"))+".value"),"271");
  // Applying the example while unknown must explicitly replace the current
  // number, and must not discard the last valid custom draft.
  await pointer(control("scratchUnknown"));
  await expectAttr(output(shell,"scratchMiB"),"data-value","unknown");
  assert.equal(await js(el(control("scratchMiB"))+".value"),"271");
  const exampleLabel = await js(el(tx("scratch-example"))+".innerText");
  assert.match(exampleLabel,/320 MiB/);
  assert.match(exampleLabel,/替换|覆盖/);
  await pointer(tx("scratch-example"));
  await expectAttr(output(shell,"scratchMiB"),"data-value",320);
  assert.equal(await js(el(control("scratchMiB"))+".value"),"320");
  assert.equal(await js(el(control("scratchUnknown"))+".checked"),false);
  const restoreCustom = tx("restore-custom");
  const restoreLabel = await js("("+el(restoreCustom)+"?.getAttribute('aria-label')||"+el(restoreCustom)+"?.innerText)?.trim()");
  assert.equal(restoreLabel,"恢复上次自定义值");
  await pointer(restoreCustom);
  await expectAttr(output(shell,"scratchMiB"),"data-value",271);
  assert.equal(await js(el(control("scratchMiB"))+".value"),"271");
  assert.equal(await js(el(control("scratchUnknown"))+".checked"),false);
  await recordVisible("restoredCustom");
  await pointer(tx("scratch-example"));
  await expectAttr(output(shell,"scratchMiB"),"data-value",320);
  await pick(2);
  await selectStrategy(row(2)+" "+field("activation"),"unknown");
  await expectAttr(row(2),"data-selected","true");
  await expectAttr(pathCard("allocate-first")+" [data-transition-first]","data-kind","first-uncertain");
  await pick(2);
  await recordVisible("nodeUnknown");
  await shot("node-unknown",boundary);
  await selectStrategy(row(2)+" "+field("activation"),"layerwise");
  await expectAttr(row(2),"data-selected","true");
  await recordVisible("strategyRestored");
  for(let i=0;i<4;i++){await pick(1);await click(action("delete"));}
  await pick(3);
  await click(action("delete"));
  await expectTally(2);
  await pick(2);
  results.main=await capture();
  assert.deepEqual([results.main.boundary.source.peakBytes,results.main.boundary.target.peakBytes],[5396504576,7980195840]);
  assert.equal(results.main.paths["allocate-first"].first.firstOver,"transition:1:2");
  assert.equal(results.main.paths["release-first"].maximum.peakPositions[0],"node:2");
  assert.equal(results.main.boundary.orders["allocate-first"].onlyTransitionOver,true);
  assert.deepEqual(results.main.boundary.orders["allocate-first"].steps.map(s=>s.bytes),[3695714304,4031258624,8091344896,7957127168,7621582848]);
  assert.deepEqual(results.main.boundary.orders["release-first"].steps.map(s=>s.bytes),[3695714304,4031258624,3897040896,7957127168,7621582848]);
  await click(control("scratchUnknown"));
  results.unknown=await capture();
  assert.equal(results.unknown.boundary.orders["allocate-first"].peakBytes,null);
  assert.equal(results.unknown.boundary.orders["allocate-first"].lowerBoundBytes,7755800576);
  assert.equal(await js(el(card("allocate-first")+" [data-transition-step='2'] .ad-transition-track")+
    ".dataset.incomplete"),"true");
  assert.equal(await js(els(card("allocate-first")+" [data-transition-step='2'] .ad-transition-track i[data-component=scratch]")+".length"),0);
  await recordVisible("scratchUnknown");
  await shot("scratch-unknown",boundary);
  await click(control("scratchUnknown"));
  assert.equal(await js(el(control("scratchMiB"))+".value"),"320");
  // These are real ties at distinct S values, with both locations rendered in
  // chronological order. Node supplies the full list in the projection below.
  await edit(control("scratchMiB"),214);
  await recordVisible("allocateTie");
  await shot("allocate-tie",pathCard("allocate-first"));
  await edit(control("scratchMiB"),342);
  await recordVisible("releaseTie");
  await edit(control("scratchMiB"),320);
  const movedId = await get(row(2),"data-sequence-id");
  await pointer(action("up"));
  await expectAttr(row(1),"data-sequence-id",movedId);
  await expectRowFocus(1);
  await until("!"+el(boundary));
  await recordVisible("movedToFirst");
  await pointer(row(2)+" "+action("select"));
  await expectRowFocus(2);
  results.reverse=await capture();
  await verifyExact([5373435904,5507653632],"both-within");
  await recordVisible("reverse");
  await click(action("copy"));
  await expectAttr(boundary,"data-to-index",3);
  await expectRowFocus(3);
  await click(action("delete"));
  await expectAttr(boundary,"data-to-index",2);
  await expectRowFocus(2);
  assert.deepEqual(await capture(),results.reverse);
  await click(tx("toggle"));
  await until("!"+el(boundary));
  await expectTally(2);
  await click(action("return"));
  await click(action("create")+attr("data-side","right"));
  await expectAttr(tx("toggle"),"aria-expanded","false");
  await click(tx("toggle"));
  await expectAttr(tx("toggle"),"aria-expanded","true");
  await until(el(control("scratchUnknown"))+" && "+el(control("scratchMiB")));
  assert.equal(await js(el(control("scratchUnknown"))+".checked"),true);
  assert.equal(await js(el(control("scratchMiB"))+".value"),"");
  await click(action("append"));
  await expectRowFocus(2);
  await edit(row(2)+" "+field("microBatch"),11);
  await click(tx("scratch-example"));
  await expectAttr(boundary,"data-to-index",2);
  await recordVisible("newPath");
  await pointer(action("restore"));
  await pointer(action("confirm"));
  await expectTally(1);
  await expectRowFocus(1);
  await until("!"+el(boundary));
  await recordVisible("restoredSource");
  await replace();
  await expectTally(7);
  await expectRowFocus(1);
  await expectAttr(first,"data-first-over",3);
  await click(tx("scratch-example"));
  await until("!"+el(boundary));
  await recordVisible("reloadedAtFirst");
  await pick(6);
  await expectAttr(boundary,"data-to-index",6);
  await recordVisible("reloadedPath");
  assert.deepEqual(visibleResults.reloadedPath,visibleResults.whole);
  // Preserve the starting row used by the existing narrow-window regression.
  await pick(1);
  checkpoint("EDITED_AND_RESET");
  if(!restart){
    win.setContentSize(1040,760);
    view.setZoomFactor(1.25);
    await until("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1");
    const keyboard = async q => {
      for(let i=0;i<520;i++){
        if(await js("document.activeElement==="+el(q))){
          const visibleFocus = "document.activeElement===" + el(q) + " && (()=>{const r=document.activeElement.getBoundingClientRect();return r.bottom>0&&r.top<innerHeight&&r.right>0&&r.left<innerWidth&&document.activeElement.matches(':focus-visible')})()";
          await until(visibleFocus);
          assert(await js(visibleFocus),q);
          return;
        }
        key("Tab");
        await sleep(5);
      }
      throw Error("Not keyboard reachable: "+q);
    };
    await js("void "+el(action("append"))+".focus()");
    key("Tab");
    await sleep(35);
    key("Tab",["shift"]);
    await sleep(35);
    for(let i=8;i<=16;i++){
      await keyboard(action("append"));
      key("Space");
      await until(el(row(i)));
    }
    await keyboard(row(16)+" "+action("select"));
    key("Space");
    await expectAttr(boundary,"data-to-index",16);
    const step0=card("allocate-first")+" [data-action=transition-step][data-step='0']";
    const chooseStep=card("allocate-first")+" [data-action=transition-step][data-step='2']";
    await keyboard(step0);
    key("Space");
    await expectAttr(step0,"aria-pressed","true");
    await keyboard(chooseStep);
    key("Space");
    await expectAttr(chooseStep,"aria-pressed","true");
    await until(el(card("allocate-first")+" [data-transition-selected-step='2']"));
    assert(await js("(()=>{const p=document.querySelector('#adapter-panel');return p.scrollWidth<=p.clientWidth+1})()"));
    await shot("narrow",chooseStep);
    await keyboard(control("scratchUnknown"));
    key("Space");
    await expectAttr(peak(card("allocate-first"),"boundary"),"data-status","at-least-over-budget");
    assert.match(await js(el(card("allocate-first")+" [data-transition-step='2'] [data-transition-object='scratch']")+".textContent"),/交接暂存大小未设定/);
    await shot("narrow-unknown",boundary);
    key("Tab");
    await sleep(35);
    key("Tab",["shift"]);
    await sleep(35);
    await keyboard(control("scratchUnknown"));
    key("Space");
    await expectAttr(pathCard("allocate-first")+" [data-transition-first]","data-first-over","transition:2:3");
    const cut=pathCard("allocate-first")+" [data-transition-first] "+attr("data-position","transition:2:3");
    await keyboard(cut);
    key("Space");
    await expectAttr(boundary,"data-to-index",3);
    await until("document.activeElement?.textContent.includes('当前切换 2 → 3')");
    const finalNode=pathCard("release-first")+" [data-transition-maximum] "+attr("data-position","node:16");
    await keyboard(finalNode);
    key("Space");
    await expectAttr(row(16),"data-selected","true");
    await until("document.activeElement==="+el(row(16)+" "+action("select")));
    await keyboard(action("return"));
    key("Space");
    await until("!"+el(pane));
    await shot("returned","#adapter-panel");
    view.setZoomFactor(1);
  } else await click(action("return"));
  await edit(field("reservedBytes"),0);
  await edit(field("capacityBytes"),8091344895);
  await click(action("create")+attr("data-side","right"));
  await edit(row(1)+" "+field("microBatch"),4);
  await edit(row(1)+" "+field("sequenceLength"),4096);
  await edit(row(1)+" "+field("gradientAccumulation"),8);
  await select(row(1)+" "+field("activation"),"segment4");
  await click(action("append"));
  await edit(row(2)+" "+field("microBatch"),11);
  await pick(2);
  await click(tx("toggle"));
  await click(tx("scratch-example"));
  const singleByte=output(peak(card("allocate-first"),"boundary"),"marginBytes");
  await expectAttr(singleByte,"data-value",-1);
  await select(pane+" "+field("unit"),"GiB");
  assert.match(await js(el(singleByte)+".textContent"),/−1 B/);
  await select(pane+" "+field("unit"),"B");
  await click(action("return"));
  await edit(field("capacityBytes"),8589934592);
  await edit(field("reservedBytes"),536870912);
  const advanced = side("right")+" details[data-advanced]";
  if (!await js(el(advanced)+".open")) await click(advanced+">summary");
  const workspaceUnknown = side("right")+" "+field("updateWorkspaceMiBUnknown");
  await click(workspaceUnknown);
  await until(el(workspaceUnknown)+".checked");
  await click(action("create")+attr("data-side","right"));
  await click(action("append"));
  await expectRowFocus(2);
  await click(tx("toggle"));
  await click(tx("scratch-example"));
  await expectAttr(boundary,"data-to-index",2);
  await recordVisible("workspaceUnknownTie");
  await shot("lower-bound-tie",pathCard("allocate-first")+" [data-transition-maximum]");
  await edit(row(2)+" "+field("microBatch"),64);
  await recordVisible("workspaceUnknownOver");
  await click(action("return"));
  await click(workspaceUnknown);
  await until("!"+el(workspaceUnknown)+".checked");
  await click("#close-adapter");

  if (!restart) {
    const area = await fs.mkdtemp(path.join(dir, "transition-isolation-"));
    const before = path.join(area, "before.llmlab");
    const after = path.join(area, "after.llmlab");
    const queue = [before, after];
    dialog.showOpenDialog = async () => ({
      canceled: false, filePaths: [path.resolve("examples/phase2-migration/traced-ab-v2.llmlab")],
    });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: queue.shift() });
    await button("打开");
    await until(els("button") + ".some(b=>b.textContent.trim()==='恢复 B')");
    await js("(()=>{const e=document.querySelector('main > header input[type=checkbox]');if(!e.checked)e.click();})()");
    async function readFile(file) {
      for (let i = 0; i < 100; i++) {
        try { return await fs.readFile(file); }
        catch (error) { if (error.code !== "ENOENT") throw error; }
        await sleep(50);
      }
      throw Error("Save did not produce " + file);
    }
    await button("保存 / 另存为");
    const bytes = await readFile(before);
    const workspace=()=>js("Array.from(document.querySelectorAll('[data-testid=scenario-active],[data-testid=simulation-status],main small.message')).map(e=>e.textContent)");
    const workspaceBefore=await workspace();
    await click("#open-adapter");
    await edit(side("left")+" "+field("microBatch"),3);
    await edit(side("right")+" "+field("microBatch"),5);
    const draft=()=>js("Array.from(document.querySelectorAll('#adapter-panel input,#adapter-panel select')).map(e=>[e.dataset.field,e.value,e.checked??null,e.disabled])");
    const draftsBefore=await draft();
    await click(action("example"));
    await pick(6);
    await click(tx("toggle"));
    await click(tx("scratch-example"));
    await edit(control("scratchMiB"),448);
    await click(action("return"));
    assert.deepEqual(await draft(),draftsBefore);
    await click("#close-adapter");
    assert.deepEqual(await workspace(),workspaceBefore);
    await button("保存 / 另存为");
    assert.deepEqual(await readFile(after), bytes);
  }

  checkpoint("COMPARE_NODE");
  const core = [
    "import {adapterSequenceNodeFromPlan,defaultAdapterSequence} from './src/adapter-sequence.ts';",
    "import {estimateAdapterTransition} from './src/adapter-transition.ts';",
    "const id=p=>p?.kind==='node'?'node:'+p.index:p?.kind==='transition'?'transition:'+p.fromIndex+':'+p.toIndex:null;",
    "const {source,nodes}=defaultAdapterSequence(); const ns=nodes.slice(4,6);",
    "const capture=(rows,s,i)=>{const result=estimateAdapterTransition(source,rows,s); const paths=Object.fromEntries(Object.entries(result.paths).map(([k,{first:f,maximum:m}])=>[k,{first:{...f,firstOver:id(f.firstOver),firstUnknown:id(f.firstUnknown)},maximum:{...m,peakPositions:m.peakPositions.map(id),lowerBoundPositions:m.lowerBoundPositions.map(id)}}])); return {boundary:result.boundaries[i],paths};};",
    "const numeric={whole:capture(nodes,320,4),main:capture(ns,320,0),unknown:capture(ns,null,0),reverse:capture([...ns].reverse(),320,0)};",
    expectedVisible.toString(),
    "const origin=adapterSequenceNodeFromPlan(source.plan);",
    "const wSource={...source,plan:{...source.plan,updateWorkspaceMiB:null}};",
    "const scenarios={whole:[nodes,320,6],restoredCustom:[nodes,271,6],",
    "nodeUnknown:[nodes.map((n,i)=>i===1?{...n,activation:null}:n),320,2],strategyRestored:[nodes,320,2],",
    "scratchUnknown:[ns,null,2],allocateTie:[ns,214,2],releaseTie:[ns,342,2],",
    "movedToFirst:[[...ns].reverse(),320,1],reverse:[[...ns].reverse(),320,2],",
    "newPath:[[origin,{...origin,microBatch:11}],320,2],restoredSource:[[origin],320,1],",
    "reloadedAtFirst:[nodes,320,1],reloadedPath:[nodes,320,6],",
    "workspaceUnknownTie:[[origin,origin],320,2,wSource],",
    "workspaceUnknownOver:[[origin,{...origin,microBatch:64}],320,2,wSource]};",
    "const visible=Object.fromEntries(Object.entries(scenarios).map(([name,[rows,s,selected,premise=source]])=>",
    "[name,expectedVisible(estimateAdapterTransition(premise,rows,s),selected)]));",
    "console.log(JSON.stringify({numeric,visible}));",
  ].join("\n");
  const node=JSON.parse(execFileSync("node",["--input-type=module","-e",core],{encoding:"utf8",windowsHide:true}));
  assert.deepEqual(results,node.numeric);
  for (const [name,expected] of Object.entries(node.visible)) {
    assert.deepEqual(visibleResults[name],expected,"Visible renderer evidence: "+name);
  }
  assert.deepEqual(Object.keys(visibleResults).sort(),Object.keys(node.visible).sort());
  const visibleFile=path.join(dir,restart?"phase10-visible-restart.json":"phase10-visible-results.json");
  await fs.writeFile(visibleFile,JSON.stringify(visibleResults,null,2)+"\n");
  if(restart) assert.deepEqual(await fs.readFile(visibleFile),await fs.readFile(path.join(dir,"phase10-visible-results.json")));
  const outfile=path.join(dir,restart?"phase10-restart.json":"phase10-results.json");
  await fs.writeFile(outfile,JSON.stringify(results,null,2)+"\n");
  if(restart) assert.deepEqual(await fs.readFile(outfile),await fs.readFile(path.join(dir,"phase10-results.json")));
  win.destroy();
  console.log(restart?"PHASE10_RESTART_PASS":"PHASE10_DESKTOP_PASS");
}

run().then(()=>{clearTimeout(watchdog);app.quit();},error=>{console.error(error);clearTimeout(watchdog);app.exit(1);});
