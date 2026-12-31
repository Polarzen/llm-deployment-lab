const assert = require("node:assert/strict");
const { execFile, spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const {
  makeEvidence, tripleDriver, root, out, digest, query, tr, cs, visible,
  focused, textOf, dirty, sleep,
} = require("./cut-search-driver.cjs");

const exec = promisify(execFile);
const manual = process.argv.includes("--ime");
const files = query('[aria-controls="workbench-files"]');
const menuCommand = (label) =>
  `Array.from(document.querySelectorAll('#workbench-files button')).find(b=>b.innerText.trim()===${JSON.stringify(label)})`;
const byTestId = (name) => `Array.from(document.querySelectorAll('[data-testid="cs-${name}"]'))`;
const allText = (name) => `${byTestId(name)}.map(e=>e.innerText.trim())`;
const checks = allText("check");
const titles = allText("title");
const equal = (expression, expected) => `JSON.stringify(${expression})===${JSON.stringify(JSON.stringify(expected))}`;
const total = (column) => {
  const control = tr("total-" + column);
  return `(${control}?.matches('data')?${control}:${control}?.querySelector('data'))?.getAttribute('value')`;
};
const columns = ["serial", "pipeline", "shared"];
const expected = [[223, 192, 223], [285, 254, 254, 285]];
const imeName = "切点实验";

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
  return tripleDriver(js, cdp, evidence);
}

