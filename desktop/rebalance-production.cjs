const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const panelSelector = '[data-testid="rb-panel"]';
const query = (selector) => "document.querySelector(" + JSON.stringify(selector) + ")";
const rbSelector = (id) => '[data-testid="rb-' + id + '"]';
const panel = query(panelSelector);
const rb = (id, index = 0) =>
  panel + "?.querySelectorAll(" + JSON.stringify(rbSelector(id)) + ")[" + index + "]";
const visible = (control) =>
  "Boolean((" + control + ")?.checkVisibility({visibilityProperty:true,contentVisibilityAuto:true}))";
const focused = (control) => "document.activeElement===(" + control + ")";
const dirty = "Boolean(document.querySelector('[data-testid=scheduling-dirty]'))";
const count = panel + ".querySelectorAll(" + JSON.stringify(rbSelector("verify")) + ").length";
const review = (i) => "(" + rb("verify", i) + ")?.closest('article')?.querySelector('[role=status]')?.innerText.trim()";
const recordTitle = (i) => "(" + rb("verify", i) + ")?.closest('article')?.querySelector('h3')?.innerText";
const digest = (bytes) => ({ bytes: Buffer.byteLength(bytes), sha256: createHash("sha256").update(bytes).digest("hex") });
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const expectedRB01 = [7936, 6656, 6016, 6656];
const expectedRB04 = [9728, 9728, 11648, 9728];
const expectedSlow = [10496, 8704, 7808, 8704];

