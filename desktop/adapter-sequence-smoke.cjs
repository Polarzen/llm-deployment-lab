const { revealWorkbenchControl, toolEntry } = require("./workbench-smoke-nav.cjs");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdtempSync } = require("node:fs");
const fs = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { app, dialog } = require("electron");
const { start } = require("./main.cjs");

// Keep real test windows independent from the regular app profile and from
// each other. Avoid Windows occlusion throttling in unattended screenshot CI.
if (!app.commandLine.hasSwitch("user-data-dir")) {
  app.setPath("userData", mkdtempSync(path.join(tmpdir(), "llmlab-p9-smoke-")));
}
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
if (!app.commandLine.hasSwitch("disable-features")) {
  app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
}
app.disableHardwareAcceleration();
const restart = process.argv.includes("--sequence-restart");
const dir = path.resolve("dist/desktop-smoke");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const watchdog = setTimeout(() => { console.error("Phase 9 desktop timed out"); app.exit(1); }, 180000);
const attr = (name, value) => "[" + name + "=" + JSON.stringify(String(value)) + "]";
const action = name => attr("data-action", "sequence-" + name);
const row = i => attr("data-sequence-row", i);
const field = name => attr("data-field", name);
const pane = "[data-adapter-sequence]";
const side = name => attr("data-adapter-side", name);
const first = "[data-sequence-first]";
const max = "[data-sequence-maximum]";
const peaks = [4456980480, 6067593216, 8215076864, 5396504576, 5396504576, 7980195840, 8349294592];
const batches = [8, 8, 8, 8, 32, 88, 96];
const tokens = [16384, 32768, 32768, 32768, 131072, 360448, 393216];

