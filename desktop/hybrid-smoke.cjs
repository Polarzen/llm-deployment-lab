const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { mkdtempSync } = require("node:fs");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { app, dialog, screen } = require("electron");
const { start } = require("./main.cjs");

const query = (selector) => "document.querySelector(" + JSON.stringify(selector) + ")";
const test = (id) => query('[data-testid="hybrid-' + id + '"]');
const panel = test("panel");
const tools = query('[aria-controls="workbench-tools"]');
const files = query('[aria-controls="workbench-files"]');
const note = query(".workbench-announcement");
const showSave = "Array.from(document.querySelectorAll('#workbench-files button')).find(b=>b.textContent.trim()==='保存 / 另存为')";
const visible = (control) => "Boolean((" + control + ")?.checkVisibility({contentVisibilityAuto:true}))";
const summary = (text) => "Array.from(" + panel + ".querySelectorAll('summary')).find(s=>s.textContent.trim().startsWith(" +
  JSON.stringify(text) + "))";
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pipeline = "hybrid-pipeline";
const serial = "hybrid-serial";
const out = path.resolve("dist/desktop-smoke");
const realScale = process.argv.includes("--real-scale");

function containsNumber(value, number, label) {
  const digits = String(number).replace(/\B(?=(\d{3})+(?!\d))/g, "[, ]?");
  assert.match(value, new RegExp("(?<![0-9])" + digits + "(?![0-9])"), label);
}

async function holdOpen(target, check) {
  // Deny deletion while allowing reads. Windows closes the handle if the test
  // process exits and its pipe ends, even when a renderer assertion fails.
  const script = "$ErrorActionPreference='Stop'; " +
    "$handle = [IO.File]::Open($env:P34_LOCK_TARGET, 'Open', 'Read', 'Read'); " +
    "try { [Console]::WriteLine('locked'); [void][Console]::ReadLine() } finally { $handle.Dispose() }";
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    env: { ...process.env, P34_LOCK_TARGET: target },
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const exit = once(child, "exit");
  const failed = exit.then(([code]) => { throw new Error("Windows file lock exited with " + code); });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const timer = setTimeout(() => child.kill(), 10_000);
  try {
    const [output] = await Promise.race([once(child.stdout, "data"), failed]);
    assert.equal(output.toString().trim(), "locked");
    clearTimeout(timer);
    await check();
  } catch (error) {
    if (stderr) console.error(stderr.trim());
    throw error;
  } finally {
    clearTimeout(timer);
    child.stdin.end();
    if (child.exitCode === null) await exit;
  }
}

