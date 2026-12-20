const {revealWorkbenchControl} = require("./workbench-smoke-nav.cjs");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { mkdtempSync, readFileSync, realpathSync, statSync } = require("node:fs");
const fs = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { app, dialog } = require("electron");
const { start } = require("./main.cjs");

const restart = process.argv.includes("--sensitivity-restart");
const dir = path.resolve("dist/desktop-smoke");
const evidenceFile = path.join(dir, restart ? "phase11-restart.json" : "phase11-results.json");
const profilePrefix = "llmlab-p11-profile-";
const checkout = createHash("sha256").update(realpathSync(process.cwd())).digest("hex").slice(0, 24);
const profilePointer = path.join(tmpdir(), "llmlab-p11-" + checkout + ".json");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const orders = ["release-first", "allocate-first"];

const attr = (name, value) => "[" + name + "=" + JSON.stringify(String(value)) + "]";
const action = name => attr("data-action", "sequence-" + name);
const row = i => attr("data-sequence-row", i);
const field = name => attr("data-field", name);
const sequence = "[data-adapter-sequence]";
const transition = "[data-adapter-transition]";
const panel = "[data-adapter-sensitivity]";
const tx = name => transition + " " + attr("data-action", "transition-" + name);
const control = name => transition + " " + field(name);
const sx = name => panel + " " + attr("data-action", "sensitivity-" + name);
const scope = kind => sx("scope") + attr("data-scope", kind);
const report = order => panel + " " + attr("data-sensitivity-order", order);
const preview = panel + " [data-sensitivity-preview]";
const card = (order, kind) => panel + " " + attr("data-sensitivity-card", kind) + attr("data-order", order);
const orderPath = (base, order) => base + " [data-sensitivity-path]" + attr("data-order", order);
const bound = (order, kind, mib) => report(order) + " " + attr("data-action", "sensitivity-boundary") +
  attr("data-kind", kind) + attr("data-mib", mib);
const dominance = order => panel + " [data-sensitivity-dominance]" + attr("data-order", order);
const dominancePoint = (order, mib) => dominance(order) + " " + attr("data-action", "sensitivity-dominance") + attr("data-mib", mib);
const intervals = panel + " [data-sensitivity-interval]";
const intervalPoint = (from, to, mib) => intervals + attr("data-from-mib", from) + attr("data-to-mib", to) +
  " " + attr("data-action", "sensitivity-interval") + attr("data-mib", mib);
const pressedRow = i => row(i) + " " + action("select");
const first = base => base + " [data-sensitivity-first]";
const maximum = base => base + " [data-sensitivity-maximum]";
const bytes = (base, field) => base + " " + attr("data-sensitivity-bytes", field);
const statusText = {
  "within-budget": /预算内|未超/,
  "exact-budget": /恰满/,
  "over-budget": /超预算|超限/,
  "at-least-over-budget": /至少超|必超|确定超/,
  "insufficient-evidence": /证据不足|未定/,
};
const firstText = {
  "starts-over": /起始即超|首个位置即超/,
  "first-over": /首次超|最早超|首次越界/,
  "first-uncertain": /首次.*未定|最早.*未定/,
  "insufficient-evidence": /未定|证据不足/,
  "all-within": /全程未超|没有超|均未超/,
};
const dominantText = {
  stable: /稳态主导/,
  tied: /并列/,
  transition: /切换主导/,
  unknown: /未定|证据不足/,
};
const orderText = { "release-first": "先释放", "allocate-first": "先申请" };

// Every business assertion below reads a real, visible renderer result; data
// attributes are an additional ID/value cross-check, never the only evidence.
function number(raw) {
  if (raw == null || raw === "" || raw === "unknown") return null;
  assert.match(raw, /^-?\d+$/);
  const value = Number(raw);
  assert(Number.isSafeInteger(value));
  return value;
}
const format = value => Math.abs(value).toLocaleString("en-US");
const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function positions(text) {
  return Array.from(text.matchAll(/节点\s*(\d+)|切换\s*(\d+)\s*→\s*(\d+)/g),
    match => match[1] ? "node:" + match[1] : "transition:" + match[2] + ":" + match[3]);
}
function expectVisibleNumber(text, value, unit, label) {
  const sign = value < 0 ? "[−-]" : value > 0 && /marginBytes/.test(label) ? "[+＋]" : "[+＋]?";
  assert.match(text, new RegExp("(?<![\\d,−+＋-])" + sign + escapeRegex(format(value)) + "\\s*" + unit + "\\b"), label);
}
function readProfile() {
  // No regular user profile is ever used. Only the profile from a successful
  // normal run of this checkout can be reopened, by a separate process.
  assert(!app.commandLine.hasSwitch("user-data-dir"), "Phase 11 uses its own isolated profile; do not pass --user-data-dir");
  if (!restart) return mkdtempSync(path.join(tmpdir(), profilePrefix));
  const { profile, pid } = JSON.parse(readFileSync(profilePointer, "utf8"));
  assert(Number.isInteger(pid) && pid > 0 && pid !== process.pid, "Expected a distinct normal process");
  assert.equal(path.resolve(path.dirname(profile)), path.resolve(tmpdir()), "Profile must be in OS temporary storage");
  assert(path.basename(profile).startsWith(profilePrefix) && statSync(profile).isDirectory(), "Expected isolated normal-run profile");
  const normalRunMarker = JSON.parse(readFileSync(path.join(profile, "phase11-smoke-marker.json"), "utf8"));
  assert.deepEqual(normalRunMarker, { checkout, pid });
  return profile;
}

