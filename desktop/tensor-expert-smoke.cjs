const assert = require("node:assert/strict");
const { mkdtempSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { app, screen } = require("electron");
const { start } = require("./main.cjs");
const {
  makeEvidence, tensorExpertDriver, te, id, query, textOf, focused, overflow, visible, totals, sleep,
} = require("./tensor-expert-driver.cjs");

const real = process.argv.includes("--real-scale");
app.setPath("userData", mkdtempSync(path.join(os.tmpdir(), "llmlab-p39-smoke-")));
if (!real) app.disableHardwareAcceleration();
app.commandLine.appendSwitch("disable-renderer-backgrounding");

const matrix = [[1380, 900, 1], [1040, 760, 1], [1040, 760, 1.25], [960, 680, 1]];
const under = (control, selector) => `(${control})?.querySelector(${JSON.stringify(selector)})`;
const inViewport = (control) => `(()=>{const el=(${control});if(!el?.checkVisibility())return false;
  const r=el.getBoundingClientRect();
  return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));})()`;

function confirmWithF8(win, signal) {
  return new Promise((resolve, reject) => {
    const contents = win.webContents;
    let press;
    const timer = setTimeout(() => finish(Error("等待 F8 超时")), 240000);
    const blur = () => { press = undefined; };
    const abort = () => finish(signal.reason);

    function finish(error, confirmation) {
      clearTimeout(timer);
      contents.removeListener("before-input-event", input);
      win.removeListener("blur", blur);
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve(confirmation);
    }

    function input(_event, key) {
      if (key.key !== "F8" || !win.isFocused() || !contents.isFocused()) return;
      // Cancelling keyDown can suppress the matching keyUp on Windows.
      if (key.type === "keyDown") {
        if (key.isAutoRepeat || key.control || key.alt || key.shift || key.meta) {
          blur();
          return;
        }
        press = {
          key: key.key, code: key.code, time: new Date().toISOString(),
          foreground: true, autoRepeat: key.isAutoRepeat,
        };
      } else if (key.type === "keyUp" && press) {
        finish(null, { ...press, releasedAt: new Date().toISOString() });
      }
    }

    if (signal.aborted) {
      finish(signal.reason);
      return;
    }
    contents.on("before-input-event", input);
    win.on("blur", blur);
    signal.addEventListener("abort", abort, { once: true });
  });
}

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

  async function shot(label, control) {
    if (control) {
      await ui.reveal(control);
      await ui.wait(inViewport(control), "screenshot target in viewport " + label);
    }
    await report.shot(label, async () => (await contents.capturePage()).toPNG());
  }

  async function measure(targetDip) {
    const bounds = win.getBounds();
    return {
      time: new Date().toISOString(),
      targetDip,
      actualDip: win.getSize(),
      pixelBounds: screen.dipToScreenRect(win, bounds),
      displayScale: screen.getDisplayMatching(bounds).scaleFactor,
      pageZoom: contents.getZoomFactor(),
      dpr: await ui.js("devicePixelRatio"),
      forced: app.commandLine.hasSwitch("force-device-scale-factor"),
      rootOverflow: await ui.js(overflow),
    };
  }

  function checkWindow(check, zoom) {
    const tolerance = real ? 2 : 0;
    assert(check.actualDip.every((size, i) => Math.abs(size - check.targetDip[i]) <= tolerance),
      "window size " + JSON.stringify(check));
    assert(Math.abs(check.pageZoom - zoom) < 0.001, "requested page zoom");
    assert.equal(check.dpr, real ? 1.25 : zoom, "effective device pixel ratio");
    assert.equal(check.rootOverflow, false, "no horizontal root overflow");
    if (real) {
      assert.equal(check.displayScale, 1.25, "Windows system scale must be 125%");
      assert.equal(check.forced, false, "Windows system scale must be unforced");
    } else {
      assert.equal(app.commandLine.getSwitchValue("force-device-scale-factor"), "1", "automated device scale");
    }
  }

  async function resize([width, height, zoom]) {
    let requested = [width, height];
    const tolerance = real ? 2 : 0;
    for (let attempt = 0; attempt < 4; attempt++) {
      win.setSize(...requested);
      await sleep(125);
      const actual = win.getSize();
      if (actual.every((size, i) => Math.abs(size - [width, height][i]) <= tolerance)) break;
      requested = [requested[0] + width - actual[0], requested[1] + height - actual[1]];
    }
    if (!real) contents.setZoomFactor(zoom);
    await sleep(150);
    const check = await measure([width, height]);
    evidence.windows.push(check);
    checkWindow(check, zoom);
    return check;
  }

  async function observe(label, instruction, control, verify) {
    await ui.reveal(control);
    await ui.wait(inViewport(control), "manual observation in viewport " + label);
    await verify();
    const position = evidence.assistedConfirmations.length + 1;
    const prompt = position + "/4 " + instruction + " · 核实后按一下 F8";
    console.log(prompt);
    win.setTitle(prompt);
    win.focus();
    const confirmation = await confirmWithF8(win, manual.signal);
    assert(win.isFocused() && contents.isFocused(), "manual observation remains in the foreground");
    assert.equal(await ui.js(inViewport(control)), true, "manual observation remains visible");
    const facts = await verify();
    const measurement = await measure([1040, 760]);
    checkWindow(measurement, 1);
    const focus = await ui.js(`(()=>{const field=document.activeElement;return {
      document:document.hasFocus(), testId:field?.getAttribute('data-testid')??null,
      label:field?.getAttribute('aria-label')??field?.innerText?.trim().slice(0,120)??null,
      tag:field?.tagName??null};})()`);
    assert.equal(focus.document, true, "document remains focused after F8");
    await shot(label);
    evidence.assistedConfirmations.push({
      position, instruction, ...confirmation, values: facts, measurement, focus,
      screenshot: evidence.screenshots.at(-1),
    });
    console.log(position + "/4 确认成功 · " + instruction);
    win.setTitle("正在定位下一项，请稍候");
  }

  async function choose(degree) {
    await ui.press("column-" + degree);
    await ui.wait(`(${te("column-" + degree)})?.getAttribute('aria-pressed')==='true'`, "selected TP " + degree);
  }

  async function runFixture(name, expected = totals[name]) {
    await ui.sample(name);
    if (expected) return ui.run(name, expected);
    if (!await ui.js(visible(te("run")))) await ui.press("editor");
    await ui.press("run", "run " + name);
    await ui.fact(te("status"), /^比较完成/, "completed comparison " + name, 120000);
    if (!await ui.js(visible(te("overview")))) await ui.press("results");
  }

  async function assertText(control, pattern, label) {
    assert.equal(await ui.js(visible(control)), true, label + " is visible");
    const actual = await ui.js(textOf(control));
    assert.match(actual, pattern, label);
    return actual;
  }


  async function namedButton(control, name) {
    const target = `Array.from((${control})?.querySelectorAll("button")??[])
      .find(button=>button.textContent.trim()===${JSON.stringify(name)}&&button.checkVisibility())`;
    await ui.click(target, name);
  }

  async function view(name) {
    await ui.press("view-" + name);
  }

  async function capacity(fits = false) {
    await runFixture(fits ? "TE05-fit" : "TE05");
    await choose(2);
    await view("memory");
    await ui.press("card-1", "inspect non-home Rank 1");
    const verify = async () => {
      const card = await assertText(te("card-detail"),
        fits ? /^R1\b.*常驻.*800 B.*净可用.*880 B/s : /^R1\b.*常驻.*800 B.*净可用.*879 B/s,
        "R1 resident and available bytes");
      const request = await assertText(te("request-fit-A"),
        fits ? /80 B.*880 B.*恰好可放/s : /80 B.*880 B.*单行缺 1 B/s, "R1 trial admission of A");
      const resident = await exact("card-resident", 800);
      const available = await exact("card-available", fits ? 880 : 879);
      const rowBytes = await exact("request-bytes", 80);
      return { card, request, resident, available, rowBytes };
    };
    const control = te("request-fit-A");
    await ui.wait(visible(control), "visible trial admission");
    return { control, verify };
  }

  async function legacyPanels() {
    const entry = query('[aria-controls="workbench-tools"]');
    for (const mode of ["tensor", "hybrid"]) {
      await ui.click(entry, "open experiment tools");
      await ui.click(id("toggle-" + mode), "open legacy " + mode);
      await ui.click(id(mode + "-close"), "return from legacy " + mode);
    }
    await ui.open();
    await ui.press("parent", "return to EP");
    await ui.click(id("expert-balance-mode"), "open LB from EP");
    await ui.click(id("balance-rebalance-mode"), "open RB from LB");
    await ui.click(id("rebalance-migration-mode"), "open WM from RB");
    await ui.click(id("wm-parent"), "return to RB");
    await ui.click(id("rb-balance-mode"), "return to LB");
    await ui.click(id("balance-expert-mode"), "return to EP");
    await ui.click(id("expert-tensor-expert-mode"), "return from EP to TP+EP");
    evidence.observations.legacyPanels = ["TP", "TP+PP", "EP", "LB", "RB", "WM"];
  }


  async function copyExpert() {
    async function expertFixture(name) {
      await ui.press("parent", "return to expert placement");
      await ui.select(id("expert-example"), name, "EP source sample");
      await ui.click(id("expert-example-preview"), "preview " + name);
      await ui.click(id("expert-confirm"), "confirm " + name);
      await ui.fact(id("expert-status"), new RegExp(name), "loaded " + name);
    }

    await expertFixture("EP02");
    const status = await ui.js(textOf(id("expert-status")));
    await ui.click(id("expert-tensor-expert-mode"), "open TP+EP with EP02 as the source");
    await ui.press("editor");
    const prior = await ui.js(textOf(te("status")));
    await ui.press("from-expert");
    await ui.fact(te("preview-text"), /不修改原专家并行.*2 卡.*R = 0/s, "EP02 copy preview and isolated ownership");
    await ui.press("cancel");
    assert.equal(await ui.js(textOf(te("status"))), prior, "cancelled EP preview leaves the TP+EP draft intact");
    await ui.press("from-expert");
    await ui.press("confirm");
    await ui.fact(te("status"), /^已载入 专家并行/, "EP02 copied only after confirmation");
    await ui.run("EP02 copy", totals.TE08);
    await ui.press("parent");
    assert.equal(await ui.js(textOf(id("expert-status"))), status, "TP+EP copy leaves the EP origin intact");
    await ui.click(id("expert-tensor-expert-mode"), "return to TP+EP");

    await expertFixture("EP05-mla");
    await ui.click(id("expert-tensor-expert-mode"), "check MLA source rejection in TP+EP");
    await ui.press("editor");
    await ui.press("from-expert");
    evidence.observations.mlaRejection = await ui.fact(te("error"), /GQA|MLA/, "unsupported MLA source is refused");
    assert.equal(await ui.js(visible(te("confirm"))), false, "unsupported input cannot be committed");
  }

  async function cancelSourcePreview() {
    await ui.press("editor");
    const previous = await ui.js(textOf(te("status")));
    await ui.select(te("fixture"), "TE02", "preview a different source");
    await ui.press("preview");
    await ui.wait(visible(te("cancel")), "source replacement offers cancellation");
    await ui.key("Escape");
    await ui.wait(`!${visible(te("cancel"))}&&${focused(te("preview"))}`,
      "Esc cancels source preview and restores the trigger");
    assert.equal(await ui.js(textOf(te("status"))), previous, "source preview leaves the draft status intact");
  }

  async function serviceCases() {
    for (const name of ["TE03", "TE03-same", "TE04-manual", "TE07", "TE08", "TE11", "TE11-slow-restored"]) {
      await runFixture(name);
    }
    await runFixture("TE06");
    await choose(2);
    await view("requests");
    const requests = te("requests");
    const requestRow = (name) => `Array.from((${requests})?.querySelectorAll("tbody tr")??[])
      .find(row=>row.querySelector("th")?.firstChild?.textContent===${JSON.stringify(name)})`;
    await namedButton(requestRow("A"), "0 步");
    const waiting = await ui.fact(requests, /活动请求 A · 当前排队 B → C.*队首 B.*R1.*当前差 80 B/s, "FIFO head B blocks C on R1");
    await namedButton(requestRow("B"), "31 步");
    const admitted = await ui.fact(requests, /活动请求 B、C · 当前排队 无/, "B and C are admitted together after A releases");
    evidence.observations.TE06.fifo = { waiting: waiting.slice(0, 450), admitted: admitted.slice(0, 450) };
    await runFixture("TE06-wide");

    await runFixture("TE10");
    const blocked = `(${te("column-2")})?.closest('article')`;
    evidence.observations.TE10.blocked = await ui.fact(blocked, /预检受阻/, "T=2 reports its missing direction");
    await runFixture("TE10-slow");
  }

  async function cancelAndResume(runPreviouslyObserved) {
    await ui.sample("TE12-grid");
    const beforeCancel = performance.now();
    await ui.press("next-stage", "start TE12-grid one stage at a time");
    const first = await ui.fact(te("status"), /^已暂停.*TP 1 · 第 1 轮/, "one stage settles and pauses", 120000);
    await ui.press("next-round", "continue TE12-grid one round");
    const next = await ui.fact(te("status"), /^已暂停.*TP 1 · 第 2 轮/, "next round starts paused", 120000);
    await ui.press("stop", "cancel TE12-grid at a settled boundary");
    await ui.fact(te("status"), /^已取消/, "grid cancellation");
    await ui.press("results");
    await runPreviouslyObserved();
    evidence.observations.cancelRun = { first, next, elapsedMs: Math.round(performance.now() - beforeCancel) };

    await ui.press("next-stage", "restart the maximum grid in stage mode");
    await ui.fact(te("status"), /^已暂停/, "grid reaches a new paused boundary", 120000);
    await ui.press("resume", "resume the complete comparison");
    await ui.press("pause", "ask to pause continuous comparison");
    await ui.fact(te("status"), /^已暂停/, "continuous comparison pauses at a settled boundary", 120000);
    await ui.press("resume", "resume and settle all columns");
    await ui.fact(te("status"), /^比较完成 · 3 列已结算/, "all TE12-grid columns settle", 120000);
    await ui.wait(visible(te("overview")), "maximum grid comparison visible");
  }

  async function verifyLargeRecord() {
    await ui.fill(te("name"), "TE12-grid cancellation evidence", "maximum comparison name");
    await ui.press("save-record", "capture completed TE12-grid");
    await ui.press("confirm");
    await ui.fact(te("check"), /^未复核$/, "new maximum comparison waits for verification");
    await ui.press("verify", "start independent recomputation");
    const started = performance.now();
    await ui.press("stop", "cancel independent recomputation");
    await ui.fact(te("status"), /^已取消/, "recomputation acknowledges cancellation");
    await ui.fact(te("check"), /^未复核$/, "cancelled verification publishes no result");
    await ui.press("results");
    await ui.wait(visible(te("overview")), "maximum comparison remains visible after cancelling its replay");
    await ui.press("history");
    await ui.fact(te("check"), /^未复核$/, "cancelled run still has no delayed check");
    const cancelElapsedMs = Math.round(performance.now() - started);
    await ui.press("verify", "complete independent recomputation");
    const outcome = await ui.fact(te("check"), /^复算一致$/, "maximum comparison replays exactly", 120000);
    evidence.observations.replay = { cancelElapsedMs, outcome };
  }


  async function jump(step) {
    await ui.fill(te("step"), step, "absolute logical step " + step);
    await ui.press("jump");
    await ui.wait(`${te("current-step")}?.dataset.step===${JSON.stringify(String(step))}`, "jumped to logical step " + step);
  }

  async function stage(phase, ring, iteration) {
    const options = `Array.from((${te("stage")})?.options??[])`;
    const value = await ui.wait(`(${options}).find(option=>option.dataset.phase===${JSON.stringify(phase)}&&
      option.dataset.ring===${JSON.stringify(ring)}&&option.dataset.iteration===${JSON.stringify(iteration)})?.value`,
    "rendered stage " + phase + " " + (ring ?? ""));
    await ui.select(te("stage"), value, phase + (ring ? " " + ring : ""));
  }

  async function exact(name, expected) {
    const control = te(name);
    assert.equal(await ui.js(visible(control)), true, "visible value " + name);
    const actual = await ui.js(`(${control})?.getAttribute("value")`);
    assert.equal(actual, String(expected), name);
    return actual;
  }

  async function traceTE01() {
    await runFixture("TE01");
    await choose(2);
    const delta = await ui.fact(te("delta-2"), /\+4 步/, "TE01 T=2 adds four steps");
    await jump(31);
    await view("routing");
    await ui.press("ticket-A-1-1-2", "select A, position 1, layer 1, second choice");
    await ui.press("cell-0-1", "inspect the corresponding X[0,1] matrix cell");
    await ui.fact(te("route-cell"), /^X\[0,1\] · 1 份选择$/, "TE01 has one cross-group choice");
    const ticket = await ui.fact(te("ticket-detail"), /E2.*跨组.*\[0, 96\).*\[96, 192\)/s,
      "both shards of the remote expert");
    await ui.press("dispatch-1", "trace channel j=1");
    await exact("message-bytes", 16);
    const later = await ui.fact(te("current-message"), /R1.*R3.*N0 → N1/s, "j=1 uses N0 to N1");
    await ui.press("previous-message", "show the previous packet on the same direction");
    const previous = await ui.fact(te("current-message"), /R0.*R2.*N0 → N1/s, "find the N0 to N1 predecessor");
    await ui.press("return");
    await ui.wait(focused(te("cell-0-1")), "return restores focus to the original matrix cell");
    await namedButton(te("ticket-detail"), "专家环来源 · R2");
    await ui.fact(te("current-message"), /发送块 \/ 来源.*j0 \+ j1/s, "both expert shard contributions");
    await ui.press("merge-trace", "follow the same choice to weighted merge");
    const merge = await ui.fact(te("merge"), /原序归位与加权合并 · 已提交.*E0 → 槽 1、E2 → 槽 2/s,
      "the two choices merge in their original order");
    await ui.press("return");
    await ui.wait(focused(te("cell-0-1")), "nested trace returns to the original cell");
    await choose(4);
    const local = await ui.fact(te("ticket-detail"), /A · 位置 1 · 选择 2 · E2 · 第 1 层 · 逻辑本地/, "T=4 retains the logical selection");
    await shot("te01-local", under(te("ticket-detail"), "strong"));
    evidence.observations.TE01.trace = { delta, ticket, later, previous, merge, local };

    await cancelSourcePreview();
    await ui.press("results");
    await ui.comparison(totals.TE01, "TE01 retained after cancelling the TE02 preview");
    await runFixture("TE02");
    await ui.fact(te("delta-2"), /−4 步|-4 步/, "TE02 T=2 saves four steps");
  }

  async function ringTE04() {
    await runFixture("TE04");
    await choose(2);
    await stage("expert-ring", "reduce-scatter", "0");
    await ui.select(te("direction"), JSON.stringify(["N0", null, "N1", null]), "two ring groups on N0 to N1");
    const ledger = te("message-ledger");
    const control = under(ledger, "tbody tr:first-child td:nth-child(3)");
    const verify = async () => {
      const rows = await ui.js(`Array.from((${ledger})?.querySelectorAll('tbody tr')??[],row=>row.innerText)`);
      assert.equal(rows.length, 2, "two physical packets in the same direction");
      assert.match(rows[0], /R0 → R1.*G0.*N0 → N1 · 跨机.*17 \/ 17 \/ 19.*2 步 \/ 0 步/s);
      assert.match(rows[1], /R2 → R3.*G1.*N0 → N1 · 跨机.*17 \/ 19 \/ 21.*2 步 \/ 2 步/s);
      return {
        rows, round: await assertText(under(te("ring"), "h4"), /^专家环 · 归约散射 1$/, "first expert ring round"),
        duration: await exact("stage-duration", 4), total: await exact("total-2", 29),
      };
    };
    await ui.wait(visible(control), "cross-machine ring queue");
    return { control, verify };
  }

  async function faultTE09() {
    await runFixture("TE09");
    await choose(2);
    await jump(13);
    await view("wire");
    await ui.press("message-2", "inspect the interrupted dispatch packet");
    const message = await assertText(te("current-message"), /已截断 · 未提交/, "in-flight bytes did not yield a committed choice");
    const sent = await exact("message-sent", 8);
    const layerSent = await exact("layer-sent", 56);
    await shot("te09-truncated", te("message-sent"));
    await view("requests");
    const fault = await ui.fact(te("fault"), /步 13 · 整列停止.*增量释放\s*160 B.*常驻释放\s*3,200 B/s,
      "the fault releases the entire column");
    evidence.observations.TE09 = { message, sent, layerSent, fault };
  }


  async function tailTE12() {
    await runFixture("TE12");
    await choose(4);
    await jump(4294967296);
    assert.equal(await ui.js(`${under(te("current-step"), "data")}?.getAttribute("title")`), "4294967296");
    await ui.press("last-layer", "select the final round and layer");
    await stage("combine");
    await ui.press("last-message", "select the last EP return packet");
    await ui.press("before-message-end", "move to the last incomplete step");
    const control = te("message-sent");
    const trigger = te("merge-trace");
    const tailChoice = /^A16 · 位置 4 · 选择 4 · E35$/;
    const tailPoint = /^第 8 轮 · 第 256 层 · A16 · 位置 4 · 选择 4 · E35$/;
    const verify = async () => {
      const bytes = await exact("message-bytes", 4194304);
      const sent = await exact("message-sent", 4194303);
      const remaining = await exact("message-unsent", 1);
      const observedStep = await assertText(te("current-step"), /^84,828,323,831 \/ 84,828,323,840 步$/,
        "exact observation and completion clock");
      const request = await assertText(te("wire-ticket-A16-4-256-4"), tailChoice, "final return includes A16 choice 4");
      const selectedPacket = await assertText(under(te("current-message"), "strong"), /^包 4 · R7.*R3/, "last physical channel");
      return { bytes, sent, remaining, observedStep, request, selectedPacket };
    };
    const verifyReturned = async () => {
      const values = await verify();
      const position = await assertText(te("active-position"), tailPoint, "restored exact request and choice");
      assert.equal(await ui.js(focused(trigger)), true, "return restored the merge trigger focus");
      assert.equal(await ui.js(inViewport(trigger)), true, "return left the trigger visible");
      return { position, ...values };
    };
    const traceAndReturn = async () => {
      await ui.reveal(trigger);
      const before = await ui.js(`(${te("panel")}).scrollTop`);
      await ui.press("merge-trace", "from the last return packet to the last layer merge");
      await ui.fact(te("merge"), /已提交/, "last-layer merge has committed");
      await ui.fact(te("active-position"), tailPoint, "merge is for the last request and selection");
      await ui.press("return");
      await ui.wait(focused(trigger), "restore the trigger on the final packet");
      const after = await ui.js(`(${te("panel")}).scrollTop`);
      assert(Math.abs(after - before) <= 2, "return restores the original scroll position");
      return verifyReturned();
    };
    return { control, trigger, verify, traceAndReturn, verifyReturned };
  }

  async function matrixWindow(size) {
    const check = await resize(size);
    await ui.press("editor");
    await ui.fact(under(te("request-fields"), "summary"), /16\/16.*256\/256/s, "maximum rows and overrides");
    assert.equal(await ui.js(`${te("card-count")}?.value`), "8", "eight participating cards");
    const request = index => te("request-" + index + "-id");
    for (const [index, value] of [[0, "A01"], [15, "A16"]]) {
      const details = `(${request(index)})?.closest('details')`;
      if (!await ui.js(`(${details})?.open`)) {
        await ui.click(under(details, "summary"), "open " + value + " editable request");
      }
      await ui.click(request(index), "focus " + value);
      assert.equal(await ui.js(`(${request(index)})?.value`), value);
      assert.equal(await ui.js(focused(request(index))), true);
    }
    check.lastRequest = "A16";
    await ui.press("results");
    for (const degree of [1, 2, 4]) {
      await choose(degree);
      await ui.fact(`(${te("column-" + degree)})?.closest('article')`, /8 张卡/, "all eight cards in TP " + degree);
    }
    await view("memory");
    for (const index of [0, 7]) {
      await ui.press("card-" + index, "reach Rank " + index + " in the card table");
      await ui.fact(te("card-detail"), new RegExp("^R" + index + "\\b"), "physical card identity");
    }
    await ui.key("Tab");
    await ui.wait("document.hasFocus()&&document.activeElement.matches(':focus-visible')", "keyboard focus visible");
    check.keyboardFocusVisible = true;
    await jump(4294967296);
    check.longClock = await ui.js(`${under(te("current-step"), "data")}?.getAttribute("title")`);
    assert.equal(check.longClock, "4294967296", "full clock independent of window scale");
    await ui.press("last-layer");
    await view("routing");
    await ui.press("ticket-A16-4-256-4", "reach the last covered request, layer and expert");
    const key = /^第 8 轮 · 第 256 层 · A16 · 位置 4 · 选择 4 · E63$/;
    check.lastChoice = await ui.fact(te("active-position"), key, "exact last choice E63");
    await shot("grid-" + size.join("-"), under(te("ticket-detail"), "strong"));
    check.rootOverflow = await ui.js(overflow);
    assert.equal(check.rootOverflow, false, "no root overflow after navigating the largest inputs");
  }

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
    ui = tensorExpertDriver(expr => {
      manual.signal.throwIfAborted();
      return contents.executeJavaScript(expr);
    }, (method, params) => contents.debugger.sendCommand(method, params), evidence);
    await ui.cdp("Runtime.enable");
    if (!real) await ui.cdp("Emulation.setFocusEmulationEnabled", { enabled: true });

    if (real) {
      await resize([1040, 760, 1]);
      await ui.open();
      const gap = await capacity();
      await observe("te05-capacity", "TE05 TP 2，R1 净可用 879 B、常驻 800 B、行增量 80 B、缺 1 B",
        gap.control, gap.verify);
      const ring = await ringTE04();
      await observe("te04-ring", "TE04 TP 2 专家环首轮，两包各 2 步，轮长 4 步，整列 29 步",
        ring.control, ring.verify);
      const tail = await tailTE12();
      await observe("te12-tail", "TE12 TP 4 末轮末层最后回送，计划 4,194,304 B，已发 4,194,303 B",
        tail.control, tail.verify);
      await tail.traceAndReturn();
      await observe("te12-return", "TE12 回到第 8 轮第 256 层，A16 第 4 位置第 4 选择，焦点恢复",
        tail.trigger, tail.verifyReturned);
      assert.equal(evidence.assistedConfirmations.length, 4);
      evidence.manualCompletedAt = new Date().toISOString();
    } else {
      await legacyPanels();
      await copyExpert();
      await traceTE01();
      const ring = await ringTE04();
      evidence.observations.TE04.ring = await ring.verify();
      await shot("te04-ring", ring.control);
      const gap = await capacity();
      evidence.observations.TE05 = await gap.verify();
      await shot("te05-capacity", gap.control);
      const fit = await capacity(true);
      evidence.observations["TE05-fit"].capacity = await fit.verify();
      await serviceCases();
      await faultTE09();

      const tail = await tailTE12();
      evidence.observations.TE12.finalPacket = await tail.verify();
      await shot("te12-tail", tail.control);
      evidence.observations.TE12.return = await tail.traceAndReturn();
      await shot("te12-return", tail.trigger);
      await cancelAndResume(async () => {
        await ui.comparison(totals.TE12, "previous complete TE12 result survives cancellation");
        await ui.fact(te("stale"), /上次比较/, "cancelled TE12-grid leaves the previous comparison visibly stale");
        const values = await tail.verify();
        await ui.fact(te("active-position"), /第 8 轮 · 第 256 层 · A16 · 位置 4 · 选择 4 · E35/,
          "previous exact observation survives cancellation");
        return values;
      });
      for (const size of matrix) await matrixWindow(size);
      await verifyLargeRecord();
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