async function runCases({
  js, wait, click, view, choose, run, expand, fill, setChoice, confirm, key, shot, save, userData, evidence,
}) {
  const memo = evidence.cases;
  const text = (id) => js(test(id) + "?.innerText ?? ''");
  const status = (message) => wait(test("status") + "?.textContent?.includes(" + JSON.stringify(message) + ")", message);
  const button = (container, label) => "Array.from((" + container + ").querySelectorAll('button')).find(b=>b.textContent.trim()===" +
    JSON.stringify(label) + ")";
  const rowText = (label) => js(query('table[aria-label="' + label + '"]') + "?.innerText ?? ''");

  async function jump(step, expected = step) {
    const start = performance.now();
    await fill(test("step"), step);
    await click(test("jump"));
    const current = await text("current-step");
    assert.equal(Number(current.split("/")[0].replace(/,/g, "").trim()), expected, "selected logical step");
    return performance.now() - start;
  }

  async function cancel(kind) {
    await click(test("stop"), "取消" + kind);
    await status(kind === "计算" ? "已取消，不保留部分结果" : "已取消复算");
    await wait("!" + visible(test("stop")), "cancel button retired");
  }

  async function record(name) {
    await fill(test("record-name"), name);
    await confirm(test("record"), "收录完整比较");
    await status("已收录");
  }

  const guarded = path.join(userData, "guarded.llmlab");
  await save(guarded);
  const original = await fs.readFile(guarded);
  assert.equal(Object.hasOwn(JSON.parse(original), "hybrid"), false);
  memo.HP03 = {
    lastDeliverySteps: [1304, 972, 2048, 1291],
    rules: evidence.rules,
    ordinarySaveUnaffected: true,
  };

  const sources = panel + ".querySelector('.tp-sources')";
  await view("editor");
  await click(button(sources, "空白节点"));
  await wait(visible(test("confirm")), "blank source preview");
  await key("Escape");
  await wait("!" + visible(test("confirm")), "source copy cancelled");
  assert.equal(await js(test("example") + ".value"), "HP03");
  await click(button(sources, "当前单机"));
  await click(test("confirm"), "复制当前单机");
  await status("当前单机");
  memo.HP03.singleNodeSourceCopied = true;

  await choose("HP01");
  await click(test("card-2"), "选择段 1 Rank 0");
  await fill(test("layer"), 17);
  await setChoice(test("projection"), "Wk");
  const geometry = await text("resource-preview");
  assert.match(await text("projection-shape"), /Wk.*4096 × 1024.*局部 4096 × 512/);
  for (const number of [2_020_288_512, 8_081_154_048, 32_768, 143_360]) {
    containsNumber(geometry, number, "HP01 resource value");
  }
  memo.HP01 = { layer: 17, projection: "Wk", resources: geometry };
  await shot("hp01-matrix");

  await choose("HP02");
  await run({ [pipeline]: 652, [serial]: 652 });
  await jump(325);
  const first = await text("forward-bitmap");
  assert.match(first, /1\/2 到齐/);
  assert.match(first, /逻辑载荷 8,192 B.*计划发送 16,384 B.*已发 8,192 B/s);
  await shot("hp02-forward");
  await jump(330);
  const second = await text("forward-bitmap");
  assert.match(second, /2\/2 到齐/);
  assert.match(second, /已发 16,384 B/);
  memo.HP02 = { step325: first, step330: second };

  await choose("HP03");
  await fill(test("stage-layers-0"), 8);
  await fill(test("stage-layers-1"), 24);
  const hp04 = await run({ [pipeline]: 1132 });
  memo.HP04 = { layerEdit: [8, 24], result: hp04[pipeline] };

  await choose("HP05-exact-two");
  await run({ [pipeline]: 972 });
  await view("editor");
  await expand("主机与设备绑定");
  const pressure = test("node-H2-gpu-1-pressure-pressure");
  const node = test("node-H2");
  const nodeHeader = node + "?.querySelector(':scope > summary')";
  if (!await js(node + "?.open")) await click(nodeHeader, "展开 H2 资源");
  await fill(pressure, 126_908_417);
  const hp05 = await run({ [pipeline]: 1302 });
  memo.HP05 = { pressureBefore: 126_908_416, pressureAfter: 126_908_417, result: hp05[pipeline] };

  await choose("HP06");
  await run({ [pipeline]: 25 });
  await jump(14);
  await expand("物理方向账单");
  const directions = query('table[aria-label="物理方向及共享逻辑边"]');
  await click(button(directions, "H1 → H2"), "定位同向争用");
  const competition = await text("messages");
  assert.match(competition, /当前占用 B · 位置 1 · 段 0 · 段间前向.*等待 A · 位置 1 · 段 1 · 段内集合/s);
  memo.HP06 = { step: 14, direction: "H1 → H2", competition };
  await shot("hp06-contention");
  await view("editor");
  const donor = test("member-device-3");
  const recipient = test("member-device-1");
  const [donorBefore, recipientBefore] = await js("[" + donor + ".value," + recipient + ".value]");
  await setChoice(recipient, donorBefore);
  assert.equal(await js(donor + ".value"), recipientBefore, "occupied selection exchanged cards across stages");
  await run();
  await expand("物理方向账单");
  const newDirections = await rowText("物理方向及共享逻辑边");
  assert.match(newDirections, /H1\/gpu-0 → H1\/gpu-1/);
  assert.match(newDirections, /H2\/gpu-0 → H2\/gpu-1/);
  memo.HP06.crossStageSwap = { donorBefore, recipientBefore, newDirections };

  await choose("HP07");
  const feedback = await run({ [pipeline]: 1624 });
  await jump(652);
  await expand("同一步事件顺序");
  assert.match(await rowText("同一步可观察顺序"), /输出位置返回/);
  memo.HP07 = { step: 652, result: feedback[pipeline] };

  await choose("HP08");
  const uneven = await run({ "tp-only": null, "pp-only": null });
  await expand("逐卡资源与首峰");
  const cards = await rowText("逐卡原始字节");
  for (const weight of [1_388_948_352, 1_262_680_320, 1_388_948_354]) containsNumber(cards, weight, "HP08 card weight");
  memo.HP08 = { cards, referenceColumns: uneven };

  await choose("HP09-forward-partial");
  await run();
  await jump(327);
  const interrupted = await text("forward-bitmap");
  assert.match(interrupted, /1\/2 到齐/);
  assert.match(interrupted, /已发 10,240 B/);
  assert.match(await text("messages"), /传输截断/);
  memo.HP09 = { step: 327, interrupted };

  await choose("HP10");
  const failure = await run({ [pipeline]: 652 });
  await jump(650);
  await expand("同一步事件顺序");
  const events = await rowText("同一步可观察顺序");
  assert.match(events, /最终 ID 移交.*成员计算离线.*中断并清理请求/s);
  await expand("请求路径");
  assert.match(await rowText("请求历时分解"), /A.*已交付.*B.*已失败/s);
  memo.HP10 = { step: 650, events, result: failure[pipeline] };

  await choose("HP11");
  await run({ [pipeline]: 1670 });
  memo.HP11 = { fixtureLastDelivery: 1670 };

  await choose("HP12");
  await click(test("run"), "启动长时钟");
  await cancel("计算");
  await view("results");
  assert.equal(await js(visible(test("record"))), false, "cancelled comparison cannot be archived");
  const startRun = performance.now();
  await run({ [pipeline]: 6_488_744_192 });
  const firstRenderMs = performance.now() - startRun;
  await jump(2 ** 32);
  const field = (label, kind) => "Array.from(" + test("results") + ".querySelectorAll('label')).find(l=>l.textContent.trim().startsWith(" + JSON.stringify(label) + "))?.querySelector(" + JSON.stringify(kind) + ")";
  await fill(field("输出位置", "input"), 64);
  await fill(field("全局层", "input"), 256);
  await setChoice(field("子层", "select"), "ffn");
  await setChoice(field("集合阶段", "select"), "all-gather");
  await fill(field("轮号", "input"), 2);
  await fill(field("发送 Rank", "input"), 3);
  await click(test("locate"), "定位最后位置的末轮");
  assert.match(await text("current-step"), /^6,488,711,292 \/ /);
  const lastRoundProbeMs = await jump(6_488_744_123);
  const lastRound = await text("round-bitmap");
  assert.match(lastRound, /第 256 层.*All-Gather.*轮 2.*131,068 B.*整轮未提交/s);
  await setChoice(field("观察消息", "select"), "");
  await jump(6_488_744_191);
  assert.match(await text("messages"), /3 \/ 4 B/);
  await jump(6_488_744_192);
  await jump(6_488_744_193, 6_488_744_192);
  assert.equal(await js(test("step") + ".getAttribute('aria-invalid')"), "true");
  await jump(6_488_744_123);
  await shot("hp12-last-round");

  await record("HP12 · 长时钟");
  await view("editor");
  await confirm(test("setup"), "保留当前配置");
  await wait("Boolean(" + query('[data-testid="scheduling-dirty"]') + ")", "hybrid archive marked dirty");
  await holdOpen(guarded, async () => {
    await save(guarded);
    await wait(note + ".textContent.includes('The previous file was not replaced.')", "atomic save refused locked target");
    assert.deepEqual(await fs.readFile(guarded), original);
    assert.equal(await js("Boolean(" + query('[data-testid="scheduling-dirty"]') + ")"), true, "failed save stays dirty");
    assert.equal((await fs.readdir(userData)).some(name => name.startsWith(".llmlab-") && name.endsWith(".tmp")), false,
      "guarded write removes its temporary file");
    await shot("guarded-save-failed");
  });
  await save(guarded);
  await wait(note + ".textContent.includes('已保存 guarded.llmlab')", "retry after releasing the Windows handle");
  assert.equal(await js("Boolean(" + query('[data-testid="scheduling-dirty"]') + ")"), false, "successful retry clears dirty state");
  const longBytes = await fs.readFile(guarded);
  const document = JSON.parse(longBytes);
  const longEvidence = document.hybrid.records[0].expected.find(({ column }) => column === pipeline);
  assert.equal(document.schemaVersion, 14);
  assert.equal(document.hybrid.setups.length, 1);
  assert.equal(document.hybrid.records.length, 1);
  assert.equal(longEvidence.lastDelivery, 6_488_744_192);
  assert.equal(longEvidence.messages, 786_752);
  assert(longBytes.length <= 1024 * 1024);
  await fs.writeFile(path.join(out, "p34-hp12-long.llmlab"), longBytes);

  await view("history");
  await click(test("verify"), "启动独立复算");
  await cancel("复算");
  assert.match(await js(panel + ".querySelector('.tp-entry strong[role=status]').innerText"), /未复核/);
  await click(test("verify"), "重新复算");
  await status("复算一致");
  const deleteRecord = button(panel + ".querySelector('.tp-entry')", "删除");
  await click(deleteRecord, "删除长时钟记录");
  await click(test("confirm"), "确认删除");

  await choose("HP12-fast");
  await run({ [pipeline]: 1_724_800 });
  await record("HP12 · 同工作量快链路");
  const faster = path.join(userData, "faster.llmlab");
  await save(faster);
  const fastBytes = await fs.readFile(faster);
  const fastEvidence = JSON.parse(fastBytes).hybrid.records[0].expected.find(({ column }) => column === pipeline);
  assert.equal(fastEvidence.messages, longEvidence.messages);
  assert(fastEvidence.lastDelivery < longEvidence.lastDelivery);
  assert(fastBytes.length <= 1024 * 1024);
  await click(deleteRecord, "删除快链路记录");
  await click(test("confirm"), "确认删除");

  await choose("HP12-grid-256");
  await expand("请求队列");
  assert.equal(await js(test("request-output-15") + ".value"), "4");
  assert.equal(await js(test("request-add") + ".disabled"), true);
  assert.equal(await js(test("topology") + ".querySelectorAll('tbody tr').length"), 4);
  assert.equal(await js(test("topology") + ".querySelectorAll('tbody td').length"), 16);
  await run({ [pipeline]: 85_822 });
  await record("HP12 · 四机十六卡六十四位置");
  await view("editor");
  await confirm(test("setup"), "覆盖为最大网格配置");
  const grid = path.join(userData, "grid.llmlab");
  await save(grid);
  const gridBytes = await fs.readFile(grid);
  const gridProject = JSON.parse(gridBytes);
  const gridEvidence = gridProject.hybrid.records[0].expected.find(({ column }) => column === pipeline);
  assert.equal(gridProject.hybrid.setups[0].source.settings.members.length, 16);
  assert.equal(gridProject.hybrid.records[0].source.settings.requests.length, 16);
  assert.equal(gridEvidence.messages, 787_264);
  assert.equal(gridEvidence.deliveredTokens, 64);
  assert(gridBytes.length <= 1024 * 1024);
  await fs.writeFile(path.join(out, "p34-hp12-grid.llmlab"), gridBytes);
  await view("history");
  await click(test("verify"), "复核最大网格");
  await status("复算一致");
  memo.HP12 = {
    long: { end: longEvidence.end, messages: longEvidence.messages, bytes: longBytes.length, firstRenderMs, lastRoundProbeMs, lastRound },
    fast: { end: fastEvidence.end, messages: fastEvidence.messages, bytes: fastBytes.length },
    grid: { end: gridEvidence.end, messages: gridEvidence.messages, bytes: gridBytes.length },
    runCancelled: true,
    verifyCancelled: true,
    retryVerified: true,
    originalPreservedAfterAtomicWriteFailure: true,
  };
}

