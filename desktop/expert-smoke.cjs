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
const test = (id) => query('[data-testid="expert-' + id + '"]');
const panel = test("panel");
const tools = query('[aria-controls="workbench-tools"]');
const files = query('[aria-controls="workbench-files"]');
const saveAction = "Array.from(document.querySelectorAll('#workbench-files button')).find(b=>b.textContent.trim()==='保存 / 另存为')";
const note = query(".workbench-announcement");
const dirty = query('[data-testid="scheduling-dirty"]');
const visible = (control) => "Boolean((" + control + ")?.checkVisibility({contentVisibilityAuto:true}))";
const summary = (text) => "Array.from(" + panel + ".querySelectorAll('summary')).find(s=>s.checkVisibility()&&s.textContent.trim().startsWith(" +
  JSON.stringify(text) + "))";
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const columns = ["replica", "linear", "round-robin", "manual"];
const linear = "linear";
const stripe = "round-robin";
const out = path.resolve("dist/desktop-smoke");
const realScale = process.argv.includes("--real-scale");

function containsNumber(value, number, label) {
  const digits = String(number).replace(/\B(?=(\d{3})+(?!\d))/g, "[, ]?");
  assert.match(value, new RegExp("(?<![0-9])" + digits + "(?![0-9])"), label);
}