async function verifyProduction({ js, dialog, status, wait, shot, dir, out, readNativeSave, restart, getPid, cdp, key }) {
  const manual = process.argv.includes("--p37-manual-ime");
  const prefix = manual ? "p37-ime-" : "p37-native-";
  const evidence = {
    sha: process.env.P37_SHA || process.env.GITHUB_SHA || null,
    entry: "npm.cmd run desktop",
    environment: { platform: process.platform, os: os.release(), driverNode: process.version },
    firstPid: getPid(), nativeDialogs: true, osImeTested: false, keyboard: [], checks: [],
  };
  const originalPath = path.resolve("examples/phase36-reference/LB11.llmlab");
  const baseline = path.join(dir, "LB11-copy.llmlab");
  const cancelled = path.join(dir, "p37-cancelled.llmlab");
  const saved = path.join(dir, "p37-native.llmlab");
  const until = (expression, label) => wait(() => js(expression), label);

  async function focusPage() {
    await cdp("Page.bringToFront");
    await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
  }

  async function reach(control, label, activation) {
    await until(visible(control) + "&&!(" + control + ").matches(':disabled')", label);
    const seen = [];
    for (let tabs = 0; tabs < 650; tabs++) {
      if (await js(focused(control))) {
        assert(await js("document.hasFocus()&&document.activeElement.matches(':focus-visible')"), label + " keyboard focus");
        evidence.keyboard.push({ label, tabs, activation: activation ?? null });
        if (activation) await key(activation);
        return;
      }
      if (tabs < 15) seen.push(await js("document.activeElement?.dataset.testid ?? document.activeElement?.tagName"));
      await key("Tab");
    }
    throw Error("Keyboard could not reach " + label + ": " + JSON.stringify(seen));
  }

  async function openMode() {
    await focusPage();
    await reach(query('[aria-controls="workbench-tools"]'), "experiment tools", "Enter");
    await reach(query('[data-testid="toggle-expert"]'), "expert tool", "Space");
    await reach(query('[data-testid="expert-balance-mode"]'), "balance mode", "Enter");
    await reach(query('[data-testid="balance-rebalance-mode"]'), "rebalance mode", "Enter");
    await until(visible(panel), "visible dynamic workbench");
  }

  async function choose(control, value, label) {
    await reach(control, label);
    const options = await js("Array.from((" + control + ").options,o=>o.value)");
    const wanted = options.indexOf(value);
    assert(wanted !== -1, label + " option " + value + " exists");
    for (let attempt = 0; attempt <= options.length; attempt++) {
      const current = options.indexOf(await js("(" + control + ").value"));
      if (current === wanted) return;
      assert(current !== -1, label + " current selection is valid");
      const direction = Math.sign(wanted - current);
      await key(direction > 0 ? "ArrowDown" : "ArrowUp");
      await until("(" + control + ").value===" + JSON.stringify(options[current + direction]), label + " arrow selection");
    }
    throw Error("Could not choose " + value);
  }

  async function type(control, value, label) {
    await reach(control, label);
    await key("KeyA", 2);
    await cdp("Input.insertText", { text: value });
    await until("(" + control + ").value===" + JSON.stringify(value), label + " edited");
  }

  async function confirm(control, label, expectSize = false) {
    await reach(control, label, "Enter");
    await until(visible(rb("confirm")), label + " confirmation");
    if (expectSize) assert.match(await js("(" + rb("confirm") + ").closest('dialog').innerText"), /UTF-8|字节| B\b/);
    if (evidence.shiftTab !== undefined) {
      await reach(rb("confirm"), "confirm " + label, "Enter");
    } else {
      await reach(rb("confirm"), "confirm " + label);
      await key("Tab", 8);
      await until(focused(rb("cancel")), "Shift+Tab moves backward inside the confirmation");
      await key("Tab");
      await until(focused(rb("confirm")), "Tab returns to confirmation");
      evidence.shiftTab = ["rb-confirm", "rb-cancel", "rb-confirm"];
      await key("Enter");
    }
    await until("!" + visible(rb("confirm")), label + " completed");
  }

  const history = () => reach(rb("history"), "history", "Space");
  const editor = () => reach(rb("editor"), "editor", "Space");

  async function sample(id) {
    await editor();
    await choose(rb("fixture"), id, "fixture");
    await confirm(rb("preview"), "open " + id);
    await until("(" + rb("status") + ")?.innerText.includes(" + JSON.stringify(id) + ")", "loaded " + id);
  }

  async function run(expected) {
    await reach(rb("run"), "run four policies", "Enter");
    const totals = ["static", "periodic", "threshold", "guarded"]
      .map((column) => "(" + rb("total-" + column) + ")?.innerText");
    await until("(" + rb("status") + ")?.innerText.startsWith('比较完成')&&(" +
      rb("save-record") + ")?.disabled===false", "complete visible comparison");
    const actual = (await js("[" + totals.join(",") + "]"))
      .map((value) => /^\d[\d,]* 步$/.test(value) ? Number(value.replaceAll(",", "").slice(0, -2)) : null);
    assert.deepEqual(actual, expected);
    return actual;
  }

  async function archive(name) {
    await type(rb("name"), name, "comparison name");
    await confirm(rb("save-record"), "capture full comparison", true);
  }

  async function human(condition, label) {
    const end = Date.now() + 120000;
    while (Date.now() < end) {
      if (await js(condition)) return;
      await delay(120);
    }
    throw Error("Manual step incomplete: " + label);
  }

  async function manualName() {
    const input = rb("name");
    await reach(input, "second comparison name");
    await key("KeyA", 2);
    await cdp("Emulation.setFocusEmulationEnabled", { enabled: false });
    await js("(() => { const field = " + input + "; window.__phase37Ime = []; " +
      "for (const type of ['compositionstart','compositionupdate','compositionend','input','keydown']) " +
      "field.addEventListener(type,e=>{if(window.__phase37Ime.length<1000)window.__phase37Ime.push(" +
      "{type,trusted:e.isTrusted,key:e.key,code:e.code,keyCode:e.keyCode,composing:e.isComposing,value:field.value," +
      "focused:document.hasFocus()&&document.activeElement===field});}); " +
      "window.__phase37Actions=[]; document.addEventListener('click',e=>{const t=e.target?.closest('button');" +
      "if(e.isTrusted&&t&&window.__phase37Actions.length<50)window.__phase37Actions.push({id:t.dataset.testid||null,label:t.textContent.trim()});},true); })()");
    const before = await js("({status:(" + rb("status") + ")?.innerText,summary:(" + rb("overview") + ")?.innerText," +
      "dirty:" + dirty + "})");
    console.log("P37 MANUAL IME READY. 使用微软拼音输入「热度实验」。组合期间按 Enter，最终选择中文后按 Tab。120 秒。");
    try {
      await human("!(" + focused(input) + ")&&(" + input + ")?.value==='热度实验'", "Microsoft Pinyin commit and Tab");
    } finally {
      evidence.ime = await js("window.__phase37Ime");
      evidence.compositionActions = await js("window.__phase37Actions");
    }
    const events = evidence.ime;
    const first = events.findIndex((e) => e.type === "compositionstart" && e.trusted && e.focused);
    const enter = events.findIndex((e, i) => i > first && e.type === "keydown" && e.trusted && e.focused && e.composing &&
      (e.key === "Enter" || e.code === "Enter" || e.keyCode === 13));
    const committed = events.findIndex((e, i) => i > enter && e.trusted && e.focused &&
      ["input", "compositionend"].includes(e.type) && e.value === "热度实验");
    assert(first >= 0 && enter > first && committed > enter, "trusted composition start, composing Enter, then Chinese commit");
    assert(events.some((e, i) => i > committed && e.type === "keydown" && e.trusted && e.focused && e.key === "Tab"));
    assert.deepEqual(evidence.compositionActions, [], "composition triggered no actions");
    assert.equal(await js(count), 1);
    assert.equal(await js(visible(rb("confirm"))), false);
    assert.deepEqual(await js("({status:(" + rb("status") + ")?.innerText,summary:(" + rb("overview") + ")?.innerText," +
      "dirty:" + dirty + "})"), before);

    await focusPage();
    await reach(rb("save-record"), "explicit capture control");
    await cdp("Emulation.setFocusEmulationEnabled", { enabled: false });
    console.log("P37 MANUAL CAPTURE READY. 按 Enter 收录一次，再用 Tab 移到确认并按 Enter。120 秒。");
    try {
      await human(count + "===2&&!" + visible(rb("confirm")), "explicit capture and confirmation");
    } finally {
      evidence.captureActions = await js("window.__phase37Actions");
    }
    assert.deepEqual(evidence.captureActions.map((action) => action.id), ["rb-save-record", "rb-confirm"]);
    await focusPage();
    await history();
    assert.equal(await js(recordTitle(1)), "热度实验");
    evidence.osImeTested = true;
  }

  async function verifyBoth() {
    for (let i = 0; i < 2; i++) {
      await reach(rb("verify", i), "recompute frozen comparison " + (i + 1), "Enter");
      await until(review(i) + "==='复算一致'&&(" + rb("verify", i) + ")?.disabled===false", "agrees independently " + (i + 1));
    }
  }

  try {
    if (manual) assert.match(evidence.sha ?? "", /^[0-9a-f]{40}$/i, "Set P37_SHA to the tested application commit");
    const original = await fs.readFile(originalPath);
    evidence.original = digest(original);
    await fs.writeFile(baseline, original);
    await dialog("打开", baseline, false, true);
    await status("idle");
    await openMode();
    await sample("RB01");
    await confirm(rb("setup"), "retain RB01 configuration", true);
    evidence.rb01 = await run(expectedRB01);
    await archive("RB01 reference");
    await sample("RB04");
    evidence.rb04 = await run(expectedRB04);
    if (manual) await manualName();
    else await archive("RB04 contrast");

    await history();
    await until(count + "===2", "two saved comparisons in memory");
    await shot("before", panelSelector, prefix);
    assert.equal(await js(dirty), true);
    await dialog("保存 / 另存为", cancelled, true, true);
    await assert.rejects(fs.stat(cancelled), { code: "ENOENT" });
    assert.equal(await js(dirty), true);
    assert.equal(await js(count), 2);
    await dialog("保存 / 另存为", saved, false, true);
    await until("!" + dirty, "successful save clears dirty marker");
    const savedText = await readNativeSave(saved, "native rebalance v17");
    const { rebalance, preRebalanceSchemaVersion, ...inner } = JSON.parse(savedText);
    assert.equal(inner.schemaVersion, 17);
    assert.equal(preRebalanceSchemaVersion, 16);
    assert.equal(inner.preBalanceSchemaVersion, 15);
    assert.deepEqual({ ...inner, schemaVersion: 16 }, JSON.parse(original.toString("utf8")));
    assert.equal(rebalance.version, 1);
    assert.equal(rebalance.setups.length, 1);
    assert.equal(rebalance.records.length, 2);
    assert.deepEqual(rebalance.records.map((record) => record.expected.map((column) => column.summary.total)), [
      expectedRB01, expectedRB04,
    ]);
    assert.deepEqual(rebalance.records.map((record) => record.name), [
      "RB01 reference", manual ? "热度实验" : "RB04 contrast",
    ]);
    assert.deepEqual(await fs.readFile(originalPath), original);
    assert.deepEqual(await fs.readFile(baseline), original);
    evidence.saved = digest(savedText);
    assert(evidence.saved.bytes <= 1048576);
    await fs.writeFile(path.join(out, prefix + "saved.llmlab"), savedText);

    await restart();
    evidence.secondPid = getPid();
    assert.notEqual(evidence.firstPid, evidence.secondPid);
    await dialog("打开", saved, false, true);
    await status("idle");
    await openMode();
    assert.equal(await js(visible(rb("overview"))), false);
    assert.equal(await js(dirty), false);
    await history();
    await until(count + "===2", "two reopened histories");
    evidence.reopen = { summaryVisible: await js(visible(rb("overview"))), reviews: [await js(review(0)), await js(review(1))] };
    assert.deepEqual(evidence.reopen.reviews, ["未复核", "未复核"]);
    assert.equal(await js(recordTitle(1)), manual ? "热度实验" : "RB04 contrast");
    await verifyBoth();
    evidence.reviews = [await js(review(0)), await js(review(1))];
    await shot("reopened", panelSelector, prefix);

    await reach(rb("balance-mode"), "return to old LB history", "Enter");
    const oldBalance = '[data-testid="balance-panel"]';
    await reach(query(oldBalance + ' [data-testid="balance-view-history"]'), "LB history", "Enter");
    const balanceVerify = query(oldBalance + ' [data-testid="balance-verify"]');
    await reach(balanceVerify, "recompute old LB comparison", "Enter");
    await until("(" + balanceVerify + ")?.closest('article')?.querySelector('[role=status]')?.innerText.trim()==='复算一致'", "old LB replay");
    await reach(query(oldBalance + ' [data-testid="balance-expert-mode"]'), "return to old EP", "Enter");
    const oldExpert = '[data-testid="expert-panel"]';
    await reach(query(oldExpert + ' [data-testid="expert-view-history"]'), "EP history", "Enter");
    await reach(query(oldExpert + ' [data-testid="expert-verify"]'), "recompute old EP", "Enter");
    await until(query(oldExpert + ' .tp-entry strong[role=status]') + "?.textContent.trim()==='复算一致'", "old EP replay");
    evidence.checks.push("Old LB v16 and EP v15 records independently recomputed");

    await reach(query(oldExpert + ' [data-testid="expert-balance-mode"]'), "LB again", "Enter");
    await reach(query(oldBalance + ' [data-testid="balance-rebalance-mode"]'), "dynamic workbench again", "Enter");
    await history();
    await confirm(rb("restore"), "restore retained RB01 configuration");
    await editor();
    await reach(rb("expert-toggle"), "shared hardware and directions", "Enter");
    for (let i = 0; i < 2; i++) {
      await type(query(panelSelector + ' [data-testid="expert-link-' + i + '-bandwidth"]'), "2048", "slow direction " + i);
    }
    await history();
    await reach(rb("load"), "preview frozen flow", "Enter");
    await until(visible(rb("confirm")), "flow preview displayed");
    await key("Escape");
    await until("!" + visible(rb("confirm")), "flow preview cancelled");
    await until(focused(rb("load")), "flow preview restored keyboard focus");
    await confirm(rb("load"), "load only frozen flow");
    evidence.slow = await run(expectedSlow);
    await reach(rb("save-record"), "third comparison guard", "Enter");
    await until(panel + ".querySelector('[role=alert]')?.innerText.match(/两条|2 条|上限/)", "third comparison refused");
    await history();
    assert.equal(await js(count), 2);
    assert.equal(await js(recordTitle(0)), "RB01 reference");
    assert.equal(await fs.readFile(saved, "utf8"), savedText);
    assert.deepEqual(await fs.readFile(originalPath), original);
    await shot("slow-rerun", panelSelector, prefix);
    await confirm(rb("delete-setup"), "delete current retained configuration", true);
    await verifyBoth();
    assert.equal(await js(count), 2);
    await confirm(rb("delete-record"), "remove first comparison explicitly", true);
    await confirm(rb("delete-record"), "remove final comparison explicitly", true);
    assert.equal(await js(count), 0);
    const demoted = path.join(dir, "p37-demoted.llmlab");
    await dialog("保存 / 另存为", demoted, false, true);
    const demotedText = await readNativeSave(demoted, "fallback v16 native save");
    assert.deepEqual(JSON.parse(demotedText), JSON.parse(original.toString("utf8")));
    evidence.demoted = digest(demotedText);
    assert.equal(await fs.readFile(saved, "utf8"), savedText);

    if (!manual) {
      const variant = JSON.parse(savedText);
      const summary = variant.rebalance.records[0].expected[0].summary;
      assert.equal(summary.worstBatch, 3);
      summary.worstBatch = 4;
      const differencePath = path.join(dir, "p37-legal-worst-batch.llmlab");
      await fs.writeFile(differencePath, JSON.stringify(variant));
      await dialog("打开", differencePath, false, true);
      await status("idle");
      await openMode();
      await history();
      assert.equal(await js(review(0)), "未复核");
      await reach(rb("verify"), "recompute legal tied-reference variant", "Enter");
      await until(review(0) + "?.includes('存在差异')", "independent comparison finds the tie-order difference");
      evidence.legalDifference = await js(review(0));
      assert.match(evidence.legalDifference, /worstBatch/);
      assert.match(evidence.legalDifference, /"expected":4/);
      assert.match(evidence.legalDifference, /"actual":3/);
      await shot("legal-difference", panelSelector, prefix);
    }
    evidence.checks.push("RB11 native cancel, exact v16 inner project, clean reopen, two frozen recomputations, flow-only load, and record quota");
    evidence.pass = true;
    console.log("Phase 37 rebalance Windows production PASS", evidence.firstPid, evidence.secondPid, evidence.osImeTested);
  } catch (error) {
    evidence.error = error.stack ?? String(error);
    evidence.visible = await js(panel + "?.innerText.slice(-3000)??document.body.innerText.slice(-1000)").catch(() => null);
    await shot("failure", null, prefix).catch(() => {});
    throw error;
  } finally {
    await fs.writeFile(path.join(out, prefix + evidence.firstPid + ".json"), JSON.stringify(evidence, null, 2));
  }
}

if (require.main === module) {
  process.argv.push(process.argv.includes("--ime") ? "--p37-manual-ime" : "--rebalance");
  require("./prefix-production-smoke.cjs");
}
module.exports = verifyProduction;