async function main() {
  assert.equal(process.platform, "win32");
  const userData = mkdtempSync(path.join(os.tmpdir(), "p34-hybrid-ui-"));
  app.setPath("userData", userData);
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
  app.disableHardwareAcceleration();
  await fs.mkdir(out, { recursive: true });

  const evidence = {
    sha: process.env.P34_SHA || process.env.GITHUB_SHA || null,
    rules: ["hybrid-decode-v1", "ring-collective-v1", "direct-link-v1"],
    platform: process.platform,
    osRelease: os.release(),
    electron: process.versions.electron,
    node: process.versions.node,
    pid: process.pid,
    nativeDialogs: false,
    cases: {},
    windows: [],
  };
  let wc;
  try {
    if (realScale) assert(evidence.sha, "Set P34_SHA to the built commit before real-scale verification");
    const win = await start({ offline: true });
    wc = win.webContents;
    wc.debugger.attach("1.3");
    const cdp = (method, params) => wc.debugger.sendCommand(method, params);
    const js = (expression) => wc.executeJavaScript(expression);
    const shot = async (name) => fs.writeFile(path.join(out, "p34-" + name + ".png"), (await wc.capturePage()).toPNG());

    async function wait(expression, label, limit = 16_000) {
      const deadline = Date.now() + limit;
      do {
        const value = await js(expression);
        if (value) return value;
        await delay(24);
      } while (Date.now() < deadline);
      throw new Error(label + "\n" + await js(panel + "?.innerText.slice(-1800) ?? document.body.innerText.slice(-1200)"));
    }

    async function click(control, label = control) {
      await wait(visible(control) + "&&!(" + control + ").disabled", label);
      const point = await js("(() => { const target = " + control + ";" +
        "target.scrollIntoView({block:'center',inline:'nearest'});" +
        "const r=target.getBoundingClientRect(), x=r.left+r.width/2, y=r.top+r.height/2;" +
        "return target.contains(document.elementFromPoint(x,y)) ? {x,y} : null; })()");
      assert(point, "Unobscured control: " + label);
      for (const type of ["mousePressed", "mouseReleased"]) {
        await cdp("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
      }
    }

    async function key(name, modifiers = 0) {
      const codes = { KeyA: 65, Tab: 9, Enter: 13, Space: 32, Escape: 27 };
      const k = name === "KeyA" ? "a" : name === "Space" ? " " : name;
      const info = { key: k, code: name, modifiers, windowsVirtualKeyCode: codes[name], nativeVirtualKeyCode: codes[name] };
      await cdp("Input.dispatchKeyEvent", { type: "rawKeyDown", ...info });
      if (name === "Enter" || name === "Space") {
        const text = name === "Enter" ? "\r" : " ";
        await cdp("Input.dispatchKeyEvent", { type: "char", ...info, text, unmodifiedText: text });
      }
      await cdp("Input.dispatchKeyEvent", { type: "keyUp", ...info });
    }

    async function setChoice(control, value, committed = value) {
      await wait(visible(control), "visible select for " + value);
      await js("(() => { const e=" + control + "; " +
        "if(!Array.from(e.options, o=>o.value).includes(" + JSON.stringify(value) + ")) throw new Error('Option unavailable');" +
        "Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e," + JSON.stringify(value) + ");" +
        "e.dispatchEvent(new Event('change',{bubbles:true})); })()");
      await wait(control + ".value===" + JSON.stringify(committed), "selected " + value);
    }

    async function fill(control, value) {
      await click(control);
      await wait("document.activeElement===(" + control + ")", "input focused");
      await key("KeyA", 2);
      await cdp("Input.insertText", { text: String(value) });
      await wait(control + ".value===" + JSON.stringify(String(value)), "typed " + value + " into " + control);
    }

    async function expand(title) {
      const control = summary(title);
      if (!await js(control + "?.parentElement.open")) await click(control, title);
      await wait(control + ".parentElement.open", title + " expanded");
    }

    const view = (name) => click(test("view-" + name));

    async function choose(example) {
      await view("editor");
      await setChoice(test("example"), example);
    }

    async function run(expected = {}) {
      await click(test("run"), "运行比较");
      await view("results");
      await wait(visible(test("comparison")), "hybrid comparison", 80_000);
      const actual = {};
      for (const [column, end] of Object.entries(expected)) {
        const report = test("column-" + column);
        await wait(visible(report), column + " result");
        const text = await js(report + ".innerText");
        if (end === null) {
          assert.equal(await js(visible(test("last-" + column))), false, column + " could not run");
          assert((await js(report + ".querySelector('.hp-warning')?.textContent") ?? "").trim(), column + " explains its blocker");
        }
        else containsNumber(await js(test("last-" + column) + ".innerText"), end, column + " last delivery");
        actual[column] = text;
      }
      return actual;
    }

    async function confirm(control, label) {
      await click(control, label);
      await wait(visible(test("confirm")), label + " confirmation");
      assert.match(await js(test("confirm") + ".closest('dialog')?.innerText ?? ''"), /\d[\d,]*\s*(?:B|字节)/, "file-size preview");
      await click(test("confirm"), "确认 " + label);
      await wait("!" + visible(test("confirm")), "confirmed " + label);
    }

    async function save(target) {
      // Exercise the real project IPC and atomic write path. The production
      // runner separately exercises actual Win32 Open and Save pickers.
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
      await click(files, "工程");
      await click(showSave, "保存 / 另存为");
      await wait(files + ".getAttribute('aria-busy')==='false'", "project save finished");
    }

    async function windowMatrix() {
      const matrix = realScale ? [[1040, 760, 1]] : [[1380, 900, 1], [1040, 760, 1], [1040, 760, 1.25], [960, 680, 1]];
      for (const [width, height, zoom] of matrix) {
        const target = [width, height];
        let requested = target;
        for (let attempt = 0; attempt < 4; attempt++) {
          win.setSize(...requested);
          await delay(125);
          const actual = win.getSize();
          if (actual.every((value, axis) => Math.abs(value - target[axis]) <= (realScale ? 2 : 0))) break;
          requested = requested.map((value, axis) => value + target[axis] - actual[axis]);
        }
        wc.setZoomFactor(zoom);
        await delay(125);
        const bounds = win.getBounds();
        const actualDip = win.getSize();
        const actualPixels = screen.dipToScreenRect(win, bounds);
        const displayScale = screen.getDisplayMatching(bounds).scaleFactor;
        const forcedScale = app.commandLine.hasSwitch("force-device-scale-factor")
          ? app.commandLine.getSwitchValue("force-device-scale-factor") : null;
        const dpr = await js("window.devicePixelRatio");
        const horizontalOverflow = await js("document.documentElement.scrollWidth>document.documentElement.clientWidth");
        const screenshot = width + "-" + height + "-" + zoom + (realScale ? "-real" : "");
        evidence.windows.push({ targetDip: target, actualDip, actualPixels, displayScale, forcedScale,
          pageZoom: wc.getZoomFactor(), dpr, horizontalOverflow });
        await shot(screenshot);
        assert(actualDip.every((value, axis) => Math.abs(value - target[axis]) <= (realScale ? 2 : 0)), "window DIP");
        assert.equal(horizontalOverflow, false, "root width stays within viewport");
        assert.equal(await js(panel + ".querySelectorAll('[data-testid^=hybrid-column-]').length"), 4);
        assert.equal(forcedScale, realScale ? null : "1");
        assert.equal(dpr, realScale ? 1.25 : zoom);
        assert.equal(wc.getZoomFactor(), zoom);
        if (realScale) assert.equal(displayScale, 1.25);
      }
    }

    win.focus();
    await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
    await click(tools, "实验工具");
    await click(query('[data-testid="toggle-hybrid"]'), "混合并行");
    await wait(visible(panel), "hybrid workbench");
    assert.equal(await js(test("example") + ".value"), "HP03");
    assert.equal(await js(visible(test("comparison"))), false, "opening does not execute a comparison");

    await run({ [serial]: 1304, [pipeline]: 972, "tp-only": 2048, "pp-only": 1291 });
    await windowMatrix();
    if (!realScale) {
      win.setSize(1380, 900);
      await runCases({ js, wait, click, view, choose, run, expand, fill, setChoice, confirm, key, shot,
        save, userData, evidence });
    }
    evidence.pass = true;
    console.log("Phase 34 Windows hybrid smoke PASS", Object.keys(evidence.cases).join(", "));
  } catch (error) {
    evidence.error = error.stack ?? String(error);
    if (wc && !wc.isDestroyed()) {
      await wc.capturePage()
        .then((image) => fs.writeFile(path.join(out, "p34-hybrid-failure.png"), image.toPNG()))
        .catch(() => {});
    }
    throw error;
  } finally {
    await fs.writeFile(path.join(out, realScale ? "p34-real-scale.json" : "p34-hybrid-ui.json"), JSON.stringify(evidence, null, 2));
  }
}

main().then(() => app.exit(0), (error) => {
  console.error(error);
  app.exit(1);
});
