const assert = require("node:assert/strict");
const { execFile, spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const {
  makeEvidence, tensorExpertDriver, root, out, digest, query, id, te, visible,
  focused, textOf, dirty, sleep,
} = require("./tensor-expert-driver.cjs");

const exec = promisify(execFile);
const manual = process.argv.includes("--ime");
const files = query('[aria-controls="workbench-files"]');
const menuCommand = (label) =>
  `Array.from(document.querySelectorAll('#workbench-files button')).find(b=>b.innerText.trim()===${JSON.stringify(label)})`;
const byTestId = (name) => `Array.from(document.querySelectorAll('[data-testid="te-${name}"]'))`;
const allText = (name) => `${byTestId(name)}.map(e=>e.innerText.trim())`;
const checks = allText("check");
const titles = allText("title");
const equal = (expression, expected) => `JSON.stringify(${expression})===${JSON.stringify(JSON.stringify(expected))}`;
const total = (degree) => {
  const control = te("total-" + degree);
  return `(${control}?.matches('data')?${control}:${control}?.querySelector('data'))?.getAttribute('value')`;
};
const imeName = "分片实验";

async function until(read, label, timeout = 16000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await sleep(80);
  } while (Date.now() < deadline);
  throw Error(label);
}

function powershell(script, timeout = 18000) {
  const encoded = Buffer.from("$ErrorActionPreference='Stop'\n" + script, "utf16le").toString("base64");
  return exec("powershell.exe", ["-NoProfile", "-EncodedCommand", encoded], { timeout, windowsHide: true });
}

function cdpSession(socket, evidence) {
  let next = 0;
  const pending = new Map();
  function cdp(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (socket.readyState !== WebSocket.OPEN) return reject(Error("DevTools connection closed"));
      const id = ++next;
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(Error("DevTools timed out: " + method));
      }, 8000);
      pending.set(id, { resolve, reject, timeout });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  socket.addEventListener("message", ({data}) => {
    const message = JSON.parse(data);
    const call = pending.get(message.id);
    if (call) {
      pending.delete(message.id);
      clearTimeout(call.timeout);
      if (message.error) call.reject(Error(message.error.message));
      else call.resolve(message.result);
    }
    if (message.method === "Runtime.exceptionThrown") {
      const detail = message.params.exceptionDetails;
      evidence.consoleExceptions.push(detail.exception?.description ?? detail.text);
    }
    if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
      evidence.consoleExceptions.push(message.params.args.map((arg) => arg.description ?? arg.value).join(" "));
    }
    if (message.method === "Page.javascriptDialogOpening") {
      const { type, message: text } = message.params;
      const accept = type === "confirm" && text.startsWith("打开工程并替换当前工作区？");
      evidence.nativeDialogs.push({ type, message: text, accept });
      void cdp("Page.handleJavaScriptDialog", { accept }).catch(error => evidence.consoleExceptions.push(error.message));
    }
  });
  socket.addEventListener("close", () => {
    for (const call of pending.values()) {
      clearTimeout(call.timeout);
      call.reject(Error("DevTools closed during command"));
    }
    pending.clear();
  });
  async function js(expression) {
    const result = await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? expression);
    return result.result.value;
  }
  return tensorExpertDriver(js, cdp, evidence);
}


