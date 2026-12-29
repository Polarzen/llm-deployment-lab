const assert = require("node:assert/strict");
const { execFile, spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const {
  makeEvidence, migrationDriver, root, out, digest, query, id, wm, visible,
  focused, textOf, dirty, sleep, totals,
} = require("./migration-driver.cjs");

const exec = promisify(execFile);
const manual = process.argv.includes("--ime");
const files = query('[aria-controls="workbench-files"]');
const menuCommand = (label) =>
  `Array.from(document.querySelectorAll('#workbench-files button')).find(b=>b.innerText.trim()===${JSON.stringify(label)})`;
const checks = `Array.from(document.querySelectorAll('[data-testid="wm-check"]'), e=>e.innerText.trim())`;
const titles = `Array.from(document.querySelectorAll('[data-testid="wm-verify"]'),e=>e.closest('article')?.querySelector('h3')?.innerText.trim())`;
const equal = (expression, expected) => `JSON.stringify(${expression})===${JSON.stringify(JSON.stringify(expected))}`;
const editor = (name) => query(`[data-testid="wm-panel"] [data-testid="${name}"]`);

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
  return migrationDriver(js, cdp, evidence);
}

async function main() {
  const start = performance.now();
  const report = await makeEvidence(manual ? "ime" : "native", manual);
  const { evidence, prefix } = report;
  evidence.entry = "electron desktop/launch.cjs";
  evidence.nativeDialogs = [];
  evidence.applicationLog = [];
  evidence.processes = [];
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
    const electron = require("electron");
    child = spawn(electron, [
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
        return targets.find((entry) => entry.type === "page" && entry.url.startsWith("file:") &&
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

  async function close() {
    const exit = once(child, "exit", { signal: AbortSignal.timeout(15000) });
    // Close the tested page itself. Windows may select a hidden helper as MainWindow.
    await ui.cdp("Page.close");
    const status = await exit;
    assert.deepEqual(status, [0, null], "clean application exit");
  }

  async function shot(label, control = wm("panel")) {
    if (control) await ui.reveal(control);
    await report.shot(label, async () =>
      Buffer.from((await ui.cdp("Page.captureScreenshot", { format: "png" })).data, "base64"));
  }

  async function confirm(control, label) {
    await ui.click(control, label);
    await ui.press("confirm", "confirm " + label);
    await ui.wait("!" + visible(wm("confirm")), "confirmation closed");
  }

  async function history(expected) {
    await ui.press("history");
    await ui.wait(equal(titles, expected), "history records");
  }

  async function verifyBoth() {
    for (const i of [0, 1]) {
      const control = `document.querySelectorAll('[data-testid="wm-verify"]')[${i}]`;
      await ui.click(control, "independently recompute record " + (i + 1));
      await ui.wait(`(${checks})[${i}]==='复算一致'`, "frozen record agrees", 120000);
    }
  }

  async function legacyHistories() {
    const modes = [
      ["wm-parent", "rb-history", "rb-verify", "RB"],
      ["rb-balance-mode", "balance-view-history", "balance-verify", "LB"],
      ["balance-expert-mode", "expert-view-history", "expert-verify", "EP"],
    ];
    evidence.legacyReplays = [];
    for (const [back, tab, verify, label] of modes) {
      await ui.click(id(back), "return to " + label);
      await ui.click(id(tab), label + " history");
      await ui.click(id(verify), "independently replay " + label);
      const status = `(${id(verify)})?.closest('.tp-entry')?.querySelector('[role=status]')`;
      await ui.wait(visible(status), label + " legacy replay status is visible");
      await ui.wait(`${textOf(status)}!=='未复核'`, label + " legacy replay finished", 30000);
      const verdict = await ui.js(textOf(status));
      assert.equal(verdict, "复算一致", label + " frozen comparison result " + JSON.stringify(verdict));
      evidence.legacyReplays.push(label);
    }
    await ui.click(id("expert-balance-mode"), "replication and balance again");
    await ui.click(id("balance-rebalance-mode"), "dynamic rebalance again");
    await ui.click(id("rebalance-migration-mode"), "migration again");
  }

  async function manualCapture() {
    const input = wm("name");
    await ui.click(input, "comparison name field");
    await ui.key("KeyA", 2);
    await ui.cdp("Emulation.setFocusEmulationEnabled", { enabled: false });
    await ui.js(`(()=>{
      const input=(${input});
      globalThis.phase38Ime=[];
      for(const type of ['compositionstart','compositionupdate','compositionend','input','keydown']) {
        input.addEventListener(type,e=>{
          if(e.isTrusted&&phase38Ime.length<300) phase38Ime.push({type,key:e.key,code:e.code,
            keyCode:e.keyCode,composing:e.isComposing,data:e.data??null,value:input.value,
            focused:document.hasFocus()&&document.activeElement===input});
        });
      }
      globalThis.phase38Buttons=[];
      document.addEventListener('click',e=>{
        const button=e.target.closest('button');
        if(e.isTrusted&&button&&phase38Buttons.length<50) phase38Buttons.push(button.dataset.testid??button.innerText);
      },true);
    })()`);
    const state = `({status:${textOf(wm("status"))},summary:${textOf(wm("overview"))},dirty:${dirty},titles:${titles}})`;
    const before = await ui.js(state);
    console.log("使用微软拼音，先在候选组合中按 Esc。再次组合时按 Enter，若上屏的是拼音请按 Ctrl+A 重输。用候选词确认「迁移实验」，最后按 Tab。三分钟。");
    try {
      await ui.wait(`!(${focused(input)})&&(${input})?.value==='迁移实验'`, "Microsoft Pinyin commit and Tab", 180000);
    } finally {
      evidence.ime = await ui.js("phase38Ime");
      evidence.compositionActions = await ui.js("phase38Buttons");
    }
    const events = evidence.ime;
    const first = events.findIndex(e => e.type === "compositionstart" && e.focused);
    const escape = events.findIndex((e, i) => i > first && e.focused && e.type === "keydown" && e.composing &&
      (e.key === "Escape" || e.code === "Escape" || e.keyCode === 27));
    const update = events.findIndex((e, i) => i > escape && e.focused && e.type === "compositionupdate" && Boolean(e.data));
    const enter = events.findIndex((e, i) => i > update && e.focused && e.type === "keydown" && e.composing &&
      (e.key === "Enter" || e.code === "Enter" || e.keyCode === 13));
    // Microsoft Pinyin can commit two words separately or put Latin letters on Enter.
    const commit = events.findIndex((e, i) => i > enter && e.focused &&
      e.type === "compositionend" && e.value === "迁移实验" && Boolean(e.data));
    assert(events.some((e, i) => i > commit && e.focused && e.type === "keydown" &&
      e.key === "Tab" && !e.composing && e.value === "迁移实验"), "Tab after the final Chinese commit");
    assert(first >= 0 && escape > first && update > escape && enter > update && commit > enter, "trusted focused Microsoft Pinyin event sequence");
    assert.deepEqual(evidence.compositionActions, []);
    assert.deepEqual(await ui.js(state), before, "composition leaves comparison, workbench and history intact");
    await shot("ime-committed", input);
    console.log("按「收录」并明确确认一次，保存名称「迁移实验」。两分钟。");
    await ui.wait(`phase38Buttons.filter(id=>id==='wm-confirm').length===1&&!${visible(wm("confirm"))}`, "explicitly capture Chinese comparison", 120000);
    evidence.captureActions = await ui.js("phase38Buttons");
    assert.deepEqual(evidence.captureActions, ["wm-save-record", "wm-confirm"]);
    await ui.cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
  }

  try {
    await report.initialise();
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "llmlab-p38-"));
    const original = await fs.readFile(path.join(root, "examples/phase37-reference/RB11.llmlab"));
    const baseline = path.join(dir, "RB11-copy.llmlab");
    const cancelled = path.join(dir, "cancelled.llmlab");
    const saved = path.join(dir, "WM11-saved.llmlab");
    evidence.original = digest(original);
    await fs.writeFile(baseline, original);
    await launch();
    await nativeFile("打开", baseline);
    await ui.open();

    await ui.sample("WM01");
    await confirm(wm("setup"), "retain WM01 configuration");
    await ui.run("WM01");
    await ui.fill(wm("name"), "WM01 reference", "first comparison name");
    await confirm(wm("save-record"), "capture WM01");
    await ui.sample("WM07");
    await ui.run("WM07");
    const names = ["WM01 reference", manual ? "迁移实验" : "WM07 threshold"];
    if (manual) await manualCapture();
    else {
      await ui.fill(wm("name"), names[1], "second comparison name");
      await confirm(wm("save-record"), "capture WM07");
    }
    await history(names);
    assert.equal(await ui.js(dirty), true);
    await shot("before-save");
    await nativeFile("保存 / 另存为", cancelled, true);
    await assert.rejects(fs.stat(cancelled), { code: "ENOENT" });
    assert.equal(await ui.js(dirty), true);
    await history(names);
    await nativeFile("保存 / 另存为", saved);
    await ui.wait("!" + dirty, "native project save clears dirty marker");
    const savedBytes = await fs.readFile(saved);
    assert(savedBytes.length <= 1048576);
    const { migration, preMigrationSchemaVersion, ...inner } = JSON.parse(savedBytes.toString("utf8"));
    assert.equal(inner.schemaVersion, 18);
    assert.equal(preMigrationSchemaVersion, 17);
    assert.deepEqual({ ...inner, schemaVersion: 17 }, JSON.parse(original.toString("utf8")));
    assert.equal(migration.version, 1);
    assert.equal(migration.setups.length, 1);
    assert.deepEqual(migration.records.map((row) => row.name), names);
    assert.deepEqual(migration.records.map(row => row.expected.map(column => column.summary.total)),
      [totals.WM01.map(String), totals.WM07.map(String)]);
    assert.deepEqual(await fs.readFile(baseline), original);
    evidence.saved = digest(savedBytes);
    await fs.writeFile(path.join(out, prefix + "-saved.llmlab"), savedBytes);

    await close();
    await launch();
    assert.notEqual(evidence.processes[0], evidence.processes[1], "distinct Electron processes");
    await nativeFile("打开", saved);
    await ui.open();
    assert.equal(await ui.js(visible(wm("overview"))), false, "native reopen waits for user-initiated replay");
    assert.equal(await ui.js(dirty), false);
    await history(names);
    evidence.reopened = { names, checks: await ui.js(checks) };
    assert.deepEqual(evidence.reopened.checks, ["未复核", "未复核"]);
    await verifyBoth();
    evidence.verified = await ui.js(checks);
    await shot("reopened-and-verified");
    if (manual) {
      assert.equal(evidence.reopened.names[1], "迁移实验");
      evidence.imeReopened = true;
    } else {
      await legacyHistories();
      await history(names);
      await confirm(wm("restore"), "restore retained WM01 configuration");
      await ui.click(editor("rb-expert-toggle"), "edit current draft directions");
      for (let i = 0; i < 2; i++) {
        await ui.fill(editor("expert-link-" + i + "-bandwidth"), "524288", "slow direction " + i);
        await ui.key("Tab");
      }
      await history(names);
      await ui.press("load", "preview WM01 flow without replacing edited links");
      await ui.fact(wm("preview-text"), /使用当前硬件、方向/, "flow-only scope");
      await ui.key("Escape");
      await ui.wait(`!${visible(wm("confirm"))}&&${focused(wm("load"))}`, "cancel and restore flow action focus");
      await confirm(wm("load"), "load only WM01 flow");
      for (let i = 0; i < 2; i++) {
        assert.equal(await ui.js(`${editor("expert-link-" + i + "-bandwidth")}?.value`), "524288");
      }
      await ui.run("WM11-slow");
      await ui.press("save-record", "attempt to capture a third comparison");
      await ui.fact(wm("error"), /两条|2 条|上限/, "third archive entry refused");
      await history(names);
      assert.deepEqual(await fs.readFile(saved), savedBytes);
      await confirm(wm("delete-setup"), "delete the retained migration setup");
      await verifyBoth();
      await confirm(wm("delete-record"), "delete the first comparison");
      await confirm(wm("delete-record"), "delete the remaining comparison");
      await history([]);
      const demoted = path.join(dir, "WM11-demoted.llmlab");
      await nativeFile("保存 / 另存为", demoted);
      const bytes = await fs.readFile(demoted);
      assert.deepEqual(JSON.parse(bytes.toString("utf8")), JSON.parse(original.toString("utf8")));
      evidence.demoted = digest(bytes);

      const variant = JSON.parse(savedBytes);
      const summary = variant.migration.records[0].expected[0].summary;
      assert.equal(summary.worstBatch, 3);
      summary.worstBatch = 4;
      const tied = path.join(dir, "legal-tied-worst-batch.llmlab");
      await fs.writeFile(tied, JSON.stringify(variant));
      await nativeFile("打开", tied);
      await ui.open();
      await history(names);
      assert.deepEqual(await ui.js(checks), ["未复核", "未复核"]);
      await ui.press("verify", "independently locate legal worst-batch difference");
      evidence.legalDifference = await ui.fact(wm("check"), /存在差异.*worstBatch/s, "legal tie-order variant");
      assert.match(evidence.legalDifference, /"expected":4|"saved":4/);
      assert.match(evidence.legalDifference, /"actual":3|"recomputed":3/);
      await shot("tie-order");
    }
    assert.deepEqual(evidence.consoleExceptions, []);
    await close();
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
