const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");

const panelSelector = '[data-testid="hybrid-panel"]';
const query = (selector) => "document.querySelector(" + JSON.stringify(selector) + ")";
const panel = query(panelSelector);
const test = (id, index = 0) =>
  panel + "?.querySelectorAll(" + JSON.stringify('[data-testid="hybrid-' + id + '"]') + ")[" + index + "]";
const count = panel + ".querySelectorAll('[data-testid=hybrid-verify]').length";
const reviews = "Array.from(" + panel + ".querySelectorAll('.tp-entry strong[role=status]'),entry=>entry.textContent.trim())";
const results = test("results");
const tools = query('[aria-controls="workbench-tools"]');
const active = (control) => "document.activeElement===(" + control + ")";
const visible = (control) => "Boolean((" + control + ")?.checkVisibility({contentVisibilityAuto:true}))";
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function verifyProduction({ js, dialog, status, wait, shot, dir, out, readNativeSave, restart, getPid, cdp, key }) {
  const manualIme = process.argv.includes("--p34-manual-ime");
  const evidence = {
    sha: process.env.P34_SHA || process.env.GITHUB_SHA || null,
    id: "HP11",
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
  const baseline = path.resolve("examples/phase33-reference/TP09.llmlab");
  const cancelled = path.join(dir, "phase34-cancelled.llmlab");
  const saved = path.join(dir, "phase34-native.llmlab");
  const previewProof = path.join(out, "p34-hp11.llmlab");
  const until = (expression, label) => wait(() => js(expression), label);

  async function focusPage() {
    await cdp("Page.bringToFront");
    await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
  }

  async function reach(control, label, activation, reverse = false) {
    await until(visible(control), label);
    for (let tabs = 0; tabs < 450; tabs++) {
      if (await js(active(control))) {
        const focus = await js("document.hasFocus()&&document.activeElement.matches(':focus-visible')");
        assert.equal(focus, true, "visible keyboard focus for " + label);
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
    await reach(query('[data-testid="toggle-hybrid"]'), "混合并行", "Space");
    await until(visible(panel), "visible hybrid panel");
  }

  const view = (name, activation = "Space") => reach(test("view-" + name), name + " view", activation);
  const history = () => view("history");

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

  async function run(lastStep) {
    await reach(test("run"), "运行比较", "Enter");
    await view("results");
    await until(test("status") + "?.textContent?.includes('比较完成')", "completed hybrid comparison");
    const pattern = JSON.stringify("混合[^。\\n]*" + lastStep + "\\s*步");
    await until("new RegExp(" + pattern + ").test(" + test("status") + "?.textContent)", "hybrid delivery at " + lastStep);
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

  async function manualName() {
    const input = test("record-name");
    await reach(input, "微软拼音记录名称");
    await key("KeyA", 2);
    await cdp("Emulation.setFocusEmulationEnabled", { enabled: false });
    await js("(() => {" +
      "const field = " + input + "; window.__hybridImeEvents = [];" +
      "for (const type of ['compositionstart', 'compositionend', 'input', 'keydown']) {" +
      "  field.addEventListener(type, event => {" +
      "    if (window.__hybridImeEvents.length < 1000) window.__hybridImeEvents.push({" +
      "      type, trusted: event.isTrusted, key: event.key, code: event.code, keyCode: event.keyCode," +
      "      composing: event.isComposing, inputType: event.inputType, value: field.value," +
      "      focused: document.hasFocus() && document.activeElement === field }); }); } })()");
    console.log("P34 MANUAL IME READY. 使用微软拼音输入「混合实验」，组合期间按 Enter，再按 Tab。90 秒。");
    const deadline = Date.now() + 90_000;
    let committed = false;
    while (Date.now() < deadline) {
      if (await js(input + ".value==='混合实验'&&!(" + active(input) + ")")) {
        committed = true;
        break;
      }
      await delay(100);
    }
    evidence.ime = await js("window.__hybridImeEvents");
    assert(committed, "Microsoft Pinyin manual input did not complete");
    assert(evidence.ime.some((event) => event.type === "compositionstart" && event.trusted && event.focused));
    assert(evidence.ime.some((event) => event.type === "input" && event.trusted &&
      event.inputType === "insertCompositionText" && event.value === "混合实验"));
    assert(evidence.ime.some((event) => event.type === "keydown" && event.trusted && event.key === "Tab"));
    assert(evidence.ime.some((event) => event.type === "keydown" && event.trusted && event.composing &&
      (event.key === "Enter" || event.code === "Enter" || event.keyCode === 13)), "trusted composing Enter");
    await focusPage();
    await history();
    assert.equal(await js(count), 1, "composition and Enter did not archive");
    await view("results", "Enter");
    await confirm(test("record"), "收录拼音名称");
    await history();
    assert.equal(await js(count), 2, "explicit archive added exactly one record");
    await until(panel + ".innerText.includes('混合实验')", "record name from Microsoft Pinyin");
    evidence.osImeTested = true;
    await shot("manual-ime", panelSelector, "p34-");
  }

  try {
    if (manualIme) assert(evidence.sha, "Set P34_SHA to the built commit before manual IME verification");
    const original = await fs.readFile(baseline, "utf8");
    await dialog("打开", baseline, false, true);
    await status("idle");
    await open();
    if (!manualIme) {
      const previewSource = async (kind, label, accept) => {
        const trigger = test("from-" + kind);
        await reach(trigger, label, "Space");
        await until(visible(test("confirm")), label + " preview");
        assert((await js(test("confirm") + ".closest('dialog').textContent")).includes(label));
        if (accept) await reach(test("confirm"), "复制" + label, "Enter");
        else await key("Escape");
        await until("!" + visible(test("confirm")), label + " preview resolved");
      };
      await previewSource("blank", "空白节点", false);
      assert.equal(await js(test("example") + ".value"), "HP03");
      for (const [kind, label] of [["blank","空白节点"],["workspace","当前单机"],["cluster","已保留集群"],["pipeline","已保留流水线"],["tensor","已保留张量并行"]]) {
        await previewSource(kind, label, true);
        await until(test("status") + ".textContent.includes(" + JSON.stringify(label) + ")", "copied " + label);
        assert.equal(await js(count), 0);
        if (kind === "pipeline") {
          assert.equal(await js(test("model") + ".value"), "lab:moe-mla-4b");
          assert.equal(await js(test("member-device-1") + ".value"), "");
        }
      }
      const tp = JSON.parse(original).tensor.setups[0].source.settings;
      for (const [index, member] of tp.members.entries()) {
        assert.equal(await js(test("member-device-" + index) + ".value"), JSON.stringify([member.node,member.gpu]));
      }
      evidence.checks.push("Copied blank, workspace, cluster, PP and TP sources. Escape preserved the draft. Unsupported PP model remained explicit, and TP card order matched.");
    }
    await choose(test("example"), "HP03", "混合并行样例");
    await run(972);
    await type(test("step"), "325", "A 前向第二份开始步");
    await reach(test("jump"), "定位第 325 步", "Enter");
    const secondForward = query('table[aria-label="当前消息与方向占用"]') + "?.querySelectorAll('tbody th button')[1]";
    await reach(secondForward, "选中 A 的第二份前向", "Space");
    await until(test("forward-bitmap") + "?.textContent?.includes('1/2 到齐')", "one of two forward messages complete");
    await archive("HP11 · 2048 B/步");
    await history();
    assert.equal(await js(count), 1);

    await view("editor");
    await expand("有向互连");
    await type(test("link-bandwidth-4"), "32", "H1→H2 带宽");
    await run(1670);
    if (manualIme) await manualName();
    else await archive("HP11 · 两段四卡慢向比较");

    await view("editor");
    await confirm(test("setup"), "保留当前配置");
    await history();
    await until(count + "===2", "two retained histories");
    await shot("native-before", panelSelector, "p34-");

    await dialog("保存 / 另存为", cancelled, true, true);
    await assert.rejects(fs.stat(cancelled), { code: "ENOENT" });
    await dialog("保存 / 另存为", saved, false, true);
    const text = await readNativeSave(saved, "native hybrid v14");
    const document = JSON.parse(text);
    assert.equal(document.schemaVersion, 14);
    assert.equal(document.preHybridSchemaVersion, 13);
    assert.deepEqual(
      Object.fromEntries(Object.entries(document).filter(([field]) => field !== "hybrid" && field !== "preHybridSchemaVersion")
        .map(([field, value]) => [field, field === "schemaVersion" ? document.preHybridSchemaVersion : value])),
      JSON.parse(original),
      "native save preserved all TP09 base project data",
    );
    assert.equal(document.hybrid.version, 1);
    assert.equal(document.hybrid.setups.length, 1);
    assert.equal(document.hybrid.records.length, 2);
    assert.deepEqual(document.hybrid.records[0].selected, { column: "hybrid-pipeline", step: 325 });
    const selected = document.hybrid.records[0].expected.find(({ column }) => column === "hybrid-pipeline").observations.selected;
    assert(selected.messages.some(({ kind, request, sender, ready, start }) => kind === "forward" && request === "A" && sender === 1 && ready === 320 && start === 325));
    assert.deepEqual(document.hybrid.records.map(({ expected }) =>
      expected.find(({ column }) => column === "hybrid-pipeline").lastDelivery), [972, 1670]);
    assert.equal(document.hybrid.setups[0].source.settings.links.find(({ from, to }) => from === "H1" && to === "H2").bandwidth, 32);
    assert.equal(await fs.readFile(baseline, "utf8"), original);
    evidence.savedBytes = Buffer.byteLength(text);
    assert(evidence.savedBytes <= 1024 * 1024);
    await fs.writeFile(previewProof, text);
    evidence.checks.push("Native picker cancellation created no file. v14 saved with v13 data preserved.");

    await restart();
    evidence.secondPid = getPid();
    assert.notEqual(evidence.secondPid, evidence.firstPid);
    await dialog("打开", saved, false, true);
    await status("idle");
    await open();
    assert.equal(await js(visible(results)), false, "reopen did not run comparison");
    await history();
    assert.equal(await js(count), 2);
    assert.deepEqual(await js(reviews), ["未复核", "未复核"]);
    for (let index = 0; index < 2; index++) {
      await reach(test("verify", index), "独立复算 " + (index + 1), "Enter");
      await until(reviews + "[" + index + "]==='复算一致'", "independently verified hybrid record " + (index + 1));
    }

    await view("editor", "Enter");
    await expand("有向互连");
    assert.equal(await js(test("link-bandwidth-4") + ".value"), "32");
    await type(test("link-bandwidth-4"), "1024", "当前 H1→H2 带宽");
    await expand("请求队列");
    await type(test("request-output-1"), "2", "当前请求 B 输出长度");
    await history();
    await reach(test("load"), "第 1 条历史载入预览", "Enter");
    await until(visible(test("confirm")), "load preview");
    await key("Escape");
    await until("!" + visible(test("confirm")), "Escape dismissed load preview");
    await until(active(test("load")), "focus returned to preview opener");
    await view("editor");
    await expand("有向互连");
    await expand("请求队列");
    assert.equal(await js(test("request-output-1") + ".value"), "2");
    assert.equal(await js(test("link-bandwidth-4") + ".value"), "1024");

    await history();
    await reach(test("load"), "再次预览", "Enter");
    await reach(test("confirm"), "确认仅载入请求与离线脚本", "Enter");
    await view("editor");
    await expand("有向互连");
    await expand("请求队列");
    assert.equal(await js(test("request-output-1") + ".value"), "1");
    assert.equal(await js(test("link-bandwidth-4") + ".value"), "1024");
    await run(980);
    assert.equal(await fs.readFile(saved, "utf8"), text);
    await shot("native-reopened", panelSelector, "p34-");
    await reach(test("close"), "返回工作区", "Enter");
    await until("!" + visible(panel) + "&&" + active(tools), "return focus to experiment tools");
    evidence.checks.push("Independent PID and idle reopen. Both records started unverified and replayed consistently. Escape preserved pending changes. Confirmed input restored B's output and kept 1024 B/step before rerun.");
    evidence.pass = true;
    console.log("Phase 34 Windows production PASS", evidence.firstPid, evidence.secondPid, evidence.osImeTested);
  } catch (error) {
    evidence.error = error.stack ?? String(error);
    await shot("native-failure", null, "p34-").catch(() => {});
    throw error;
  } finally {
    await fs.writeFile(path.join(out, "p34-native-" + evidence.firstPid + ".json"), JSON.stringify(evidence, null, 2));
  }
}

if (require.main === module) {
  process.argv.push(process.argv.includes("--ime") ? "--p34-manual-ime" : "--hybrid");
  require("./prefix-production-smoke.cjs");
}
module.exports = verifyProduction;
