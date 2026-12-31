const assert = require("node:assert/strict");
const { mkdtempSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { app } = require("electron");
const { start } = require("./main.cjs");
const {
  makeEvidence, tripleDriver, tr, cs, focused, overflow, visible, textOf,
} = require("./cut-search-driver.cjs");
const { windowChecks } = require("./parallel-window.cjs");

const real = process.argv.includes("--real-scale");
app.setPath("userData", mkdtempSync(path.join(os.tmpdir(), "llmlab-p41-smoke-")));
if (!real) app.disableHardwareAcceleration();
app.commandLine.appendSwitch("disable-renderer-backgrounding");
const matrix = [[1380, 900, 1], [1040, 760, 1], [1040, 760, 1.25], [960, 680, 1]];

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

    const endValue = (cut, column) =>
      ui.js(`${cs(`end-${cut}-${column}`)}?.getAttribute("value")`);
    async function loadFixture(name) {
      await ui.press("cutsearch");
      await ui.select(cs("fixture"), name, "CS sample");
      await ui.click(cs("preview-fixture"), "preview " + name);
      await ui.press("confirm", "confirm " + name);
      await ui.wait(`${textOf(tr("status"))}?.includes(${JSON.stringify(name)})`, "loaded " + name);
      await ui.press("cutsearch");
    }
    async function search(name) {
      const started = performance.now();
      await ui.click(cs("run"), "search " + name);
      // The previous summary stays in the DOM while searching; wait for the
      // run to finish (button re-enabled, stale banner cleared) before reading.
      await ui.wait(
        `!${cs("run")}?.disabled && !${cs("stale")} && /完成 \\d+ · 受阻 \\d+ · 中断 \\d+/.test(${textOf(cs("summary"))} ?? "")`,
        "search finished " + name, 120000);
      const summary = await ui.fact(cs("summary"), /完成 \d+ · 受阻 \d+ · 中断 \d+/, "search summary " + name, 120000);
      evidence.observations[name] = { summary, elapsedMs: Math.round(performance.now() - started) };
      return summary;
    }
    async function checkpoint(label, instruction, control, verify) {
      if (real) await observe(label, instruction, control, verify);
      else {
        evidence.observations[label] = await verify();
        await shot(label, control);
      }
    }

    // 1/4 CS01: baseline 223, cut 2 at 192, saving 31 steps.
    await loadFixture("CS01");
    await search("CS01");
    await ui.click(cs("row-2"), "select cut 2");
    await checkpoint("cs01", "CS01 独立流水，基准 223 步，切点 2 为 192 步，节省 31 步", cs("table"), async () => {
      assert.deepEqual(
        [await endValue(1, "pipeline"), await endValue(2, "pipeline"), await endValue(3, "pipeline")],
        ["223", "192", "223"]);
      const delta = await ui.fact(cs("delta"), /节省 31 步 · 1\.16 倍/, "CS01 delta");
      const summary = await ui.js(textOf(cs("summary")));
      assert.match(summary, /最优切点 2/);
      return { delta, summary };
    });
    if (!real) {
      // Read-only trace, then return with focus restored; apply cut 2 and rerun manually.
      await ui.click(cs("open-trace"), "open read-only trace");
      await ui.wait(visible(cs("trace")), "trace visible");
      await ui.press("show-handoff");
      await ui.wait(`${tr("detail")}?.dataset.phase==="handoff"`, "first handoff in trace");
      await ui.click(cs("trace-back"), "return to cut table");
      await ui.wait(focused(cs("open-trace")), "return restores focus");
      assert.equal(await ui.js(`${cs("row-2")}?.getAttribute("aria-pressed")`), "true");
      await ui.click(cs("apply"), "apply cut 2");
      await ui.fact(tr("preview-text"), /目标切点 2/, "apply preview");
      await ui.press("confirm", "confirm apply");
      await ui.fact(tr("status"), /已将切点 2 写回草稿/, "applied to draft only");
      await ui.run("CS01-applied", [260, 192, 192]);
      await ui.press("cutsearch");
    }

    // 2/4 CS04: R1 capacity 1,743 B, required 1,744 B, gap 1 B, only cut 1 feasible.
    await loadFixture("CS04");
    await search("CS04");
    await ui.click(cs("row-2"), "select blocked cut 2");
    await checkpoint("cs04", "CS04 切点 2，R1 容量 1,743 B，所需 1,744 B，缺 1 B，仅切点 1 可行", cs("blockers"), async () => {
      const text = await ui.fact(cs("blockers"), /R1 容量 1,743 B，最大批需求 1,744 B，缺 1 B/, "CS04 one-byte gap");
      const summary = await ui.js(textOf(cs("summary")));
      assert.match(summary, /容量可行区间 \[1, 1\]/);
      assert.equal(await endValue(1, "pipeline"), "223");
      return { text, summary };
    });
    if (!real) {
      // Adding exactly 1 B expands the interval; the old search goes stale first.
      await ui.press("editor");
      const capacity = `${tr("panel")}?.querySelector('[data-field="capacities[1]"]')`;
      await ui.fill(capacity, "1744", "R1 plus one byte");
      await ui.press("cutsearch");
      await ui.wait(visible(cs("stale")), "edited draft marks search stale");
      assert.equal(await ui.js(`${cs("save-record")}?.disabled`), true, "stale search cannot be recorded");
      await search("CS04-fit");
      assert.match(await ui.js(textOf(cs("summary"))), /容量可行区间 \[1, 2\]/);
      assert.equal(await endValue(2, "pipeline"), "192");
      // No-recommendation cases keep apply disabled.
      await loadFixture("CS05");
      await search("CS05");
      assert.match(await ui.js(textOf(cs("summary"))), /无完整交付，无推荐/);
      assert.equal(await ui.js(`${cs("apply")}?.disabled`), true);
      await loadFixture("CS09-mixed");
      await search("CS09-mixed");
      assert.match(await ui.js(textOf(cs("summary"))), /完成 0 · 受阻 2 · 中断 1/);
      assert.equal(await ui.js(`${cs("apply")}?.disabled`), true);
    }

    // 3/4 CS02: pipeline tie {2,3} at 254, shared only 3 at 251.
    await loadFixture("CS02");
    await search("CS02");
    await checkpoint("cs02", "CS02 独立流水切点 2、3 并列 254 步，共享流水仅切点 3 最快，251 步", cs("table"), async () => {
      assert.deepEqual(
        [await endValue(2, "pipeline"), await endValue(3, "pipeline"),
         await endValue(2, "shared"), await endValue(3, "shared")],
        ["254", "254", "254", "251"]);
      const summary = await ui.js(textOf(cs("summary")));
      assert.match(summary, /最优切点 2、3（2 个并列）/);
      return { summary };
    });
    if (!real) {
      await ui.click(cs("column-shared"), "shared column");
      assert.match(await ui.js(textOf(cs("summary"))), /共享流水.*最优切点 3/);
      await ui.click(cs("column-pipeline"), "pipeline column");
    }

    // 4/4 CS12: cut 8 pipeline last delivery H position 8, layer 16, 17,904 steps.
    await loadFixture("CS12");
    if (!real) {
      // Cancel a running maximum search: no partial table may be recorded.
      await ui.click(cs("run"), "start CS12 search for cancellation");
      await ui.wait(visible(cs("cancel")), "cancel offered during search");
      await ui.click(cs("cancel"), "cancel CS12 search");
      await ui.fact(tr("status"), /已取消，未保留半张表/, "cancelled search leaves no partial table");
      evidence.observations.cancelled = true;
    }
    await search("CS12");
    if (!real) {
      // Keyboard to the last row and back to cut 8 without selection drift.
      await ui.js(`${cs("row-15")}?.focus()`);
      await ui.key("Enter");
      await ui.wait(`${cs("row-15")}?.getAttribute("aria-pressed")==="true"`, "keyboard selects cut 15");
      await ui.js(`${cs("row-8")}?.focus()`);
      await ui.key("Enter");
      await ui.wait(`${cs("row-8")}?.getAttribute("aria-pressed")==="true"`, "keyboard returns to cut 8");
    } else {
      await ui.click(cs("row-8"), "select cut 8");
    }
    await ui.click(cs("open-trace"), "open CS12 trace");
    await ui.wait(visible(cs("trace")), "CS12 trace visible");
    // The manual comparison view reuses the tr-* testids; scope every trace
    // interaction to the read-only trace section.
    const inTrace = (testId) =>
      `${cs("trace")}?.querySelector('[data-testid="${testId}"]')`;
    await ui.click(inTrace("tr-column-pipeline"), "trace pipeline column");
    await ui.click(inTrace("tr-show-last"), "trace last delivery");
    const last = async () => {
      const d = await ui.js(`({...(${inTrace("tr-detail")}).dataset})`);
      assert.deepEqual([d.row, d.token, d.stage, d.end], ["H", "8", "1", "17904"]);
      await ui.fact(`${inTrace("tr-detail")}?.querySelector("h4")`, /层 16.*H.*位置 8/, "last layer and position");
      return d;
    };
    if (real) {
      await checkpoint("cs12", "CS12 切点 8 独立流水末次交付，H 第 8 位置、第 16 层、17,904 步", inTrace("tr-detail"), last);
      assert.equal(evidence.assistedConfirmations.length, 4);
      evidence.manualCompletedAt = new Date().toISOString();
      await ui.click(cs("trace-back"), "return from CS12 trace");
      await ui.wait(focused(cs("open-trace")), "return restores focus after manual check");
      assert.equal(await ui.js(`${cs("row-8")}?.getAttribute("aria-pressed")`), "true",
        "cut 8 still selected after return");
      evidence.returnAfterManual = true;
      await shot("cs12-return", cs("row-8"));
    } else {
      evidence.observations.cs12 = await last();
      await ui.click(cs("trace-back"), "return from CS12 trace");
      await ui.wait(focused(cs("open-trace")), "return restores focus");
      for (const size of matrix) {
        const check = await resize(size);
        await ui.reveal(cs("row-8"));
        check.selected = await ui.js(`${cs("row-8")}?.getAttribute("aria-pressed")`);
        assert.equal(check.selected, "true");
        await shot("grid-" + size.join("-"), cs("table"));
        await ui.key("Tab");
        await ui.wait("document.hasFocus()&&document.activeElement.matches(':focus-visible')", "visible keyboard focus");
        check.keyboardFocusVisible = true;
        check.rootOverflow = await ui.js(overflow);
        assert.equal(check.rootOverflow, false);
      }
      // Original single-cut entry still works after the search views.
      await ui.run("CS12-manual", [32128, 17904, 17880]);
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