function checkImeSequence(events) {
  const observed = (event, type) => event?.type === type && event.focused && event.trusted;
  const key = (event, label, code) => event.key === label || event.code === label || event.keyCode === code;
  const start = events.findIndex(event => observed(event, "compositionstart"));
  const candidate = events.findIndex((event, index) =>
    index > start && observed(event, "compositionupdate") && /^fen$/i.test(event.data));
  const escape = events.findIndex((event, index) => index > candidate && observed(event, "keydown") &&
    event.composing && key(event, "Escape", 27));
  const restart = events.findIndex((event, index) => index > escape && observed(event, "compositionstart"));
  const next = events.findIndex((event, index) =>
    index > restart && observed(event, "compositionupdate") && /^fen$/i.test(event.data));
  const enter = events.findIndex((event, index) => index > next && observed(event, "keydown") &&
    event.composing && key(event, "Enter", 13));
  const commit = events.findIndex((event, index) => index > enter && event.type === "compositionend" &&
    event.focused && event.value === imeName && /[\u4e00-\u9fff]/u.test(event.data ?? ""));
  assert(start >= 0 && candidate > start && escape > candidate && restart > escape &&
    next > restart && enter > next && commit > enter, "Microsoft Pinyin composition, candidate Escape and Enter, and Chinese commit");
  const end = events[commit];
  const tab = events[commit + 1];
  assert(observed(tab, "keydown") && tab.key === "Tab" && tab.composing === false && tab.value === imeName,
    "trusted non-composing Tab immediately after final Chinese commit");
  assert.equal(events.length, commit + 2, "Tab completes the captured name entry");
  if (end.trusted) return "trusted-end";

  // Electron can report compositionend as untrusted on Windows even for a native IME commit.
  const input = events[commit - 1];
  const update = events[commit - 2];
  assert(observed(update, "compositionupdate") && update.data === end.data &&
    observed(input, "input") && input.inputType === "insertCompositionText" &&
    input.composing && input.data === end.data && input.value === end.value,
  "untrusted end matches the adjacent trusted update and composing input in the focused name field");
  assert.equal(end.trusted, false, "record original Electron compositionend trust flag");
  return "chromium-untrusted-end";
}