function nodeOracle() {
  const script = [
    "import {defaultAdapterSequence} from './src/adapter-sequence.ts';",
    "import {analyzeAdapterScratchSensitivity as analyze,previewAdapterScratchSensitivity as preview} from './src/adapter-scratch-sensitivity.ts';",
    "const id=p=>p?.kind==='node'?'node:'+p.index:p?.kind==='transition'?'transition:'+p.fromIndex+':'+p.toIndex:null;",
    "const {source,nodes}=defaultAdapterSequence();",
    "const full={kind:'full'}, adjacent=toIndex=>({kind:'adjacent',toIndex});",
    "const changed=nodes.map((n,i)=>i===5?{...n,microBatch:10}:n);",
    "const unknown=nodes.map((n,i)=>i===4?{...n,activation:null}:n);",
    "const moved=[...nodes.slice(0,4),nodes[5],nodes[4],nodes[6]];",
    "const deleted=moved.filter((_,i)=>i!==4);",
    "const normalize=({first,maximum})=>({",
    "  first:{...first,firstOver:id(first.firstOver),firstUnknown:id(first.firstUnknown)},",
    "  maximum:{...maximum,peakPositions:maximum.peakPositions.map(id),lowerBoundPositions:maximum.lowerBoundPositions.map(id)}});",
    "const capture=(ns,scope,points)=>{const out=analyze(source,ns,scope);return {",
    " orders:Object.fromEntries(Object.entries(out.orders).map(([order,r])=>[order,{",
    "   maxFeasibleMiB:r.maxFeasibleMiB,minOverMiB:r.minOverMiB,guaranteedOverFromMiB:r.guaranteedOverFromMiB,",
    "   dominance:r.dominance.map(p=>({...p,positions:p.positions.map(id)}))",
    " }])),intervals:out.intervals,upperDifferenceMiB:out.upperDifferenceMiB,",
    " points:Object.fromEntries(points.map(s=>[s,Object.fromEntries(Object.entries(preview(source,ns,scope,s).paths).map(([o,p])=>[o,normalize(p)]))]))};};",
    "console.log(JSON.stringify({",
    " full:capture(nodes,full,[0,320]),",
    " local:capture(nodes,adjacent(6),[213,214,215,283,284,320,341,342,343,411,412,16384]),",
    " unknown:capture(unknown,adjacent(6),[284,412]),",
    " changed:capture(changed,adjacent(6),[]), moved:capture(moved,adjacent(5),[]),",
    " deleted:capture(deleted,adjacent(5),[]), afterDeleteFull:capture(deleted,full,[])",
    "}));",
  ].join("\n");
  return JSON.parse(execFileSync("node", ["--input-type=module", "-e", script], { encoding: "utf8", windowsHide: true }));
}

