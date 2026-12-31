const assert = require("node:assert/strict");
const { execFile, spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { promisify } = require("node:util");
const {
  cutWindowDriver, digest, dirty, focused, jw, makeEvidence, out, query, root,
  sleep, textOf, tr, visible,
} = require("./cut-window-driver.cjs");

const exec = promisify(execFile);
const files = query('[aria-controls="workbench-files"]');
const fileCommand = label =>
  `Array.from(document.querySelectorAll('#workbench-files button')).find(b=>b.innerText.trim()===${JSON.stringify(label)})`;
const allText = name =>
  `Array.from(document.querySelectorAll('[data-testid="jw-${name}"]'),e=>e.innerText.trim())`;
const namesText = allText("title");
const checksText = allText("check");
const unverified = "历史值 · 未复核";
const agreement = "复算一致";
const imeName = "联合实验";
const recordCases = [
  { fixture: "JW01", name: "JW01 联合搜索", baseline: [1, 2],
    preference: { column: "pipeline", strategy: "fastest", peakLimit: 1744 } },
  { fixture: "JW04", name: "JW04 联合搜索", baseline: [2, 2],
    preference: { column: "shared", strategy: "min-peak", peakLimit: 2512 } },
];

async function until(read, label, timeout = 16000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await sleep(80);
  } while (Date.now() < deadline);
  throw Error(label);
}

function powershell(script) {
  const encoded = Buffer.from("$ErrorActionPreference='Stop'\n" + script, "utf16le").toString("base64");
  return exec("powershell.exe", ["-NoProfile", "-EncodedCommand", encoded], {
    timeout: 18000, windowsHide: true,
  });
}

