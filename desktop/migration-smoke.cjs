const assert = require("node:assert/strict");
const { mkdtempSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createInterface } = require("node:readline/promises");
const { app, screen } = require("electron");
const { start } = require("./main.cjs");
const {
  makeEvidence, migrationDriver, wm, query, textOf, focused, overflow, visible, totals, sleep,
} = require("./migration-driver.cjs");

const real = process.argv.includes("--real-scale");
app.setPath("userData", mkdtempSync(path.join(os.tmpdir(), "llmlab-p38-smoke-")));
if (!real) app.disableHardwareAcceleration();
app.commandLine.appendSwitch("disable-renderer-backgrounding");
const matrix = [[1380, 900, 1], [1040, 760, 1], [1040, 760, 1.25], [960, 680, 1]];
const under = (root, selector) => `(${root})?.querySelector(${JSON.stringify(selector)})`;

async function main() {
  const timer = performance.now();
  const report = await makeEvidence(real ? "real-scale" : "windows", real);
  const { evidence } = report;
  evidence.windows = [];
  let ui;
  let contents;
  let terminal;

  async function shot(label, control) {
    if (control) await ui.reveal(control);
    await report.shot(label, async () => (await contents.capturePage()).toPNG());
  }

  const back = () => ui.click(under(wm("results"), '[data-testid="wm-back"]'), "return to the previous observation");

  try {
    await report.initialise();
    if (real) {
      assert(process.stdin.isTTY && process.stdout.isTTY, "Run system-scale acceptance in the operator's terminal");
      terminal = createInterface({ input: process.stdin, output: process.stdout });
      const ready = await terminal.question("确认应用所在的 Windows 显示器已设为 125%，请键入 125： ");
      assert.equal(ready.trim(), "125", "operator confirmed Windows display setting");
      evidence.operatorConfirmedScale = true;
    }
    const win = await start({ offline: !real });
    contents = win.webContents;
    contents.on("render-process-gone", (_event, details) => evidence.consoleExceptions.push(details));
    contents.on("console-message", (details) => {
      if (details.level === "error") evidence.consoleExceptions.push(details.message);
    });
    contents.debugger.attach("1.3");
    contents.debugger.on("message", (_event, method, data) => {
      if (method === "Runtime.exceptionThrown") {
        evidence.consoleExceptions.push(data.exceptionDetails.exception?.description ?? data.exceptionDetails.text);
      }
    });
    ui = migrationDriver((expr) => contents.executeJavaScript(expr),
      (method, params) => contents.debugger.sendCommand(method, params), evidence);
    await ui.cdp("Runtime.enable");
    if (!real) await ui.cdp("Emulation.setFocusEmulationEnabled", { enabled: true });

    async function resize([width, height, zoom]) {
      let requested = [width, height];
      const tolerance = real ? 2 : 0;
      for (let attempt = 0; attempt < 4; attempt++) {
        win.setSize(...requested);
        await sleep(125);
        const [actualWidth, actualHeight] = win.getSize();
        if (Math.abs(width - actualWidth) <= tolerance && Math.abs(height - actualHeight) <= tolerance) break;
        requested = [requested[0] + width - actualWidth, requested[1] + height - actualHeight];
      }
      if (!real) contents.setZoomFactor(zoom);
      await sleep(150);
      const bounds = win.getBounds();
      const measurement = {
        targetDip: [width, height], actualDip: win.getSize(), pixelBounds: screen.dipToScreenRect(win, bounds),
        displayScale: screen.getDisplayMatching(bounds).scaleFactor, pageZoom: contents.getZoomFactor(),
        dpr: await ui.js("devicePixelRatio"), forced: app.commandLine.hasSwitch("force-device-scale-factor"),
        rootOverflow: await ui.js(overflow),
      };
      evidence.windows.push(measurement);
      assert(measurement.actualDip.every((size, i) => Math.abs(size - measurement.targetDip[i]) <= tolerance));
      assert(Math.abs(measurement.pageZoom - zoom) < 0.001);
      assert.equal(measurement.dpr, real ? 1.25 : zoom);
      assert.equal(measurement.rootOverflow, false);
      if (real) {
        assert.equal(measurement.displayScale, 1.25);
        assert.equal(measurement.forced, false);
      } else {
        assert.equal(app.commandLine.getSwitchValue("force-device-scale-factor"), "1");
      }
      return measurement;
    }

    async function choose(column, batch) {
      await ui.press("column-" + column);
      await ui.wait(`(${wm("column-" + column)}).getAttribute('aria-pressed')==='true'`, column + " selected");
      await ui.select(wm("batch-select"), batch, "batch");
      await ui.fact(wm("selection"), new RegExp(`第 ${batch} 批`), "selected batch " + batch);
    }

    async function detail(name) {
      if (!(await ui.js(`(${wm(name)})?.open`))) await ui.click(under(wm(name), "summary"), "expand " + name);
    }

    async function operate(instruction) {
      console.log(instruction);
      const answer = await terminal.question("确认窗口显示以上观察点后输入 YES： ", { signal: AbortSignal.timeout(240000) });
      assert.equal(answer.trim(), "YES", "operator completed visible path");
      assert.equal(await ui.js(overflow), false, "no root overflow at manual observation");
    }

    if (real) {
      await resize([1040, 760, 1]);
      await operate("打开专家权重迁移。运行 WM03-minus，查看先建后删第 3 批 R1 显存差 1 B。");
      await ui.comparison(totals["WM03-minus"], "WM03-minus");
      evidence.observations.capacity = await ui.fact(wm("gap-1"), /缺\s*1\s*B/, "R1 lacks one byte");
      await shot("wm03-memory");
      await operate("运行 WM08，打开先删后建第 3 批的恢复来源。");
      await ui.comparison(totals.WM08, "WM08");
      assert.equal(await ui.js(`${wm("phase")}?.value`), "recovery");
      evidence.observations.recoverySelection = await ui.fact(wm("selection"), /先删后建.*第 3 批/, "recovery boundary");
      await shot("wm08-recovery");
      await operate("运行 WM12，选择先建后删第 7 批，前向第 2 份，跳到第 800000000 包。");
      await ui.comparison(totals.WM12, "WM12");
      const last = under(wm("packet-detail"), "h4 data");
      await ui.wait(`${last}?.getAttribute('value')==='800000000'`, "visible final packet number");
      evidence.observations.lastPacket = await ui.fact(wm("selection"), /先建后删.*第 7 批/, "WM12 final committed boundary");
      await shot("wm12-last-packet");
      await operate("点击「返回原观察点」，检查仍在先建后删第 7 批。");
      await ui.fact(wm("selection"), /先建后删.*第 7 批/, "returned to same WM12 boundary");
      assert.equal(await ui.js(`(${wm("view-decision")}).getAttribute('aria-pressed')`), "true");
      await shot("wm12-return");
      evidence.manualCompletedAt = new Date().toISOString();
    } else {
      await ui.open();
      await ui.sample("WM01");
      await ui.run("WM01");
      await detail("net-build-first");
      evidence.observations.WM01.net = await ui.fact(wm("net-build-first"), /净节省\s*−384/, "WM01 loses 384 steps");
      await ui.press("downtime-build-first", "trace WM01 from overview to largest downtime");
      await ui.fact(wm("selection"), /先建后删.*第 3 批/, "WM01 migration boundary");
      evidence.observations.WM01.boundary = await ui.fact(wm("boundary"), /1,536\s*\/\s*3,840/, "WM01 downtime and publication");
      await ui.press("trace-forward");
      await ui.select(wm("transfer"), 2, "second transfer");
      await ui.press("last-packet");
      evidence.observations.WM01.tail = await ui.fact(wm("packet-detail"), /E3@R1.*191\s*\/\s*191\s*包.*3,082,240\s*\/\s*3,082,240/s, "WM01 short tail bytes");
      await shot("wm01-tail", wm("packet-detail"));
      await back();
      await ui.wait(focused(wm("trace-forward")), "return restores the forward queue control focus");
      await ui.press("next-route");
      await ui.fact(wm("selection"), /第 4 批/, "WM01 route after atomic publish");
      await back();
      await ui.wait(focused(wm("next-route")), "route navigation restores the boundary and focus");
      await shot("wm01-boundary", wm("selection"));

      await ui.sample("WM03-minus");
      await ui.run("WM03-minus");
      await choose("build-first", 3);
      await ui.press("view-memory");
      await ui.select(wm("rank-select"), "1", "capacity Rank");
      const memory = await ui.fact(wm("memory"), /8,000,065,535/, "WM03 capacity input rendered");
      assert.match(await ui.fact(wm("gap-1"), /缺\s*1\s*B/, "R1 one-byte deficit"), /1/);
      evidence.observations["WM03-minus"].memory = memory;
      await shot("wm03-capacity", wm("gap-1"));

      await ui.sample("WM05");
      await ui.run("WM05");
      for (const [column, winner, sourceState] of [
        ["build-first", "R0 胜出", "先建阶段仍可读的待移除份"],
        ["drop-first", "R3 胜出", "待移除份在此阶段不可读"],
      ]) {
        await choose(column, 1);
        await ui.press("view-wire");
        if (column === "build-first") {
          await ui.select(wm("lane"), JSON.stringify(["N0", "gpu-0", "N0", "gpu-1"]), "E6 local direction");
        } else {
          await ui.select(wm("transfer"), 2, "queued E6 transfer");
        }
        const options = await ui.fact(wm("sources"), /E6@R1.*1,526/s, "shared queue finish time");
        assert(options.includes(winner) && options.includes(sourceState), options);
        evidence.observations.WM05[column] = options;
        await shot("wm05-" + column, wm("sources"));
      }

      await ui.sample("WM06-h4");
      await ui.run("WM06-h4");
      await choose("build-first", 6);
      await ui.press("view-decision");
      evidence.observations["WM06-h4"].cost = await ui.fact(wm("roi"), /1,536\s*\/\s*1,536/, "exactly breaking even is rejected");
      await ui.fact(wm("boundary"), /成本门槛拒绝/, "WM06 status");

      await ui.sample("WM08");
      await ui.run("WM08");
      await choose("drop-first", 3);
      await ui.press("view-decision");
      evidence.observations.WM08.failure = await ui.fact(wm("fault-summary"), /764\s*步.*1,526\s*步/s, "WM08 rollback costs");
      await ui.press("trace-forward");
      await ui.press("fault-step");
      await ui.fact(wm("wire"), /801,048,576/, "WM08 exact forward bytes when interrupted");
      await back();
      await ui.press("trace-recovery");
      assert.equal(await ui.js(`${wm("phase")}?.value`), "recovery");
      evidence.observations.WM08.recovery = await ui.fact(wm("fifo"), /E0@R1.*E1@R1/s, "WM08 both restored copies");
      await back();
      await ui.wait(focused(wm("trace-recovery")), "return restores the recovery queue control focus");
      await ui.press("retry-boundary");
      await ui.fact(wm("boundary"), /原子提交/, "WM08 next boundary retry commits");
      await shot("wm08-retry", wm("boundary"));

      await ui.sample("WM09");
      await ui.run("WM09");
      await choose("drop-first", 3);
      await ui.press("view-decision");
      evidence.observations.WM09.failure = await ui.fact(wm("fault-summary"), /终止于全程\s*3,069\s*步.*E0@R1、E1@R1/s, "WM09 exact terminal evidence");
      await ui.fact(`(${wm("total-drop-first")})?.closest('article')`, /不参与排名/, "WM09 cannot rank");
      await shot("wm09-recovery-failure", wm("fault-summary"));

      await ui.sample("WM12");
      await ui.run("WM12");
      await choose("build-first", 7);
      await ui.press("view-decision");
      await ui.press("trace-forward");
      await ui.select(wm("transfer"), 2, "WM12 final transfer");
      const packet = under(wm("packet-detail"), "input");
      await ui.fill(packet, "800000001", "invalid packet beyond tail");
      await ui.press("packet-jump");
      await ui.fact(under(wm("packet-detail"), '[role="alert"]'), /800,000,000/, "packet jump reports legal bounds");
      await ui.fill(packet, "800000000", "WM12 final packet");
      await ui.press("packet-jump");
      evidence.observations.WM12.lastPacket = await ui.fact(wm("packet-detail"),
        /第 800,000,000.*103,999,999,935.*104,000,000,000/s, "WM12 exact long packet interval");
      assert.equal(await ui.js(`${under(wm("packet-detail"), 'data[value="104000000000"]')}?.title`), "104000000000");
      await shot("wm12-last-packet", wm("packet-detail"));
      await back();
      await ui.wait(focused(wm("trace-forward")), "WM12 return restores trace trigger");
      await ui.sample("WM12-grid");
      const editor = (name) => under(wm("editor-form"), `[data-testid="${name}"]`);
      evidence.observations.gridSource = await ui.fact(editor("rb-sequence-totals"),
        /模板库 8\/8.*批次 32\/32.*展开输出 256\/256.*模板覆盖 256\/256/s, "maximum grid input limits");
      await ui.press("step", "start maximum comparison and pause after a settled batch");
      await ui.fact(wm("status"), /^已暂停/, "maximum comparison reaches a cancellable boundary", 120000);
      const cancellation = performance.now();
      await ui.press("stop", "cancel the paused maximum comparison");
      await ui.fact(wm("status"), /^比较已取消/, "cancel publishes no partial result");
      evidence.observations.cancellationMs = Math.round(performance.now() - cancellation);
      await ui.press("view-results");
      await ui.comparison(totals.WM12, "previous complete comparison survives cancellation");
      await ui.fact(wm("selection"), /先建后删.*第 7 批/, "old observation point after cancellation");
      await ui.press("run", "run WM12-grid");
      await ui.fact(wm("status"), /^比较完成.*32 批/, "maximum grid finished", 120000);
      for (const size of matrix) {
        const check = await resize(size);
        await choose("static", 1);
        await detail("timeline");
        await ui.press("batch-32", "scroll to and select final batch");
        await ui.wait(`(${wm("batch-32")}).getAttribute('aria-pressed')==='true'`, "last batch selected");
        await ui.fact(wm("selection"), /第 32 批/, "last batch detail");
        await detail("heat");
        const lastExpert = query('table[aria-label="专家热度"] tbody tr:last-child th');
        await ui.reveal(lastExpert);
        check.lastExpert = await ui.fact(lastExpert, /^E63$/, "last expert visible");
        await ui.press("view-wire");
        const directionDetails = `(${wm("direction-grid")})?.closest('details')`;
        if (!(await ui.js(`${directionDetails}?.open`))) await ui.click(under(directionDetails, "summary"), "expand 8×8 direction table");
        const lastDirection = under(wm("direction-grid"), "tbody tr:last-child td:last-child");
        await ui.reveal(lastDirection);
        check.lastDirection = await ui.fact(lastDirection, /^本卡$/, "last direction reachable");
        const firstDirection = under(wm("direction-grid"), "tbody tr:first-child td:first-of-type");
        await ui.reveal(firstDirection);
        assert.equal(await ui.js(textOf(firstDirection)), "本卡");
        await ui.press("view-decision");
        await ui.press("batch-1", "scroll back to and select first batch");
        await ui.fact(wm("selection"), /第 1 批/, "first batch detail");
        for (const column of ["ideal", "build-first", "drop-first", "static"]) {
          await ui.press("column-" + column);
          await ui.wait(`(${wm("column-" + column)}).getAttribute('aria-pressed')==='true'`, "select " + column);
        }
        await ui.key("Tab");
        await ui.wait("document.hasFocus()&&document.activeElement.matches(':focus-visible')", "keyboard focus visible");
        check.lastBatch = 32;
        assert.equal(await ui.js(overflow), false, "no root overflow after navigating maximum grid");
        await shot("wm12-grid-" + size.join("-"), wm("overview"));
      }

      await ui.sample("WM12-rows");
      await ui.click(editor("rb-expert-toggle"), "open physical configuration and request rows");
      const request = (index) => editor("expert-request-" + index + "-id");
      const lastRequest = `(${request(15)})?.closest('details')`;
      await ui.click(under(lastRequest, "summary"), "scroll to and open sixteenth request");
      evidence.observations.lastRequest = await ui.wait(`${visible(request(15))}&&(${request(15)}).value`, "sixteenth editable request");
      await ui.click(request(0), "return to first request");
      await ui.wait(focused(request(0)), "first request focus");
      assert.equal(await ui.js(overflow), false);
      await shot("wm12-sixteen-requests", request(15));
    }
    assert.deepEqual(evidence.consoleExceptions, []);
    evidence.pass = true;
  } catch (error) {
    evidence.error = error.stack ?? String(error);
    console.error(evidence.error);
    if (ui) {
      evidence.visible = await ui.js("document.body.innerText.slice(-3500)").catch(() => null);
      await shot("failure").catch(() => {});
    }
  } finally {
    terminal?.close();
    await report.finish(timer);
    app.exit(evidence.pass ? 0 : 1);
  }
}

main().catch(error => { console.error(error); app.exit(1); });
