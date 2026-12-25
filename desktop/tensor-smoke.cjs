const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { mkdtempSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { app, dialog, screen } = require("electron");
const { start } = require("./main.cjs");

const panelSelector = '[data-testid="tensor-panel"]';
const query = (selector) => "document.querySelector(" + JSON.stringify(selector) + ")";
const test = (id) => query('[data-testid="tensor-' + id + '"]');
const panel = query(panelSelector);
const tools = query('[aria-controls="workbench-tools"]');
const files = query('[aria-controls="workbench-files"]');
const byText = (label) => "Array.from(document.querySelectorAll('button')).find(b=>!b.disabled&&b.getClientRects().length&&b.textContent.trim()===" + JSON.stringify(label) + ")";
const detail = (id) => query('[data-testid="tp-' + id + '"]');
const results = panel + ".querySelectorAll('[data-testid^=tp-comparison-]')";
const reportedEnd = (degree) => detail("end-" + degree) + "?.dataset.step";
const fact = (degree, label) => "Array.from(" + detail("comparison-" + degree) +
  ".querySelectorAll('dt')).find(dt=>dt.textContent===" + JSON.stringify(label) + ")?.nextElementSibling?.textContent";
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const formatPattern = (number) => String(number).replace(/\B(?=(\d{3})+(?!\d))/g, "[, ]?");

async function main() {
  assert.equal(process.platform, "win32");
  const realScale = process.argv.includes("--p33-real-scale");
  const out = path.resolve("dist/desktop-smoke");
  const userData = mkdtempSync(path.join(os.tmpdir(), "p33-tensor-ui-"));
  const evidence = {
    sha: process.env.P33_SHA || process.env.GITHUB_SHA || null,
    platform: process.platform,
    osRelease: os.release(),
    electron: process.versions.electron,
    pid: process.pid,
    nativeDialogs: false,
    osImeTested: false,
    cases: [],
    windows: [],
  };
  app.setPath("userData", userData);
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
  app.disableHardwareAcceleration();
  await fs.mkdir(out, { recursive: true });

  try {
    const win = await start({ offline: true });
    const wc = win.webContents;
    wc.debugger.attach("1.3");
    const cdp = (method, params) => wc.debugger.sendCommand(method, params);
    const js = (expression) => wc.executeJavaScript(expression);

    async function wait(expression, label = expression, limit = 12000) {
      const deadline = Date.now() + limit;
      do {
        const value = await js(expression);
        if (value) return value;
        await pause(30);
      } while (Date.now() < deadline);
      throw new Error("Timeout: " + label + "\n" + await js(panel + "?.innerText.slice(-2200)??document.body.innerText.slice(-900)"));
    }

    async function pointer(expression, label = expression) {
      await wait("Boolean((" + expression + ")?.getClientRects().length&&!(" + expression + ").disabled)", label);
      const point = await js(`(() => {
        const target = ${expression};
        target.scrollIntoView({ block: "center", inline: "nearest" });
        const { left, top, width, height } = target.getBoundingClientRect();
        const x = left + width / 2, y = top + height / 2;
        const hit = document.elementFromPoint(x, y);
        return { x, y, covered: !target.contains(hit), hit: hit?.outerHTML.slice(0, 240) };
      })()`);
      assert(!point.covered, "Pointer target is visible and unobscured: " + label + " — " + point.hit);
      for (const type of ["mousePressed", "mouseReleased"]) {
        await cdp("Input.dispatchMouseEvent", { type, x: point.x, y: point.y, button: "left", clickCount: 1 });
      }
    }

    async function select(expression, value, committed = value) {
      await wait("Boolean((" + expression + ")?.getClientRects().length)");
      // Chromium's native select menu cannot be driven as a DOM overlay. Send
      // the change through the visible control and exercise keyboard selection
      // separately in the production-entry check.
      await js(`(() => {
        const select = ${expression};
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(select, ${JSON.stringify(value)});
        select.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      await wait(expression + ".value===" + JSON.stringify(committed), "selected " + value);
    }

    async function fill(expression, value) {
      await pointer(expression);
      await wait("document.activeElement===(" + expression + ")", "input focused: " + expression);
      const key = { key: "a", code: "KeyA", modifiers: 2, windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65 };
      await cdp("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
      await cdp("Input.dispatchKeyEvent", { type: "keyUp", ...key });
      await wait(`(() => {
        const input = ${expression};
        return input.selectionStart === 0 && input.selectionEnd === input.value.length;
      })()`, "input contents selected: " + expression);
      await cdp("Input.insertText", { text: String(value) });
      await wait(expression + ".value===" + JSON.stringify(String(value)), "typed " + value + " into " + expression + "; actual " + await js(expression + ".value"));
    }

    const summary = (label) => "Array.from(" + panel + ".querySelectorAll('summary')).find(element=>element.textContent.trim().startsWith(" + JSON.stringify(label) + "))";
    async function expand(expression, label = expression) {
      await wait("Boolean((" + expression + ")?.getClientRects().length)", label);
      if (!await js("(" + expression + ").parentElement.open")) await pointer(expression, label);
    }

    async function jump(step) {
      await fill(detail("step"), step);
      await pointer(detail("jump"), "jump to logical step " + step);
    }

    const view = (name) => pointer(test("view-" + name), name + " view");
    async function choose(example) {
      await view("editor");
      await select(test("example"), example);
    }

    async function compare(expectedColumns) {
      await pointer(test("run"), "run comparison");
      await view("results");
      await wait(results + ".length===" + expectedColumns, expectedColumns + " comparison columns");
      return js("Array.from(" + results + ", column=>column.innerText)");
    }

    function includesNumber(value, number, label) {
      assert.match(value, new RegExp("(?<![0-9])" + formatPattern(number) + "(?![0-9])"), label);
    }

    async function save(target) {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
      await pointer(files, "工程");
      await pointer(byText("保存 / 另存为"), "保存 / 另存为");
      await wait(files + ".getAttribute('aria-busy')==='false'", "save completed");
    }

    await wait("Boolean(" + tools + ")", "experiment tools entry");
    win.focus();
    await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
    await pointer(tools, "实验工具");
    await pointer(query('[data-testid="toggle-tensor"]'), "张量并行");
    await wait(panel + "?.getClientRects().length", "tensor workbench");

    await choose("TP01");
    await compare(3);
    await pointer(detail("view-2"), "TP01 two-card details");
    const matrixText = await js(detail("geometry") + ".innerText");
    for (const number of [3959422976, 40577024]) includesNumber(matrixText, number, "TP01 parameter budgets");
    assert.match(await js(detail("head-ranges") + ".innerText"), /查询头 \[0, 16\).*KV 头 \[0, 4\).*前馈通道 \[0, 3,328\)/);
    assert.match(await js(detail("matrix-Wq") + ".innerText"), /每卡 4,096 × 2,048/);
    assert.match(await js(detail("matrix-Wo") + ".innerText"), /每卡 2,048 × 4,096/);
    await select(detail("matrix-part"), "ffn");
    assert.match(await js(detail("matrix-Wdown") + ".innerText"), /每卡 3,328 × 4,096/);
    includesNumber(await js(detail("bill-rank-0") + ".innerText"), 4040577024, "TP01 per-card weight");
    evidence.cases.push({ id: "TP01", split: 3959422976, replicated: 40577024, rankWeight: 4040577024 });

    await choose("TP02");
    await pointer(test("demo"), "集合通信演示");
    await pointer(test("next"), "first collective round");
    await pointer(test("prev"), "rewind collective");
    await pointer(test("next"), "replay first collective round");
    await pointer(test("next"), "complete two-rank collective");
    const demo = await wait(test("demo-output") + "?.innerText", "collective demo output");
    assert.match(demo, /直接计算核对一致/);
    assert.match(demo, /Rank 0\s*\[11, 22, 33, 44\]/);
    assert.match(demo, /Rank 1\s*\[11, 22, 33, 44\]/);
    const operation = query('[aria-label="集合操作"]');
    await select(operation, "all-gather");
    await pointer(test("next"), "rank-ordered All-Gather");
    const gather = await wait(test("demo-output") + "?.innerText", "All-Gather output");
    assert.match(gather, /Rank 0\s*\[1, 2, 10, 12\]/);
    assert.match(gather, /Rank 1\s*\[1, 2, 10, 12\]/);
    await select(operation, "all-reduce");
    await pointer(byText("四卡编辑"), "four-rank short vector");
    for (let round = 0; round < 6; round++) await pointer(test("next"), "four-rank round " + (round + 1));
    const four = await wait(test("demo-output") + "?.innerText", "four-rank All-Reduce");
    assert.equal(four.match(/Rank [0-3]\s*\[28, 32, 36, 40\]/g)?.length, 4);
    evidence.cases.push({ id: "TP02", demo, gather, four });

    await choose("TP03");
    await compare(3);
    for (const [degree, end, communication] of [[1, "1024", "0%"], [2, "640", "20%"], [4, "640", "60%"]]) {
      assert.equal(await js(reportedEnd(degree)), end);
      assert.equal(await js(fact(degree, "通信占比")), communication);
    }
    await pointer(detail("view-2"), "inspect TP03 two-card timeline");
    await jump(8);
    assert.equal(await js(detail("round-detail") + ".dataset.start"), "8");
    await jump(9);
    assert.equal(await js(detail("round-detail") + ".dataset.start"), "9");
    await jump(10);
    assert.match(await js(detail("observed-step") + ".innerText"), /门控前馈/);
    evidence.cases.push({ id: "TP03", end: [1024, 640, 640], visited: [8, 9, 10] });

    await choose("TP04");
    await compare(2);
    assert.equal(await js(reportedEnd(2)), "1152");
    assert.equal(await js(fact(2, "组计算 / 集合通信")), "1,024 步 / 128 步");
    await view("editor");
    await fill(test("member-multiplier-1"), 1);
    await expand(summary("有向互连与候选环"), "edit directed links");
    await fill(test("link-bandwidth-0"), 1024);
    await fill(test("link-latency-0"), 1);
    await compare(2);
    assert.equal(await js(reportedEnd(2)), "1152");
    assert.equal(await js(fact(2, "组计算 / 集合通信")), "512 步 / 640 步");
    evidence.cases.push({
      id: "TP04", end: 1152,
      slowMember: { compute: 1024, communication: 128 },
      slowDirection: { compute: 512, communication: 640 },
    });

    await choose("TP05");
    await compare(3);
    assert.equal(await js(reportedEnd(4)), "1792");
    assert.equal(await js(fact(4, "全组已发 / 跨机")), "3,145,728 B / 3,145,728 B");
    await pointer(detail("view-4"), "TP05 four-rank topology");
    await expand(detail("topology") + "?.querySelector('summary')", "physical topology");
    await pointer(detail("direction-0"), "H1 to H2 direction");
    const direction = await js(detail("direction-0") + ".closest('tr').innerText");
    assert.match(direction, /Rank 0 → 1、Rank 2 → 3/);
    await jump(7);
    assert.equal(await js(detail("round-bytes") + ".dataset.bytes"), "4096");
    assert.equal(await js(detail("edge-0") + ".dataset.start"), "4");
    assert.equal(await js(detail("edge-0") + ".dataset.end"), "6");
    assert.equal(await js(detail("edge-2") + ".dataset.start"), "6");
    assert.equal(await js(detail("edge-2") + ".dataset.end"), "7");
    await view("editor");
    await pointer(test("member-up-2"), "group H1's two GPUs");
    await compare(3);
    assert.equal(await js(reportedEnd(4)), "1024");
    assert.equal(await js(fact(4, "全组已发 / 跨机")), "3,145,728 B / 1,572,864 B");
    evidence.cases.push({ id: "TP05", alternatingEnd: 1792, groupedEnd: 1024, direction });

    await choose("TP06");
    const capacity = await compare(2);
    assert.match(capacity[0], /候选受阻/);
    assert.equal(await js(reportedEnd(2)), "640");
    await view("editor");
    await expand(summary("主机与设备绑定"), "node configuration");
    await expand(test("node-H1") + "?.querySelector('summary')", "H1 hardware");
    await select(test("node-H1-pressure-add"), "gpu-1", "");
    const pressure = query('[data-testid^="tensor-node-H1-gpu-1-pressure-"]');
    await fill(pressure, 32768);
    await compare(2);
    assert.equal(await js(reportedEnd(2)), "640");
    await view("editor");
    await fill(pressure, 32769);
    await compare(2);
    assert.equal(await js(fact(2, "交付 / 拒绝 / 失败")), "0 / 1 / 0");
    assert.equal(await js(detail("shortage-0") + ".dataset.bytes"), "0");
    assert.equal(await js(detail("shortage-1") + ".dataset.bytes"), "1");
    evidence.cases.push({ id: "TP06", exactFitPressure: 32768, rejectedAtPressure: 32769, shortage: 1 });

    await choose("TP07");
    const partial = await compare(3);
    assert.equal(await js(reportedEnd(2)), "640");
    assert.match(partial[2], /候选受阻/);
    assert.match(partial[2], /6658|整除/);
    evidence.cases.push({ id: "TP07", blocked: partial[2] });

    await choose("TP08");
    await compare(2);
    assert.equal(await js(fact(2, "全组已发 / 跨机")), "2,048 B / 0 B");
    assert.equal(await js(fact(2, "已完成集合 / 轮次")), "0 / 0");
    assert.equal(await js(fact(2, "交付 / 拒绝 / 失败")), "0 / 0 / 1");
    await pointer(detail("view-2"), "TP08 interrupted collective");
    await jump(10);
    assert.equal(await js(detail("round-bytes") + ".dataset.bytes"), "2048");
    assert.equal(await js(detail("round-detail") + ".dataset.complete"), "false");
    assert.match(await js(detail("round-state") + ".innerText"), /本轮未提交/);
    evidence.cases.push({ id: "TP08", sent: 2048, roundCommitted: false });

    await choose("TP10");
    await compare(3);
    assert.equal(await js(reportedEnd(4)), "51924992");
    assert.equal(await js(fact(4, "已完成集合 / 轮次")), "4,096 / 24,576");
    assert.equal(await js(fact(4, "全组已发 / 跨机")), "201,326,592 B / 0 B");
    await pointer(detail("view-4"), "TP10 four-rank timeline");
    await jump(51924991);
    const finalRound = await js(`({
      token: ${detail("token")}.value,
      layer: ${detail("layer")}.value,
      part: ${detail("part")}.value,
      phase: ${detail("phase")}.value,
      round: ${detail("round")}.value,
      start: ${detail("round-detail")}.dataset.start,
      complete: ${detail("round-detail")}.dataset.complete,
      bytes: ${detail("round-bytes")}.dataset.bytes,
    })`);
    assert.deepEqual(finalRound, {
      token: "64", layer: "32", part: "ffn", phase: "all-gather", round: "2",
      start: "51922880", complete: "false", bytes: "8188",
    });
    await jump(51924993);
    assert.equal(await js(detail("observed-step") + ".dataset.step"), "51924991");
    assert.equal(await js(detail("step") + ".getAttribute('aria-invalid')"), "true");
    await jump(51924992);
    assert.equal(await js(detail("round-bytes") + ".dataset.bytes"), "8192");
    assert.equal(await js(detail("round-detail") + ".dataset.complete"), "true");
    evidence.cases.push({ id: "TP10", end: 51924992, collectives: 4096, rounds: 24576, sent: 201326592, finalRound });

    await choose("MAX");
    await js(`(() => {
      const observer = new MutationObserver(() => {
        const stop = ${test("stop")};
        if (stop) {
          observer.disconnect();
          stop.click();
        }
      });
      observer.observe(${panel}, { subtree: true, childList: true });
    })()`);
    await pointer(test("run"), "start cancellable MAX comparison");
    await wait(test("status") + ".innerText.includes('已取消')", "MAX comparison cancelled");
    assert.equal(await js(results + ".length"), 0);
    assert.equal(await js("Boolean(" + test("record") + ")"), false);
    await compare(3);
    assert.equal(await js(fact(4, "已完成集合 / 轮次")), "4,096 / 24,576");
    evidence.cases.push({ id: "MAX", cancelled: true, completedRerun: true });
    await fill(test("record-name"), "MAX · " + "四个同名设备与十六行请求".repeat(4));
    await pointer(test("record"), "archive MAX comparison");
    await view("editor");
    await pointer(test("setup"), "retain MAX setup");
    const blocked = path.join(userData, "blocked.llmlab");
    await fs.mkdir(blocked);
    const marker = path.join(blocked, "original.txt");
    await fs.writeFile(marker, "synthetic original");
    await save(blocked);
    await wait(query(".workbench-announcement") + "?.textContent.includes('previous file was not replaced')", "write failure surfaced");
    assert.equal(await fs.readFile(marker, "utf8"), "synthetic original");
    const target = path.join(out, "p33-max-ui.llmlab");
    await save(target);
    const bytes = await fs.readFile(target);
    assert(bytes.length <= 1024 * 1024, "largest fixture must fit the 1 MiB file budget");
    const saved = JSON.parse(bytes.toString("utf8"));
    assert.equal(saved.schemaVersion, 13);
    assert.equal(saved.tensor.setups.length, 1);
    assert.equal(saved.tensor.records.length, 1);
    assert.equal(saved.tensor.records[0].expected.find(({ degree }) => degree === 4).messages, 98304);
    await view("history");
    await pointer(test("verify"), "independent replay of retained MAX");
    await wait("/consistent|复算一致/.test(" + panel + ".innerText)", "verified maximum history");
    evidence.cases.push({ id: "TP09", savedBytes: bytes.length, originalPreserved: true, verified: true });

    await view("results");
    const matrix = realScale ? [[1040, 760, 1]] : [[1380, 900, 1], [1040, 760, 1], [1040, 760, 1.25], [960, 680, 1]];
    for (const [width, height, zoom] of matrix) {
      let requested = [width, height];
      for (let attempt = 0; attempt < 4; attempt++) {
        win.setSize(...requested);
        await pause(125);
        const size = win.getSize();
        if (size.every((value, i) => value <= [width, height][i] && [width, height][i] - value <= 2)) break;
        requested = [requested[0] + width - size[0], requested[1] + height - size[1]];
      }
      const size = win.getSize();
      assert(size.every((value, i) => Math.abs(value - [width, height][i]) <= 2), "requested DIP dimensions");
      wc.setZoomFactor(zoom);
      await pause(125);
      const forcedScale = app.commandLine.hasSwitch("force-device-scale-factor")
        ? app.commandLine.getSwitchValue("force-device-scale-factor") : null;
      const bounds = win.getBounds();
      const electronDisplayScale = screen.getDisplayMatching(bounds).scaleFactor;
      const dpr = await js("window.devicePixelRatio");
      assert.equal(await js("document.documentElement.scrollWidth>document.documentElement.clientWidth"), false);
      assert.equal(await js(results + ".length"), 3);
      if (realScale) {
        assert.equal(forcedScale, null);
        assert.equal(electronDisplayScale, 1.25);
        assert.equal(dpr, 1.25);
        assert.equal(wc.getZoomFactor(), 1);
      } else {
        assert.equal(forcedScale, "1");
        assert.equal(dpr, zoom);
      }
      const suffix = width + "-" + height + "-" + zoom + (realScale ? "-real" : "");
      await fs.writeFile(path.join(out, "p33-" + suffix + ".png"), (await wc.capturePage()).toPNG());
      evidence.windows.push({
        targetDip: [width, height],
        actualDip: size,
        actualPixels: screen.dipToScreenRect(win, bounds),
        electronDisplayScale,
        forcedScale,
        pageZoom: wc.getZoomFactor(),
        dpr,
        horizontalOverflow: false,
      });
    }
    evidence.pass = true;
    console.log("Phase 33 Windows tensor smoke PASS", evidence.cases.map(({ id }) => id).join(", "));
  } catch (error) {
    evidence.error = String(error);
    throw error;
  } finally {
    await fs.writeFile(path.join(out, realScale ? "p33-real-scale.json" : "p33-tensor-ui.json"), JSON.stringify(evidence, null, 2));
  }
}

main().then(() => app.exit(0), (error) => {
  console.error(error);
  app.exit(1);
});