function cdpSession(socket, evidence, clean, pid) {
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
  socket.addEventListener("message", ({ data }) => {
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
      evidence.consoleExceptions.push(clean(detail.exception?.description ?? detail.text));
    }
    if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
      evidence.consoleExceptions.push(clean(message.params.args.map(arg => arg.description ?? arg.value).join(" ")));
    }
    if (message.method === "Page.javascriptDialogOpening") {
      const { type, message: prompt } = message.params;
      const accept = type === "confirm" && prompt.startsWith("打开工程并替换当前工作区？");
      evidence.nativeDialogs.push({ kind: "renderer", pid, type, accept });
      void cdp("Page.handleJavaScriptDialog", { accept })
        .catch(error => evidence.consoleExceptions.push(clean(error.message)));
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
  return cutWindowDriver(js, cdp, evidence);
}

function checkImeSequence(events) {
  const observed = (event, type) => event?.type === type && event.focused && event.trusted;
  const key = (event, label, code) => !event.repeat &&
    (event.key === label || event.code === label || event.keyCode === code);
  const start = events.findIndex(event => observed(event, "compositionstart"));
  const firstCandidate = events.findIndex((event, index) => index > start &&
    observed(event, "compositionupdate") && /^lian$/i.test(event.data));
  const escape = events.findIndex((event, index) => index > firstCandidate &&
    observed(event, "keydown") && event.composing && key(event, "Escape", 27));
  const restart = events.findIndex((event, index) => index > escape && observed(event, "compositionstart"));
  const secondCandidate = events.findIndex((event, index) => index > restart &&
    observed(event, "compositionupdate") && /^lian$/i.test(event.data));
  const enter = events.findIndex((event, index) => index > secondCandidate &&
    observed(event, "keydown") && event.composing && key(event, "Enter", 13));
  const finalStart = events.findIndex((event, index) => index > enter && observed(event, "compositionstart"));
  const commit = events.findIndex((event, index) => index > finalStart && event.type === "compositionend" &&
    event.focused && event.value === imeName && /[\u4e00-\u9fff]/u.test(event.data ?? "") &&
    imeName.endsWith(event.data));
  assert(start >= 0 && firstCandidate > start && escape > firstCandidate && restart > escape &&
    secondCandidate > restart && enter > secondCandidate && finalStart > enter && commit > finalStart,
  "Microsoft Pinyin candidate Escape and Enter followed by a separate Chinese commit");
  const end = events[commit];
  const tab = events[commit + 1];
  assert(observed(tab, "keydown") && tab.key === "Tab" && !tab.repeat &&
    tab.composing === false && tab.value === imeName && tab.time >= end.time,
  "trusted non-composing Tab immediately after final Chinese commit");
  assert.equal(events.length, commit + 2, "Tab completes the captured name entry");
  if (end.trusted) return "trusted-end";

  // Electron may report an untrusted compositionend for a native Windows IME commit.
  const input = events[commit - 1];
  const update = events[commit - 2];
  assert(commit - 2 > finalStart && observed(update, "compositionupdate") &&
    update.data === end.data && observed(input, "input") && input.inputType === "insertCompositionText" &&
    input.composing && input.data === end.data && input.value === end.value &&
    update.time <= input.time && input.time <= end.time,
  "untrusted end matches the adjacent trusted update and composing input in the focused name field");
  assert.equal(end.trusted, false);
  return "chromium-untrusted-end";
}

async function checkSavedProject(bytes, original, names) {
  assert(bytes.length <= 1048576, "native save stays within 1 MiB");
  const { cutWindow, preCutWindowSchemaVersion, ...legacy } = JSON.parse(bytes.toString("utf8"));
  assert.equal(legacy.schemaVersion, 22);
  assert.equal(preCutWindowSchemaVersion, 21);
  assert.deepEqual({ ...legacy, schemaVersion: preCutWindowSchemaVersion }, JSON.parse(original.toString("utf8")),
    "native save preserves the CS01 v21 project and all prior history");
  assert.equal(cutWindow.version, 1);
  assert.deepEqual(cutWindow.records.map(row => row.name), names);
  const ids = cutWindow.records.map(row => row.id);
  assert(ids.every(id => typeof id === "string" && id.length > 0));
  assert.equal(new Set(ids).size, 2, "distinct native record IDs");
  for (const [index, { fixture, baseline, preference }] of recordCases.entries()) {
    const file = path.join(root, "examples/phase42-reference", fixture + ".llmlab");
    const reference = JSON.parse(await fs.readFile(file, "utf8")).cutWindow.records[0];
    const record = cutWindow.records[index];
    assert.equal(record.rule, "cut-window-v1");
    assert.equal(record.scene, legacy.active);
    assert.deepEqual([record.source.cut, record.source.window], baseline, fixture + " raw baseline");
    assert.deepEqual(record.preference, preference, fixture + " frozen preference");
    assert.deepEqual(record.source, reference.source, fixture + " frozen source");
    assert.deepEqual(record.expected, reference.expected, fixture + " all frozen candidate summaries");
  }
  return ids;
}

async function main() {
  const start = performance.now();
  const manual = process.argv.includes("--ime");
  const report = await makeEvidence(manual ? "ime" : "native", manual);
  const { evidence } = report;
  evidence.entry = "electron desktop/launch.cjs";
  evidence.driverPid = process.pid;
  evidence.startedAt = new Date().toISOString();
  evidence.nativeDialogs = [];
  evidence.processes = [];
  evidence.exits = [];
  const temp = path.resolve(os.tmpdir());
  let dir;
  let child;
  let socket;
  let ui;

  function clean(text) {
    let normalized = String(text).replaceAll("\\", "/");
    if (dir) {
      normalized = normalized.replaceAll(pathToFileURL(dir).href, "<test-dir>")
        .replaceAll(dir.replaceAll("\\", "/"), "<test-dir>");
    }
    return normalized.replaceAll(pathToFileURL(root).href, "<repo>")
      .replaceAll(root.replaceAll("\\", "/"), "<repo>")
      .replace(/(https?|wss?):\/\/127\.0\.0\.1:[0-9]+[^\s'"]*/g, "<debug connection>");
  }

  async function launch() {
    const server = net.createServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address();
    server.close();
    await once(server, "close");

    const application = spawn(require("electron"), [
      path.join(root, "desktop/launch.cjs"), "--user-data-dir=" + path.join(dir, "profile"),
      "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=" + port,
    ], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
    child = application;
    let spawnError;
    application.on("error", error => { spawnError = error; });
    application.stdout.resume();
    application.stderr.resume();
    await once(application, "spawn", { signal: AbortSignal.timeout(8000) });
    const pid = application.pid;
    assert(Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid, "production Electron PID");
    evidence.processes.push(pid);
    const target = await until(async () => {
      if (spawnError) throw spawnError;
      if (application.exitCode !== null || application.signalCode !== null) {
        throw Error("Electron exited during launch: " + (application.exitCode ?? application.signalCode));
      }
      try {
        const url = "http://127.0.0.1:" + port + "/json/list";
        const targets = await (await fetch(url, { signal: AbortSignal.timeout(1000) })).json();
        return targets.find(entry => entry.type === "page" && entry.url.startsWith("file:") &&
          entry.url.endsWith("/dist/desktop/index.html"))?.webSocketDebuggerUrl;
      } catch { return null; }
    }, "production desktop target");
    socket = new WebSocket(target);
    await once(socket, "open", { signal: AbortSignal.timeout(8000) });
    ui = cdpSession(socket, evidence, clean, pid);
    await ui.cdp("Page.enable");
    await ui.cdp("Runtime.enable");
    await ui.cdp("Page.bringToFront");
    if (!manual) await ui.cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
    await ui.wait(visible(files), "production workbench");
    const electron = (await ui.js("navigator.userAgent")).match(/\bElectron\/([^\s]+)/)?.[1];
    assert(electron, "record the Electron version of the production process");
    assert.equal(evidence.electron ?? electron, electron, "same Electron build on restart");
    evidence.electron = electron;
  }

  async function nativeFile(label, target, cancel = false) {
    const helper = await fs.readFile(path.join(root, "desktop/prefix-production-dialog.ps1"), "utf8");
    const saving = label === "保存 / 另存为";
    assert(saving || label === "打开");
    const literal = "'" + target.replaceAll("'", "''") + "'";
    await ui.click(files, "file menu");
    await ui.click(fileCommand(label), "native " + label);
    const result = await powershell(`& {\n${helper}\n} -Owner ${child.pid} -File ${literal}${saving ? " -Saving" : ""}${cancel ? " -Cancel" : ""}`);
    const proof = result.stdout.trim().split(/\r?\n/).find(line => line.startsWith("Native picker:"));
    assert(proof, "verified owned native dialog");
    evidence.nativeDialogs.push({ kind: "picker", pid: child.pid, label, sample: path.basename(target), cancel, proof });
    await ui.wait(`(${files}).getAttribute('aria-busy')==='false'`, "finish native " + label);
    await ui.cdp("Page.bringToFront");
  }

  async function save(filename) {
    await nativeFile("保存 / 另存为", filename);
    await ui.wait("!" + dirty, "native save clears the dirty marker");
    return fs.readFile(filename);
  }

  async function close() {
    const application = child;
    const exit = once(application, "exit", { signal: AbortSignal.timeout(15000) });
    const [, status] = await Promise.all([ui.cdp("Page.close"), exit]);
    evidence.exits.push({ pid: application.pid, code: status[0], signal: status[1] });
    assert.deepEqual(status, [0, null], "clean production application exit");
    socket.close();
    socket = undefined;
    ui = undefined;
  }

  async function shot(label, control) {
    if (control) await ui.reveal(control);
    await ui.js("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
    await report.shot(label, async () =>
      Buffer.from((await ui.cdp("Page.captureScreenshot", { format: "png" })).data, "base64"));
  }

  async function confirm(label) {
    await ui.press("confirm", "confirm " + label);
    await ui.wait("!" + visible(tr("confirm")), label + " confirmed");
  }

  async function history(expected) {
    if (!await ui.js(visible(jw("history")))) await ui.press("cutwindow");
    await ui.wait(`${visible(jw("history"))}&&JSON.stringify(${namesText})===${JSON.stringify(JSON.stringify(expected))}`,
      "visible joint search history");
  }

  async function recordAction(action, id, label) {
    await ui.select(jw("record"), id, "history record " + id);
    await ui.click(jw(action), label);
  }

  async function checkSourcePreviews(id, name) {
    const frozen = jw("frozen");
    const snapshot = `({
      draft: Array.from((${tr("panel")}).querySelectorAll('.tr-fields input, .tr-fields select'),
        field => field.type === 'checkbox' ? field.checked : field.value),
      draftSummary: ${textOf(jw("draft"))}, status: ${textOf(tr("status"))}, dirty: ${dirty},
      names: ${namesText}, checks: ${checksText}, sources: ${allText("history-source")},
      preferences: ${allText("history-preference")}, selectedRecord: (${jw("record")}).value,
      frozenOptions: Array.from((${frozen}).options, option => [option.value, option.text]),
    })`;
    const before = await ui.js(snapshot);
    assert(before.draft.length > 0, "reopened draft fields are available for comparison");
    evidence.sourcePreviews = {};
    for (const [label, option, title] of [
      ["draft", null, "当前三维草稿"],
      ["v20", "triple:TR11", "冻结来源「TP+PP+EP TR11」"],
      ["v21", "search:CS01", "冻结来源「切点搜索 CS01」"],
      ["v22", "window:" + id, `冻结来源「${name}」`],
    ]) {
      const action = "preview " + label + " source";
      if (option === null) {
        await ui.click(jw("preview-draft"), action);
      } else {
        await ui.wait(visible(frozen), action);
        // This select clears itself on change, so the keyboard driver's value check cannot observe the choice.
        assert(await ui.js(`(()=>{
          const select = ${frozen};
          select.focus();
          select.value = ${JSON.stringify(option)};
          if (!select.value) return false;
          return select.dispatchEvent(new Event('change', { bubbles: true }));
        })()`), label + " frozen source option is available");
        evidence.actions.push(action);
      }
      const preview = tr("preview-text");
      await ui.wait(`${visible(preview)} && ${textOf(preview)}.includes(${JSON.stringify(title)})`, action);
      evidence.sourcePreviews[label] = await ui.js(textOf(preview));
      await ui.press("cancel", "cancel " + label + " source preview");
      await ui.wait("!" + visible(preview), label + " source preview closed");
      assert.deepEqual(await ui.js(snapshot), before, label + " cancellation preserves the draft and history");
    }
  }

  async function checkHistoryFirstDelivery(expected) {
    const details = jw("history-summary");
    const summary = query('[data-testid="jw-history-summary"] > summary');
    const coordinate = jw("history-coordinate");
    const delivery = query('[data-testid="jw-history-summary"] tbody tr:nth-child(4) td:nth-of-type(5)');
    await ui.click(summary, "open historical four-corner comparison");
    const option = await ui.js(`Array.from((${coordinate}).options).find(option => option.text === '(2,2)')?.value`);
    assert(option !== undefined, "history includes joint coordinate (2,2)");
    await ui.select(coordinate, option, "historical joint coordinate (2,2)");
    await ui.wait(`${visible(delivery)} && ${textOf(delivery)} === ${JSON.stringify(expected)}`,
      "historical joint first delivery is " + expected);
    const value = await ui.js(textOf(delivery));
    await ui.click(summary, "close historical four-corner comparison");
    await ui.wait(`!(${details}).open`, "historical four-corner comparison closed");
    return value;
  }

  async function setupRecord(spec) {
    await ui.loadFixture(spec.fixture);
    assert.equal((await ui.search(spec.fixture)).cells, 12, spec.fixture + " full joint matrix");
    await ui.selectColumn(spec.preference.column);
    await ui.select(jw("strategy"), spec.preference.strategy, "recommendation strategy");
    await ui.peakLimit(spec.preference.peakLimit);
  }

  async function capture(name) {
    await ui.fill(jw("name"), name, "joint search record name");
    await ui.click(jw("save-record"), "capture " + name);
    await confirm("capture " + name);
  }

  async function manualCapture() {
    const input = jw("name");
    await ui.click(input, "joint search name field");
    await ui.key("KeyA", 2);
    await ui.wait(`document.hasFocus()&&${focused(input)}`, "foreground name field");
    const signature = `JSON.stringify({view:${visible(jw("panel"))},status:${textOf(tr("status"))},
      draft:${textOf(jw("draft"))},results:${jw("results")}?.dataset,
      dirty:${dirty},menu:(${files}).getAttribute('aria-expanded'),busy:(${files}).getAttribute('aria-busy'),
      confirm:${visible(tr("confirm"))},titles:${namesText},checks:${checksText}})`;
    const hooks = "globalThis.phase42ImeObservation";
    await ui.js(`(()=>{
      const input=${input};
      const controller=new AbortController();
      const options={capture:true,signal:controller.signal};
      const observed={events:[],clicks:[],focuses:[],stateChanged:false,limit:false};
      const initial=${signature};
      const watcher=new MutationObserver(()=>{if(${signature}!==initial)observed.stateChanged=true;});
      watcher.observe(document.body,{subtree:true,childList:true,attributes:true,characterData:true});
      ${hooks}=observed;
      observed.endCompositionWatch=()=>watcher.disconnect();
      observed.stop=()=>{controller.abort();watcher.disconnect();};
      function push(collection, event){
        if(collection.length>=300){observed.limit=true;return;}
        collection.push(event);
      }
      for(const type of ['compositionstart','compositionupdate','compositionend','input','keydown']){
        input.addEventListener(type,event=>{
          push(observed.events,{type,trusted:event.isTrusted,inputType:event.inputType??null,
            key:event.key??null,code:event.code??null,keyCode:event.keyCode??null,composing:event.isComposing??null,
            repeat:event.repeat??null,time:event.timeStamp,data:event.data??null,value:input.value,
            focused:document.hasFocus()&&document.activeElement===input});
        },options);
      }
      input.addEventListener('focusout',event=>{
        push(observed.focuses,{trusted:event.isTrusted,time:event.timeStamp,
          foreground:document.hasFocus(),next:event.relatedTarget?.dataset.testid??null});
      },options);
      document.addEventListener('click',event=>{
        const button=event.target.closest?.('button');
        if(!button)return;
        push(observed.clicks,{button:button.dataset.testid??button.innerText.trim(),
          trusted:event.isTrusted,focused:document.hasFocus(),time:event.timeStamp});
      },options);
    })()`);
    const before = await ui.js(signature);
    evidence.imePromptedAt = new Date().toISOString();
    console.log("请在前台名称框使用微软拼音中文模式。输入 lian，候选打开时按 Esc；再输入 lian，候选打开时按 Enter。然后 Ctrl+A 全选，输入 lianheshiyan，在候选中选择「联合实验」，直接按 Tab。请在三分钟内完成。");
    let observed;
    try {
      await ui.wait(`document.hasFocus()&&!(${focused(input)})&&${input}?.value===${JSON.stringify(imeName)}&&
        ${hooks}.events.some(e=>e.type==='keydown'&&e.key==='Tab'&&e.trusted&&!e.composing)`,
      "Microsoft Pinyin commit and Tab", 180000);
    } finally {
      observed = await ui.js(`(()=>{${hooks}.endCompositionWatch();return ${hooks};})()`);
      evidence.ime = observed.events;
      evidence.imeFocus = observed.focuses;
      evidence.compositionActions = observed.clicks;
      assert(!observed.limit, "complete IME observation");
    }
    evidence.imeBranch = checkImeSequence(evidence.ime);
    assert.deepEqual(evidence.compositionActions, [], "no comparison or history command clicked during composition");
    assert.equal(observed.stateChanged, false, "composition leaves comparison, workbench and history intact");
    assert.equal(await ui.js(signature), before, "composition leaves the original UI state intact");
    const lastKey = evidence.ime.at(-1);
    assert.equal(observed.focuses.length, 1, "one focus departure follows the name entry");
    assert(observed.focuses[0].trusted && observed.focuses[0].foreground &&
      observed.focuses[0].time >= lastKey.time, "trusted foreground focus departure after Tab");
    evidence.imeConfirmedAt = new Date().toISOString();
    await shot("ime-committed", input);
    await ui.reveal(jw("save-record"));
    console.log("输入已核对。请在两分钟内点击一次「收录完整联合搜索」，再点击一次「确认」。");
    await ui.wait(`${hooks}.clicks.some(e=>e.button==='tr-confirm')&&!${visible(tr("confirm"))}`,
      "operator captures the Chinese name", 120000);
    const captured = await ui.js(`(()=>{const observed=${hooks};observed.stop();delete ${hooks};return observed;})()`);
    evidence.captureActions = captured.clicks;
    assert(!captured.limit, "complete capture observation");
    assert.deepEqual(captured.clicks.map(e => e.button), ["jw-save-record", "tr-confirm"]);
    assert(captured.clicks.every(e => e.trusted && e.focused), "trusted capture and confirm clicks in the foreground");
    assert(lastKey.time <= captured.clicks[0].time && captured.clicks[0].time < captured.clicks[1].time,
      "capture clicks follow the validated Tab in order");
    evidence.captureConfirmedAt = new Date().toISOString();
  }

  try {
    await report.initialise();
    dir = await fs.mkdtemp(path.join(temp, "llmlab-p42-"));
    const originalPath = path.join(root, "examples/phase41-reference/CS01.llmlab");
    const original = await fs.readFile(originalPath);
    const baseline = path.join(dir, "CS01-copy.llmlab");
    const cancelled = path.join(dir, "cancelled.llmlab");
    const filename = path.join(dir, "JW-saved.llmlab");
    evidence.original = digest(original);
    await fs.writeFile(baseline, original);
    await launch();
    await nativeFile("打开", baseline);
    await ui.open();
    await ui.press("cutsearch");
    await ui.fact(query('[data-testid="cs-title"]'), /^切点搜索 CS01$/, "opened the CS01 baseline copy");

    const names = [recordCases[0].name, manual ? imeName : recordCases[1].name];
    await setupRecord(recordCases[0]);
    await capture(names[0]);
    await history([names[0]]);
    await setupRecord(recordCases[1]);
    if (manual) await manualCapture();
    else await capture(names[1]);
    await history(names);
    assert.equal(await ui.js(dirty), true, "capture marks the workbench dirty");
    await shot("before-save", jw("history"));

    await nativeFile("保存 / 另存为", cancelled, true);
    await assert.rejects(fs.stat(cancelled), { code: "ENOENT" });
    assert.equal(await ui.js(dirty), true, "cancelling Save As preserves the dirty marker");
    await history(names);
    assert.deepEqual(await fs.readFile(baseline), original, "cancelling Save As preserves the source copy");
    evidence.cancelledSave = true;

    const bytes = await save(filename);
    const ids = await checkSavedProject(bytes, original, names);
    evidence.saved = digest(bytes);
    await fs.writeFile(path.join(out, report.prefix + "-saved.llmlab"), bytes);
    await close();
    await launch();
    assert.notEqual(evidence.processes[0], evidence.processes[1], "restart launches a distinct Electron process");
    await nativeFile("打开", filename);
    await ui.open();
    assert.equal(await ui.js(dirty), false, "reopened project is clean");
    await history(names);
    evidence.reopened = {
      ids: await ui.js(`Array.from((${jw("record")}).options,o=>o.value)`),
      names: await ui.js(namesText), checks: await ui.js(checksText),
      sources: await ui.js(allText("history-source")), preferences: await ui.js(allText("history-preference")),
    };
    assert.deepEqual(evidence.reopened.checks, [unverified, unverified]);
    assert.deepEqual(evidence.reopened.ids, ids, "reopened history preserves record identities");
    await shot("reopened-unverified", jw("title"));
    if (!manual) {
      await checkSourcePreviews(ids[0], names[0]);
      await ui.select(jw("record"), ids[0], "first reopened history record");
      evidence.historyFirstDelivery = { before: await checkHistoryFirstDelivery("待复算") };
    }
    for (const [index, id] of ids.entries()) {
      await recordAction("verify", id, "independently recompute " + names[index]);
      await ui.wait(`(${checksText})[${index}]===${JSON.stringify(agreement)}`,
        "frozen record agrees " + names[index], 120000);
      if (!manual && index === 0) {
        evidence.historyFirstDelivery.after = await checkHistoryFirstDelivery("130");
      }
    }
    evidence.verified = await ui.js(checksText);
    assert.deepEqual(evidence.verified, [agreement, agreement]);
    assert.equal(await ui.js(dirty), false, "verification leaves history clean");
    assert.deepEqual(await fs.readFile(filename), bytes, "verification preserves the saved v22 bytes");
    await shot("reopened-and-verified", jw("title"));

    if (manual) {
      assert.equal(evidence.reopened.names.filter(name => name === imeName).length, 1);
      assert.equal(evidence.reopened.names.some(name => /lian|shiyan/i.test(name)), false);
      evidence.imeReopened = true;
    }

    await ui.loadFixture("JW02");
    assert.equal((await ui.search("JW02")).cells, 8, "third search finishes before capture is attempted");
    await ui.fill(jw("name"), "Third joint search", "third search name");
    await ui.click(jw("save-record"), "attempt to capture a third record");
    evidence.thirdRecordRejection = await ui.fact(tr("error"), /2\s*条|上限/, "third joint record refused");
    assert.equal(await ui.js(visible(tr("confirm"))), false, "no confirmation for a third record");
    assert.equal(await ui.js(dirty), false, "rejected capture leaves history clean");
    assert.deepEqual(await fs.readFile(filename), bytes, "third record rejection preserves v22 bytes");
    await history(names);
    for (const [index, id] of ids.entries()) {
      await recordAction("delete-record", id, "delete " + names[index]);
      await confirm("delete " + names[index]);
      await history(names.slice(index + 1));
    }
    const demoted = await save(path.join(dir, "CS01-demoted.llmlab"));
    assert.deepEqual(demoted, original, "deleting both records returns byte-for-byte to v21 CS01");
    assert.deepEqual(await fs.readFile(originalPath), original, "repository reference bytes remain intact");
    assert.deepEqual(await fs.readFile(baseline), original, "baseline copy remains intact");
    evidence.demoted = digest(demoted);
    await fs.writeFile(path.join(out, report.prefix + "-demoted.llmlab"), demoted);
    await close();
    assert.equal(evidence.exits.length, 2, "both production application processes exited cleanly");
    assert.deepEqual(evidence.consoleExceptions, [], "no production renderer errors");
    evidence.pass = true;
  } catch (error) {
    evidence.error = clean(error.stack ?? error);
    if (ui) await shot("failure").catch(() => {});
    console.error(evidence.error);
    process.exitCode = 1;
  } finally {
    socket?.close();
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      await exec("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }).catch(() => {});
    }
    if (dir && path.dirname(path.resolve(dir)) === temp && path.basename(dir).startsWith("llmlab-p42-")) {
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(error => {
        const message = clean(error.message);
        console.error(message);
        evidence.cleanupError = message;
        evidence.pass = false;
        process.exitCode = 1;
      });
    }
    evidence.finishedAt = new Date().toISOString();
    evidence.driverExitCode = process.exitCode ?? 0;
    await report.finish(start);
  }
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });

module.exports = { checkImeSequence, checkSavedProject, recordCases };
