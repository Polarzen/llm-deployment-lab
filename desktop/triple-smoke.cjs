const assert = require("node:assert/strict");
const { mkdtempSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { app } = require("electron");
const { start } = require("./main.cjs");
const {
  makeEvidence, tripleDriver, tr, textOf, focused, overflow, visible, totals,
} = require("./triple-driver.cjs");

const real = process.argv.includes("--real-scale");
app.setPath("userData", mkdtempSync(path.join(os.tmpdir(), "llmlab-p40-smoke-")));
if (!real) app.disableHardwareAcceleration();
app.commandLine.appendSwitch("disable-renderer-backgrounding");

const matrix = [[1380, 900, 1], [1040, 760, 1], [1040, 760, 1.25], [960, 680, 1]];
const under = (control, selector) => `(${control})?.querySelector(${JSON.stringify(selector)})`;
const { windowChecks } = require("./parallel-window.cjs");

async function main() {
  const timer = performance.now();
  const report = await makeEvidence(real ? "real-scale" : "windows", real);
  const { evidence } = report;
  evidence.windows = [];
  if (real) evidence.assistedConfirmations = [];
  const manual = new AbortController();
  let ui;
  let win;
  let contents;

  let shot, resize, observe;

  try {
    await report.initialise();
    if (real) {
      assert.equal(app.commandLine.hasSwitch("force-device-scale-factor"), false,
        "Remove the forced-scale flag, set the Windows display to 125%, and retry");
      console.log("请将应用所在的 Windows 显示器设为 125%，页面为 100%。请保持应用位于前台。");
    }
    win = await start({ offline: !real });
    contents = win.webContents;
    if (real) {
      win.prependListener("close", event => {
        event.preventDefault();
        manual.abort(Error("窗口在全部人工确认完成前退出"));
      });
    }
    contents.on("render-process-gone", (_event, details) => evidence.consoleExceptions.push(details));
    contents.on("console-message", (event) => {
      if (event.level === "error") evidence.consoleExceptions.push(event.message);
    });
    contents.debugger.attach("1.3");
    contents.debugger.on("message", (_event, method, data) => {
      if (method === "Runtime.exceptionThrown") {
        evidence.consoleExceptions.push(data.exceptionDetails.exception?.description ?? data.exceptionDetails.text);
      }
    });
    ui = tripleDriver(expr => {
      manual.signal.throwIfAborted();
      return contents.executeJavaScript(expr);
    }, (method, params) => contents.debugger.sendCommand(method, params), evidence);
    ({ shot, resize, observe } = windowChecks({ win, ui, real, manual, report }));
    await ui.cdp("Runtime.enable");
    if (!real) await ui.cdp("Emulation.setFocusEmulationEnabled", { enabled: true });

    if (real) await resize([1040, 760, 1]);
    await ui.open();
    const data = target => ui.js(`({...(${target}).dataset})`);
    const detail = tr("detail");
    const packet = tr("packet");
    const column = async name => {
      await ui.press("column-" + name);
      await ui.wait(`${tr("column-" + name)}.getAttribute("aria-pressed")==="true"`, name);
    };
    async function sample(name) {
      await ui.sample(name);
      if (totals[name]) await ui.run(name);
      else {
        await ui.press("run");
        await ui.fact(tr("status"), /^比较完成/, name);
        await ui.wait(visible(tr("overview")), name + " overview");
      }
      await column("pipeline");
    }
    async function checkpoint(label, instruction, control, verify) {
      if (real) await observe(label, instruction, control, verify);
      else {
        evidence.observations[label] = await verify();
        await shot(label, control);
      }
    }
    if (!real) {
      await ui.press("preview");
      await ui.wait(visible(tr("cancel")), "preview cancellation");
      await ui.key("Escape");
      await ui.wait(`!${visible(tr("cancel"))}&&${focused(tr("preview"))}`, "cancel and restore focus");
    }
    await sample("TR05");
    const gap = under(tr("cards"), '[data-rank="1"] [data-gap]');
    await checkpoint("capacity", "TR05 R1 容量 975 B，所需峰值 976 B，缺 1 B", gap, async () => {
      const row = await ui.fact(`(${gap}).closest("tr")`, /R1.*975 B.*976 B.*1 B/s, "R1 one-byte gap");
      assert.equal((await data(gap)).gap, "1");
      return row;
    });
    if (!real) await sample("TR05-fit");
    await sample("TR01");
    await ui.press("show-handoff");
    await checkpoint("handoff", "TR01 独立流水，A 的交接从第 31 步到第 37 步，首包 16 B", detail, async () => {
      const d = await data(detail);
      assert.deepEqual([d.phase, d.row, d.start, d.end], ["handoff", "A", "31", "37"]);
      const m = await data(packet);
      assert.deepEqual([m.ready, m.start, m.end, m.bytes], ["31", "31", "34", "16"]);
      return { event: d, packet: m };
    });
    await column("shared");
    await ui.press("show-conflict");
    await checkpoint("conflict", "TR01 共享主机，A 在 S1 分发，就绪 42 步、开始 45 步，等待 3 步", packet, async () => {
      const m = await data(packet);
      assert.deepEqual([m.ready, m.start, m.end], ["42", "45", "48"]);
      assert.equal((await data(detail)).stage, "1");
      return m;
    });
    if (!real) {
      const blocked = await data(packet);
      await ui.press("previous-packet");
      await ui.wait(`${packet}.dataset.packet===${JSON.stringify(blocked.previous)}`, "same direction predecessor");
      const previous = await data(packet);
      assert.equal(previous.direction, blocked.direction);
      assert.equal(previous.end, blocked.start);
      assert.equal((await data(detail)).stage, "0");
      await ui.press("return");
      await ui.wait(focused(tr("previous-packet")), "return restores focus");
      assert.deepEqual(await data(packet), blocked);
      evidence.observations.previous = previous;
      for (const name of ["TR02", "TR03", "TR04", "TR06", "TR10"]) await sample(name);
      await sample("TR04");
      await ui.press("editor");
      const cut = under(tr("panel"), '[data-field="cut"]');
      await ui.fill(cut, "4", "invalid terminal cut");
      await ui.press("run");
      await ui.wait(`${visible(tr("error"))}&&${focused(cut)}`, "invalid cut returns to its field");
      await ui.fill(cut, "2", "balanced cut");
      await ui.press("results");
      await ui.wait(visible(tr("stale")), "draft edits mark the previous comparison stale");
      assert.equal(await ui.js(`${tr("save-record")}.disabled`), true, "stale results cannot be saved");
      await ui.run("TR04-balanced", [260, 192, 192]);
      await sample("TR07");
      await ui.press("show-handoff");
      const partial = await data(packet);
      assert.deepEqual([partial.sent, partial.bytes], ["8", "16"]);
      assert.equal((await data(detail)).committed, "false");
      evidence.observations.partial = partial;
      await shot("partial", packet);
    }
    await sample("TR12");
    await ui.comparison([32128, 17904, 17880], "TR12");
    async function last() {
      const d = await data(detail);
      assert.deepEqual([d.row, d.token, d.stage, d.phase, d.end], ["H", "8", "1", "merge", "17904"]);
      await ui.fact(under(detail, "h4"), /层 16.*H.*位置 8/, "last layer and position");
      return d;
    }
    if (real) {
      await ui.press("show-last");
      await checkpoint("last", "TR12 独立流水，H 第 8 位置、第 16 层，末步 17,904", detail, last);
      assert.equal(evidence.assistedConfirmations.length, 4);
      evidence.manualCompletedAt = new Date().toISOString();
    } else {
      for (const size of matrix) {
        const check = await resize(size);
        await ui.press("show-last");
        check.last = await last();
        await shot("grid-" + size.join("-"), detail);
        await ui.key("Tab");
        await ui.wait("document.hasFocus()&&document.activeElement.matches(':focus-visible')", "visible keyboard focus");
        check.keyboardFocusVisible = true;
        check.rootOverflow = await ui.js(overflow);
        assert.equal(check.rootOverflow, false);
        await ui.press("return");
        await ui.wait(focused(tr("show-last")), "maximum result returns to its trigger");
      }
    }
    assert.deepEqual(evidence.consoleExceptions, []);
    evidence.pass = true;
  } catch (error) {
    evidence.error = error.stack ?? String(error);
    console.error(evidence.error);
    if (real) console.error("人工验收失败。请检查窗口、缩放和上述错误，再运行同一命令重试。");
    if (contents && !contents.isDestroyed()) {
      evidence.visible = await contents.executeJavaScript("document.body.innerText.slice(-3500)").catch(() => null);
      await shot("failure").catch(() => {});
    }
  } finally {
    await report.finish(timer);
    app.exit(evidence.pass ? 0 : 1);
  }
}

main().catch(error => { console.error(error); app.exit(1); });