function checkImeSequence(events) {
  const observed = (event, type) => event?.type === type && event.focused && event.trusted;
  const key = (event, label, code) => event.key === label || event.code === label || event.keyCode === code;
  const start = events.findIndex(event => observed(event, "compositionstart"));
  const candidate = events.findIndex((event, index) =>
    index > start && observed(event, "compositionupdate") && /^qie$/i.test(event.data));
  const escape = events.findIndex((event, index) => index > candidate && observed(event, "keydown") &&
    event.composing && key(event, "Escape", 27));
  const restart = events.findIndex((event, index) => index > escape && observed(event, "compositionstart"));
  const next = events.findIndex((event, index) =>
    index > restart && observed(event, "compositionupdate") && /^qie$/i.test(event.data));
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

  async function shot(label, control = tr("panel")) {
    if (control) await ui.reveal(control);
    await report.shot(label, async () =>
      Buffer.from((await ui.cdp("Page.captureScreenshot", { format: "png" })).data, "base64"));
  }

  async function confirm(name, label) {
    await ui.press(name, label);
    await ui.press("confirm", "confirm " + label);
    await ui.wait("!" + visible(tr("confirm")), "confirmation closed");
  }

  async function history(expected) {
    await ui.press("cutsearch");
    await ui.wait(equal(titles, expected), "cut search history records");
  }

  async function recordAction(action, recordId, label) {
    await ui.select(cs("record"), recordId, "history record " + recordId);
    await ui.click(cs(action), label);
  }

  async function loadFixture(name) {
    await ui.press("cutsearch");
    await ui.select(cs("fixture"), name, "CS sample");
    await ui.click(cs("preview-fixture"), "preview " + name);
    await ui.press("confirm", "confirm " + name);
    await ui.wait(`${textOf(tr("status"))}?.includes(${JSON.stringify(name)})`, "loaded " + name);
    await ui.press("cutsearch");
  }

  async function search(name) {
    await ui.click(cs("run"), "search " + name);
    await ui.fact(cs("summary"), /完成 \d+ · 受阻 \d+ · 中断 \d+/, "search summary " + name, 120000);
  }

  async function verifyBoth(recordIds) {
    for (const [index, recordId] of recordIds.entries()) {
      await recordAction("verify", recordId, "independently recompute record " + (index + 1));
      await ui.wait("(" + checks + ")[" + index + "]==='复算一致'", "frozen record agrees", 120000);
    }
    assert.deepEqual(await ui.js(checks), ["复算一致", "复算一致"]);
  }

  async function manualCapture() {
    const input = cs("name");
    await ui.click(input, "comparison name field");
    await ui.key("KeyA", 2);
    await ui.cdp("Emulation.setFocusEmulationEnabled", { enabled: false });
    await ui.wait(`document.hasFocus()&&${focused(input)}`, "production name field foreground focus");
    await ui.js(`(()=>{
      const input=${input};
      const observed={events:[],clicks:[],eventLimit:false,clickLimit:false};
      globalThis.phase41ImeObservation=observed;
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

    const comparisonState = `({status:${textOf(tr("status"))},
      summary:${textOf(cs("summary"))},dirty:${dirty},titles:${titles}})`;
    const before = await ui.js(comparisonState);
    evidence.imePromptedAt = new Date().toISOString();
    console.log("请在前台名称框使用微软拼音中文模式。输入 qie，候选打开时按 Esc；再输入 qie，候选打开时按 Enter。然后 Ctrl+A 全选，输入 qiedianshiyan，在候选中选择「切点实验」，直接按 Tab。请在三分钟内完成。");
    try {
      await ui.wait(`document.hasFocus()&&!(${focused(input)})&&${input}?.value===${JSON.stringify(imeName)}&&
        phase41ImeObservation.events.some(e=>e.type==='keydown'&&e.key==='Tab'&&e.trusted&&!e.composing)`,
      "Microsoft Pinyin commit and Tab", 180000);
    } finally {
      const observed = await ui.js("phase41ImeObservation");
      evidence.ime = observed.events;
      evidence.compositionActions = observed.clicks;
      assert(!observed.eventLimit && !observed.clickLimit, "complete IME observation");
    }
    evidence.imeBranch = checkImeSequence(evidence.ime);
    assert.deepEqual(evidence.compositionActions, [], "no comparison or history button used during composition");
    assert.deepEqual(await ui.js(comparisonState), before, "composition leaves comparison, workbench and history intact");
    evidence.imeConfirmedAt = new Date().toISOString();
    await shot("ime-committed", input);
    await ui.reveal(cs("save-record"));
    console.log("输入已核对。请在两分钟内点击「收录完整搜索」，再点击一次「确认」。");
    await ui.wait(`phase41ImeObservation.clicks.some(e=>e.button==='tr-confirm')&&!${visible(tr("confirm"))}`,
      "operator captures Chinese comparison", 120000);
    evidence.captureActions = await ui.js("phase41ImeObservation.clicks");
    assert.deepEqual(evidence.captureActions.map(e => e.button), ["cs-save-record", "tr-confirm"]);
    assert(evidence.captureActions.every(e => e.trusted && e.focused), "trusted capture and confirm clicks in the foreground");
    evidence.captureConfirmedAt = new Date().toISOString();
    await ui.cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
  }

  function archivedProject(bytes, original, names) {
    assert(bytes.length <= 1048576, "the saved project fits in 1 MiB");
    const { cutSearch, preCutSearchSchemaVersion, ...legacy } = JSON.parse(bytes.toString("utf8"));
    assert.equal(legacy.schemaVersion, 21);
    assert.equal(preCutSearchSchemaVersion, 20);
    assert.deepEqual({ ...legacy, schemaVersion: preCutSearchSchemaVersion },
      JSON.parse(original.toString("utf8")),
      "the native save preserves the v20 TR11 project and its histories");
    assert.equal(cutSearch.version, 1);
    assert.deepEqual(cutSearch.records.map(row => row.name), names);
    assert.deepEqual(cutSearch.records.map(row => row.rule), ["cut-search-v1", "cut-search-v1"]);
    assert.deepEqual(cutSearch.records.map(row => row.expected.map(entry => entry.cut)),
      [[1, 2, 3], [1, 2, 3, 4]]);
    assert.deepEqual(
      cutSearch.records.map(row => row.expected.map(entry => entry.runs[1].end)), expected);
    return cutSearch.records.map(row => row.id);
  }

  async function deleteRecord(recordId, label) {
    await recordAction("delete-record", recordId, label);
    await ui.press("confirm", "confirm " + label);
    await ui.wait("!" + visible(tr("confirm")), "record deletion confirmed");
  }

  try {
    await report.initialise();
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "llmlab-p41-"));
    const original = await fs.readFile(path.join(root, "examples/phase40-reference/TR11.llmlab"));
    const baseline = path.join(dir, "TR11-copy.llmlab");
    const cancelled = path.join(dir, "cancelled.llmlab");
    const filename = path.join(dir, "CS-saved.llmlab");
    evidence.original = digest(original);
    await fs.writeFile(baseline, original);
    await launch();
    await nativeFile("打开", baseline);
    await ui.open();

    const names = ["CS01 切点搜索", manual ? imeName : "CS02 切点搜索"];
    await loadFixture("CS01");
    await search("CS01");
    await ui.fill(cs("name"), names[0], "first search name");
    await ui.click(cs("save-record"), "capture CS01 search");
    await ui.press("confirm", "confirm capture CS01");
    await ui.wait("!" + visible(tr("confirm")), "capture CS01 confirmed");
    await loadFixture("CS02");
    await search("CS02");
    if (manual) await manualCapture();
    else {
      await ui.fill(cs("name"), names[1], "second search name");
      await ui.click(cs("save-record"), "capture CS02 search");
      await ui.press("confirm", "confirm capture CS02");
      await ui.wait("!" + visible(tr("confirm")), "capture CS02 confirmed");
    }
    await history(names);
    assert.equal(await ui.js(dirty), true, "new searches mark the project dirty");
    await shot("before-save", cs("history"));
    await nativeFile("保存 / 另存为", cancelled, true);
    await assert.rejects(fs.stat(cancelled), { code: "ENOENT" });
    assert.equal(await ui.js(dirty), true, "cancelling Save As preserves the dirty marker");
    await history(names);
    assert.deepEqual(await fs.readFile(baseline), original);
    evidence.cancelledSave = true;

    const bytes = await save(filename);
    const recordIds = archivedProject(bytes, original, names);
    evidence.saved = digest(bytes);
    await fs.writeFile(path.join(out, report.prefix + "-saved.llmlab"), bytes);

    await close();
    await launch();
    assert.notEqual(evidence.processes[0], evidence.processes[1], "restart launches a distinct Electron process");
    await nativeFile("打开", filename);
    await ui.open();
    assert.equal(await ui.js(dirty), false, "reopened project is clean");
    await history(names);
    evidence.reopened = { names: await ui.js(titles), checks: await ui.js(checks) };
    assert.deepEqual(evidence.reopened.checks, ["历史值 · 未复核", "历史值 · 未复核"]);
    await shot("reopened-unverified", cs("title"));
    await verifyBoth(recordIds);
    evidence.verified = await ui.js(checks);
    await shot("reopened-and-verified", cs("title"));

    if (manual) {
      assert.equal(evidence.reopened.names.filter(name => name === imeName).length, 1);
      assert.equal(evidence.reopened.names.some(name => /qie|dianshiyan/i.test(name)), false);
      evidence.imeReopened = true;
    }

    await loadFixture("CS03");
    await search("CS03");
    await ui.fill(cs("name"), "Third search", "third search name");
    await ui.click(cs("save-record"), "attempt to capture a third search");
    evidence.thirdRecordRejection = await ui.fact(tr("error"), /2\s*条|上限/, "third search refused");
    assert.equal(await ui.js(visible(tr("confirm"))), false, "a rejected third search has no confirmation");
    assert.deepEqual(await fs.readFile(filename), bytes, "the saved v21 project is intact");

    await history(names);
    await deleteRecord(recordIds[0], "delete first frozen search");
    await history([names[1]]);
    await deleteRecord(recordIds[1], "delete remaining frozen search");
    await history([]);
    const demoted = await save(path.join(dir, "TR11-demoted.llmlab"));
    assert.deepEqual(demoted, original, "deleting all cut searches returns byte-for-byte to v20 TR11");
    evidence.demoted = digest(demoted);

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
