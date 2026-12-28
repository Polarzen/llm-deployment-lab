const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { mkdtempSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { app, screen } = require("electron");
const { start } = require("./main.cjs");
const { trustedPointerClick } = require("./smoke-pointer.cjs");

const real = process.argv.includes("--real-scale");
const out = path.resolve("dist/desktop-smoke");
const prefix = real ? "p37-real-" : "p37-windows-";
const query = (selector) => "document.querySelector(" + JSON.stringify(selector) + ")";
const panel = query('[data-testid="rb-panel"]');
const rb = (id) => panel + "?.querySelector(" + JSON.stringify('[data-testid="rb-' + id + '"]') + ")";
const visible = (control) =>
  "Boolean((" + control + ")?.checkVisibility({visibilityProperty:true,contentVisibilityAuto:true}))";
const enabled = (control) => visible(control) + "&&!(" + control + ").disabled";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const columns = ["static", "periodic", "threshold", "guarded"];
const completeTotals = columns.map((column) => "(" + rb("total-" + column) + ")?.innerText").join(",");
const keyCodes = { Tab: 9, Enter: 13, Space: 32, Escape: 27, ArrowDown: 40, ArrowUp: 38, Home: 36, End: 35, KeyA: 65 };

async function main() {
  assert.equal(process.platform, "win32");
  app.setPath("userData", mkdtempSync(path.join(os.tmpdir(), "p37-rebalance-")));
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
  await fs.mkdir(out, { recursive: true });
  const evidence = {
    sha: process.env.P37_SHA || process.env.GITHUB_SHA || null,
    mode: real ? "real-system-scale" : "unattended",
    environment: { pid: process.pid, os: os.release(), platform: process.platform, versions: process.versions },
    windows: [], observations: {}, timingMs: {}, screenshots: [], actions: [],
  };
  let wc;
  async function shot(label) {
    const file = prefix + label + ".png";
    const image = await wc.capturePage();
    assert.equal(image.isEmpty(), false);
    await fs.writeFile(path.join(out, file), image.toPNG());
    evidence.screenshots.push(file);
  }

  try {
    if (real) assert.match(evidence.sha ?? "", /^[0-9a-f]{40}$/i, "Set P37_SHA to the tested application commit");
    const win = await start({ offline: true });
    wc = win.webContents;
    wc.debugger.attach("1.3");
    const js = (expression) => wc.executeJavaScript(expression);
    const cdp = (method, parameters) => wc.debugger.sendCommand(method, parameters);
    const read = (id) => js("(" + rb(id) + ")?.innerText");
    const label = (root, selector, value) => "Array.from((" + root + ")?.querySelectorAll(" +
      JSON.stringify(selector) + ")??[]).find(el=>el.innerText.trim()===" + JSON.stringify(value) + ")";
    const visibleInWindow = (control) => "(()=>{const e=(" + control + ");if(!e?.checkVisibility())return false;" +
      "const r=e.getBoundingClientRect(),x=Math.max(0,r.left)+Math.min(r.width,24)/2,y=r.top+r.height/2;" +
      "return x>=0&&x<innerWidth&&y>=0&&y<innerHeight&&e.contains(document.elementFromPoint(x,y));})()";

    async function wait(expression, description, timeout = 20000) {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        const value = await js(expression);
        if (value) return value;
        await sleep(45);
      }
      throw Error(description + "\n" + await js(panel + "?.innerText.slice(-3500)??document.body.innerText.slice(-1200)"));
    }

    async function click(control, description) {
      await wait(enabled(control), description);
      await trustedPointerClick(js, cdp, control, description);
      evidence.actions.push(description);
    }
    const clickId = (id, description = "rb-" + id) => click(rb(id), description);

    async function key(name, modifiers = 0) {
      const code = keyCodes[name];
      assert(code, "supported key " + name);
      const event = {
        key: { Space: " ", KeyA: "a" }[name] ?? name,
        code: name, modifiers, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code,
      };
      await cdp("Input.dispatchKeyEvent", { type: "rawKeyDown", ...event });
      if (name === "Space" || name === "Enter") {
        const text = name === "Space" ? " " : "\r";
        await cdp("Input.dispatchKeyEvent", { type: "char", ...event, text, unmodifiedText: text });
      }
      await cdp("Input.dispatchKeyEvent", { type: "keyUp", ...event });
    }

    async function select(id, value, control = rb(id)) {
      await wait(visible(control), "select " + id);
      await js("(()=>{const target=(" + control + ");target.scrollIntoView({block:'center'});target.focus();})()");
      assert.equal(await js("document.activeElement===(" + control + ")"), true, id + " focus");
      const options = await js("Array.from((" + control + ").options,o=>o.value)");
      let initial = options.indexOf(await js("(" + control + ").value"));
      const wanted = options.indexOf(String(value));
      assert(initial >= 0 && wanted >= 0, id + " option " + value);
      const last = options.length - 1;
      const nearestEdge = wanted < last / 2 ? 0 : last;
      if (Math.abs(wanted - initial) > 1 + Math.abs(wanted - nearestEdge)) {
        await key(nearestEdge === 0 ? "Home" : "End");
        await wait("(" + control + ").value===" + JSON.stringify(options[nearestEdge]), id + " endpoint selection");
        initial = nearestEdge;
      }
      const direction = Math.sign(wanted - initial);
      for (let i = initial; i !== wanted;) {
        await key(direction > 0 ? "ArrowDown" : "ArrowUp");
        i += direction;
        await wait("(" + control + ").value===" + JSON.stringify(options[i]), id + " arrow selection");
      }
    }

    async function fill(id, value, control = rb(id)) {
      await click(control, "focus " + id);
      await wait("document.activeElement===(" + control + ")", id + " focus");
      await key("KeyA", 2);
      await cdp("Input.insertText", { text: String(value) });
      await wait("(" + control + ").value===" + JSON.stringify(String(value)), id + " edited");
    }

    async function sample(id) {
      await clickId("editor");
      await select("fixture", id);
      await clickId("preview", "preview " + id);
      await clickId("confirm", "confirm " + id);
      await wait("(" + rb("status") + ")?.innerText.includes(" + JSON.stringify(id) + ")", "loaded " + id);
    }

    async function collect(id, expected, start) {
      const totals = await wait("(()=>{const values=[" + completeTotals + "];return values.every(v=>v&&(/^[\\d,]+ 步$/.test(v)||v==='不可排名'))?values:null;})()", "complete four-column comparison " + id, 120000);
      evidence.timingMs[id] = Math.round(performance.now() - start);
      const actual = totals.map((value) => value === "不可排名" ? null : Number(value.slice(0, -2).replaceAll(",", "")));
      if (expected) assert.deepEqual(actual, expected, id);
      evidence.observations[id] = { totals: actual };
      return evidence.observations[id];
    }

    async function run(id, expected) {
      const start = performance.now();
      await clickId("run", "run " + id);
      return collect(id, expected, start);
    }

    async function openDetails(id) {
      if (await js("(" + rb(id) + ")?.open")) return;
      await click("(" + rb(id) + ")?.querySelector('summary')", "expand " + id);
      await wait("(" + rb(id) + ")?.open", id + " expanded");
    }

    async function heading(control, pattern) {
      const readText = "(" + control + ")?.innerText";
      return wait("(()=>{const text=" + readText + ";return " + visible(control) +
        "&&" + pattern + ".test(text)?text:null;})()", "visible fact matching " + pattern);
    }

    function cells(table, row) {
      return js("Array.from((" + rb(table) + ")?.tBodies[0]?.rows[" + row + "]?.cells??[],e=>e.innerText)");
    }

    async function resize(width, height, zoom) {
      let requested = [width, height];
      const tolerance = real ? 2 : 0;
      for (let attempt = 0; attempt < 4; attempt++) {
        win.setSize(...requested);
        await sleep(125);
        const [actualWidth, actualHeight] = win.getSize();
        if (Math.abs(actualWidth - width) <= tolerance && Math.abs(actualHeight - height) <= tolerance) break;
        requested = [requested[0] + width - actualWidth, requested[1] + height - actualHeight];
      }
      wc.setZoomFactor(zoom);
      await sleep(150);
      const bounds = win.getBounds();
      const actual = win.getSize();
      const scale = screen.getDisplayMatching(bounds).scaleFactor;
      const measurement = {
        targetDip: [width, height], actualDip: actual, pixelBounds: screen.dipToScreenRect(win, bounds),
        displayScale: scale, pageZoom: wc.getZoomFactor(), dpr: await js("devicePixelRatio"),
        forced: app.commandLine.hasSwitch("force-device-scale-factor"),
        rootOverflow: await js("document.documentElement.scrollWidth>document.documentElement.clientWidth"),
      };
      assert(actual.every((value, i) => Math.abs(value - [width, height][i]) <= tolerance));
      assert.equal(measurement.rootOverflow, false);
      assert(Math.abs(measurement.pageZoom - zoom) < 0.001);
      if (real) {
        assert.equal(scale, 1.25);
        assert.equal(measurement.dpr, 1.25);
        assert.equal(measurement.forced, false);
      } else {
        assert.equal(measurement.dpr, zoom);
        assert.equal(app.commandLine.getSwitchValue("force-device-scale-factor"), "1");
      }
      return measurement;
    }

    const sizes = real ? [[1040, 760, 1]] : [[1380, 900, 1], [1040, 760, 1], [1040, 760, 1.25], [960, 680, 1]];
    async function inWindows(labelText, inspect) {
      for (const size of sizes) {
        const measurement = await resize(...size);
        measurement.view = labelText;
        evidence.windows.push(measurement);
        measurement.check = await inspect();
        assert.equal(await js("document.documentElement.scrollWidth>document.documentElement.clientWidth"), false);
        await shot(labelText + "-" + size.join("-"));
      }
    }

    function reveal(control) {
      return js("(" + control + ")?.scrollIntoView({block:'nearest',inline:'nearest'})");
    }

    await click(query('[aria-controls="workbench-tools"]'), "experiment tools");
    await click(query('[data-testid="toggle-expert"]'), "expert placement");
    await click(query('[data-testid="expert-balance-mode"]'), "replication and balance");
    await click(query('[data-testid="balance-rebalance-mode"]'), "dynamic rebalance");
    await wait(visible(panel), "rebalance visible");
    if (real) await resize(...sizes[0]);

    const dirty = "Boolean(document.querySelector('[data-testid=scheduling-dirty]'))";
    const expertField = (id) => "(" + rb("expert-editor") + ")?.querySelector(" +
      JSON.stringify('[data-testid="expert-' + id + '"]') + ")";
    const localTable = (title) => "(" + panel + ")?.querySelector(" + JSON.stringify("table[aria-label=" + JSON.stringify(title) + "]") + ")";
    const textOf = (control) => js("(" + control + ")?.innerText");
    const currentButton = (id) => "(" + rb(id) + ")?.getAttribute('aria-pressed')==='true'";

    async function column(id) {
      await clickId("column-" + id, "select " + id);
      await wait(currentButton("column-" + id), id + " selected");
    }


    async function atBatch(number) {
      await select("batch", number);
      await heading(rb("batch-heading"), new RegExp("^第 " + number + " 批"));
    }

    async function locate(request, token, layer, choice) {
      for (const [id, value] of Object.entries({ request, token, layer, choice })) await select(id, value);
      const coordinate = [request, token, layer, choice].join("/");
      await clickId("locate", "trace " + coordinate);
      const detail = rb("choice-detail");
      return wait("(()=>{const text=(" + detail + ")?.innerText;return " + visible(detail) +
        "&&text.includes(" + JSON.stringify(coordinate + " ·") + ")&&/胜者 R[0-7]/.test(text)?text:null;})()",
        "choice detail for " + coordinate);
    }

    async function jump(id, step) {
      await fill(id, step);
      await clickId("jump-" + id, "jump to " + step + " using " + id);
      const format = step.toLocaleString("en-US");
      return heading(rb("view-time"), new RegExp((id === "local-step" ? "局部步 " : "全程步 ") + format + "(?= · |$)"));
    }

    if (!real) {
      await clickId("editor");
      await clickId("from-blank", "preview blank draft");
      assert.match(await read("preview-text"), /滚动窗口为空/);
      await key("Escape");
      await wait("!" + visible(rb("confirm")) + "&&document.activeElement===(" + rb("from-blank") + ")", "cancel and return focus");
      await clickId("from-workspace", "preview workspace source");
      assert.match(await read("preview-text"), /当前单机/);
      await clickId("cancel");

      await clickId("balance-mode");
      const oldBalance = (id) => query('[data-testid="balance-panel"] [data-testid="balance-' + id + '"]');
      await select("old balance fixture", "LB02", oldBalance("example"));
      await click(oldBalance("example-preview"), "preview LB02 source");
      await click(oldBalance("confirm"), "load LB02 source");
      await click(oldBalance("rebalance-mode"), "open rebalance with LB02");
      await clickId("editor");
      for (const [mode, matches] of [
        ["primary", /仅主份/], ["manual", /复制手动额外表：E0@R1；E1@R1/],
        ["auto", /建立时物化/],
      ]) {
        await select("initial", mode);
        await clickId("from-current", "preview source with " + mode);
        const preview = await read("preview-text");
        assert.match(preview, matches);
        assert.match(preview, /滚动窗口为空/);
        await clickId(mode === "primary" ? "cancel" : "confirm");
        // The dialog restores its trigger on the next frame, after the native close.
        await js("new Promise(resolve => requestAnimationFrame(() => resolve(true)))");
        await wait("document.activeElement===(" + rb("from-current") + ")", "source preview returned focus");
      }
      assert.equal(await js(dirty), false);

      await sample("RB01");
      await clickId("batch-copy-3", "one-click copy and replace batch 3");
      assert.match(await read("sequence-totals"), /模板库 3\/8 · 批次 6\/32/);
      await fill("template-id", "Y-only");
      await wait("(" + rb("batch-edit-3") + ")?.innerText==='Y-only'&&(" + rb("batch-edit-4") + ")?.innerText==='Y'", "one reference changed");
      await clickId("batch-down-3", "move independent batch once");
      await wait("(" + rb("batch-edit-4") + ")?.innerText==='Y-only'", "one adjacent move");
      await select("batch-replace-4", "Y");
      await clickId("batch-edit-1");
      await fill("batch-repeat", 2);
      await clickId("batch-append", "append two references once");
      assert.match(await read("sequence-totals"), /批次 8\/32/);
      await clickId("batch-remove-8", "remove one reference");
      assert.match(await read("sequence-totals"), /批次 7\/32/);

      await fill("window", 9);
      assert.equal(await js("(" + rb("window") + ").getAttribute('aria-invalid')"), "true");
      assert.equal(await js("(" + rb("run") + ").disabled"), true);
      await clickId("fields-revert", "revert invalid W");
      for (const [field, value] of [["window", 3], ["consecutive", 1], ["cooldown", 0], ["min-gain", 4166], ["budget", 3]]) {
        await fill(field, value);
      }
      await openDetails("expert-config");
      await fill("N0→N1 bandwidth", 2048, expertField("link-0-bandwidth"));
      await fill("first X request", "Probe", expertField("request-0-id"));
      assert.match(await read("template-references"), /1、2|1.*2/);
      await clickId("policy-reset");
      assert.equal(await js("(" + rb("window") + ").value"), "1");
      assert.equal(await js(dirty), false, "source edits did not persist to workspace");
      evidence.observations.editor = { initialModes: ["primary", "manual", "auto"], modified: ["sequence", "W", "R", "C", "mu", "budget", "bandwidth", "request id"] };

      await sample("RB01");
      const started = performance.now();
      for (let i = 1; i <= 3; i++) {
        await clickId("step", "settle only batch " + i);
        await wait("(" + rb("status") + ")?.innerText.includes(" + JSON.stringify("已结算 " + i + " / 6 批") + ")", "single pause at batch " + i);
      }
      assert.equal(await js("(" + rb("save-record") + ").disabled"), true);
      assert.match(await read("total-threshold"), /前缀/);
      await column("threshold");
      await atBatch(3);
      assert.match(await read("decision"), /已批准 · 第 4 批生效/);
      assert.match(await read("bill"), /新增.*E2@R1、E3@R1/s);
      assert.match(await read("bill"), /1,600,000,000/);
      assert.match(await read("backtest"), /旧表 1,536 步 · 候选 896 步 · 节省 \+640/);
      assert.equal(await js("(" + rb("apply-next") + ").disabled"), true);
      await column("periodic");
      assert.match(await read("decision"), /还没到检查点/);
      await column("guarded");
      assert.match(await read("decision"), /连续超限次数不足/);
      await column("threshold");
      await clickId("resume", "resume exactly once after the third batch");
      const rb01 = await collect("RB01", [7936, 6656, 6016, 6656], started);

      const priorTotals = await js("[" + completeTotals + "]");
      const priorHistory = await read("history");
      await clickId("step", "start a new RB01 comparison after a complete result");
      await heading(rb("status"), /已暂停。已结算 1 \/ 6 批/);
      const partialTotals = await js("[" + completeTotals + "]");
      assert.deepEqual(partialTotals, columns.map(() => "前缀 896 步"));
      assert.equal(await js(visible(rb("save-record"))), true);
      assert.equal(await js("(" + rb("save-record") + ")?.disabled"), true, "partial comparison cannot be captured");
      assert.equal(await js(visible(rb("confirm"))), false);
      await clickId("stop", "cancel the paused RB01 comparison");
      await heading(rb("status"), /比较已取消/);
      await wait(enabled(rb("save-record")), "complete RB01 comparison is available for capture again");
      const restoredTotals = await js("[" + completeTotals + "]");
      assert.deepEqual(restoredTotals, priorTotals);
      assert.equal(await read("history"), priorHistory, "no partial comparison was captured");
      rb01.cancelledRerun = { partialTotals, restoredTotals };

      await column("threshold");
      await atBatch(3);
      await clickId("apply-next", "follow RB01 approval to the first applying batch");
      rb01.firstApplication = await heading(rb("view-time"), /本批开始 · 局部步 0/);
      await openDetails("layout");
      assert.match(await read("layout"), /边界 3 批准/);
      assert.match(await read("layout"), /E2@R1、E3@R1/);
      rb01.newFirst = await locate("C", 1, 1, 1);
      assert.match(rb01.newFirst, /C\/1\/1\/1 · E2 · 权重 6000.*胜者 R1/);
      assert.match(rb01.newFirst, /本地计算并归位/);
      assert.equal(await js("(" + rb("candidates") + ")?.tBodies[0].rows.length"), 2);
      rb01.newSecond = await locate("C", 1, 1, 2);
      assert.match(rb01.newSecond, /C\/1\/1\/2 · E3 · 权重 4000.*胜者 R0/);
      assert.equal(await js("(" + rb("candidates") + ")?.tBodies[0].rows.length"), 2);
      await clickId("trace-dispatch", "follow C/1/1/2 dispatch");
      await heading(rb("observation"), /分发$/);
      await heading(rb("choice-detail"), /分发 R1→R0/);
      await clickId("trace-combine", "follow C/1/1/2 return");
      await heading(rb("observation"), /回送$/);
      rb01.return = await heading(rb("choice-detail"), /回送 R0→R1/);
      await inWindows("rb01-choice-return", async () => {
        await reveal(rb("choice-detail"));
        return heading(rb("choice-detail"), /C\/1\/1\/2.*回送 R0→R1/s);
      });
      await atBatch(3);
      rb01.oldFirst = await locate("C", 1, 1, 1);
      assert.match(rb01.oldFirst, /C\/1\/1\/1 · E2 · 权重 6000.*胜者 R0/);
      assert.equal(await js("(" + rb("candidates") + ")?.tBodies[0].rows.length"), 1);
      rb01.oldSecond = await locate("C", 1, 1, 2);
      assert.match(rb01.oldSecond, /C\/1\/1\/2 · E3 · 权重 4000.*胜者 R0/);
      assert.equal(await js("(" + rb("candidates") + ")?.tBodies[0].rows.length"), 1);
      assert.match(await read("total-threshold"), /前缀/);
      assert.equal(await js(visible(rb("decision"))), false);

      await sample("RB02");
      const rb02 = await run("RB02", [7936, 6656, 6656, 6656]);
      await atBatch(4);
      await select("window-expert", 0);
      rb02.movement = await heading(rb("window-movement"), /出窗 第 1 批 256 份/);
      assert.deepEqual((await cells("window-sources", 0)).slice(0, 3), ["第 1 批 · X", "出窗", "128 / 128"]);
      assert.deepEqual((await cells("window-sources", 1)).slice(0, 3), ["第 2 批 · X", "保留", "128 / 128"]);
      assert.match(await read("heat-0"), /128.*128/s);
      await clickId("window-source-1", "trace E0's evicted sample");
      await heading(rb("batch-heading"), /^第 1 批/);
      await openDetails("contribution-details");
      assert.match(await read("contributions"), /脚本选择 32 份.*属于有效批样本/s);
      const origin = label(rb("contributions"), "button", "定位执行");
      await click(origin, "trace first raw layer contribution");
      await heading(rb("choice-detail"), /A\/1\/1\/1 · E0/);
      await clickId("trace-back", "return from the layer to the originating batch");
      await heading(rb("view-time"), /^本批结算/);
      await heading(rb("batch-heading"), /^第 1 批/);
      await clickId("trace-back", "return to E0 at the fourth boundary");
      await heading(rb("window-movement"), /出窗 第 1 批/);
      await wait("document.activeElement===(" + rb("window-source-1") + ")", "window source keyboard focus restored");
      await inWindows("rb02-window-origin", async () => {
        await reveal(rb("window-source-1"));
        assert.equal(await js(visibleInWindow(rb("window-source-1"))), true);
        return heading(rb("window-movement"), /出窗 第 1 批/);
      });

      await sample("RB03");
      await run("RB03", [27520, 20480, 19840, 21760]);
      await openDetails("adaptation");
      assert.deepEqual(await cells("adaptation-table", 2), ["11–15", "Z", "E4、E5", "未适应", "13", "12", "13"]);
      await sample("RB08");
      const rb08 = await run("RB08", [null, null, null, null]);
      await column("static");
      await atBatch(2);
      rb08.sample = await heading(rb("batch-status"), /无有效样本/);
      assert.match(await read("service-total"), /分派 8 · 完成 1 · 交付 0/);
      assert.match(await read("window-movement"), /入窗第 2 批 无有效样本（窗口贡献 0）/);
      assert.match(await read("window-summary"), /有效样本 1\/2 · 合计 256/);
      await openDetails("actual");
      rb08.actual = await heading(rb("actual"), /实发 32,768 B/);
      await jump("local-step", 14);
      assert.match(await read("service-total"), /分派 8 · 完成 0 · 交付 0/);
      await jump("local-step", 16);
      assert.match(await read("service-total"), /分派 8 · 完成 1 · 交付 0/);
      await atBatch(3);
      assert.match(await read("window-movement"), /出窗 第 1 批 256 份/);
    }

    await sample("RB04");
    const rb04 = await run("RB04", [9728, 9728, 11648, 9728]);
    assert.match(await read("overview-threshold"), /6 次 · \+9,600,000,000 B/);
    assert.match(await read("overview-threshold"), /−1,920 步/);
    await column("threshold");
    await atBatch(2);
    rb04.trial = await heading(rb("backtest"), /旧表 1,536 步 · 候选 896 步 · 节省 \+640/);
    await clickId("apply-next", "follow RB04 approval into batch 3");
    await heading(rb("batch-heading"), /^第 3 批/);
    await heading(rb("view-time"), /^本批开始/);
    await clickId("settled", "show the completed next batch");
    rb04.after = await heading(rb("after"), /第 3 批事后节省 −640 步/);
    assert.match(rb04.after, /实际 1,536 步 · 沿用旧表 896 步/);
    await inWindows("rb04-after", async () => {
      await reveal(rb("after"));
      return heading(rb("after"), /事后节省 −640 步/);
    });
    await column("static");
    assert.match(await read("overview-static"), /896 步/);
    await column("threshold");
    await clickId("return-approval", "return from loss to approval conditions");
    assert.match(await read("decision"), /^第 2 批.*已批准/);
    assert.match(await read("backtest"), /节省 \+640 步/);
    await clickId("trace-back", "return to loss and restore focus");
    await wait("document.activeElement===(" + rb("return-approval") + ")", "loss trace focus restored");
    assert.match(await read("after"), /事后节省 −640 步/);
    await reveal(rb("after"));
    await shot("rb04-return");

    if (!real) {
      await sample("RB06");
      const rb06 = await run("RB06", [4608, 4992, 5184, 4608]);
      await column("guarded");
      await atBatch(2);
      assert.match(await read("decision"), /回测收益不足/);
      rb06.trial = await heading(rb("backtest"), /旧表 1,152 步 · 候选 1,344 步 · 节省 −192/);
      await click(label(panel, "summary", "回测阶段与通信差额"), "expand RB06 phase and direction costs");
      assert.deepEqual(await js("Array.from((" + localTable("墙钟差额（新表减对照表）") + ").tBodies[0].rows[0].cells,e=>e.innerText)"), [
        "0", "0", "+288", "−384", "+288", "0", "+192", "+2,097,152", "+64",
      ]);
      await shot("rb06-stage-difference");

      await sample("RB05");
      await run("RB05");
      await column("guarded");
      await atBatch(3);
      assert.match(await read("decision"), /连续超限次数不足/);
      assert.match(await read("cooldown-status"), /限制边界 3–4/);
      await atBatch(4);
      assert.match(await read("decision"), /仍在冷却期/);
      assert.match(await read("cooldown-status"), /限制边界 3–4/);

      await sample("RB07");
      await run("RB07", [4608, 4608, 4608, 4608]);
      await column("threshold");
      await atBatch(1);
      assert.match(await read("decision"), /回测未完整交付/);
      assert.match(await read("service-total"), /交付 256/);
      await sample("RB07-plus");
      await run("RB07-plus", [4608, 4256, 3904, 4256]);

      await sample("RB09");
      await run("RB09", [2560, 2560, 2560, 2560]);
      await column("threshold");
      await atBatch(1);
      assert.match(await read("layer-peak"), /第 1 层 · 各卡工作量 18 \/ 12 · 单层失衡 1.2000/);
      assert.match(await read("imbalance"), /I = 2×576\/960 = 1.2000.*命中/);
      assert.match(await read("decision"), /候选与当前表相同/);

      await sample("RB10-link");
      await run("RB10-link");
      await column("threshold");
      await atBatch(1);
      assert.match(await read("decision"), /已批准/);
      assert.match(await read("backtest"), /节省 0 步/);
      assert.equal(await js(visible(rb("after"))), false);
      await atBatch(2);
      assert.match(await read("batch-status"), /无有效样本/);
      assert.match(await read("total-threshold"), /不可排名/);
    }

    if (!real) {
      await sample("RB12-rows");
      await inWindows("rb12-rows", async () => {
        assert.match(await read("sequence-totals"), /模板覆盖 256\/256/);
        assert.match(await read("template-references"), /16 条请求.*256 处覆盖/s);
        await openDetails("expert-config");
        const last = "(" + expertField("request-15-id") + ")?.closest('details')?.querySelector('summary')";
        await reveal(last);
        assert.equal(await js(visibleInWindow(last)), true, "last of sixteen requests is visible");
        assert.equal(await js("(" + expertField("request-add") + ")?.disabled"), true);
        return { requests: 16, coverage: 256, last: await textOf(last) };
      });

      await sample("RB12-candidates");
      await run("RB12-candidates");
      await clickId("first-choice", "locate the first choice with eight candidates");
      await heading(rb("choice-detail"), /胜者 R[0-7]/);
      await inWindows("rb12-candidates", async () => {
        const candidate = "(" + rb("candidates") + ")?.tBodies[0]?.rows[7]";
        await reveal(candidate);
        assert.equal(await js(visibleInWindow(candidate)), true, "last candidate visible");
        assert.equal(await js("(" + rb("candidates") + ")?.tBodies[0].rows.length"), 8);
        return { candidates: 8, last: await heading(candidate, /^R7/) };
      });
    }

    await sample("RB12-grid");
    await inWindows("rb12-batches", async () => {
      const metrics = await heading(rb("sequence-totals"), /模板库 8\/8 · 批次 32\/32 · 展开输出 256\/256 · 模板覆盖 256\/256/);
      const lastBatch = rb("batch-edit-32");
      await reveal(lastBatch);
      assert.equal(await js(visibleInWindow(lastBatch)), true, "batch 32 is actually visible");
      assert.equal(await textOf(lastBatch), "G7");
      assert.equal(await js("(" + rb("batch-append") + ").disabled"), true);
      assert.equal(await js("(" + rb("template-copy") + ").disabled"), true);
      return { metrics, lastBatch: await textOf(lastBatch) };
    });
    if (!real) {
      await clickId("step", "start cancellable maximum-table comparison");
      await heading(rb("status"), /已暂停。已结算 1 \/ 32 批/);
      const cancelAt = performance.now();
      await clickId("stop", "cancel maximum-table comparison once");
      await wait("(" + rb("status") + ")?.innerText.includes('比较已取消')&&!" + visible(rb("overview")), "cancelled maximum comparison was cleared");
      evidence.timingMs.cancelGrid = Math.round(performance.now() - cancelAt);
    }
    await run("RB12-grid");
    await column("threshold");
    await wait("(" + rb("batch") + ")?.options.length===32", "all 32 executed batches are selectable");
    await atBatch(32);
    const lastChoice = await js("(" + rb("request") + ")?.options[(" + rb("request") + ").options.length-1]?.value");
    await inWindows("rb12-grid", async () => {
      const started = performance.now();
      await clickId("last-batch", "jump to final grid batch");
      await heading(rb("batch-heading"), /^第 32 批 · G7/);
      assert.match(await read("service-total"), /计划 8,192 · 分派 8,192 · 完成 8,192 · 交付 8,192/);
      assert.match(await read("window-summary"), /有效样本 8\/8 · 合计 65,536/);
      const heat = "(" + rb("heat-63") + ")?.querySelector('button')";
      await click(heat, "select the last logical expert E63");
      assert.equal(await js("("+ heat + ")?.getAttribute('aria-pressed')"), "true");
      assert.equal(await js("(" + rb("heat") + ")?.tBodies[0].rows.length"), 64);
      assert.match(await read("heat-63"), /E63.*1,024/s);
      assert.equal(await js(visibleInWindow(heat)), true);
      const details = await locate(lastChoice, 1, 256, 4);
      assert(details.includes(lastChoice + "/1/256/4"));
      await openDetails("matrix-details");
      const matrix = "(" + rb("matrix") + ")?.tBodies[0]";
      assert.equal(await js(matrix + ".rows.length"), 8);
      assert.equal(await js(matrix + ".rows[7].cells.length"), 9);
      const bottom = matrix + ".rows[7].cells[8]";
      await reveal(bottom);
      assert.equal(await js(visibleInWindow(bottom)), true, "bottom-right matrix cell visible");
      const observation = { lastChoice: details, heat: 1024, cardMatrix: [8, 8], locateMs: Math.round(performance.now() - started) };
      await shot("rb12-grid-last-choice-" + win.getSize().join("-") + "-" + wc.getZoomFactor());
      await clickId("first-batch", "return to the opening batch");
      await heading(rb("decision"), /^第 1 批/);
      assert.equal(await js(visible(rb("choice-detail"))), false);
      await reveal(rb("decision"));
      return observation;
    });

    await sample("RB12");
    const end = 51541458944;
    const rb12 = await run("RB12", [end, end, end, end]);
    if (!real) {
      const settledTime = await heading(rb("view-time"), /^本批结算.*全程步 51,541,458,944$/);
      const settledBatch = await read("batch-heading");
      const settledService = await read("service-total");
      const settledTotals = await js("[" + completeTotals + "]");

      await fill("global-step", end - 9);
      await clickId("jump-global-step", "start the deep RB12 observation");
      await wait(enabled(rb("cancel-observation")), "RB12 observation can be cancelled");
      await key("Escape");
      evidence.actions.push("cancel the pending RB12 observation with Escape");
      await heading(rb("observation-status"), /观察已取消/);
      assert.equal(await js(visible(rb("cancel-observation"))), false);

      assert.equal(await read("view-time"), settledTime);
      assert.equal(await read("batch-heading"), settledBatch);
      assert.equal(await read("service-total"), settledService);
      assert.deepEqual(await js("[" + completeTotals + "]"), settledTotals);
      assert.equal(await js(visible(rb("observation"))), false);
      rb12.cancelledObservation = { settledTime, settledBatch, settledService, settledTotals };
    }
    await inWindows("rb12-long-clock", async () => {
      await jump("global-step", 2 ** 32);
      assert.match(await read("batch-heading"), /^第 1 批/);
      const deepTime = await jump("global-step", end - 9);
      if (rb12.cancelledObservation) rb12.cancelledObservation.retryTime ??= deepTime;
      assert.match(await read("batch-heading"), /^第 4 批/);
      await openDetails("matrix-details");
      const packet = await heading(rb("packets"), /3,145,727 \/ 3,145,728/);
      assert.match(await read("observation"), /回送/);
      await reveal(rb("observation"));
      const lastTime = await read("view-time");
      await shot("rb12-last-packet-" + win.getSize().join("-") + "-" + wc.getZoomFactor());
      await clickId("next-event", "advance to completion of the final packet");
      await heading(rb("view-time"), /全程步 51,541,458,936$/);
      rb12.cutoff = { lastTime, packet: packet.slice(0, 2000) };
      return rb12.cutoff;
    });

    if (!real) {
      await sample("RB12-fast");
      await run("RB12-fast", [14434304, 14434304, 14434304, 14434304]);
      const sizeAt = performance.now();
      await clickId("save-record", "preview exact project bytes for RB12 fast");
      const preview = await heading(rb("preview-text"), /[\d,]+ \/ 1,048,576 UTF-8 B · v17/);
      evidence.observations["RB12-fast"].archivePreview = preview;
      await clickId("confirm", "capture valid long-clock comparison");
      await wait(visible(rb("verify")), "record visible");
      evidence.timingMs.archiveFast = Math.round(performance.now() - sizeAt);
      await clickId("verify", "start independent recomputation");
      await clickId("stop", "cancel the recomputation once");
      await wait("(" + rb("status") + ")?.innerText.includes('复算已取消')", "cancelled recomputation");
      assert.equal(await read("check"), "未复核");
      const verifyAt = performance.now();
      await clickId("verify", "retry independently after cancellation");
      await wait("(" + rb("check") + ")?.innerText==='复算一致'", "rebuilt comparison agrees", 120000);
      evidence.timingMs.verifyFast = Math.round(performance.now() - verifyAt);
      await shot("rb12-fast-recomputed");
    }

    evidence.pass = true;
    console.log("Phase 37 rebalance Windows smoke PASS");
  } catch (error) {
    evidence.error = error.stack ?? String(error);
    if (wc) {
      evidence.active = await wc.executeJavaScript("document.activeElement?.outerHTML?.slice(0,350)").catch(() => null);
      await shot("failure").catch(() => {});
    }
    throw error;
  } finally {
    await fs.writeFile(path.join(out, prefix + process.pid + ".json"), JSON.stringify(evidence, null, 2));
  }
}

main().then(() => app.exit(0), (error) => {
  console.error(error);
  app.exit(1);
});