async function run() {
  const profile = readProfile();
  app.setPath("userData", profile);
  app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
  if (!app.commandLine.hasSwitch("disable-features"))
    app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
  app.disableHardwareAcceleration();
  if (!restart) await fs.rm(profilePointer, { force: true });
  await fs.mkdir(dir, { recursive: true });
  await fs.rm(evidenceFile, { force: true });
  const oracle = nodeOracle();
  const out = { observedAccessibility: [], observedPaths: [] };
  const win = await start({ offline: true });
  const view = win.webContents;
  console.log("P11_WINDOW_READY");
  const js = source => view.executeJavaScript(source);
  const el = s => "document.querySelector(" + JSON.stringify(s) + ")";
  const els = s => "Array.from(document.querySelectorAll(" + JSON.stringify(s) + "))";
  const exists = s => js("Boolean(" + el(s) + ")");
  const shown = s => js("Boolean(" + el(s) + "?.getClientRects().length)");
  const attrValue = (s, name) => js(el(s) + "?.getAttribute(" + JSON.stringify(name) + ") ?? null");
  const focused = s => js("document.activeElement===" + el(s));
  const checkFocus = async s => until("document.activeElement===" + el(s), "focus " + s);
  const tally = () => js(els("[data-sequence-row]") + ".length");
  const value = s => js(el(s) + "?.value");
  const checked = s => js(el(s) + "?.checked");
  async function until(expression, hint = expression) {
    for (let i = 0; i < 160; i++) {
      if (await js("Boolean(" + expression + ")")) return;
      await sleep(35);
    }
    throw Error("Expected UI state: " + hint);
  }
  async function text(s) {
    await until(el(s) + "?.getClientRects().length", "visible " + s);
    return js(el(s) + ".innerText");
  }
  async function expectAttr(s, name, expected) {
    await until(el(s) + "?.getAttribute(" + JSON.stringify(name) + ")===" + JSON.stringify(String(expected)), name + "=" + expected + " on " + s);
  }
  async function activateExpression(expression) {
    await revealWorkbenchControl(js,view,expression);
    await until(expression + "?.getClientRects().length && !" + expression + ".disabled");
    win.focus();
    view.focus();
    const scrollToControl = "void (("+expression+")?.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'}))";
    await js(scrollToControl);
    // A DOM hit can lead the compositor after a nested scroll or layout
    // change. Wait for a painted hit, then await real pointer input in CSS px.
    const geometry = "(()=>{const e=" + expression + ";if(!e||e.disabled)return null;const r=e.getBoundingClientRect();const x=Math.floor((Math.max(r.left,0)+Math.min(r.right,innerWidth))/2);const y=Math.floor((Math.max(r.top,0)+Math.min(r.bottom,innerHeight))/2);const hit=document.elementFromPoint(x,y);return {point:e.contains(hit)?[x,y]:null,rect:r.toJSON(),hit:hit&&[hit.tagName,hit.id,hit.getAttribute('data-action')],viewport:[innerWidth,innerHeight]}})()";
    const paint = () => js("Promise.race([new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))),new Promise(r=>setTimeout(()=>r(false),200))])");
    const samePoint = (a,b) => a && b && a[0] === b[0] && a[1] === b[1];
    const cdp = view.debugger;
    cdp.attach();
    try {
      for (let i=0;i<40;i++) {
        const first = (await js(geometry))?.point;
        if (!first) await js(scrollToControl);
        if (!await paint()) continue;
        const point = (await js(geometry))?.point;
        if (!samePoint(first, point)) continue;
        const [x,y] = point;
        await cdp.sendCommand("Input.dispatchMouseEvent",{type:"mouseMoved",x,y});
        if (!await paint() || !samePoint(point,(await js(geometry))?.point)) continue;
        await cdp.sendCommand("Input.dispatchMouseEvent",{type:"mousePressed",button:"left",buttons:1,clickCount:1,x,y});
        await cdp.sendCommand("Input.dispatchMouseEvent",{type:"mouseReleased",button:"left",buttons:0,clickCount:1,x,y});
        return;
      }
      console.error("Pointer target diagnostics", expression, await js(geometry));
      throw Error("Expected UI state: clickable "+expression);
    } finally {
      cdp.detach();
    }
  }
  const click = s => activateExpression(el(s));
  const button = label => activateExpression("(" + els("button") + ".find(b=>!b.disabled&&b.textContent.trim()===" + JSON.stringify(label) + "))");
  const key = (keyCode, modifiers = []) => {
    for (const type of ["keyDown", "keyUp"]) view.sendInputEvent({ type, keyCode, modifiers });
  };
  async function focus(s) {
    await revealWorkbenchControl(js,view,el(s));
    await until(el(s) + "?.getClientRects().length && !" + el(s) + ".disabled");
    win.focus();
    view.focus();
    await js("void " + el(s) + ".focus()");
    await checkFocus(s);
  }
  async function press(s, keyCode = "Space") {
    await focus(s);
    key(keyCode);
  }
  async function edit(s, next) {
    await focus(s);
    await js("void " + el(s) + ".select()");
    if (next === "") key("Backspace");
    else await view.insertText(String(next));
    await until(el(s) + "?.value===" + JSON.stringify(String(next)));
  }
  async function select(s, target) {
    await focus(s);
    const steps = await js("(()=>{const e=" + el(s) + ";return Array.from(e.options).findIndex(o=>o.value===" + JSON.stringify(target) + ")-e.selectedIndex})()");
    for (let i = 0; i < Math.abs(steps); i++) {
      key(steps < 0 ? "Up" : "Down");
      await sleep(35);
    }
    await until(el(s) + "?.value===" + JSON.stringify(target), "keyboard select " + target + " in " + s);
  }
  async function shot(name, s) {
    await until(el(s) + "?.getClientRects().length");
    await js("void " + el(s) + ".scrollIntoView({block:'center',inline:'nearest'})");
    await js("Promise.race([new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))),new Promise(r=>setTimeout(r,300))])");
    const screenshot = await view.capturePage();
    assert(!screenshot.isEmpty());
    await fs.writeFile(path.join(dir, "p11-" + (restart ? "restart-" : "") + name + ".png"), screenshot.toPNG());
  }
  const pick = async i => {
    await click(pressedRow(i));
    await expectAttr(pressedRow(i), "aria-pressed", true);
  };
  const expectNoPreview = () => until("!(" + el(preview) + "?.getClientRects().length)", "no stale preview");
  const previewControl = async (selector, mib, keyboard = false) => {
    await (keyboard ? press(selector) : click(selector));
    try {
      await expectAttr(preview, "data-mib", mib);
    } catch (error) {
      const actual = await js("(()=>{const e="+el(selector)+";const p="+el(preview)+";const a=document.activeElement;return {target:e?.outerHTML.slice(0,350),active:a?.outerHTML.slice(0,350),previewMiB:p?.getAttribute('data-mib')??null,documentFocused:document.hasFocus()}})()");
      console.error("Preview activation diagnostics", {selector,mib,keyboard,actual});
      throw error;
    }
    assert.match(await text(preview), new RegExp("预览[^\\n]*" + format(mib) + "\\s*MiB"));
  };
  const step = delta => preview + " " + attr("data-action", "sensitivity-step") + attr("data-delta", delta);
  const ariaName = async (s, pattern, role = "button") => {
    await until(el(s) + "?.getClientRects().length", "visible AX target " + s);
    const cdp = view.debugger;
    cdp.attach();
    try {
      const { root } = await cdp.sendCommand("DOM.getDocument", { depth: 0 });
      const { nodeId } = await cdp.sendCommand("DOM.querySelector", { nodeId: root.nodeId, selector: s });
      assert(nodeId > 0, "DOM node for AX target " + s);
      const { node } = await cdp.sendCommand("DOM.describeNode", { nodeId });
      const { nodes } = await cdp.sendCommand("Accessibility.getPartialAXTree", {
        backendNodeId: node.backendNodeId, fetchRelatives: false,
      });
      const ax = nodes.find(item => item.backendDOMNodeId === node.backendNodeId);
      assert(ax && !ax.ignored, "AX node must be exposed: " + s);
      const actual = { selector: s, role: ax.role?.value, name: ax.name?.value };
      out.observedAccessibility.push(actual);
      assert.equal(actual.role,role,s);
      assert.match(actual.name,pattern,"computed accessible name " + s);
      return actual.name;
    } finally { if(cdp.isAttached()) cdp.detach(); }
  };

  async function readReport(expected, from, to, count) {
    const kind = to === undefined ? "full" : "adjacent";
    await expectAttr(scope(kind), "aria-pressed", true);
    const range = await text(panel + " [data-sensitivity-scope]");
    if (kind === "full") assert.match(range, new RegExp("完整路径.*" + count + "\\s*个.*节点"));
    else {
      assert.match(range, new RegExp("相邻两行.*" + from + "\\s*→\\s*" + to));
      assert.match(range, /含.*两个稳定端点/);
    }
    assert.equal(await tally(), count, "sensitivity did not change the sequence");
    const orderResults = {};
    for (const order of orders) {
      const e = expected.orders[order];
      assert.match(await text(report(order)), new RegExp(orderText[order]));
      const picked = {};
      for (const [key, k, label] of [
        ["maxFeasibleMiB", "last-feasible", /最后可行/],
        ["minOverMiB", "first-over", /首个超限|最小超限/],
        ["guaranteedOverFromMiB", "guaranteed-over", /必超/],
      ]) {
        const selector = report(order) + " " + attr("data-action", "sensitivity-boundary") + attr("data-kind", k);
        const observed = number(await attrValue(selector, "data-mib"));
        assert.equal(observed, e[key], order + " " + key);
        if (observed !== null) {
          // A threshold button may display only the amount, with its visible
          // meaning in the enclosing row and accessible name from that row.
          expectVisibleNumber(await text(selector), observed, "MiB", selector);
          assert.match(await text(report(order)), label);
        }
        picked[key] = observed;
      }
      const observedDominance = await js(els(dominance(order) + " [data-dominance-kind]") +
        ".filter(e=>e.getClientRects().length).map(e=>[e.dataset.fromMib,e.dataset.toMib,e.dataset.dominanceKind,e.innerText])");
      assert.equal(observedDominance.length, e.dominance.length, order + ": dominance partition count");
      picked.dominance = observedDominance.map(([f,t,k,visible], i) => {
        assert.match(visible, dominantText[k], order + ": visible dominance");
        const expectedPart = e.dominance[i];
        for(const endpoint of new Set([expectedPart.fromMiB,expectedPart.toMiB]))
          assert.match(visible,new RegExp("(?<![\\d,])"+format(endpoint)+"(?![\\d,])"),order+": visible dominance endpoint");
        const part = { fromMiB:number(f), toMiB:number(t), kind:k, positions:positions(visible) };
        assert.deepEqual(part, expectedPart, order + ": visible dominance and ordered sources");
        return part;
      });
      orderResults[order] = picked;
    }
    const axis = panel + " [data-sensitivity-axis]";
    await until(el(axis) + "?.getClientRects().length", "visible joint interval chart");
    const rows = await js(els(intervals) +
      ".filter(e=>e.getClientRects().length).map(e=>[e.dataset.fromMib,e.dataset.toMib,e.innerText])");
    assert.equal(rows.length, expected.intervals.length);
    const observedIntervals = [];
    for (const [i,[f,t,visible]] of rows.entries()) {
      const e = expected.intervals[i];
      assert.equal(number(f), e.fromMiB);
      assert.equal(number(t), e.toMiB);
      assert.match(visible, new RegExp("(?<![\\d,])" + format(e.fromMiB) + "(?![\\d,])"));
      if (e.fromMiB !== e.toMiB) assert.match(visible, new RegExp("(?<![\\d,])" + format(e.toMiB) + "(?![\\d,])"));
      const result = { fromMiB:number(f), toMiB:number(t) };
      for (const order of orders) {
        const cell = intervals + attr("data-from-mib",f) + attr("data-to-mib",t) + " " +
          attr("data-sensitivity-interval-status",order);
        const literal = await text(cell);
        const status = await attrValue(cell, "data-status");
        assert.equal(status,e[order]);
        assert.match(literal, { within:/未超|可行|预算内/, over:/超预算|超限|必超/, unknown:/未定|证据不足/ }[status]);
        result[order] = status;
      }
      observedIntervals.push(result);
    }
    const upperDifference = panel + " [data-sensitivity-upper-difference]";
    const upperDifferenceMiB = number(await attrValue(upperDifference,"data-sensitivity-upper-difference"));
    assert.equal(upperDifferenceMiB,expected.upperDifferenceMiB);
    if (upperDifferenceMiB !== null) {
      const difference = await text(upperDifference);
      assert.match(difference, /上限.*相差|上限差/);
      expectVisibleNumber(difference, upperDifferenceMiB, "MiB", "upper limit difference");
    }
    const tracks = await js(els(axis + " .ad-sensitivity-track") +
      ".map(e=>Array.from(e.children).map(i=>[i.dataset.status,parseFloat(i.style.width)]))");
    assert.equal(tracks.length,2);
    for (const [i,track] of tracks.entries()) {
      assert.equal(track.length,expected.intervals.length);
      for (const [j,[status,width]] of track.entries()) {
        const {fromMiB,toMiB} = observedIntervals[j];
        assert.equal(status,observedIntervals[j][orders[i]]);
        // Compare the independent exact ratio after Chromium's CSSOM serialization.
        const raw=(toMiB-fromMiB+1)*100/16385+"%";
        const cssWidth=await js("(()=>{const i=document.createElement('i');i.style.width="+JSON.stringify(raw)+";return parseFloat(i.style.width)})()");
        assert.equal(width,cssWidth,"shared integer-axis width");
      }
    }
    return { range, orders:orderResults, intervals:observedIntervals, upperDifferenceMiB };
  }

  const amountFields = ["peakBytes","lowerBoundBytes","marginBytes","minimumExcessBytes"];
  async function captureNumber(base, key) {
    const q=bytes(base,key);
    if(!await shown(q)) return null;
    return { attr:await attrValue(q,"data-value"), literal:await text(q),
      ...(key==="excessBytes"?{ context:await js(el(q)+".parentElement.innerText") }:{}) };
  }
  function checkNumber(value,expected,required,selector) {
    if(!value) { assert(!required&&expected===null,"Missing visible amount "+selector); return null; }
    assert.match(value.attr??"",/^(?:unknown|-?\d+)$/,"actual byte attribute "+selector);
    const actual=number(value.attr);
    assert.equal(actual,expected,selector);
    if(actual===null)assert.match(value.literal,/未知|未定/,selector);
    else expectVisibleNumber(value.literal,actual,"B",selector);
    return actual;
  }
  async function capturePath(q) {
    const amounts={};
    for(const k of amountFields) amounts[k]=await captureNumber(q,k);
    return {
      status:await attrValue(q,"data-status"), statusText:await text(q+" > p > strong"), amounts,
      maximumText:await text(maximum(q)),
      // A hidden list's attribute is not visible text. The visible list is verified separately.
      peakPositionsAttr:await attrValue(maximum(q),"data-peak-positions"),
      lowerBoundPositionsAttr:await attrValue(maximum(q),"data-lower-bound-positions"),
      firstText:await text(first(q)), firstKind:await attrValue(first(q),"data-kind"),
      firstOverAttr:await attrValue(first(q),"data-first-over"), firstUnknownAttr:await attrValue(first(q),"data-first-unknown"),
      excess:await captureNumber(first(q),"excessBytes"),
    };
  }
  function ids(value) {
    assert.equal(typeof value,"string","present location attribute");
    const out=value?value.split(","):[];
    for(const id of out)assert.match(id,/^(?:node:\d+|transition:\d+:\d+)$/);
    return out;
  }
  async function readPath(q, expected, scenario) {
    const actual=await capturePath(q);
    out.observedPaths.push({scenario,...actual});
    const e=expected.maximum,f=expected.first;
    assert.equal(actual.status,e.status);
    assert.match(actual.statusText,statusText[actual.status],"visible path status "+q);
    const observed={maximum:{},first:{}};
    for(const k of amountFields) observed.maximum[k]=checkNumber(actual.amounts[k],e[k],k!=="minimumExcessBytes",bytes(q,k));
    observed.maximum.status=actual.status;
    const lower=observed.maximum.peakBytes===null;
    assert.match(actual.maximumText,lower?/下界来源/:/峰值位置/);
    observed.maximum.peakPositions=ids(actual.peakPositionsAttr);
    observed.maximum.lowerBoundPositions=ids(actual.lowerBoundPositionsAttr);
    assert.deepEqual(positions(actual.maximumText),lower?observed.maximum.lowerBoundPositions:observed.maximum.peakPositions,"ordered visible maximum locations");
    assert.equal(actual.firstKind,f.kind);
    assert.match(actual.firstText,firstText[actual.firstKind]);
    const over=ids(actual.firstOverAttr),unknown=ids(actual.firstUnknownAttr);
    assert(over.length<=1&&unknown.length<=1);
    const firstOver=over[0]??null,firstUnknown=unknown[0]??null;
    assert.equal(firstOver,f.firstOver);
    assert.equal(firstUnknown,f.firstUnknown);
    assert.deepEqual(positions(actual.firstText),[firstOver,firstUnknown].filter(Boolean),"ordered visible first locations");
    if(f.excessIsLowerBound)assert.match(actual.firstText,/至少|最低缺口/);
    observed.first={kind:actual.firstKind,firstOver,firstUnknown,
      excessBytes:checkNumber(actual.excess,f.excessBytes,false,bytes(first(q),"excessBytes")),
      excessIsLowerBound:/至少\s*超出|最低缺口/.test(actual.excess?.context??"")};
    assert.deepEqual(observed,expected,q);
    return observed;
  }
  async function readPreview(as,mib) {
    const actual=number(await attrValue(preview,"data-mib"));
    assert.equal(actual,mib);
    expectVisibleNumber(await text(preview+" > h6"),actual,"MiB",preview);
    const snapshots={};
    for(const order of orders)snapshots[order]=await readPath(orderPath(preview,order),oracle[as].points[mib][order],
      {fixture:as,kind:"preview",scratchMiB:actual,order});
    return snapshots;
  }
  async function readCard(as,order,kind,mib) {
    const q=card(order,kind),actual=number(await attrValue(q,"data-mib"));
    assert.equal(actual,mib);
    expectVisibleNumber(await text(q),actual,"MiB",q);
    return readPath(orderPath(q,order),oracle[as].points[mib][order],{fixture:as,kind,scratchMiB:actual,order});
  }

  const scratch = control("scratchMiB");
  const unknown = control("scratchUnknown");
  const expectScratch = (amount, isUnknown) => until(el(scratch)+"?.value==="+JSON.stringify(amount)+" && "+el(unknown)+"?.checked==="+String(isUnknown),"actual scratch draft and unknown state");
  const current = panel + " [data-sensitivity-current]";
  const chart = panel + " [data-sensitivity-axis]";
  const chartMarker = kind => chart + " " + attr("data-marker", kind);
  const scopeNote = scope("adjacent");
  const scenario = (name, from, to, count = 7) => readReport(oracle[name],from,to,count);
  const checkpoint = name => console.log("P11_" + name);
  const chooseScope = async kind => {
    const target=scope(kind);
    if(await attrValue(target,"aria-pressed")!=="true") await click(target);
    await expectAttr(target,"aria-pressed",true);
    await expectAttr(panel+" [data-sensitivity-scope]","data-sensitivity-scope",kind);
  };
  const startSequence = async ({ reenterByKeyboard = false } = {}) => {
    try {
      // This legacy fixture can be above the scroll viewport after restoring
      // the narrow adapter panel. Focus it and send a real Space activation.
      await press(action("example"));
      await until(el(row(7)));
    } catch (error) {
      const stem=path.join(dir,"p21-sensitivity-failure-"+process.pid);
      const state=await js(`(()=>{const action=${el(action("example"))},focus=document.activeElement;
        const r=action?.getBoundingClientRect(),hit=r&&document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
        return {viewport:[innerWidth,innerHeight],scroll:[scrollX,scrollY],rows:Array.from(document.querySelectorAll("[data-sequence-row]"),n=>n.dataset.sequenceRow),button:{label:action?.innerText,disabled:action?.disabled,bounds:r?.toJSON(),hit:hit?.outerHTML.slice(0,180)},focus:focus?.outerHTML.slice(0,180)};})()`).catch(()=>null);
      console.error("P21 sensitivity failure",JSON.stringify({restart,state}));
      await fs.writeFile(stem+".json",JSON.stringify({restart,pid:process.pid,state,error:String(error)},null,2)).catch(()=>{});
      await view.capturePage().then(image=>fs.writeFile(stem+".png",image.toPNG())).catch(()=>{});
      throw error;
    }
    assert.equal(await tally(),7);
    await expectAttr(tx("toggle"),"aria-expanded",false);
    assert(!await shown(panel), "No analysis from a previous sequence/process may open automatically");
    // Re-entering after the modal and narrow layout have been restored can
    // shift the pointer target as the scroll container settles. Use the real
    // focused button activation for this route, preserving pointer coverage
    // on the initial route and the exact expanded-state assertions on both.
    if (reenterByKeyboard) await press(tx("toggle"));
    else await click(tx("toggle"));
    await expectAttr(tx("toggle"),"aria-expanded",true);
    await until(el(unknown)+" && "+el(scratch),"Phase 10 controls mounted");
    assert.equal(await checked(unknown),true);
    assert.equal(await value(scratch),"");
    await expectAttr(sx("toggle"),"aria-expanded",false);
    assert(!await shown(chart));
    await expectNoPreview();
    if (reenterByKeyboard) await press(sx("toggle"));
    else await click(sx("toggle"));
    await expectAttr(sx("toggle"),"aria-expanded",true);
    await expectAttr(scope("full"),"aria-pressed",true);
  };
  const returnSequence = async () => {
    await press(action("return"));
    await until("!" + el(sequence));
    await checkFocus(action("example"));
  };

  dialog.showMessageBoxSync = () => 0;
  await js("void(window.confirm=()=>true)");
  assert(!await exists(sequence));
  assert(!await shown(panel));
  await button("新建");
  await click("#open-adapter");
  await startSequence();
  await ariaName(sx("toggle"),/暂存临界值/);
  await ariaName(chart,/共同暂存整数轴.*联合预算区间/,"region");
  assert.equal(await js(el(scopeNote) + ".disabled"),true);
  const note = await attrValue(scopeNote,"aria-describedby");
  assert.match(await text(attr("id",note)),/没有可用的直接前驱/);
  assert.match(await text(current),/当前输入.*未知/);
  assert(!await shown(chartMarker("current")));
  assert.match(await text(panel + " [data-sensitivity-already-over]"),/从 0 MiB 起.*仅调暂存无法使.*满足预算/);
  out.full = await scenario("full");
  for (const order of orders) assert.deepEqual([out.full.orders[order].maxFeasibleMiB,out.full.orders[order].minOverMiB],[null,0]);
  await previewControl(bound("release-first","first-over",0),0);
  assert(!await exists(step(-1)), "No action outside the input domain at 0 MiB");
  out.fullZero = await readPreview("full",0);
  for (const order of orders) {
    assert.equal(out.fullZero[order].first.firstOver,"node:3");
    assert.deepEqual(out.fullZero[order].maximum.peakPositions,["node:7"]);
  }
  await shot("full-path",report("release-first"));
  await pick(6);
  await expectNoPreview();
  await chooseScope("adjacent");
  out.local = await scenario("local",5,6);
  assert.deepEqual(out.local.intervals,[
    { fromMiB:0,toMiB:283,"release-first":"within","allocate-first":"within" },
    { fromMiB:284,toMiB:411,"release-first":"within","allocate-first":"over" },
    { fromMiB:412,toMiB:16384,"release-first":"over","allocate-first":"over" },
  ]);
  assert.equal(out.local.upperDifferenceMiB,128);
  await shot("adjacent-intervals",chart);
  checkpoint("FULL_AND_ADJACENT");

  // Hypothetical preview must work even while actual Phase 10 S is unknown.
  const firstFeasible = bound("allocate-first","last-feasible",283);
  await ariaName(firstFeasible,/先申请.*最后可行.*283\s*MiB/);
  await previewControl(firstFeasible,283);
  await readPreview("local",283);
  await press(sx("preview-close"));
  await expectNoPreview();
  await checkFocus(firstFeasible);
  assert.equal(await checked(unknown),true);
  assert.equal(await value(scratch),"");
  const previewDraft=panel+" "+field("sensitivityPreviewMiB");
  await edit(previewDraft,16385);
  assert.equal(await js(el(sx("preview-mib"))+".disabled"),true);
  await edit(previewDraft,320);
  await previewControl(sx("preview-mib"),320);
  const hypothetical320=await readPreview("local",320);
  assert.equal(hypothetical320["release-first"].maximum.peakBytes,7980195840);
  assert.equal(hypothetical320["allocate-first"].maximum.marginBytes,-38281216);
  assert.equal(await checked(unknown),true);
  assert.equal(await value(scratch),"");
  assert(!await shown(chartMarker("current")));
  await press(sx("preview-close"));
  await expectNoPreview();
  await press(unknown);
  await expectAttr(scratch,"aria-invalid",true);
  const errorId = await attrValue(scratch,"aria-describedby");
  assert.match(await text(attr("id",errorId)),/0[–-]16,384.*MiB.*整数/);
  assert.match(await text(current),/草稿无效.*隐藏当前标记/);
  assert(!await shown(sx("current")) && !await shown(chartMarker("current")));
  assert(!await shown(transition + " [data-transition-boundary]"));
  assert.deepEqual(await scenario("local",5,6),out.local);
  await edit(scratch,271);
  assert.match(await text(current),/271\s*MiB/);
  await press(unknown);
  await expectScratch("271",true);
  assert.equal(await value(scratch),"271");
  assert.match(await text(current),/当前输入.*未知/);
  await click(tx("scratch-example"));
  await expectScratch("320",false);
  assert.equal(await value(scratch),"320");
  assert.equal(await checked(unknown),false);
  await click(tx("restore-custom"));
  await expectScratch("271",false);
  assert.equal(await value(scratch),"271");
  assert.equal(await checked(unknown),false);
  await click(tx("scratch-example"));
  await expectScratch("320",false);
  assert.equal(await value(scratch),"320");
  // On a fresh process the restored panel can leave the current mark
  // below its scroll viewport after the scratch row reflows. Activate the
  // same control with a real Space event; the first process still clicks it.
  await previewControl(sx("current"),320,restart);
  out.local320 = await readPreview("local",320);
  assert.equal(out.local320["release-first"].maximum.peakBytes,7980195840);
  assert.equal(out.local320["allocate-first"].maximum.peakBytes,8091344896);
  assert.equal(out.local320["allocate-first"].first.firstOver,"transition:5:6");
  assert.deepEqual(out.local320["release-first"].maximum.peakPositions,["node:6"]);
  await until(el(chartMarker("current")) + " && " + el(chartMarker("preview")), "independent current and preview markers");

  out.thresholds = {};
  for (const [order, limit] of [["allocate-first",283],["release-first",411]]) {
    const feasible = await readCard("local",order,"last-feasible",limit);
    const over = await readCard("local",order,"first-over",limit+1);
    assert.deepEqual([feasible.maximum.peakBytes,feasible.maximum.marginBytes,over.maximum.peakBytes,over.maximum.marginBytes],
      [8052547584,516096,8053596160,-532480]);
    assert.equal(over.first.firstOver,"transition:5:6");
    await previewControl(bound(order,"last-feasible",limit),limit,true);
    await previewControl(step(1),limit+1,true);
    assert.deepEqual((await readPreview("local",limit+1))[order],over);
    await previewControl(step(-1),limit,true);
    out.thresholds[order] = { feasible, over };
  }
  await shot("threshold",card("allocate-first","first-over"));
  await previewControl(intervalPoint(412,16384,16384),16384);
  assert(!await exists(step(1)), "No action outside the input domain at 16,384 MiB");
  out.domainEnd = await readPreview("local",16384);
  out.dominanceChecks = {};
  for (const [order, center] of [["allocate-first",214],["release-first",342]]) {
    await previewControl(dominancePoint(order,center),center);
    const tied = await readPreview("local",center);
    assert.deepEqual(tied[order].maximum.peakPositions,["transition:5:6","node:6"]);
    await previewControl(step(-1),center-1);
    const before = await readPreview("local",center-1);
    assert.deepEqual(before[order].maximum.peakPositions,["node:6"]);
    await previewControl(step(1),center);
    await previewControl(step(1),center+1);
    const after = await readPreview("local",center+1);
    assert.deepEqual(after[order].maximum.peakPositions,["transition:5:6"]);
    out.dominanceChecks[order] = { before:before[order], tied:tied[order], after:after[order] };
  }
  await select(sequence + " " + field("unit"),"GiB");
  assert.match(await text(bytes(orderPath(preview,"release-first"),"peakBytes")),/GiB/);
  assert.deepEqual(await readPreview("local",343),oracle.local.points[343]);
  await select(sequence + " " + field("unit"),"B");
  assert.deepEqual(await readPreview("local",343),oracle.local.points[343]);
  await press(sx("toggle"));
  await expectAttr(sx("toggle"),"aria-expanded",false);
  await expectNoPreview();
  assert.equal(await value(scratch),"320");
  assert.equal(await checked(unknown),false);
  await press(sx("toggle"));
  await expectNoPreview();
  assert.deepEqual(await scenario("local",5,6),out.local);
  checkpoint("EXACT_BYTES_AND_DRAFT");

  // Row 5 is a stable endpoint with unknown activation; old workspace and
  // the new activation for 5 → 6 remain known, so cutoff evidence is a bound.
  const activation = row(5) + " " + field("activation");
  await select(activation,"unknown");
  out.unknown = await scenario("unknown",5,6);
  for (const [order,mib] of [["allocate-first",284],["release-first",412]]) {
    const r = out.unknown.orders[order];
    assert.deepEqual([r.maxFeasibleMiB,r.minOverMiB,r.guaranteedOverFromMiB],[null,null,mib]);
    assert.match(await text(report(order)),/必超起点来自下界.*之前未定/);
    assert.match(await text(report(order)),/缺项：节点 5.*保存激活.*未设定/);
    await previewControl(bound(order,"guaranteed-over",mib),mib);
    const p = (await readPreview("unknown",mib))[order];
    assert.deepEqual([p.maximum.peakBytes,p.maximum.minimumExcessBytes,p.first.firstUnknown,p.first.firstOver],
      [null,532480,"node:5","transition:5:6"]);
  }
  await shot("unknown",report("allocate-first"));
  await select(activation,"segment4");
  await expectNoPreview();
  assert.deepEqual(await scenario("local",5,6),out.local);
  await previewControl(firstFeasible,283);
  await edit(row(6) + " " + field("microBatch"),"");
  await expectNoPreview();
  await until("!(" + el(chart) + "?.getClientRects().length)", "no stale results for invalid node");
  assert.match(await text(sequence + " [data-sequence-invalid]"),/修正草稿/);
  await edit(row(6) + " " + field("microBatch"),10);
  await expectNoPreview();
  out.changed = await scenario("changed",5,6);
  assert.notDeepEqual(out.changed.intervals,out.local.intervals);
  await edit(row(6) + " " + field("microBatch"),11);
  assert.deepEqual(await scenario("local",5,6),out.local);
  const selectedId = await attrValue(row(6),"data-sequence-id");
  await previewControl(firstFeasible,283);
  await press(action("up"));
  await expectAttr(row(5),"data-sequence-id",selectedId);
  await expectAttr(pressedRow(5),"aria-pressed",true);
  await checkFocus(pressedRow(5));
  await expectNoPreview();
  out.moved = await scenario("moved",4,5);
  await press(action("delete"));
  await expectAttr(pressedRow(5),"aria-pressed",true);
  await checkFocus(pressedRow(5));
  assert.notEqual(await attrValue(row(5),"data-sequence-id"),selectedId);
  out.deleted = await scenario("deleted",4,5,6);
  await pick(1);
  assert.equal(await js(el(scopeNote) + ".disabled"),true);
  assert.match(await text(attr("id",note)),/已返回完整路径.*没有可用的直接前驱/);
  out.afterDeleteFull = await scenario("afterDeleteFull",undefined,undefined,6);
  await pick(5);
  await chooseScope("adjacent");
  await press(action("restore"));
  await press(action("confirm"));
  await checkFocus(pressedRow(1));
  await expectNoPreview();
  assert.equal(await tally(),1);
  assert.equal(await js(el(scopeNote) + ".disabled"),true);
  assert.match(await text(panel),/只有一个稳定节点；无切换，暂存不影响峰值/);
  assert.match(await text(panel + " [data-sensitivity-scope]"),/完整路径.*1\s*个稳定节点/);
  assert(!await shown(transition + " [data-transition-boundary]"));
  assert(!await shown(panel + " [aria-label='峰值主导位置变化']"));
  await press(action("example"));
  await press(action("confirm"));
  await checkFocus(pressedRow(1));
  await expectNoPreview();
  assert.deepEqual(await scenario("full"),out.full);
  await previewControl(sx("current"),320);
  out.full320 = await readPreview("full",320);
  for (const order of orders) assert.equal(out.full320[order].first.firstOver,"transition:2:3");
  assert.deepEqual(out.full320["release-first"].maximum.peakPositions,["node:7"]);
  assert.deepEqual(out.full320["allocate-first"].maximum.peakPositions,["transition:6:7"]);
  // Reload the same example while row 1 is already selected. Data equality
  // must not preserve a preview across an explicit sequence replacement.
  await press(action("example"));
  await press(action("confirm"));
  await checkFocus(pressedRow(1));
  await expectNoPreview();
  assert.equal(await value(scratch),"320");
  assert.deepEqual(await scenario("full"),out.full);
  checkpoint("INVALIDATE_MOVE_RESTORE_RELOAD");

  await pick(6);
  await chooseScope("adjacent");
  const [width,height] = win.getContentSize();
  win.setContentSize(1040,760);
  view.setZoomFactor(1.25);
  assert.deepEqual(win.getContentSize(),[1040,760]);
  assert.equal(view.getZoomFactor(),1.25);
  await until("document.documentElement.scrollWidth<=document.documentElement.clientWidth+1");
  assert(await js("(()=>{const p=document.querySelector('#adapter-panel');return p.scrollWidth<=p.clientWidth+1})()"));
  const narrow = intervalPoint(284,411,284);
  const keyboard = async q => {
    for (let i = 0; i < 420; i++) {
      if (await focused(q)) {
        assert(await js("(()=>{const e=document.activeElement;const r=e.getBoundingClientRect();return r.bottom>0&&r.top<innerHeight&&r.right>0&&r.left<innerWidth&&e.matches(':focus-visible')})()"),
          "Keyboard focus must be visible: " + q);
        return;
      }
      key("Tab");
      await sleep(6);
    }
    throw Error("Not keyboard reachable: " + q);
  };
  await ariaName(narrow,/预览.*284\s*MiB/);
  await focus(scope("adjacent"));
  await keyboard(narrow);
  await shot("narrow-keyboard",narrow);
  key("Space");
  await expectAttr(preview,"data-mib",284);
  assert.deepEqual(await readPreview("local",284),oracle.local.points[284]);
  await keyboard(sx("preview-close"));
  key("Space");
  await expectNoPreview();
  await checkFocus(narrow);
  await returnSequence();
  await shot("returned","#adapter-title");
  view.setZoomFactor(1);
  win.setContentSize(width,height);
  await click("#close-adapter");
  checkpoint("NARROW_KEYBOARD_RETURN");

  // Use the product's real import/save handlers, substituting only native file
  // chooser paths. The experiment stays entirely in the normal-run temp profile.
  if (!restart) {
    const before = path.join(profile,"before.llmlab");
    const after = path.join(profile,"after.llmlab");
    const queue = [before,after];
    dialog.showOpenDialog = async () => ({
      canceled:false,filePaths:[path.resolve("examples/phase2-migration/traced-ab-v2.llmlab")],
    });
    dialog.showSaveDialog = async () => ({ canceled:false,filePath:queue.shift() });
    const readSave = async filename => {
      for (let i = 0; i < 100; i++) {
        try { return await fs.readFile(filename); }
        catch (error) { if (error.code !== "ENOENT") throw error; }
        await sleep(50);
      }
      throw Error("Save did not produce " + filename);
    };
    await button("打开");
    await until(els("button") + ".some(b=>b.innerText.trim()==='恢复 B')");
    const unlock = "main > header input[type=checkbox]";
    if (!await checked(unlock)) await click(unlock);
    await button("保存 / 另存为");
    const imported = await readSave(before);
    const workspaceState=()=>js("Array.from(document.querySelectorAll('[data-testid=scenario-active],[data-testid=simulation-status],main small.message')).map(e=>e.textContent)");
    const beforeWorkspace=await workspaceState();
    await click("#open-adapter");
    await edit(attr("data-adapter-side","left")+" "+field("microBatch"),3);
    await edit(attr("data-adapter-side","right")+" "+field("microBatch"),5);
    const liveDrafts=()=>js("Array.from(document.querySelectorAll('#adapter-panel input,#adapter-panel select')).map(e=>[e.dataset.field,e.value,e.checked??null,e.disabled])");
    const beforeDrafts=await liveDrafts();
    await startSequence();
    await pick(6);
    await chooseScope("adjacent");
    await click(tx("scratch-example"));
    await expectScratch("320",false);
    await previewControl(firstFeasible,283);
    await returnSequence();
    assert.deepEqual(await liveDrafts(),beforeDrafts,"live adapter drafts must remain unchanged");
    await click("#close-adapter");
    assert.deepEqual(await workspaceState(),beforeWorkspace,"visible workspace remains unchanged before save");
    await button("保存 / 另存为");
    assert.deepEqual(await readSave(after),imported,"Sensitivity should not change project bytes");
    await shot("project-unchanged","main > header");
  }

  // Leave an active local preview and custom value at normal-process shutdown.
  // The same-profile restart must nonetheless start at the original defaults.
  await click("#open-adapter");
  await startSequence({ reenterByKeyboard:true });
  await pick(6);
  await chooseScope("adjacent");
  await press(unknown);
  await expectScratch("",false);
  await edit(scratch,271);
  await previewControl(firstFeasible,283);
  await expectAttr(preview,"data-mib",283);
  assert.equal(await value(scratch),"271");
  checkpoint("COMPARE_RENDERER_AND_NODE");
  await fs.writeFile(evidenceFile,JSON.stringify(out,null,2)+"\n");
  if (restart) assert.deepEqual(await fs.readFile(evidenceFile),await fs.readFile(path.join(dir,"phase11-results.json")));
  else {
    await fs.writeFile(path.join(profile,"phase11-smoke-marker.json"),JSON.stringify({checkout,pid:process.pid}));
    await fs.writeFile(profilePointer,JSON.stringify({profile,pid:process.pid}));
  }
  win.destroy();
  console.log(restart?"PHASE11_RESTART_PASS":"PHASE11_DESKTOP_PASS");
}

const watchdog = setTimeout(() => { console.error("Phase 11 desktop timed out"); app.exit(1); },180000);
run().then(() => { clearTimeout(watchdog); app.quit(); }, error => { console.error(error); clearTimeout(watchdog); app.exit(1); });
