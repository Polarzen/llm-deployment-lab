const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const panelSelector = '[data-testid="expert-panel"]';
const query = (selector) => "document.querySelector(" + JSON.stringify(selector) + ")";
const panel = query(panelSelector);
const test = (id, index = 0) =>
  panel + "?.querySelectorAll(" + JSON.stringify('[data-testid="expert-' + id + '"]') + ")[" + index + "]";
const count = panel + ".querySelectorAll('[data-testid=expert-verify]').length";
const reviews = "Array.from(" + panel + ".querySelectorAll('.tp-entry strong[role=status]'),entry=>entry.textContent.trim())";
const tools = query('[aria-controls="workbench-tools"]');
const active = (control) => "document.activeElement===(" + control + ")";
const visible = (control) => "Boolean((" + control + ")?.checkVisibility({contentVisibilityAuto:true}))";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const columns = ["replica", "linear", "round-robin", "manual"];
const expected = { EP03: [576, 1536, 896, 1536], EP04: [576, 576, 896, 1152] };

async function verifyProduction({ js, dialog, status, wait, shot, dir, out, readNativeSave, restart, getPid, cdp, key }) {
  const manualIme = process.argv.includes("--p35-manual-ime");
  const evidence = {
    sha: process.env.P35_SHA || process.env.GITHUB_SHA || null,
    id: "EP11",
    entry: "npm.cmd run desktop",
    platform: process.platform,
    osRelease: os.release(),
    node: process.version,
    firstPid: getPid(),
    nativeDialogs: true,
    osImeTested: false,
    keyboard: [],
    checks: [],
  };
  const originalPath = path.resolve("examples/phase34-reference/HP11.llmlab");
  const baseline = path.join(dir, "HP11-copy.llmlab");
  const cancelled = path.join(dir, "phase35-cancelled.llmlab");
  const saved = path.join(dir, "phase35-native.llmlab");
  const until = (expression, label) => wait(() => js(expression), label);
  const statusText = (message) => test("status") + "?.textContent.includes(" + JSON.stringify(message) + ")";

  async function focusPage() {
    await cdp("Page.bringToFront");
    await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
  }

  async function reach(control, label, activation, reverse = false) {
    await until(visible(control), label);
    for (let tabs = 0; tabs < 450; tabs++) {
      if (await js(active(control))) {
        assert.equal(await js("document.hasFocus()&&document.activeElement.matches(':focus-visible')"), true,
          "visible keyboard focus for " + label);
        evidence.keyboard.push({ label, tabs, reverse, activation: activation ?? null });
        if (activation) await key(activation);
        return;
      }
      await key("Tab", reverse ? 8 : 0);
    }
    throw new Error("Keyboard focus could not reach " + label);
  }

  async function open() {
    await focusPage();
    await reach(tools, "实验工具", "Enter");
    await reach(query('[data-testid="toggle-expert"]'), "专家并行", "Space");
    await until(visible(panel), "visible expert panel");
  }

  const view = (name, activation = "Space") => reach(test("view-" + name), name + " view", activation);

  async function choose(control, value, label) {
    await reach(control, label);
    const options = await js("Array.from((" + control + ").options, option=>option.value)");
    const wanted = options.indexOf(value);
    assert(wanted >= 0, label + " offers " + value);
    for (let attempt = 0; attempt < options.length; attempt++) {
      const current = options.indexOf(await js(control + ".value"));
      if (current === wanted) return;
      const direction = Math.sign(wanted - current);
      await key(direction > 0 ? "ArrowDown" : "ArrowUp");
      await until(control + ".value===" + JSON.stringify(options[current + direction]), label + " arrow selection");
    }
    throw new Error("Keyboard could not select " + value + " for " + label);
  }

  async function selectExample(example) {
    await choose(test("example"), example, "专家并行样例");
    await reach(test("example-preview"), "预览 " + example, "Enter");
    await until(visible(test("confirm")), example + " preview");
    assert((await js(test("confirm") + ".closest('dialog').textContent")).includes(example));
    await reach(test("confirm"), "复制 " + example, "Enter");
    await until(statusText("已载入" + example), example + " loaded");
  }

  async function type(control, value, label) {
    await reach(control, label);
    await key("KeyA", 2);
    await cdp("Input.insertText", { text: value });
    await until(control + ".value===" + JSON.stringify(value), "edited " + label);
  }

  const summary = (title) => "Array.from(" + panel + ".querySelectorAll('summary')).find(summary=>summary.textContent.trim().startsWith(" + JSON.stringify(title) + "))";

  async function expand(title) {
    const element = summary(title);
    if (!await js(element + "?.parentElement.open")) await reach(element, title, "Enter");
    await until(element + ".parentElement.open", title + " expanded");
  }

  async function run(steps) {
    await reach(test("run"), "运行比较", "Enter");
    await view("results");
    await until(visible(test("comparison")), "four Expert comparison columns");
    for (const [index, column] of columns.entries()) {
      const report = test("last-" + column);
      await until(visible(report), column + " last delivery");
      assert(Number((await js(report + ".innerText")).replace(/[^0-9]/g, "")) === steps[index],
        column + " last delivery at " + steps[index]);
    }
  }

  async function confirm(action, label) {
    await reach(action, label, "Enter");
    await until(visible(test("confirm")), label + " confirmation");
    const preview = await js(test("confirm") + ".closest('dialog')?.textContent ?? ''");
    assert.match(preview, /\d[\d,]*\s*(?:B|字节)/, label + " file size preview");
    await reach(test("confirm"), "确认 " + label, "Enter");
    await until("!" + visible(test("confirm")), label + " confirmed");
  }

  async function archive(name) {
    await type(test("record-name"), name, "记录名称");
    await confirm(test("record"), "收录完整比较");
  }

  async function observeHuman(testCondition, label) {
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      if (await js(testCondition)) return;
      await delay(100);
    }
    throw new Error("Manual action did not complete: " + label);
  }

  async function manualName() {
    const input = test("record-name");
    await reach(input, "微软拼音记录名称");
    await key("KeyA", 2);
    await cdp("Emulation.setFocusEmulationEnabled", { enabled: false });
    await js("(() => {" +
      "const field = " + input + "; window.__expertImeEvents = [];" +
      "for (const type of ['compositionstart','compositionupdate','compositionend','input','keydown']) {" +
      "  field.addEventListener(type, event => {" +
      "    if (window.__expertImeEvents.length < 1000) window.__expertImeEvents.push({" +
      "      type, trusted: event.isTrusted, key: event.key, code: event.code, keyCode: event.keyCode," +
      "      composing: event.isComposing, inputType: event.inputType, value: field.value," +
      "      focused: document.hasFocus() && document.activeElement === field }); }); } })()");
    console.log("P35 MANUAL IME READY. 使用微软拼音输入「专家实验」，组合期间按 Enter，再按 Tab。等待下一条提示。90 秒。");
    try {
      await observeHuman("!(" + active(input) + ")&&" + input + "?.value==='专家实验'", "Microsoft Pinyin name and Tab");
    } finally {
      evidence.ime = await js("window.__expertImeEvents");
    }
    const events = evidence.ime;
    const start = events.findIndex((event) => event.type === "compositionstart" && event.trusted && event.focused);
    const composingEnter = events.findIndex((event, index) => index > start && event.type === "keydown" &&
      event.trusted && event.focused && event.composing &&
      (event.key === "Enter" || event.code === "Enter" || event.keyCode === 13));
    const committed = events.findIndex((event, index) => index > composingEnter && event.trusted &&
      ["input", "compositionend"].includes(event.type) && event.value === "专家实验");
    assert(start >= 0 && composingEnter > start && committed > composingEnter, "trusted composition, composing Enter, and committed Chinese");
    assert(events.some((event, index) => index > committed && event.type === "keydown" && event.trusted &&
      event.focused && event.key === "Tab"), "trusted Tab after committing Chinese");
    assert.equal(await js(visible(test("confirm"))), false, "composition and Enter did not request archive");
    await focusPage();
    await view("history");
    assert.equal(await js(count), 1, "composition and Enter left one archived record");
    await view("results", "Enter");
    assert.equal(await js(input + ".value"), "专家实验");
    await reach(test("record"), "手动收录拼音名称");
    await cdp("Emulation.setFocusEmulationEnabled", { enabled: false });
    await js("window.__expertArchiveKeys = []; document.addEventListener('keydown', event => {" +
      "const id = event.target?.dataset?.testid;" +
      "if (event.isTrusted && document.hasFocus() && ['Enter',' '].includes(event.key) &&" +
      "['expert-record','expert-confirm'].includes(id)) window.__expertArchiveKeys.push(id); }, true)");
    console.log("P35 MANUAL ARCHIVE READY. 按 Enter 收录，再用键盘确认。90 秒。");
    try {
      await observeHuman("window.__expertArchiveKeys.includes('expert-confirm')&&!" + visible(test("confirm")),
        "manual archive and confirmation");
    } finally {
      evidence.archiveKeys = await js("window.__expertArchiveKeys");
    }
    assert.deepEqual(evidence.archiveKeys, ["expert-record", "expert-confirm"], "operator explicitly archived once");
    await focusPage();
    await view("history");
    assert.equal(await js(count), 2, "explicit archive added exactly one record");
    await until(panel + ".innerText.includes('专家实验')", "record name from Microsoft Pinyin");
    await shot("manual-ime", panelSelector, "p35-");
  }

  async function previewSource(kind, label, accept) {
    const trigger = test("from-" + kind);
    await reach(trigger, label, "Space");
    await until(visible(test("confirm")), label + " preview");
    const dialogText = await js(test("confirm") + ".closest('dialog')?.textContent ?? ''");
    assert(dialogText.includes(label), label + " is named in the preview");
    if (accept) await reach(test("confirm"), "复制 " + label, "Enter");
    else await key("Escape");
    await until("!" + visible(test("confirm")), label + " preview resolved");
    if (!accept) await until(active(trigger), "source focus returned after Escape");
  }

  try {
    if (manualIme) assert(evidence.sha, "Set P35_SHA to the built commit before manual IME verification");
    const original = await fs.readFile(originalPath, "utf8");
    evidence.baseline = { bytes: Buffer.byteLength(original), sha256: digest(original) };
    await fs.writeFile(baseline, original);
    await dialog("打开", baseline, false, true);
    await status("idle");
    await open();

    if (!manualIme) {
      const exampleBefore = await js(test("example") + ".value");
      await previewSource("blank", "空白节点", false);
      assert.equal(await js(test("example") + ".value"), exampleBefore);
      for (const [kind, label] of [
        ["blank", "空白节点"], ["workspace", "当前单机"], ["cluster", "已保留集群"], ["hybrid", "已保留混合并行"],
      ]) {
        await previewSource(kind, label, true);
        await until(statusText(label), "copied " + label);
      }
      evidence.checks.push("Visible source previews, confirmation, and Escape focus return");
    }

    await selectExample("EP03");
    await run(expected.EP03);
    await archive("EP03 · 热门专家");
    await view("history");
    assert.equal(await js(count), 1);
    await view("editor");

    await selectExample("EP04");
    await run(expected.EP04);
    if (manualIme) await manualName();
    else await archive("EP04 · 各用附近的专家");
    await view("editor");
    await confirm(test("setup"), "保留当前配置");
    await view("history");
    await until(count + "===2", "two retained histories");
    await shot(manualIme ? "ime-before" : "native-before", panelSelector, "p35-");

    await dialog("保存 / 另存为", cancelled, true, true);
    await assert.rejects(fs.stat(cancelled), { code: "ENOENT" });
    await dialog("保存 / 另存为", saved, false, true);
    const text = await readNativeSave(saved, "native Expert v15");
    const document = JSON.parse(text);
    const { expert, preExpertSchemaVersion, ...inner } = document;
    assert.equal(document.schemaVersion, 15);
    assert.equal(preExpertSchemaVersion, 14);
    assert.deepEqual({ ...inner, schemaVersion: preExpertSchemaVersion }, JSON.parse(original),
      "native save preserved all HP11 base project data");
    assert.equal(expert.version, 1);
    assert.equal(expert.setups.length, 1);
    assert.equal(expert.records.length, 2);
    assert.deepEqual(expert.records.map(({ expected }) => expected.map(({ column }) => column)), [columns, columns]);
    assert.deepEqual(expert.records.map(({ expected }) => expected.map(({ lastDelivery }) => lastDelivery)),
      [expected.EP03, expected.EP04]);
    assert.deepEqual(expert.records.map(({ expected }) => expected.map(({ remote }) => remote)),
      [[0, 2_097_152, 2_097_152, 2_097_152], [0, 0, 2_097_152, 4_194_304]]);
    assert.equal(expert.records[1].name, manualIme ? "专家实验" : "EP04 · 各用附近的专家");
    assert.equal(await fs.readFile(originalPath, "utf8"), original);
    assert.equal(await fs.readFile(baseline, "utf8"), original);
    evidence.saved = { bytes: Buffer.byteLength(text), sha256: digest(text) };
    assert(evidence.saved.bytes <= 1024 * 1024);
    await fs.writeFile(path.join(out, manualIme ? "p35-ep11-ime.llmlab" : "p35-ep11.llmlab"), text);
    evidence.checks.push("Native picker cancellation, bounded v15 save, original bytes and intact v14 chain");

    await restart();
    evidence.secondPid = getPid();
    assert.notEqual(evidence.firstPid, evidence.secondPid);
    await dialog("打开", saved, false, true);
    await status("idle");
    await open();
    await view("results");
    assert.equal(await js(visible(test("comparison"))), false, "reopen did not run comparison");
    await view("history");
    assert.equal(await js(count), 2);
    assert.deepEqual(await js(reviews), ["未复核", "未复核"]);
    if (manualIme) {
      await until(panel + ".innerText.includes('专家实验')", "Microsoft Pinyin name persisted across Windows process restart");
      evidence.osImeTested = true;
    }
    for (let index = 0; index < 2; index++) {
      await reach(test("verify", index), "独立复算 " + (index + 1), "Enter");
      await until(reviews + "[" + index + "]==='复算一致'", "independently verified Expert record " + (index + 1));
    }

    await view("editor", "Enter");
    await expand("有向链路");
    for (let index = 0; index < 2; index++) {
      const bandwidth = test("link-" + index + "-bandwidth");
      assert.equal(await js(bandwidth + ".value"), "4096");
      await type(bandwidth, "2048", "更慢的机间方向 " + index);
    }
    await expand("请求归属");
    await expand("B ·");
    await type(test("request-1-output"), "2", "当前请求 B 输出长度");
    await view("history");
    await reach(test("load"), "第 1 条历史载入预览", "Enter");
    await until(visible(test("confirm")), "load preview");
    await key("Escape");
    await until("!" + visible(test("confirm")), "Escape cancelled load");
    await until(active(test("load")), "focus returned to history opener");
    await view("editor");
    await expand("请求归属");
    await expand("B ·");
    assert.equal(await js(test("request-1-output") + ".value"), "2");

    await view("history", "Space");
    await reach(test("load"), "再次预览", "Enter");
    await reach(test("confirm"), "确认载入请求与脚本", "Enter");
    await view("editor");
    await expand("请求归属");
    await expand("B ·");
    await expand("有向链路");
    assert.equal(await js(test("request-1-output") + ".value"), "1");
    for (let index = 0; index < 2; index++) assert.equal(await js(test("link-" + index + "-bandwidth") + ".value"), "2048");
    await run([576, 2048, 1152, 2048]);
    await reach(test("record"), "尝试收录第三条记录", "Enter");
    await until(panel + ".querySelector('[role=alert]')?.innerText.includes('已有两条专家记录')",
      "third record requires an explicit capacity decision");
    assert.equal(await js(visible(test("confirm"))), false);
    await view("history");
    assert.equal(await js(count), 2);
    await reach(test("verify"), "改网后重新独立复算历史", "Enter", true);
    await until("!" + visible(test("stop")) + "&&" + reviews + "[0]==='复算一致'", "frozen history verified after current network change");
    assert.equal(await fs.readFile(saved, "utf8"), text);
    await shot(manualIme ? "ime-reopened" : "native-reopened", panelSelector, "p35-");
    await reach(test("close"), "返回工作区", "Enter", true);
    await until("!" + visible(panel) + "&&" + active(tools), "return focus to experiment tools");

    await reach(tools, "实验工具", "Space");
    await reach(query('[data-testid="toggle-hybrid"]'), "混合并行历史", "Enter");
    await reach(query('[data-testid="hybrid-view-history"]'), "旧历史", "Space");
    await reach(query('[data-testid="hybrid-verify"]'), "复算 HP11 旧记录", "Enter");
    await until(query('[data-testid="hybrid-panel"] .tp-entry strong[role=status]') + "?.textContent.trim()==='复算一致'",
      "old HP11 record independently verified");
    evidence.checks.push("Independent PID, idle reopen and replay, cancelled and confirmed load, current network preserved, old HP11 replay");
    evidence.pass = true;
    console.log("Phase 35 Windows production PASS", evidence.firstPid, evidence.secondPid, evidence.osImeTested);
  } catch (error) {
    evidence.error = error.stack ?? String(error);
    await shot(manualIme ? "manual-ime-failure" : "native-failure", null, "p35-").catch(() => {});
    throw error;
  } finally {
    const mode = manualIme ? "ime" : "native";
    await fs.writeFile(path.join(out, "p35-" + mode + "-" + evidence.firstPid + ".json"), JSON.stringify(evidence, null, 2));
  }
}

if (require.main === module) {
  process.argv.push(process.argv.includes("--ime") ? "--p35-manual-ime" : "--expert");
  require("./prefix-production-smoke.cjs");
}
module.exports = verifyProduction;