async function run() {
  await fs.mkdir(dir, { recursive: true });
  console.log("P9_WINDOW_START");
  const win = await start({ offline: true });
  console.log("P9_WINDOW_READY");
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
    await fs.writeFile(path.join(dir, "p9-" + (restart ? "restart-" : "") + name + ".png"), screenshot.toPNG());
  }
  const out = (container, name) => container + " " + attr("data-output", name);
  const create = s => click(action("create") + attr("data-side", s));
  const pick = i => click(row(i) + " " + action("select"));
  const value = async (s, name) => {
    const raw = await get(out(s, name), "data-value");
    assert.notEqual(raw, null);
    return raw === "unknown" ? null : /^-?\d+$/.test(raw) ? Number(raw) : raw;
  };
  const result = {};
  const checkpoint = name => console.log("P9_" + name);
  const tally = () => js(els("[data-sequence-row]") + ".length");
  const readInputs = i => Promise.all(["microBatch", "sequenceLength", "gradientAccumulation", "activation"].map(name => js(el(row(i) + " " + field(name)) + ".value")));
  const replace = async name => {
    await click(action(name));
    await click(action("confirm"));
  };
  const assertDisabled = async s => assert.equal(await js(el(s) + "?.disabled"), true);
  const narrow = async () => {
    win.setContentSize(1040, 760);
    view.setZoomFactor(1.25);
    await until("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1");
  };
  // Substitute only native project dialogs and the new-project confirmation,
  // as in the existing Phase 8 smoke. Renderer estimates are never injected.
  dialog.showMessageBoxSync = () => 0;
  await js("void (window.confirm=()=>true)");
  await button("新建");
  checkpoint("NEW_PROJECT");
  await until(el('[data-testid="simulation-status"]') + ".textContent.includes('unconfigured')");
  await click("#open-adapter");
  checkpoint("ADAPTER_OPEN");
  assert.equal(await exists(pane), false);
  for (const s of ["left", "right"]) {
    const base = await value(side(s), "peakBytes");
    await create(s);
    assert.equal(await tally(), 1);
    assert.equal(await value(row(1), "peakBytes"), base);
    await assertDisabled(action("delete"));
    await click(action("return"));
    await until("document.activeElement===" + el(action("create") + attr("data-side", s)));
  }
  await select(field("layoutId"), "small-mha-v1");
  for (const s of ["left", "right"]) {
    await edit(side(s) + " " + field("lastLayer"), 2);
    const base = await value(side(s), "peakBytes");
    await create(s);
    await expectAttr(pane, "data-layout", "small-mha-v1");
    await expectAttr(pane, "data-method", s === "left" ? "lora" : "qlora");
    assert.equal(await tally(), 1);
    assert.equal(await value(row(1), "peakBytes"), base);
    assert.equal(await exists(pane + " [data-difference]"), false);
    await click(action("return"));
  }
  await select(field("layoutId"), "wide-gqa-v1");
  for (const s of ["left", "right"]) await edit(side(s) + " " + field("lastLayer"), 32);
  assert.equal(await value(side("left"), "dequantization"), 0);
  assert.equal(await value(side("right"), "dequantization"), 90177536);
  assert.equal(await value(side("right"), "otherBytes"), 262676480);
  await edit(side("left") + " " + field("microBatch"), "");
  await assertDisabled(action("create") + attr("data-side", "left"));
  await create("right");
  await click(action("return"));
  assert.equal(await js(el(side("left") + " " + field("microBatch")) + ".value"), "");
  await edit(side("left") + " " + field("microBatch"), 1);
  checkpoint("SOURCES");
  await click(action("example"));
  assert.equal(await tally(), 7);
  await expectAttr(first, "data-first-over", 3);
  await expectAttr(max, "data-peak", peaks[6]);
  await shot("first-over", first);
  const map = ["effectiveBatch", "tokensPerUpdate", "activationBytes", "forwardBackwardPeakBytes",
    "updatePeakBytes", "peakBytes", "lowerBoundBytes", "marginBytes", "dominantStage", "status"];
  const integer = raw => {
    assert.match(raw, /^-?\d+$/);
    const n = Number(raw);
    assert(Number.isSafeInteger(n));
    return n;
  };
  const nullableInteger = raw => raw === "unknown" ? null : integer(raw);
  const details = i => pane + " " + attr("data-sequence-details", i);
  async function capture() {
    const rows = [];
    for (let i = 1; i <= await tally(); i++) {
      const fields = await Promise.all(map.map(name => value(row(i), name)));
      const reasons = row(i) + " [data-unknown-reason]";
      const unknowns = await js(els(reasons) + ".flatMap(e=>e.dataset.unknownReason.split(',')).sort()");
      rows.push({ fields, unknowns });
    }
    const selected = integer(await get(pane + ' [data-sequence-row][data-selected="true"]', "data-sequence-row"));
    const adjacent = [];
    for (let i = 1; i <= rows.length; i++) {
      await pick(i);
      const detail = details(i);
      const from = await get(detail, "data-previous-index");
      const entries = await js(els(detail + " [data-difference]") +
        ".map(e=>[e.dataset.difference,e.dataset.before,e.dataset.after,e.dataset.value])");
      const comparison = entries.map(([field,left,right,delta]) => ({
        field, left: nullableInteger(left), right: nullableInteger(right), delta: nullableInteger(delta),
      }));
      if (from === null) assert.deepEqual(comparison, []);
      adjacent.push(from === null ? null : {fromIndex: integer(from), toIndex: i, comparison});
    }
    await pick(selected);
    await until(el(details(selected)));
    const badges = await js(els(pane + " [data-transition]") +
      '.map(e=>[e.dataset.transitionFrom,e.dataset.transitionTo,e.dataset.transition,e.closest("[data-sequence-row]").dataset.sequenceRow])');
    const transitions = badges.map(([from,to,kind,displayedAt]) => {
      assert.equal(to, displayedAt);
      assert.match(kind, /^(?:over|recovered)$/);
      return {fromIndex:integer(from), toIndex:integer(to), kind};
    });
    return { rows, first: await Promise.all(["data-kind","data-first-over","data-first-unknown"].map(name => get(first,name))), adjacent, transitions };
  }
  const delta = async key => {
    const raw = await get(attr("data-difference", key), "data-value");
    assert.match(raw, /^(?:unknown|-?\d+)$/);
    return raw === "unknown" ? null : Number(raw);
  };
  await pick(3);
  assert.equal(await delta("activations"), 2147483648);
  assert.equal(await delta("effectiveBatch"), 0);
  assert.equal(await delta("nominalTokens"), 0);
  await pick(4);
  assert.equal(await delta("activations"), -2818572288);
  await expectAttr(row(4) + " [data-transition]", "data-transition", "recovered");
  await expectAttr(row(7) + " [data-transition]", "data-transition", "over");
  const chart = await js(els("[data-sequence-phase]") + ".map(e=>[Number(e.querySelector('[data-value]').dataset.value),parseFloat(e.querySelector('i').style.width),parseFloat(e.querySelector('[data-budget-line]').style.left)])");
  assert.equal(chart.length, 14);
  assert.equal(new Set(chart.map(x => x[2])).size, 1);
  for (const [bytes, width, budgetLine] of chart) {
    assert(Math.abs(width / budgetLine - bytes / 8053063680) < 0.00001);
  }
  await shot("recovery", row(4));
  await pick(5);
  assert.equal(await delta("activations"), 0);
  assert.equal(await delta("peakBytes"), 0);
  assert.equal(await delta("effectiveBatch"), 24);
  assert.equal(await delta("nominalTokens"), 98304);
  const crossing = (fromIndex,toIndex,kind) => ({fromIndex,toIndex,kind});
  result.defaults = await capture();
  assert.deepEqual(result.defaults.transitions, [crossing(2,3,"over"),crossing(3,4,"recovered"),crossing(6,7,"over")]);
  assert.deepEqual(result.defaults.rows.map(x => x.fields[0]), batches);
  assert.deepEqual(result.defaults.rows.map(x => x.fields[1]), tokens);
  assert.deepEqual(result.defaults.rows.map(x => x.fields[5]), peaks);
  assert.deepEqual(result.defaults.rows.map(x => x.fields[7]), peaks.map(p => 8053063680 - p));
  for (const { fields } of result.defaults.rows) assert.deepEqual(fields.slice(3, 5), [fields[5], 3695714304]);

  checkpoint("DEFAULTS");
  await edit(row(2) + " " + field("microBatch"), "");
  await until("!" + el(first));
  assert.equal(await exists(out(row(2), "peakBytes")), false);
  await expectAttr(row(2) + " " + field("microBatch"), "aria-invalid", true);
  await edit(row(2) + " " + field("microBatch"), 2);
  await expectAttr(first, "data-first-over", 3);
  await select(row(2) + " " + field("activation"), "unknown");
  await expectAttr(first, "data-kind", "first-uncertain");
  await expectAttr(first, "data-first-unknown", 2);
  result.unknown = await capture();
  assert.deepEqual(result.unknown.transitions, [crossing(3,4,"recovered"),crossing(6,7,"over")]);
  for (const i of [1,2]) assert.equal(result.unknown.adjacent[i].comparison.find(x=>x.field==="activations").delta,null);
  assert.deepEqual(result.unknown.rows[1].fields.slice(2, 8), [null, null, 3695714304, null, 3920109568, null]);
  await shot("early-unknown", row(2));
  await select(row(2) + " " + field("activation"), "layerwise");

  await pick(3);
  await click(action("copy"));
  assert.deepEqual(await readInputs(3), await readInputs(4));
  await expectAttr(row(4), "data-selected", true);
  await edit(row(4) + " " + field("microBatch"), 2);
  assert.equal((await readInputs(3))[0], "4");
  await click(action("up"));
  await expectAttr(row(3), "data-selected", true);
  await expectAttr(first, "data-first-over", 4);
  await click(action("down"));
  await expectAttr(row(4), "data-selected", true);
  await click(action("delete"));
  assert.equal(await tally(), 7);
  await click(action("append"));
  assert.deepEqual(await readInputs(7), await readInputs(8));
  await replace("example");
  assert.deepEqual(await capture(), result.defaults);

  checkpoint("OPERATIONS");
  if (!restart) {
    await narrow();
    await pick(7);
    // Establish keyboard focus at the current selector, then tab through actual tab stops.
    await js("void " + el(row(7) + " " + action("select")) + ".focus()");
    const keyboard = async s => {
      for (let i = 0; i < 450; i++) {
        if (await js("document.activeElement===" + el(s))) {
          const visibleFocus = "document.activeElement===" + el(s) + " && (()=>{const r=document.activeElement.getBoundingClientRect();return r.bottom>0&&r.top<innerHeight&&r.right>0&&r.left<innerWidth&&document.activeElement.matches(':focus-visible')})()";
          await until(visibleFocus);
          assert(await js(visibleFocus));
          return;
        }
        key("Tab");
        await sleep(8);
      }
      throw Error("Not keyboard reachable: " + s);
    };
    for (let i = 8; i <= 16; i++) {
      await keyboard(action("append"));
      key("Space");
      await until(el(row(i)));
    }
    await assertDisabled(action("append"));
    await assertDisabled(action("copy"));
    await keyboard(row(16) + " " + action("select"));
    key("Space");
    await expectAttr(row(16), "data-selected", true);
    await assertDisabled(action("down"));
    await expectAttr(out(row(16), "peakBytes"), "data-value", peaks[6]);
    await shot("narrow", row(16));
    await keyboard(row(16) + " " + field("activation"));
    key("Space");
    key("End");
    key("Enter");
    await expectAttr(first, "data-first-unknown", 16);
    await keyboard(action("jump-unknown"));
    key("Enter");
    await expectAttr(row(16), "data-selected", true);
    await keyboard(action("return"));
    key("Space");
    await until("!" + el(pane));
    await shot("returned", "#adapter-panel");
    view.setZoomFactor(1);
  } else await click(action("return"));

  checkpoint("LAYOUT");
  await edit(field("reservedBytes"), 0);
  await edit(field("capacityBytes"), 4456980480);
  await create("right");
  await expectAttr(out(row(1), "marginBytes"), "data-value", 0);
  await expectAttr(out(row(1), "status"), "data-value", "exact-budget");
  await click(action("return"));
  await edit(field("otherBytes"), 1);
  await create("right");
  await expectAttr(first, "data-kind", "starts-over");
  await expectAttr(out(row(1), "marginBytes"), "data-value", -1);
  await select(pane + " " + field("unit"), "GiB");
  await expectAttr(out(row(1), "marginBytes"), "data-value", -1);
  assert.match(await js(el(out(row(1), "marginBytes")) + ".textContent"), /1 B/);
  await click(action("return"));
  await edit(field("capacityBytes"), 8589934592);
  await edit(field("reservedBytes"), 536870912);
  await edit(field("otherBytes"), 0);
  const rightField = name => side("right") + " " + field(name);
  const advanced = side("right") + " details[data-advanced]";
  if (!await js(el(advanced) + ".open")) await click(advanced + ">summary");
  await edit(rightField("updateWorkspaceMiB"), 2048);
  await create("right");
  for (const [i, b, s, g, a] of [[2, 4, 4096, 2, "layerwise"], [3, 4, 4096, 2, "segment4"]]) {
    await click(action("append"));
    await edit(row(i) + " " + field("microBatch"), b);
    await edit(row(i) + " " + field("sequenceLength"), s);
    await edit(row(i) + " " + field("gradientAccumulation"), g);
    await select(row(i) + " " + field("activation"), a);
  }
  await pick(3);
  assert.equal(await delta("forwardBackward"), -2818572288);
  assert.equal(await delta("peakBytes"), -2506096640);
  result.shift = await capture();
  assert.deepEqual(result.shift.transitions, [crossing(1,2,"over"),crossing(2,3,"recovered")]);
  assert.deepEqual(result.shift.rows.slice(1).map(x => x.fields.slice(4, 9)),
    [[5708980224, 8215076864, 8215076864, -162013184, "forward-backward"],
      [5708980224, 5708980224, 5708980224, 2344083456, "update"]]);
  await shot("dominant-shift", row(3));
  await replace("restore");
  assert.equal(await tally(), 1);
  await click(action("return"));
  assert.equal(await js(el(rightField("updateWorkspaceMiB")) + ".value"), "2048");
  await click(rightField("updateWorkspaceMiBUnknown"));
  await expectAttr(out(side("right"), "peakBytes"), "data-value", "unknown");
  await create("right");
  result.workspaceUnknown = await capture();
  await click(action("return"));
  await click(rightField("updateWorkspaceMiBUnknown"));
  assert.equal(await js(el(rightField("updateWorkspaceMiB")) + ".value"), "2048");
  await click("#close-adapter");
  await click("#open-adapter");
  assert.equal(await exists(pane), false);
  await expectAttr(out(side("right"), "peakBytes"), "data-value", peaks[0]);
  await click("#close-adapter");

  if (!restart) {
    const area = await fs.mkdtemp(path.join(dir, "sequence-isolation-"));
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
    await click("#open-adapter");
    await click(action("example"));
    await click(action("return"));
    await click("#close-adapter");
    await button("保存 / 另存为");
    assert.deepEqual(await readFile(after), bytes);
  }

  checkpoint("COMPARE_NODE");
  const core = [
    "import {defaultAdapterSequence, createAdapterSequenceSource, adapterSequenceNodeFromPlan, estimateAdapterSequence} from './src/adapter-sequence.ts';",
    "const {source,nodes}=defaultAdapterSequence();",
    "const n=x=>x==null?'':String(x);",
    "const adj=({index,previous:p})=>p===null?null:{fromIndex:p.index,toIndex:index,comparison:[...['effectiveBatch','nominalTokens'].map(field=>({field,left:p[field].before,right:p[field].after,delta:p[field].delta})),...p.comparison.filter(({field})=>!['trainableParameters','totalParameters','matrixCount'].includes(field)).map(({field,left,right,delta})=>({field,left,right,delta}))]};",
    "const snap=(s,ns)=>{const x=estimateAdapterSequence(s,ns);return {rows:x.rows.map(({estimate:e})=>({fields:[e.effectiveBatch,e.nominalTokens,e.components.activations,e.forwardBackward.bytes,e.update.bytes,e.peakBytes,e.lowerBoundBytes,e.marginBytes,e.dominantStage,e.status],unknowns:[...e.unknowns].sort()})),first:[x.first.kind,n(x.first.firstOverIndex),n(x.first.firstUnknownIndex)],adjacent:x.rows.map(adj),transitions:x.transitions}};",
    "const s=w=>createAdapterSequenceSource(source.layoutId,{...source.plan,updateWorkspaceMiB:w},source.budget);",
    "console.log(JSON.stringify({defaults:snap(source,nodes),unknown:snap(source,nodes.map((x,i)=>i===1?{...x,activation:null}:x)),shift:snap(s(2048),nodes.filter((_,i)=>[0,2,3].includes(i))),workspaceUnknown:snap(s(null),[adapterSequenceNodeFromPlan(source.plan)])}));",
  ].join("\n");
  const node = JSON.parse(execFileSync("node", ["--input-type=module", "-e", core], { encoding: "utf8", windowsHide: true }));
  assert.deepEqual(result, node);
  const output = path.join(dir, restart ? "phase9-restart.json" : "phase9-results.json");
  await fs.writeFile(output, JSON.stringify(result, null, 2) + "\n");
  if (restart) assert.deepEqual(await fs.readFile(output), await fs.readFile(path.join(dir, "phase9-results.json")));
  win.destroy();
  console.log(restart ? "PHASE9_RESTART_PASS" : "PHASE9_DESKTOP_PASS");
}

run().then(() => { clearTimeout(watchdog); app.quit(); },
  error => { console.error(error); clearTimeout(watchdog); app.exit(1); });