async function main() {
  const start = performance.now();
  const report = await makeEvidence(manual ? "ime" : "native", manual);
  const { evidence } = report;
  evidence.entry = "electron desktop/launch.cjs";
  evidence.nativeDialogs = [];
  evidence.applicationLog = [];
  evidence.processes = [];
  evidence.exits = [];
  let dir;
  let child;
  let socket;
  let ui;

  async function launch() {
    const server = net.createServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address();
    server.close();
    await once(server, "close");

    child = spawn(require("electron"), [
      path.join(root, "desktop/launch.cjs"), "--user-data-dir=" + path.join(dir, "profile"),
      "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=" + port,
    ], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
    const pid = child.pid;
    let spawnError;
    child.on("error", error => { spawnError = error; });
    for (const stream of [child.stdout, child.stderr]) {
      stream.on("data", chunk => {
        evidence.applicationLog.push({ pid, text: String(chunk).replaceAll(dir, "<test-dir>").replaceAll(root, "<repo>") });
        if (evidence.applicationLog.length > 80) evidence.applicationLog.shift();
      });
    }
    evidence.processes.push(pid);
    const target = await until(async () => {
      if (spawnError) throw spawnError;
      if (child.exitCode !== null) throw Error("Electron exited during launch: " + child.exitCode);
      try {
        const url = "http://127.0.0.1:" + port + "/json/list";
        const targets = await (await fetch(url, { signal: AbortSignal.timeout(1000) })).json();
        return targets.find(entry => entry.type === "page" && entry.url.startsWith("file:") &&
          entry.url.endsWith("/dist/desktop/index.html"))?.webSocketDebuggerUrl;
      } catch { return null; }
    }, "production desktop target");
    socket = new WebSocket(target);
    await once(socket, "open", { signal: AbortSignal.timeout(8000) });
    ui = cdpSession(socket, evidence);
    await ui.cdp("Page.enable");
    await ui.cdp("Runtime.enable");
    await ui.cdp("Page.bringToFront");
    await ui.cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
    await ui.wait(visible(files), "production workbench");
    evidence.userAgent = await ui.js("navigator.userAgent");
    evidence.electron = evidence.userAgent.match(/\bElectron\/([^\s]+)/)?.[1];
    assert(evidence.electron, "record the Electron version of the production process");
  }

  async function nativeFile(label, target, cancel = false) {
    const helper = await fs.readFile(path.join(root, "desktop/prefix-production-dialog.ps1"), "utf8");
    const saving = label === "保存 / 另存为";
    assert(saving || label === "打开");
    const literal = "'" + target.replaceAll("'", "''") + "'";
    await ui.click(files, "file menu");
    await ui.click(menuCommand(label), "native " + label);
    const args = `-Owner ${child.pid} -File ${literal}${saving ? " -Saving" : ""}${cancel ? " -Cancel" : ""}`;
    const result = await powershell(`& {\n${helper}\n} ${args}`);
    evidence.nativeDialogs.push({ label, sample: path.basename(target), cancel, proof: result.stdout.trim() });
    await ui.wait(`(${files}).getAttribute('aria-busy')==='false'`, "finish native " + label);
    await ui.cdp("Page.bringToFront");
  }

  async function save(filename) {
    await nativeFile("保存 / 另存为", filename);
    await ui.wait("!" + dirty, "native project save clears dirty marker");
    return fs.readFile(filename);
  }

  async function close() {
    const application = child;
    // Close the verified production page. Windows can designate a hidden helper as MainWindow.
    const exit = once(application, "exit", { signal: AbortSignal.timeout(15000) });
    await Promise.all([ui.cdp("Page.close"), exit]);
    const status = await exit;
    evidence.exits.push({ pid: application.pid, code: status[0], signal: status[1] });
    assert.deepEqual(status, [0, null], "clean production application exit");
    socket.close();
    ui = undefined;
  }

  async function shot(label, control = te("panel")) {
    if (control) await ui.reveal(control);
    await report.shot(label, async () =>
      Buffer.from((await ui.cdp("Page.captureScreenshot", { format: "png" })).data, "base64"));
  }

  async function confirm(name, label) {
    await ui.press(name, label);
    await ui.press("confirm", "confirm " + label);
    await ui.wait("!" + visible(te("confirm")), "confirmation closed");
  }

  async function history(expected) {
    await ui.press("history");
    await ui.wait(equal(titles, expected), "history records");
  }

  async function recordAction(action, index, label) {
    const select = te("record");
    await ui.wait(visible(select), "history record chooser");
    const value = await ui.js(`${select}.options[${index}]?.value`);
    assert(value, "history record option " + (index + 1));
    await ui.select(select, value, "history record " + (index + 1));
    await ui.press(action, label);
  }

  async function verifyBoth() {
    for (const index of [0, 1]) {
      await recordAction("verify", index, "independently recompute record " + (index + 1));
      await ui.wait(`(${checks})[${index}]==='复算一致'&&
        !${te("verify")}.disabled&&${textOf(te("status"))}==='复算完成。'`, "frozen record agrees", 120000);
    }
    assert.deepEqual(await ui.js(checks), ["复算一致", "复算一致"]);
  }

  async function verifyLegacy() {
    await ui.press("parent", "return to expert placement");
    await ui.click(id("expert-migration-mode"), "legacy expert weight migration");
    await ui.click(id("wm-history"), "WM history");
    await ui.click(id("wm-verify"), "independently replay WM");
    await ui.fact(id("wm-check"), /^复算一致$/, "WM frozen comparison agrees", 120000);
    evidence.legacyReplays = ["WM"];
    await ui.click(id("wm-parent"), "return to expert placement from WM");
    const modes = [
      ["expert-balance-mode", "balance-rebalance-mode", "rb-history", "rb-verify", "RB"],
      ["rb-balance-mode", null, "balance-view-history", "balance-verify", "LB"],
      ["balance-expert-mode", null, "expert-view-history", "expert-verify", "EP"],
    ];
    for (const [entry, next, tab, verify, label] of modes) {
      await ui.click(id(entry), "navigate to " + label);
      if (next) await ui.click(id(next), "dynamic rebalance");
      await ui.click(id(tab), label + " history");
      await ui.click(id(verify), "independently replay " + label);
      const status = `(${id(verify)})?.closest('.tp-entry')?.querySelector('[role=status]')`;
      await ui.fact(status, /^复算一致$/, label + " frozen comparison agrees", 120000);
      evidence.legacyReplays.push(label);
    }
  }

  async function manualCapture() {
    const input = te("name");
    await ui.click(input, "comparison name field");
    await ui.key("KeyA", 2);
    await ui.cdp("Emulation.setFocusEmulationEnabled", { enabled: false });
    await ui.wait(`document.hasFocus()&&${focused(input)}`, "production name field foreground focus");
    await ui.js(`(()=>{
      const input=${input};
      const observed={events:[],clicks:[],eventLimit:false,clickLimit:false};
      globalThis.phase39ImeObservation=observed;
      for(const type of ['compositionstart','compositionupdate','compositionend','input','keydown']){
        document.addEventListener(type,event=>{
          if(event.target!==input)return;
          if(observed.events.length>=300){observed.eventLimit=true;return;}
          observed.events.push({type,trusted:event.isTrusted,inputType:event.inputType??null,
            key:event.key??null,code:event.code??null,keyCode:event.keyCode??null,composing:event.isComposing??null,
            time:event.timeStamp,data:event.data??null,value:input.value,
            focused:document.hasFocus()&&document.activeElement===input});
        },true);
      }
      document.addEventListener('click',event=>{
        const button=event.target.closest?.('button');
        if(!button)return;
        if(observed.clicks.length>=50){observed.clickLimit=true;return;}
        observed.clicks.push({button:button.dataset.testid??button.innerText.trim(),
          trusted:event.isTrusted,focused:document.hasFocus(),time:event.timeStamp});
      },true);
    })()`);

    const comparisonState = `({status:${textOf(te("status"))},overview:${textOf(te("overview"))},
      totals:[${[1, 2, 4].map(total).join(",")}],dirty:${dirty},titles:${titles}})`;
    const before = await ui.js(comparisonState);
    evidence.imePromptedAt = new Date().toISOString();
    console.log("请在前台名称框使用微软拼音中文模式。输入 fen，候选打开时按 Esc；再输入 fen，候选打开时按 Enter。必要时全选清除拼音，再输入 fenpianshiyan，在候选中选择「分片实验」，最后按 Tab。请在三分钟内完成。");
    try {
      await ui.wait(`document.hasFocus()&&!(${focused(input)})&&${input}?.value===${JSON.stringify(imeName)}&&
        phase39ImeObservation.events.some(e=>e.type==='keydown'&&e.key==='Tab'&&e.trusted&&!e.composing)`,
      "Microsoft Pinyin commit and Tab", 180000);
    } finally {
      const observed = await ui.js("phase39ImeObservation");
      evidence.ime = observed.events;
      evidence.compositionActions = observed.clicks;
      assert(!observed.eventLimit && !observed.clickLimit, "complete IME observation");
    }
    evidence.imeBranch = checkImeSequence(evidence.ime);
    assert.deepEqual(evidence.compositionActions, [], "no comparison or history button used during composition");
    assert.deepEqual(await ui.js(comparisonState), before, "composition leaves comparison, workbench and history intact");
    evidence.imeConfirmedAt = new Date().toISOString();
    await shot("ime-committed", input);
    await ui.reveal(te("save-record"));
    console.log("输入已核对。请在两分钟内点击「收录完整比较」，再点击一次「确认」。");
    await ui.wait(`phase39ImeObservation.clicks.some(e=>e.button==='te-confirm')&&!${visible(te("confirm"))}`,
      "operator captures Chinese comparison", 120000);
    evidence.captureActions = await ui.js("phase39ImeObservation.clicks");
    assert.deepEqual(evidence.captureActions.map(e => e.button), ["te-save-record", "te-confirm"]);
    assert(evidence.captureActions.every(e => e.trusted && e.focused), "trusted capture and confirm clicks in the foreground");
    evidence.captureConfirmedAt = new Date().toISOString();
    await ui.cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
  }
  function archivedProject(bytes, original, preVersion, names, expectedTotals, setups) {
    assert(bytes.length <= 1048576, "the saved project fits in 1 MiB");
    const { tensorExpert, preTensorExpertSchemaVersion, ...old } = JSON.parse(bytes.toString("utf8"));
    assert.equal(old.schemaVersion, 19);
    assert.equal(preTensorExpertSchemaVersion, preVersion);
    assert.deepEqual({ ...old, schemaVersion: preVersion }, JSON.parse(original.toString("utf8")),
      "the native save preserves the legacy project and histories");
    assert.equal(tensorExpert.version, 1);
    assert.deepEqual(tensorExpert.setups.map(row => row.scene), setups);
    assert.deepEqual(tensorExpert.records.map(row => row.name), names);
    assert.deepEqual(tensorExpert.records.map(row => row.expected.map(column => column.duration)),
      expectedTotals.map(columns => columns.map(String)));
    return tensorExpert;
  }

  async function openEditorField(control, label) {
    await ui.wait(`Boolean(${control})`, label + " is in the editor");
    const summary = `(()=>{let next=null;
      for(let node=(${control}).parentElement;node;node=node.parentElement){
        if(node.matches('details:not([open])'))next=node.querySelector(':scope>summary');
      }
      return next;
    })()`;
    while (await ui.js(`Boolean(${summary})`)) await ui.click(summary, "expand " + label);
    await ui.wait(visible(control), label);
  }

  function directionField(source, from, to) {
    const index = source.expert.settings.links.findIndex(link =>
      link.from === from && link.to === to && link.fromGpu === null && link.toGpu === null);
    assert(index >= 0, from + " to " + to + " direction in frozen TE01");
    return te("link-" + index + "-bandwidth");
  }

  async function epSteps(expected) {
    const label = `Array.from((${te("column-2")})?.closest('article')?.querySelectorAll('dt')??[])
      .find(e=>e.innerText.trim()==='EP 去 / 返')?.nextElementSibling`;
    return ui.fact(label, new RegExp("^" + expected + " / 6 步"), "TP 2 EP dispatch and combine times");
  }

  async function loadFlow(names, source) {
    await confirm("restore", "restore saved TE01 setup");
    await ui.press("editor");
    const forward = directionField(source, "N0", "N1");
    const reverse = directionField(source, "N1", "N0");
    const choice = te("request-0-choice-1-expert");
    await openEditorField(forward, "N0 → N1 bandwidth");
    await openEditorField(reverse, "N1 → N0 bandwidth");
    assert.deepEqual(await ui.js(`[${forward}.value,${reverse}.value]`), ["8", "8"]);
    await ui.fill(forward, "4", "slow N0 → N1 direction");
    await ui.key("Tab");
    await openEditorField(choice, "second expert choice for A");
    assert.equal(await ui.js(`${choice}.value`), "2");
    await ui.select(choice, "1", "A uses experts E0 and E1");

    await history(names);
    await recordAction("load", 0, "preview loading only frozen TE01 flow");
    await ui.wait(visible(te("cancel")), "flow-only preview is open");
    await ui.fact(te("preview-text"), /只替换请求.*保留当前模型.*方向/s, "flow-only preview describes preserved directions");
    await ui.key("Escape");
    await ui.wait(`!${visible(te("confirm"))}&&${focused(te("load"))}`, "cancel flow preview and restore focus");
    await ui.press("editor");
    assert.deepEqual(await ui.js(`[${forward}.value,${reverse}.value,${choice}.value]`), ["4", "8", "1"]);
    await ui.run("TE11-slow-before-load", [null, 27]);

    await history(names);
    await recordAction("load", 0, "preview frozen TE01 flow after cancellation");
    await ui.fact(te("preview-text"), /只替换请求.*保留当前模型.*方向/s, "confirm flow-only scope");
    await ui.press("confirm", "load only frozen TE01 flow");
    await ui.wait("!" + visible(te("confirm")), "flow-only preview closed");
    await ui.press("editor");
    assert.deepEqual(await ui.js(`[${forward}.value,${reverse}.value,${choice}.value]`), ["4", "8", "2"]);
    await ui.run("TE11-slow-after-load", [null, 35]);
    evidence.slowFlow = { bandwidth: [4, 8], before: 27, after: 35, phases: await epSteps(10), frozen: 31 };
    await shot("flow-only-slow-direction", te("column-2"));
  }

  async function exerciseTieAndDirectUpgrade() {
    const original = await fs.readFile(path.join(root, "examples/phase37-reference/RB11.llmlab"));
    const baseline = path.join(dir, "RB11-copy.llmlab");
    await fs.writeFile(baseline, original);
    await nativeFile("打开", baseline);
    await ui.open();
    await ui.sample("TE01-two");
    await ui.run("TE01-two", [54, 62, 66]);
    const name = "TE01 two positions";
    await ui.fill(te("name"), name, "tie fixture comparison name");
    await confirm("save-record", "capture two-position comparison");
    await history([name]);
    const saved = path.join(dir, "TE01-two-saved.llmlab");
    const bytes = await save(saved);
    const archive = archivedProject(bytes, original, 17, [name], [[54, 62, 66]], []);
    const column = archive.records[0].expected[1];
    assert.equal(column.plan.degree, 2);
    assert.deepEqual(column.worst, { round: 1, layer: 1, max: 1, total: 2 });
    const variant = JSON.parse(bytes.toString("utf8"));
    variant.tensorExpert.records[0].expected[1].worst.round = 2;
    const tied = path.join(dir, "TE01-two-tied-round.llmlab");
    await fs.writeFile(tied, JSON.stringify(variant));

    await nativeFile("打开", tied);
    await ui.open();
    await history([name]);
    assert.deepEqual(await ui.js(checks), ["未复核"], "structurally valid tied round opens unverified");
    await recordAction("verify", 0, "independently locate the different tie witness");
    const difference = await ui.fact(te("check"), /存在差异.*worst\.round/s, "legal tie-order difference");
    assert(difference.includes(archive.records[0].id + ".expected[1].worst.round"), "difference identifies TP 2 and the round field");
    assert.deepEqual(JSON.parse(difference.slice(difference.indexOf("{"))), { expected: 2, actual: 1 });
    evidence.legalDifference = difference;
    await shot("tie-order", te("check"));

    await deleteRecord(0, "delete the two-position comparison");
    await history([]);
    const demoted = await save(path.join(dir, "RB11-demoted.llmlab"));
    assert.deepEqual(demoted, original, "the v19 project without migration returns byte-for-byte to v17");
    evidence.directUpgrade = { before: digest(original), saved: digest(bytes), demoted: digest(demoted) };
  }

  async function deleteRecord(index, label) {
    await recordAction("delete-record", index, label);
    await ui.press("confirm", "confirm " + label);
    await ui.wait("!" + visible(te("confirm")), "record deletion confirmed");
  }

  try {
    await report.initialise();
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "llmlab-p39-"));
    const original = await fs.readFile(path.join(root, "examples/phase38-reference/WM11.llmlab"));
    const baseline = path.join(dir, "WM11-copy.llmlab");
    const cancelled = path.join(dir, "cancelled.llmlab");
    const filename = path.join(dir, "TE11-saved.llmlab");
    evidence.original = digest(original);
    await fs.writeFile(baseline, original);
    await launch();
    await nativeFile("打开", baseline);
    await ui.open();

    const names = ["TE01 reference", manual ? imeName : "TE02 fast link"];
    await ui.sample("TE01");
    await confirm("save-setup", "retain TE01 configuration");
    await ui.run("TE01");
    evidence.frozenTE01Phases = await epSteps(6);
    await ui.fill(te("name"), names[0], "first comparison name");
    await confirm("save-record", "capture TE01");
    await ui.sample("TE02");
    await ui.run("TE02");
    if (manual) await manualCapture();
    else {
      await ui.fill(te("name"), names[1], "second comparison name");
      await confirm("save-record", "capture TE02");
    }
    await history(names);
    assert.equal(await ui.js(dirty), true, "new configurations and comparisons mark the project dirty");
    await shot("before-save");
    await nativeFile("保存 / 另存为", cancelled, true);
    await assert.rejects(fs.stat(cancelled), { code: "ENOENT" });
    assert.equal(await ui.js(dirty), true, "cancelling Save As preserves the dirty marker");
    await history(names);
    assert.deepEqual(await fs.readFile(baseline), original);
    evidence.cancelledSave = true;

    const bytes = await save(filename);
    const archive = archivedProject(bytes, original, 18, names, [[27, 31, 33], [23, 19, 21]], ["A"]);
    assert.deepEqual(archive.setups[0].source, archive.records[0].source, "TE01 retained setup and frozen source agree");
    evidence.saved = digest(bytes);
    await fs.writeFile(path.join(out, report.prefix + "-saved.llmlab"), bytes);

    await close();
    await launch();
    assert.notEqual(evidence.processes[0], evidence.processes[1], "restart launches a distinct Electron process");
    await nativeFile("打开", filename);
    await ui.open();
    await ui.press("results");
    assert.equal(await ui.js(visible(te("overview"))), false, "reopen waits for independent user-initiated replay");
    assert.equal(await ui.js(dirty), false, "reopened project is clean");
    await history(names);
    evidence.reopened = { names: await ui.js(titles), checks: await ui.js(checks) };
    assert.deepEqual(evidence.reopened.checks, ["未复核", "未复核"]);
    await verifyBoth();
    evidence.verified = await ui.js(checks);
    await shot("reopened-and-verified", te("title"));

    if (manual) {
      assert.equal(evidence.reopened.names.filter(name => name === imeName).length, 1);
      assert.equal(evidence.reopened.names.some(name => /fen|pianshiyan/i.test(name)), false);
      evidence.imeReopened = true;
    } else {
      await verifyLegacy();
      await ui.click(id("expert-tensor-expert-mode"), "return to TP+EP after checking legacy histories");
      await history(names);
      await loadFlow(names, archive.setups[0].source);
      await ui.fill(te("name"), "Third comparison", "third comparison name");
      await ui.press("save-record", "attempt to capture a third comparison");
      evidence.thirdRecordRejection = await ui.fact(te("error"), /两条|2\s*条|上限/, "third comparison refused");
      assert.equal(await ui.js(visible(te("confirm"))), false, "a rejected third comparison has no confirmation");
      await history(names);
      await recordAction("rebuild", 0, "rebuild frozen TE01 after editing the current flow");
      await ui.fact(te("status"), /^重建完成/, "frozen TE01 rebuilt", 120000);
      evidence.rebuiltTE01 = await ui.comparison([27, 31, 33], "frozen TE01 still has its original totals");
      assert.deepEqual(await fs.readFile(filename), bytes, "the saved v19 project is intact");
      await history(names);
      await confirm("delete-setup", "delete the retained TE01 setup");
      await history(names);
      await verifyBoth();
      evidence.verifiedAfterDeletingSetup = await ui.js(checks);
      await deleteRecord(0, "delete first frozen comparison");
      await history([names[1]]);
      await deleteRecord(0, "delete remaining frozen comparison");
      await history([]);
      const demoted = await save(path.join(dir, "WM11-demoted.llmlab"));
      assert.deepEqual(demoted, original, "deleting all Phase 39 data returns byte-for-byte to v18");
      evidence.demoted = digest(demoted);
      await exerciseTieAndDirectUpgrade();
    }

    assert.deepEqual(evidence.consoleExceptions, [], "no production renderer errors");
    await close();
    assert.equal(evidence.exits.length, 2, "both tested application processes exited cleanly");
    evidence.pass = true;
  } catch (error) {
    evidence.error = (error.stack ?? String(error)).replaceAll(dir ?? root, "<test-dir>").replaceAll(root, "<repo>");
    if (ui) {
      evidence.visible = await ui.js("document.body.innerText.slice(-3500)").catch(() => null);
      await shot("failure", null).catch(() => {});
    }
    console.error(evidence.error);
    process.exitCode = 1;
  } finally {
    socket?.close();
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      await exec("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }).catch(() => {});
    }
    await report.finish(start);
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
