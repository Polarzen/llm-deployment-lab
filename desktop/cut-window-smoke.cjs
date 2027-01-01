const assert = require("node:assert/strict");
const { mkdtempSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { app } = require("electron");
const { start } = require("./main.cjs");
const {
  makeEvidence, cutWindowDriver, tr, jw, cell, trace, dataOf, query,
  focused, overflow, visible, textOf,
} = require("./cut-window-driver.cjs");
const { windowChecks } = require("./parallel-window.cjs");

const real = process.argv.includes("--real-scale");
app.setPath("userData", mkdtempSync(path.join(os.tmpdir(), "llmlab-p42-smoke-")));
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
  let contents;
  let shot;

  try {
    await report.initialise();
    if (real) {
      assert.equal(app.commandLine.hasSwitch("force-device-scale-factor"), false,
        "Remove forced scale and set the Windows display scale to 125%");
      console.log("请将应用所在的 Windows 显示器设为 125%，页面为 100%。请保持应用位于前台。");
    }
    const win = await start({ offline: !real });
    contents = win.webContents;
    if (real) {
      win.prependListener("close", event => {
        event.preventDefault();
        manual.abort(Error("窗口在全部人工确认完成前退出"));
      });
    }
    contents.on("render-process-gone", (_event, details) => evidence.consoleExceptions.push(details));
    contents.on("console-message", event => {
      if (event.level === "error") evidence.consoleExceptions.push(event.message);
    });
    contents.debugger.attach("1.3");
    contents.debugger.on("message", (_event, method, data) => {
      if (method === "Runtime.exceptionThrown") {
        evidence.consoleExceptions.push(data.exceptionDetails.exception?.description ?? data.exceptionDetails.text);
      }
    });
    const ui = cutWindowDriver(expr => {
      manual.signal.throwIfAborted();
      return contents.executeJavaScript(expr);
    }, (method, params) => contents.debugger.sendCommand(method, params), evidence);
    const checks = windowChecks({ win, ui, real, manual, report });
    ({ shot } = checks);
    await ui.cdp("Runtime.enable");
    if (!real) await ui.cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
    if (real) await checks.resize([1040, 760, 1]);
    await ui.open();

    const load = async (name, count = 12) => {
      await ui.loadFixture(name);
      assert.equal((await ui.search(name)).cells, count, `${name} coordinate count`);
    };

    const checkpoint = async (label, instruction, control, verify, observation = label) => {
      if (real) await checks.observe(label, instruction, control, verify);
      else {
        evidence.observations[observation] = await verify();
        await shot(label, control);
      }
    };

    const coords = data => [Number(data.cut), Number(data.window)];
    const recommend = async (cut, window) => {
      const recommendation = jw("detail-recommendation");
      await ui.wait(`(${recommendation})?.dataset.cut==="${cut}" && (${recommendation})?.dataset.window==="${window}"`,
        `recommendation (${cut},${window})`);
      return ui.recommendation();
    };

    const editor = field => query(`[data-testid="tr-panel"] [data-field="${field}"]`);
    const draftSnapshot = `Array.from((${tr("panel")}).querySelectorAll('.tr-fields [data-field], .tr-toggle input'), el =>
      [el.dataset.field ?? "handoff", el.type === "checkbox" ? el.checked : el.value])
      .filter(([, value]) => value !== undefined)`;

    // 1/4: all four fixed JW01 checkpoints and the arithmetic decomposition.
    await load("JW01");
    await ui.selectColumn("pipeline");
    await recommend(2, 4);
    await ui.choose(2, 4);
    await checkpoint("jw01", "JW01 独立流水四格 446、384、409、316 步；联合节省 130 步，交互项 +31 步",
      jw("delta"), async () => {
        const facts = await ui.js(`({ times: ${JSON.stringify(["00", "10", "01", "11"])}.map(key =>
          Number(document.querySelector('[data-testid="jw-corner-'+key+'"]')?.dataset.time)),
          cutSaved: Number((${jw("cut-saved")})?.dataset.value),
          windowSaved: Number((${jw("window-saved")})?.dataset.value),
          jointSaved: Number((${jw("joint-saved")})?.dataset.value),
          interaction: Number((${jw("interaction")})?.dataset.value),
          peakSaved: Number((${jw("peak-saved")})?.dataset.value) })`);
        assert.deepEqual(facts, { times: [446, 384, 409, 316], cutSaved: 62, windowSaved: 37,
          jointSaved: 130, interaction: 31, peakSaved: 544 });
        return facts;
      });

    // 2/4: the same cut becomes feasible and infeasible as batch membership changes.
    await load("JW04");
    await ui.selectColumn("pipeline");
    await ui.choose(2, 2);
    const capacityCases = [[2, 2, 1744, 112], [3, 1, 1632, 0], [4, 1, 1744, 112]];
    const capacityCard = (window, batch) => jw(`capacity-card-${window}-${batch}-1`);
    await checkpoint("jw04", "JW04 切点 2、R1：窗口 2 缺 112 B，窗口 3 刚好放入，窗口 4 再缺 112 B",
      jw("capacity"), async () => {
        const windows = [];
        for (const [window, batch, required, gap] of capacityCases) {
          const control = capacityCard(window, batch);
          await ui.wait(visible(control), `JW04 window ${window} R1 accounting`);
          const data = await ui.js(dataOf(control));
          const actual = Object.fromEntries(["window", "rank", "batch", "required", "capacity", "gap"]
            .map(field => [field, Number(data[field])]));
          assert.deepEqual(actual, { window, rank: 1, batch, required, capacity: 1632, gap });
          assert.equal((await ui.cellData(2, window)).status, gap ? "blocked" : "completed");
          windows.push(actual);
        }
        assert.equal((await ui.cellData(2, 1)).status, "completed");
        return { windows };
      });
    if (!real) {
      for (const [window, batch, required, gap] of capacityCases) {
        await ui.choose(2, window);
        await ui.click(capacityCard(window, batch), `open R1 batch accounting for (${2},${window})`);
        const account = jw("capacity-account");
        await ui.wait(visible(account), "R1 row accounting");
        const data = await ui.js(dataOf(account));
        assert.deepEqual([data.window, data.batch, data.rank, data.required, data.gap],
          [window, batch, 1, required, gap].map(String));
        if (window === 2) assert.match(await ui.js(textOf(account)), /C[\s\S]*D/);
      }
    }

    // 3/4: budget changes recommendation without touching the computed matrix.
    await load("JW01");
    await ui.selectColumn("pipeline");
    await ui.peakLimit(1744);
    await recommend(2, 2);
    await ui.choose(2, 3);
    await checkpoint("jw01-limit", "JW01 上限 1,744 B：推荐 (2,2) 为 384 步，(2,3) 同速但多 112 B",
      jw("witness"), async () => {
        const recommendation = await recommend(2, 2);
        const selected = await ui.cellData(2, 3);
        const witness = await ui.js(dataOf(jw("witness")));
        assert.equal(selected.eligible, "false");
        assert.equal(selected.frontier, "false");
        const facts = { recommended: coords(recommendation), time: Number(recommendation.time),
          peak: Number(recommendation.peak), selected: coords(selected), selectedTime: Number(selected.time),
          selectedPeak: Number(selected.peak), witness: coords(witness), peakGap: Number(witness.peakGap) };
        assert.deepEqual(facts, { recommended: [2, 2], time: 384, peak: 1744, selected: [2, 3],
          selectedTime: 384, selectedPeak: 1856, witness: [2, 2], peakGap: 112 });
        return facts;
      }, "jw01Limit");

    if (!real) {
      assert.equal(await ui.js(`(${jw("apply")})?.disabled`), true, "over-budget selection cannot be applied");
      const deliveryC = query('[data-testid="jw-deliveries"] tr[data-row="C"][data-token="1"]');
      const cWindowThree = await ui.js(dataOf(deliveryC));
      assert.equal(cWindowThree.step, "254");
      const originalDraft = await ui.js(draftSnapshot);
      await ui.select(jw("fixture"), "JW03", "preview a different source");
      await ui.click(jw("preview-fixture"), "preview JW03 while JW01 is selected");
      await ui.fact(tr("preview-text"), /JW03/, "source preview identifies the incoming fixture");
      await ui.press("cancel", "cancel the source preview");
      await ui.wait(focused(jw("preview-fixture")), "source preview cancel restores focus");
      assert.deepEqual(await ui.js(draftSnapshot), originalDraft, "source preview cancel preserves input");
      assert.equal((await ui.cellData(2, 3)).selected, "true");
      await ui.selectColumn("shared");
      const selected = await ui.cellData(2, 3);
      assert.deepEqual([selected.selected, selected.time, selected.frontier], ["true", "381", "true"]);
      await ui.selectColumn("pipeline");
      await ui.click(jw("witness-select"), "jump to the dominating coordinate");
      await ui.wait(`(${cell(2, 2)})?.dataset.selected==="true"`, "witness selected");
      const cWindowTwo = await ui.js(dataOf(deliveryC));
      assert.deepEqual([cWindowTwo.batch, cWindowTwo.step], ["2", "322"]);
      evidence.observations.jw01DeliveryC = { window2: Number(cWindowTwo.step), window3: Number(cWindowThree.step) };
      const before = await ui.js(draftSnapshot);
      await ui.click(jw("apply"), "preview joint application");
      await ui.wait(visible(tr("preview-text")), "application preview visible");
      await ui.press("cancel", "cancel application preview");
      await ui.wait(focused(jw("apply")), "application cancel restores focus");
      assert.deepEqual(await ui.js(draftSnapshot), before, "cancel leaves the draft intact");
      await ui.click(jw("apply"), "preview joint application again");
      await ui.press("confirm", "confirm joint application");
      await ui.wait(`(${editor("cut")})?.value==="2" && (${editor("window")})?.value==="2"`, "joint application updates coordinate");
      assert.deepEqual(await ui.js(draftSnapshot), before.map(([key, value]) => [key, key === "cut" ? "2" : value]));
      await ui.run("JW01-applied", [520, 384, 384]);
      await ui.press("cutwindow");
      await ui.peakLimit(null);
      assert.equal((await ui.search("JW01-after-apply")).cells, 12);
      await ui.choose(3, 3);
      const dominatedDraft = await ui.js(draftSnapshot);
      await ui.click(jw("apply"), "preview a dominated coordinate that changes both fields");
      await ui.fact(tr("preview-text"), /支配/, "application preview includes the dominance witness");
      await ui.press("confirm", "apply the selected dominated coordinate");
      await ui.wait(`(${editor("cut")})?.value==="3" && (${editor("window")})?.value==="3"`, "both draft fields update");
      assert.deepEqual(await ui.js(draftSnapshot), dominatedDraft.map(([key, value]) =>
        [key, key === "cut" || key === "window" ? "3" : value]));
      assert.equal(await ui.js(`Boolean(${tr("stale")})`), true, "existing manual result becomes stale");
      evidence.observations.apply = { cancelledUnchanged: true, confirmed: [2, 2], bothFieldsChanged: [3, 3] };

      await load("JW03");
      await ui.selectColumn("pipeline");
      await ui.choose(2, 4);
      assert.equal(await ui.js(`(${jw("apply")})?.disabled`), true, "blocked selection cannot be applied");
      const blocked = await ui.cellData(2, 4);
      assert.equal(blocked.status, "blocked");
      await ui.peakLimit(1744);
      await recommend(2, 2);
      assert.equal((await ui.cellData(2, 4)).status, "blocked", "recommendation cap preserves hardware status");
      await ui.press("editor");
      await ui.fill(editor("capacities[1]"), 1968, "raise physical R1 capacity one byte");
      await ui.press("cutwindow");
      await ui.wait(visible(jw("stale")), "edited capacity marks joint result stale");
      assert.equal(await ui.js(`(${jw("save-record")})?.disabled`), true, "stale result cannot be captured");
      await ui.click(jw("restore-search"), "preview frozen source of stale JW03");
      await ui.press("cancel");
      assert.equal(await ui.js(`(${editor("capacities[1]")}).value`), "1968");
      await ui.click(jw("restore-search"), "restore JW03 from the stale search");
      await ui.press("confirm");
      assert.equal(await ui.js(`(${editor("capacities[1]")}).value`), "1967");
      await ui.press("cutwindow");
      await ui.wait(visible(jw("stale")), "restoring the input still requires a fresh search");
      assert.equal(await ui.js(`(${jw("apply")})?.disabled`), true);
      await ui.press("editor");
      await ui.fill(editor("capacities[1]"), 1968, "repeat physical one-byte increase");
      await ui.press("cutwindow");
      await ui.peakLimit(null);
      assert.equal((await ui.search("JW03-fit")).cells, 12);
      const fit = await ui.cellData(2, 4);
      assert.deepEqual([fit.status, fit.time, fit.peak], ["completed", "316", "1968"]);
      evidence.observations.jw03 = { before: blocked.status, after: fit.status, stale: true, required: Number(fit.peak) };

      await load("JW02", 8);
      await ui.selectColumn("pipeline");
      await recommend(2, 2);
      const tied = [];
      for (const cut of [3, 2]) {
        await ui.click(jw(`frontier-${cut}-2`), `select tied frontier point (${cut},2)`);
        const point = await ui.cellData(cut, 2);
        assert.deepEqual([point.time, point.peak, point.selected, point.frontier], ["254", "2512", "true", "true"]);
        tied.push(coords(point));
      }
      evidence.observations.jw02 = { tied, time: 254, peak: 2512 };
      await shot("jw02-ties", jw("frontier"));

      await load("JW06");
      await ui.selectColumn("pipeline");
      await ui.peakLimit(2000);
      await recommend(2, 4);
      await ui.peakLimit(2512);
      await recommend(3, 2);
      await ui.peakLimit(null);
      await recommend(3, 4);
      evidence.observations.jw06 = { recommendations: [[2, 4], [3, 2], [3, 4]] };

      await load("JW07");
      await ui.selectColumn("pipeline");
      await ui.choose(2, 4);
      await ui.click(jw("open-trace"), "open JW07 packet trace");
      await ui.select(trace("handoff-row"), "D", "select D for the handoff");
      await ui.click(trace("find-handoff"), "locate the first D handoff");
      const packet = await ui.js(dataOf(trace("packet")));
      assert.deepEqual([packet.ready, packet.start], ["248", "344"]);
      assert.match(packet.previous, /^\d+$/);
      await ui.select(trace("trace-row"), "D", "filter the original packet trace");
      await ui.click(trace("previous-packet"), "follow the preceding packet in the same direction");
      await ui.wait(`(${trace("trace-detail")})?.dataset.packet===${JSON.stringify(packet.previous)}`, "preceding packet selected");
      await ui.select(trace("trace-row"), "B", "inspect a different row while following the predecessor");
      await ui.click(trace("return"), "return to D packet observation");
      assert.equal(await ui.js(`(${trace("trace-row")}).value`), "D", "return restores the trace filter");
      await ui.wait(focused(trace("previous-packet")), "packet return restores focus");
      assert.deepEqual(await ui.js(dataOf(trace("packet"))), packet);
      assert.equal(await ui.js(`(${jw("handoff-row")}).value`), "D", "trace return preserves the chosen handoff row");
      await ui.key("Escape");
      await ui.wait(focused(jw("open-trace")), "Escape restores trace-opening focus");
      assert.equal((await ui.cellData(2, 4)).selected, "true");
      evidence.observations.jw07 = { ready: 248, start: 344, previous: Number(packet.previous), returned: true };

      await load("JW09");
      await ui.selectColumn("pipeline");
      assert.equal((await ui.cellData(2, 4)).status, "completed");
      await load("JW10");
      await ui.selectColumn("pipeline");
      assert.equal((await ui.cellData(2, 4)).status, "interrupted");
      evidence.observations.faultBoundary = { at316: "completed", at315: "interrupted" };
    }

    // 4/4: largest search, exact last delivery, and focus restoration.
    await ui.loadFixture("JW12");
    if (!real) {
      await ui.click(jw("run"), "start JW12 for cancellation");
      const progress = jw("progress");
      const cancel = jw("cancel");
      await ui.wait(`(${progress})?.dataset.total==="120" && ${visible(cancel)}`, "maximum search shows progress");
      await ui.js(`(${cancel}).addEventListener('click', event => {
        if (event.isTrusted) globalThis.__p42CancelledProgress = ${dataOf(progress)};
      }, { capture: true, once: true })`);
      await ui.click(jw("cancel"), "cancel maximum search");
      await ui.wait(`!(${progress})?.dataset.total && !${visible(cancel)}`, "cancelled joint search releases controls");
      await ui.fact(tr("status"), /联合搜索已取消/, "cancellation is reported");
      assert.equal(await ui.js(`(${jw("save-record")})?.disabled`), true, "cancelled search cannot be captured");
      assert.equal(await ui.js(`(${jw("matrix")})?.querySelectorAll('[data-testid^="jw-cell-"]').length`), 12,
        "cancellation preserves only the previous complete matrix");
      const observed = await ui.js("globalThis.__p42CancelledProgress");
      const done = Number(observed.done);
      assert(Number.isInteger(done) && done >= 0 && done < 120, "cancellation precedes full search completion");
      assert.equal(observed.total, "120");
      evidence.observations.cancelled = { progress: observed, retainedCells: 12, noCapture: true };
    }
    assert.equal((await ui.search("JW12")).cells, 120);
    await ui.selectColumn("pipeline");
    await ui.choose(8, 8);
    await ui.click(jw("show-last"), "open JW12 last-delivery evidence");
    const last = trace("trace-detail");
    await checkpoint("jw12", "JW12 独立流水 (8,8) 末次交付：H 第 8 位置、第 16 层、17,904 步", last, async () => {
      const data = await ui.js(dataOf(last));
      const { row, token, layer, step } = data;
      const facts = { row, token, layer, step };
      assert.deepEqual(facts, { row: "H", token: "8", layer: "16", step: "17904" });
      return facts;
    });
    await ui.click(jw("trace-back"), "return from JW12 last delivery");
    await ui.wait(focused(jw("show-last")), "last delivery return restores focus");
    assert.equal((await ui.cellData(8, 8)).selected, "true");
    if (real) {
      assert.equal(evidence.assistedConfirmations.length, 4);
      evidence.returnAfterManual = true;
      await shot("jw12-return", cell(8, 8));
      manual.signal.throwIfAborted();
      evidence.manualCompletedAt = new Date().toISOString();
    } else {
      for (const size of matrix) {
        const check = await checks.resize(size);
        const first = cell(1, 1);
        const final = cell(15, 8);
        const baseline = cell(8, 8);
        const scroller = jw("matrix-scroll");
        await ui.reveal(baseline);
        await ui.js(`(${baseline}).focus()`);
        await ui.key("Home", 2);
        await ui.wait(focused(first), "Ctrl+Home reaches matrix first cell");
        assert.equal((await ui.cellData(1, 1)).time, "32128");
        await ui.key("Enter");
        await ui.wait(`(${first})?.dataset.selected==="true"`, "Enter selects the first cell");
        await ui.key("ArrowRight");
        await ui.wait(focused(cell(2, 1)), "right arrow moves to the next cut");
        assert.equal((await ui.cellData(1, 1)).selected, "true", "arrow focus preserves selection until Enter");
        await ui.key("End", 2);
        await ui.wait(focused(final), "Ctrl+End reaches matrix last cell");
        assert.equal((await ui.cellData(15, 8)).time, "30056");
        await ui.key("Enter");
        await ui.wait(`(${final})?.dataset.selected==="true"`, "Enter selects the last cell");
        await ui.wait("document.hasFocus() && document.activeElement.matches(':focus-visible')", "keyboard focus visible on the last cell");
        const scroll = await ui.js(`(() => { const el = (${scroller}); return { left: el.scrollLeft,
          width: el.clientWidth, content: el.scrollWidth }; })()`);
        if (size[0] === 960 || size[2] > 1) assert(scroll.content > scroll.width, "narrow matrix allows local overflow");
        if (scroll.content > scroll.width) assert(scroll.left > 0, "last cut scrolls the matrix locally");
        check.localScroll = scroll;
        check.matrixEndpoints = [[1, 1], [15, 8]];
        await shot(`grid-last-${size.join("-")}`, final);

        await ui.key("ArrowLeft");
        await ui.wait(focused(cell(14, 8)), "left arrow moves back across the last window");
        for (let cut = 13; cut >= 8; cut--) {
          await ui.key("ArrowLeft");
          await ui.wait(focused(cell(cut, 8)), `move focus to cut ${cut}`);
        }
        await ui.key("Enter");
        await ui.wait(`(${baseline})?.dataset.selected==="true"`, "keyboard returns selection to (8,8)");
        const baselineText = await ui.js(textOf(baseline));
        const baselineData = await ui.cellData(8, 8);
        assert.match(baselineText, /17,904/);
        assert.deepEqual([baselineData.time, baselineData.peak], ["17904", "38704"]);
        assert.match(await ui.js(`(${baseline}).getAttribute('aria-label')`), /17,904.*38,704/);
        check.numbers = { time: 17904, peak: 38704, displayed: baselineText };
        await shot(`grid-${size.join("-")}`, baseline);
        await ui.key("Tab");
        await ui.wait("document.hasFocus() && document.activeElement.matches(':focus-visible')", "visible keyboard focus after Tab");
        check.keyboardFocusVisible = true;
        check.rootOverflow = await ui.js(overflow);
        check.selected = (await ui.cellData(8, 8)).selected;
        assert.equal(check.rootOverflow, false);
        assert.equal(check.selected, "true");
      }
      await ui.run("JW12-manual", [32128, 17904, 17880]);
      await ui.press("cutsearch", "return to fixed-window Phase 41 search");
      await ui.wait(visible(query('[data-testid="cs-run"]')), "Phase 41 search entry remains usable");
      await ui.press("editor");
      await ui.press("save-setup", "retain scene A before switching scenes");
      await ui.press("confirm");
      await ui.press("cutwindow");
      await ui.click(jw("run"), "start a new JW12 search before leaving scene A");
      await ui.wait(`(${jw("progress")})?.dataset.total==="120"`, "scene A is running");
      await ui.press("close", "return to the workbench");
      await ui.wait(visible(query('[aria-controls="workbench-tools"]')), "workbench remains reachable");
      await ui.click("Array.from(document.querySelectorAll('button')).find(b=>b.innerText.trim()==='冻结 A 并复制 B')", "copy A into B");
      await ui.fact(query('[data-testid="scenario-active"]'), /^B/, "scene B is active");
      await ui.open();
      await ui.press("cutwindow");
      assert.equal(await ui.js(visible(jw("results"))), false, "no scene A result appears in B");
      await load("JW01-single", 1);
      assert.equal((await ui.cellData(1, 1)).time, "68");
      assert.equal(await ui.js(visible(jw("stale"))), false);
      evidence.observations.sceneIsolation = { leftRunning: "A", active: "B", cells: 1, end: 68 };
      evidence.observations.originalEntries = { manual: true, cutSearch: true, workbench: true };
    }
    assert.deepEqual(evidence.consoleExceptions, []);
    evidence.pass = true;
  } catch (error) {
    evidence.error = error.stack ?? String(error);
    console.error(evidence.error);
    if (contents && !contents.isDestroyed()) {
      evidence.visible = await contents.executeJavaScript("document.body.innerText.slice(-3500)").catch(() => null);
      await shot?.("failure").catch(() => {});
    }
  } finally {
    evidence.exitCode = evidence.pass ? 0 : 1;
    if (contents && !contents.isDestroyed() && contents.debugger.isAttached()) contents.debugger.detach();
    await report.finish(timer);
    app.exit(evidence.exitCode);
  }
}

main().catch(error => { console.error(error); app.exit(1); });