async function holdOpen(target, check) {
  const script = "$ErrorActionPreference='Stop'; " +
    "$handle = [IO.File]::Open($env:P35_LOCK_TARGET, 'Open', 'Read', 'Read'); " +
    "try { [Console]::WriteLine('locked'); [void][Console]::ReadLine() } finally { $handle.Dispose() }";
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    env: { ...process.env, P35_LOCK_TARGET: target },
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

async function main() {
  assert.equal(process.platform, "win32");
  const userData = mkdtempSync(path.join(os.tmpdir(), "p35-expert-ui-"));
  app.setPath("userData", userData);
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
  app.disableHardwareAcceleration();
  await fs.mkdir(out, { recursive: true });

  const evidence = {
    sha: process.env.P35_SHA || process.env.GITHUB_SHA || null,
    rules: ["expert-decode-v1", "expert-exchange-v1"],
    platform: process.platform,
    osRelease: os.release(),
    electron: process.versions.electron,
    node: process.versions.node,
    pid: process.pid,
    mode: realScale ? "real-system-scale" : "unattended",
    cases: {},
    windows: [],
  };
  let wc;
  try {
    if (realScale) assert(evidence.sha, "Set P35_SHA to the built commit and start a new process at Windows 125% scale");
    const win = await start({ offline: true });
    wc = win.webContents;
    wc.debugger.attach("1.3");
    const cdp = (method, params) => wc.debugger.sendCommand(method, params);
    const js = (expression) => wc.executeJavaScript(expression);
    const shot = async (name) => fs.writeFile(path.join(out, "p35-" + (realScale ? "real-" : "") + name + ".png"),
      (await wc.capturePage()).toPNG());

    async function wait(expression, label, limit = 16_000) {
      const deadline = Date.now() + limit;
      do {
        const value = await js(expression);
        if (value) return value;
        await delay(24);
      } while (Date.now() < deadline);
      throw new Error(label + "\n" + await js(panel + "?.innerText.slice(-2200) ?? document.body.innerText.slice(-1200)"));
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
      await js("(() => { const e=" + control + "; e.scrollIntoView({block:'center',inline:'nearest'});" +
        "if(!Array.from(e.options, o=>o.value).includes(" + JSON.stringify(value) + ")) throw new Error('Option unavailable: '+e.outerHTML);" +
        "Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e," + JSON.stringify(value) + ");" +
        "e.dispatchEvent(new Event('change',{bubbles:true})); })()");
      if (committed !== null) await wait(control + ".value===" + JSON.stringify(committed), "selected " + value);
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
    const text = (id) => js(test(id) + "?.innerText ?? ''");
    const status = (message) => wait(test("status") + "?.textContent.includes(" + JSON.stringify(message) + ")", message);

    async function choose(example) {
      await view("editor");
      await setChoice(test("example"), example);
      await click(test("example-preview"), "预览 " + example);
      await wait(visible(test("confirm")), example + " source preview");
      await click(test("confirm"), "加载 " + example);
      await wait(test("example") + ".value===" + JSON.stringify(example), example + " selected");
      assert.equal(await js(visible(test("comparison"))), false, "selecting source does not start a comparison");
    }

    async function run(expected = {}) {
      await click(test("run"), "运行对照");
      await wait(visible(test("comparison")), "Expert comparison", 120_000);
      const actual = {};
      for (const [column, end] of Object.entries(expected)) {
        const report = test("column-" + column);
        await wait(visible(report), column + " result");
        const reportText = await js(report + ".innerText");
        if (end === null) {
          const completion = await text("last-" + column);
          assert(completion === "" || /^—/.test(completion), column + " did not deliver an entire batch");
        } else {
          containsNumber(await text("last-" + column), end, column + " last delivery");
        }
        actual[column] = reportText;
      }
      return actual;
    }

    async function inspect(column) {
      await click(test("select-" + column), "观察 " + column);
      await wait("Boolean(" + test("step") + ")", column + " clock");
    }

    async function jump(step) {
      const startTime = performance.now();
      await fill(test("step"), step);
      await click(test("jump"), "跳到 " + step);
      const current = await text("current-step");
      containsNumber(current.split("/")[0], step, "selected logical step");
      return performance.now() - startTime;
    }

    async function cancel(kind) {
      await click(test("stop"), "取消" + kind);
      await status(kind === "计算" ? "已取消计算" : "已取消复算");
      assert.equal(await js(visible(test("stop"))), false, "no pending job after cancel");
    }

    async function confirm(control, label) {
      await click(control, label);
      await wait(visible(test("confirm")), label + " confirmation");
      assert.match(await js(test("confirm") + ".closest('dialog')?.innerText ?? ''"), /\d[\d,]*\s*(?:B|字节)/, "file-size preview");
      await click(test("confirm"), "确认 " + label);
      await wait("!" + visible(test("confirm")), "confirmed " + label);
    }

    async function archive(name) {
      await fill(test("record-name"), name);
      await confirm(test("record"), "收录完整比较");
      await status("已收录");
    }

    async function save(target) {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
      if (await js("document.getElementById('workbench-files').hidden")) await click(files, "工程");
      await click(saveAction, "保存 / 另存为");
      await wait(files + ".getAttribute('aria-busy')==='false'", "project save finished");
    }

    async function readArchive(target, column, delivery, counts) {
      const bytes = await fs.readFile(target);
      const project = JSON.parse(bytes);
      assert.equal(project.schemaVersion, 15);
      assert.equal(project.expert.setups.length, 1);
      assert.equal(project.expert.records.length, 1);
      const recorded = project.expert.records[0].expected.find((entry) => entry.column === column);
      assert.equal(recorded.lastDelivery, delivery);
      for (const [name, expected] of Object.entries(counts)) assert.equal(recorded[name], expected, name);
      assert(bytes.length <= 1024 * 1024);
      await fs.writeFile(path.join(out, "p35-" + path.basename(target)), bytes);
      return { bytes: bytes.length, step: recorded.lastDelivery, packets: recorded.messages,
        tickets: recorded.choices, crossNodeBytes: recorded.remote };
    }

    async function resize(width, height, zoom) {
      const target = [width, height];
      let requested = target;
      const tolerance = realScale ? 2 : 0;
      for (let attempt = 0; attempt < 4; attempt++) {
        win.setSize(...requested);
        await delay(125);
        const actual = win.getSize();
        if (actual.every((value, axis) => Math.abs(value - target[axis]) <= tolerance)) break;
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
      const rootOverflow = await js("document.documentElement.scrollWidth>document.documentElement.clientWidth");
      const measurement = { targetDip: target, actualDip, actualPixels, displayScale, forcedScale,
        pageZoom: wc.getZoomFactor(), dpr, rootOverflow };
      evidence.windows.push(measurement);
      assert(actualDip.every((value, axis) => Math.abs(value - target[axis]) <= tolerance), "window DIP");
      assert.equal(rootOverflow, false, "root width stays within viewport");
      assert.equal(forcedScale, realScale ? null : "1");
      assert.equal(dpr, realScale ? 1.25 : zoom);
      assert.equal(wc.getZoomFactor(), zoom);
      if (realScale) assert.equal(displayScale, 1.25, "run after manually applying Windows 125% display scale");
      return measurement;
    }

    async function contention() {
      await choose("EP06");
      const comparison = await run({ [linear]: 1056 });
      await inspect(linear);
      await jump(13);
      await click(test("phase-dispatch"), "分发方向");
      const direction = test("direction");
      const directionKey = await js("Array.from(" + direction + ".options).find(o=>/^N0\\s*→\\s*N1$/.test(o.textContent.trim()))?.value");
      assert(directionKey, "N0 → N1 physical direction is available");
      await setChoice(direction, directionKey);
      const messages = test("messages");
      const waits = await js("Array.from(" + messages + ".querySelectorAll('tbody tr'),row=>parseInt(row.cells[2].innerText,10))");
      assert.deepEqual(waits, [0, 3, 6, 9]);
      const fourth = messages + "?.querySelector('tbody tr:last-child th button')";
      await click(fourth, "展开第 4 个同向分发包");
      const traffic = await text("messages");
      assert.match(traffic, /B · 位置 1 · 第 1 层 · 选择 2/);
      assert.match(traffic, /前驱 #/);
      await shot("ep06-contention");
      evidence.cases.EP06 = { comparison: comparison[linear], step: 13, waits, traffic };
    }

    async function gridLayout(width, height, zoom) {
      const size = width + "-" + height + "-" + zoom;
      const measurement = await resize(width, height, zoom);
      await view("results");
      const comparison = test("comparison");
      assert.equal(await js(comparison + ".querySelectorAll('[data-testid^=expert-column-]').length"), 4);
      await inspect(stripe);
      await jump(2);
      const matrix = test("matrix");
      assert.deepEqual(await js("[(" + matrix + ").querySelectorAll('tbody tr:not(:last-child)').length,(" +
        matrix + ").querySelectorAll('tbody tr:not(:last-child) td:not(:last-child)').length]"), [8, 64]);
      await js(matrix + ".querySelector('tbody tr:nth-child(8) td:nth-child(9)').scrollIntoView({block:'center',inline:'nearest'})");
      await shot(size + "-matrix");
      await view("editor");
      await expand("专家放置");
      const lastExpert = test("manual-63");
      const lastRequest = test("request-15-output");
      assert.equal(await js(lastExpert + ".value"), "7");
      await js(lastExpert + ".scrollIntoView({block:'center',inline:'nearest'})");
      await shot(size + "-last-expert");
      await expand("请求归属");
      const requestSection = lastRequest + "?.closest('details')?.querySelector(':scope > summary')";
      if (!await js(requestSection + "?.parentElement.open")) await click(requestSection, "最后一行请求");
      await click(lastRequest, "最后一行请求的输出位置");
      assert.equal(await js(lastRequest + ".value"), "4");
      assert.equal(await js("document.activeElement===(" + lastRequest + ")"), true);
      assert.equal(await js("document.documentElement.scrollWidth>document.documentElement.clientWidth"), false);
      measurement.visibleRows = { matrix: 8, experts: 64, requests: 16, columns: 4 };
      await shot(size + "-editor-end");
    }

    async function standardCases() {
      const guarded = path.join(userData, "expert-guarded.llmlab");
      await save(guarded);
      const original = await fs.readFile(guarded);
      assert.equal(Object.hasOwn(JSON.parse(original), "expert"), false);
      await click(test("from-blank"), "预览空白节点");
      await wait(visible(test("confirm")), "blank-source preview");
      await key("Escape");
      await wait("!" + visible(test("confirm")), "source copy cancelled");
      assert.equal(await js(test("example") + ".value"), "EP03");

      evidence.cases.EP03 = await run({ replica: 576, linear: 1536, "round-robin": 896, manual: 1536 });
      for (const column of [linear, stripe]) containsNumber(evidence.cases.EP03[column], 2_097_152, "equal cross-node bytes");
      await inspect(linear);
      await jump(4);
      const matrix = await text("matrix");
      assert.match(matrix, /4/);
      await js(test("matrix") + ".scrollIntoView({block:'center'})");
      await shot("ep03-matrix");
      await setChoice(test("request"), "C");
      await click(test("locate"), "请求 C 第 1 层分发");
      await click(test("message-0"), "展开连续放置的跨机包");
      const packet = await text("messages");
      for (const id of ["C", "D"]) for (const pick of [1,2])
        assert(packet.includes(id + " · 位置 1 · 第 1 层 · 选择 " + pick));
      await click(test("messages") + ".querySelectorAll('th .ep-stack button')[1]", "反查 C 的第二份选择");
      const selected = await text("inverse");
      assert.match(selected, /C · 位置 1 · 第 1 层/);
      assert.match(selected, /E1 · 4,000/);
      await setChoice(test("alignment"), "coordinate");
      await inspect(stripe);
      assert.match(await text("inverse"), /R1 → R1 · 本地/);
      evidence.cases.EP03.trace = { packet, selected };
      await fill(test("step"), "999999");
      await click(test("jump"), "拒绝越界步");
      assert.equal(await js(test("current-step") + ".dataset.step"), "4");
      await jump(3);
      assert.equal(await js(visible(test("matrix"))), false, "no premature dispatch");

      await view("editor");
      await expand("物理卡顺序");
      await fill(test("card-0-multiplier"), 2);
      evidence.cases.EP03.slowR0 = await run({ "round-robin": 1472 });
      await view("editor");
      await fill(test("card-0-multiplier"), 1);
      await setChoice(test("model"), "lab:moe-mla-4b", null);
      await click(test("edit-cancel"), "取消切换 MLA");
      assert.equal(await js(test("model") + ".value"), "lab:moe-gqa-4b");
      await setChoice(test("model"), "lab:moe-mla-4b", null);
      await click(test("edit-confirm"), "将当前草稿绑定至 MLA");
      assert.equal(await js(test("model") + ".value"), "lab:moe-mla-4b");
      evidence.cases.EP01 = await run({linear:1536, "round-robin":896});
      await inspect(linear);
      await expand("显存账单与试放");
      containsNumber(await text("resources"), 36_864, "MLA KV bytes per slot");
      containsNumber(await text("resources"), 172_032, "MLA request bytes");
      await shot("ep01-mla-ledger");

      await choose("EP02");
      evidence.cases.EP02 = { original: await run({ linear: 288, "round-robin": 384, manual: 608 }) };
      await inspect("manual");
      await jump(2);
      containsNumber(await text("messages"), 16_384, "two selections aggregated into one packet");
      await view("editor");
      await expand("物理卡顺序");
      const r0 = test("card-0-select");
      const r1 = test("card-1-select");
      const physical = await js("[" + r0 + ".value," + r1 + ".value]");
      await click(test("card-0-down"), "交换两台主机的 Rank");
      assert.equal(await js(r0 + ".value"), physical[1]);
      assert.equal(await js(r1 + ".value"), physical[0], "cards swapped across two different hosts");
      evidence.cases.EP02.swapped = await run({ linear: 608, manual: 288 });
      await view("editor");
      await expand("专家放置");
      await setChoice(test("manual-0"), "0");
      evidence.cases.EP02.movedExpert = await run({ manual: 384 });

      await choose("EP08");
      evidence.cases.EP08 = { original: await run({ linear: 22 }) };
      await view("editor");
      await expand("请求归属");
      await expand("A ·");
      await setChoice(test("request-0-override-layer"), "3");
      await click(test("override-add"), "添加 A/1/3 覆盖");
      await fill(test("request-0-override-expert-0"), "0");
      await fill(test("request-0-override-expert-1"), "1");
      evidence.cases.EP08.overridden = await run({ linear: 21 });

      await choose("EP04");
      evidence.cases.EP04 = { original: await run({ replica: 576, linear: 576, "round-robin": 896, manual: 1152 }) };
      await view("editor");
      await expand("有向链路");
      await click(test("link-1-enabled"), "禁用 N1 → N0");
      assert.equal(await js(test("link-1-enabled") + ".checked"), false);
      evidence.cases.EP04.disabled = await run({ replica: 576, linear: 576, "round-robin": null, manual: null });
      for (const column of [stripe, "manual"]) {
        await click(test("select-" + column), "查看受阻列");
        await expand("显存账单与试放");
        assert.match(await text("blockers"), /N1.*N0/s);
      }
      await choose("EP04-return-missing");
      const returnMissing = await run({ linear: 288, "round-robin": null });
      await click(test("select-" + stripe), "检查缺失的返回方向");
      await expand("显存账单与试放");
      assert.match(await text("blockers"), /回送|combine/i);
      evidence.cases.EP04.returnMissing = returnMissing;
      await click(test("record"), "受阻列仍可预览收录");
      await wait(visible(test("confirm")), "archive preview for blocked column");
      await click(test("cancel"), "取消收录");
      await wait("!" + visible(test("confirm")), "blocked preview dismissed");

      await choose("EP05");
      evidence.cases.EP05 = { blocked: await run({ linear: null }) };
      await view("editor");
      await expand("虚拟节点");
      const pressure = query('[data-testid^="expert-node-N1-"][data-testid*="-pressure-"]');
      const pressureSection = pressure + "?.closest('details').parentElement.closest('details')";
      if (!await js(pressureSection + "?.open")) {
        await click(pressureSection + "?.querySelector(':scope > summary')", "展开 N1 资源");
      }
      await expand("外部占用与压力");
      const previous = Number(await js(pressure + ".value"));
      assert.equal(previous, 3_789_869_057);
      await fill(pressure, previous - 1);
      evidence.cases.EP05.residentAtExactFit = await run({ linear: 288 });
      for (const [example, step] of [["EP05-rejected", null], ["EP05-exact-one", 288], ["EP05-wait", 576], ["EP05-exact-two", 576]]) {
        await choose(example);
        evidence.cases.EP05[example] = await run({ linear: step });
      }

      await contention();
      await view("editor");
      await expand("有向链路");
      const outbound = test("link-4-bandwidth");
      assert.equal(await js(outbound + ".closest('.expert-line').querySelector('strong').textContent"), "N0 → N1");
      await fill(outbound, 2048);
      evidence.cases.EP06.asymmetric = await run({ linear: 1568 });
      await choose("EP07");
      evidence.cases.EP07 = await run({ linear: 1152 });
      await inspect(linear);
      await jump(864);
      await shot("ep07-round-boundary");
      for (const [example, step, transferred] of [
        ["EP09", 7, 24_576], ["EP09-at-14", 14, 65_536], ["EP09-at-25", 25, 90_112],
      ]) {
        await choose(example);
        const result = await run({ linear: null });
        containsNumber(result[linear], transferred, "partially transferred bytes at " + step);
        await inspect(linear);
        await jump(step);
        if (step === 7) await shot("ep09-interrupted-packet");
        evidence.cases[example] = result;
      }

      for (const [step, end, counts] of [[1055, null, "0 / 4 / 0"], [1056, 1056, "4 / 0 / 0"]]) {
        const example = "EP09-at-" + step;
        await choose(example);
        const result = await run({ linear: end });
        assert(result.linear.includes(counts), "completion before simultaneous failure at " + step);
        evidence.cases[example] = result;
      }

      await choose("EP10");
      await run({manual:608});
      await inspect("manual");
      await jump(18);
      const example = await text("toy-merge");
      assert.match(example,/20 × 6000.*10 × 4000.*= 16/);
      evidence.cases.EP10 = { example };
      await view("editor");
      await expand("请求归属");
      await expand("A ·");
      const pick = test("request-0-expert-0");
      await fill(pick, 8);
      await click(test("run"), "拒绝越界专家编号");
      await status("无法完成比较");
      await wait(pick + ".getAttribute('aria-invalid')==='true'", "invalid expert ID identified");
      await fill(pick, 0);
      await click(test("run"), "拒绝重复专家");
      await status("无法完成比较");
      assert.match(await text("panel"), /专家编号重复/);
      await fill(pick, 1);
      await view("results");
      assert.equal(await js(visible(test("record"))), false, "invalid script cleared the previous comparison");
      await run({ manual: 608 });
      evidence.cases.EP10.invalidScriptRecovered = true;
      await choose("EP12");
      await click(test("run"), "启动后返回工作区");
      await wait(visible(test("stop")), "pending before leaving");
      await click(test("close"), "离开运行中的工作台");
      await wait("!" + visible(panel), "hidden expert workbench");
      await click(tools, "重新打开实验工具");
      await click(query('[data-testid="toggle-expert"]'), "重新进入专家并行");
      await wait(visible(panel), "reopened expert workbench");
      await status("已取消计算");
      assert.equal(await js(visible(test("stop"))), false);
      assert.equal(await js(test("example") + ".value"), "EP12");
      await view("results");
      assert.equal(await js(visible(test("record"))), false, "leaving discards the pending comparison");
      await click(test("run"), "启动长时钟");
      await cancel("计算");
      await view("results");
      assert.equal(await js(visible(test("record"))), false, "cancelled run cannot be archived");
      const runStart = performance.now();
      await run({ linear: 17_180_381_184 });
      const firstRenderMs = performance.now() - runStart;
      await inspect(linear);
      await jump(2 ** 32);
      const lastPacketProbeMs = await jump(17_180_381_175);
      await click(test("phase-combine"), "查看末次回送包");
      const lastPacket = await text("messages");
      containsNumber(lastPacket, 4_194_303, "last transfer is one byte short");
      containsNumber(lastPacket, 4_194_304, "maximum aggregate packet");
      await jump(17_180_381_183);
      await jump(17_180_381_184);
      await shot("ep12-last-delivery");
      await archive("EP12 · 最大聚合包与长时钟");
      await view("editor");
      await confirm(test("setup"), "保留长时钟配置");
      await wait("Boolean(" + dirty + ")", "Expert archive marked project dirty");
      await holdOpen(guarded, async () => {
        await save(guarded);
        await wait(note + ".textContent.includes('The previous file was not replaced.')", "atomic save refused locked target");
        assert.deepEqual(await fs.readFile(guarded), original);
        assert.equal(await js("Boolean(" + dirty + ")"), true);
        assert.equal((await fs.readdir(userData)).some((name) => name.startsWith(".llmlab-") && name.endsWith(".tmp")), false);
        await shot("guarded-save-failed");
      });
      const slowPath = path.join(userData, "ep12-long.llmlab");
      await save(slowPath);
      await wait("!" + dirty, "successful save cleared dirty state");
      const slow = await readArchive(slowPath, linear, 17_180_381_184,
        { messages: 4096, remote: 17_179_869_184, choices: 65_536 });
      evidence.cases.EP12 = { slow, firstRenderMs, lastPacketProbeMs, lastPacket, cancelledOnClose: true, runCancelled: true, lockedFilePreserved: true };

      await view("history");
      await click(test("verify"), "启动独立复算");
      await cancel("复算");
      assert.equal(await js(panel + ".querySelector('.tp-entry strong[role=status]').innerText"), "未复核");
      await click(test("verify"), "重新复算");
      await wait(panel + ".querySelector('.tp-entry strong[role=status]')?.textContent==='复算一致'", "long-clock replay", 120_000);
      await confirm(test("delete-record"), "删除已保存的长时钟记录");
      evidence.cases.EP12.replayCancelledAndRetried = true;

      await choose("EP12-fast");
      const fastStart = performance.now();
      await run({ linear: 4_706_304 });
      const fastRenderMs = performance.now() - fastStart;
      await inspect(linear);
      const fastProbeMs = await jump(4_706_295);
      await archive("EP12 · 同等工作量与快链路");
      await view("editor");
      await confirm(test("setup"), "保留快链路配置");
      const fastPath = path.join(userData, "ep12-fast.llmlab");
      await save(fastPath);
      evidence.cases.EP12.fast = await readArchive(fastPath, linear, 4_706_304,
        { messages: slow.packets, remote: slow.crossNodeBytes, choices: slow.tickets });
      evidence.cases.EP12.fastRenderMs = fastRenderMs;
      evidence.cases.EP12.fastProbeMs = fastProbeMs;
      await view("history");
      await confirm(test("delete-record"), "删除已保存的快链路记录");
    }

    async function maximumGrid() {
      await choose("EP12-grid");
      await run();
      for (const [width, height, zoom] of realScale ? [[1040, 760, 1]] : [
        [1380, 900, 1], [1040, 760, 1], [1040, 760, 1.25], [960, 680, 1],
      ]) {
        await gridLayout(width, height, zoom);
      }
      if (realScale) return;
      await expand("请求归属");
      await expand("R1 ·");
      await setChoice(test("request-0-override-layer"), "17");
      assert.equal(await js(test("override-add") + ".disabled"), true, "limit is exactly 256 overrides");
      await fill(test("request-15-output"), 3);
      await fill(test("request-15-output"), 4);
      await expand("专家放置");
      await setChoice(test("manual-63"), "6");
      await setChoice(test("manual-63"), "7");
      const gridStart = performance.now();
      await run();
      await inspect(stripe);
      const gridClock = await text("last-" + stripe);
      const gridEnd = Number(gridClock.replace(/[^0-9]/g, ""));
      assert.equal(gridEnd, 79_872);
      const gridRenderMs = performance.now() - gridStart;
      const gridProbeMs = await jump(gridEnd - 1);
      await archive("EP12 · 八卡、十六行和 256 处覆盖");
      await view("editor");
      await confirm(test("setup"), "保留最大编辑配置");
      const gridPath = path.join(userData, "ep12-grid.llmlab");
      await save(gridPath);
      const grid = await readArchive(gridPath, stripe, gridEnd,
        { messages: 131_072, remote: 939_524_096, sent: 1_073_741_824, choices: 65_536 });
      const project = JSON.parse(await fs.readFile(gridPath, "utf8"));
      const settings = project.expert.setups[0].source.settings;
      assert.equal(settings.members.length, 8);
      assert.equal(settings.requests.length, 16);
      assert.equal(settings.manual.length, 64);
      assert.equal(settings.overrides.length, 256);
      await view("history");
      await click(test("verify"), "复核最大规模");
      await wait(panel + ".querySelector('.tp-entry strong[role=status]')?.textContent==='复算一致'", "maximum-scale replay", 120_000);
      evidence.cases.EP12.grid = { ...grid, gridRenderMs, gridProbeMs };
      await view("editor");
      // Delay only the picker result so a real pending preview spans project replacement.
      const selected = Promise.withResolvers();
      dialog.showOpenDialog = () => selected.promise;
      await click(files, "工程");
      await click("Array.from(document.querySelectorAll('#workbench-files button')).find(b=>b.textContent.trim()==='打开')", "打开原始工程");
      await wait(files + ".getAttribute('aria-busy')==='true'", "open pending");
      await setChoice(test("example"), "EP03");
      await click(test("example-preview"), "打开期间预览样例");
      await wait(visible(test("confirm")), "preview before replacement");
      selected.resolve({ canceled: false, filePaths: [path.join(userData, "expert-guarded.llmlab")] });
      await wait("!" + visible(panel) + "&&" + files + ".getAttribute('aria-busy')==='false'", "project replaced");
      await click(tools);
      await click(query('[data-testid="toggle-expert"]'));
      await wait(visible(panel), "editor in original project");
      assert.equal(await js(visible(test("confirm"))), false, "old approval cannot cross projects");
      assert.equal(await js(visible(test("restore"))), false, "saved expert setup belongs only to the grid project");
      assert.equal(await js(test("example") + ".value"), "EP03");
      await choose("EP12");
      await click(test("run"));
      await wait(visible(test("stop")), "pending run in scene A");
      await click("Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='冻结 A 并复制 B')", "切换到 B");
      await wait("!" + visible(panel) + "&&" + query('[data-testid="scenario-active"]') + ".textContent.startsWith('B')", "scene B active");
      await click(tools);
      await click(query('[data-testid="toggle-expert"]'));
      await wait(visible(panel), "fresh B editor");
      assert.equal(await js(test("example") + ".value"), "EP03");
      await run({ linear: 1536, "round-robin": 896 });
      assert.equal(await js("Boolean(" + dirty + ")"), false, "neither the stale preview nor the previous run modified history");
      evidence.session = { previewInvalidatedOnOpen: true, pendingRunIsolatedOnSceneChange: true };
    }

    win.focus();
    await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
    if (realScale) {
      assert.equal(app.commandLine.hasSwitch("force-device-scale-factor"), false);
      assert.equal(screen.getDisplayMatching(win.getBounds()).scaleFactor, 1.25,
        "run after manually applying Windows 125% display scale");
    }
    await click(tools, "实验工具");
    await click(query('[data-testid="toggle-expert"]'), "专家并行");
    await wait(visible(panel), "Expert workbench");
    assert.equal(await js(test("example") + ".value"), "EP03");
    assert.equal(await js(visible(test("comparison"))), false, "opening does not run a comparison");

    if (realScale) {
      await resize(1040, 760, 1);
      await contention();
    } else {
      await standardCases();
    }
    await maximumGrid();
    evidence.pass = true;
    console.log("Phase 35 Windows Expert smoke PASS", Object.keys(evidence.cases).join(", "));
  } catch (error) {
    evidence.error = error.stack ?? String(error);
    if (wc && !wc.isDestroyed()) {
      await wc.capturePage()
        .then((image) => fs.writeFile(path.join(out, "p35-" + (realScale ? "real" : "expert") + "-failure.png"), image.toPNG()))
        .catch(() => {});
    }
    throw error;
  } finally {
    await fs.writeFile(path.join(out, realScale ? "p35-real-scale.json" : "p35-expert-ui.json"), JSON.stringify(evidence, null, 2));
  }
}

main().then(() => app.exit(0), (error) => {
  console.error(error);
  app.exit(1);
});
