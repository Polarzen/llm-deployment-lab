const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");

const panelSelector = "[data-testid=tensor-panel]";
const query = (selector) => "document.querySelector(" + JSON.stringify(selector) + ")";
const panel = query(panelSelector);
const control = (id, index = 0) => panel + "?.querySelectorAll('[data-testid=tensor-" + id + "]')[" + index + "]";
const summarize = (prefix) => "Array.from(" + panel + ".querySelectorAll('summary')).find(summary=>summary.textContent.trim().startsWith(" + JSON.stringify(prefix) + "))";
const result = (degree) => query('[data-testid="tp-end-' + degree + '"]') + "?.dataset.step";
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function verifyProduction({ js, dialog, status, wait, shot, dir, out, readNativeSave, restart, getPid, cdp, key }) {
  const manualIme = process.argv.includes("--p33-manual-ime");
  const evidence = {
    sha: process.env.P33_SHA || process.env.GITHUB_SHA || null,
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
  const tools = query('[aria-controls="workbench-tools"]');
  const toggle = query('[data-testid="toggle-tensor"]');
  const baseline = path.resolve("examples/phase32-reference/PP09.llmlab");
  const cancelled = path.join(dir, "phase33-cancelled.llmlab");
  const saved = path.join(dir, "phase33-native.llmlab");

  const until = (expression, label) => wait(() => js(expression), label);
  const active = (expression) => "document.activeElement===(" + expression + ")";
  const focusPage = async () => {
    await cdp("Page.bringToFront");
    await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
  };

  async function reach(expression, label, activation, reverse = false) {
    await until("Boolean((" + expression + ")?.checkVisibility({contentVisibilityAuto:true}))", label);
    for (let tabs = 0; tabs < 450; tabs++) {
      if (await js(active(expression))) {
        await until("document.hasFocus()&&" + active(expression), label + " focused");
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
    await reach(toggle, "张量并行", "Space");
    await until(panel + "?.getClientRects().length", "visible tensor panel");
  }

  async function choose(example) {
    await reach(control("view-editor"), "配置视图", "Space");
    const select = control("example");
    await reach(select, "张量并行样例");
    const options = await js("Array.from(" + select + ".options, option=>option.value)");
    const index = options.indexOf(example);
    assert(index >= 0, "reference example " + example);
    for (let attempt = 0; attempt < options.length; attempt++) {
      const current = options.indexOf(await js(select + ".value"));
      if (current === index) return;
      await key(current < index ? "ArrowDown" : "ArrowUp");
      await until(select + ".value===" + JSON.stringify(options[current + (current < index ? 1 : -1)]), "reference selection");
    }
    throw new Error("Could not select " + example);
  }

  async function run(degreeCount) {
    await reach(control("run"), "运行比较", "Enter");
    await reach(control("view-results"), "对照视图", "Space");
    await until(panel + ".querySelectorAll('[data-testid^=tp-comparison-]').length===" + degreeCount, "tensor comparison results");
  }

  async function history() {
    await reach(control("view-history"), "历史视图", "Space");
  }

  async function type(expression, value, label) {
    await reach(expression, label);
    await key("KeyA", 2);
    await cdp("Input.insertText", { text: value });
    await until(expression + ".value===" + JSON.stringify(value), "edited " + label);
  }

  async function archive(name) {
    await type(control("record-name"), name, "记录名称");
    await reach(control("record"), "收录完整比较", "Enter");
  }

  async function manualName() {
    const input = control("record-name");
    await reach(input, "微软拼音记录名称");
    await key("KeyA", 2);
    await cdp("Emulation.setFocusEmulationEnabled", { enabled: false });
    await js(`(() => {
      const field = ${input};
      window.__tensorImeEvents = [];
      for (const type of ["compositionstart", "compositionend", "input", "keydown"]) {
        field.addEventListener(type, (event) => {
          if (window.__tensorImeEvents.length < 1000) window.__tensorImeEvents.push({
            type, trusted: event.isTrusted, key: event.key, code: event.code, keyCode: event.keyCode,
            composing: event.isComposing, inputType: event.inputType, value: field.value,
            focused: document.hasFocus() && document.activeElement === field,
          });
        });
      }
    })()`);
    console.log("P33 MANUAL IME READY: 使用微软拼音输入 实验，在组合期间按 Enter 提交，再按 Tab。90 秒。");
    let committed = false;
    for (let tick = 0; tick < 900; tick++) {
      if (await js(input + ".value==='实验'&&!(" + active(input) + ")")) {
        committed = true;
        break;
      }
      await delay(100);
    }
    evidence.ime = await js("window.__tensorImeEvents");
    assert(committed, "Microsoft Pinyin manual input did not complete");
    assert(evidence.ime.some((event) => event.type === "compositionstart" && event.trusted && event.focused));
    assert(evidence.ime.some((event) => event.type === "input" && event.trusted &&
      event.inputType === "insertCompositionText" && event.value === "实验"));
    assert(evidence.ime.some((event) => event.type === "keydown" && event.trusted && event.key === "Tab"));
    assert(evidence.ime.some((event) => event.type === "keydown" && event.trusted && event.composing &&
      (event.key === "Enter" || event.code === "Enter" || event.keyCode === 13)),
    "Enter during native composition was not observed");
    await focusPage();
    await history();
    assert.equal(await js(panel + ".querySelectorAll('[data-testid=tensor-verify]').length"), 1);
    await reach(control("view-results"), "返回对照", "Enter");
    await reach(control("record"), "收录拼音名称", "Enter");
    await history();
    await until(panel + ".innerText.includes('实验')", "record name from Microsoft Pinyin");
    evidence.osImeTested = true;
    await shot("manual-ime", panelSelector, "p33-");
  }

  try {
    const original = await fs.readFile(baseline, "utf8");
    await dialog("打开", baseline);
    await status("idle");
    await open();
    const sourceButtons = panel + ".querySelectorAll('.tp-sources button')";
    for (const [index, label] of ["当前单机", "已保留集群", "已保留流水线"].entries()) {
      const source = sourceButtons + "[" + index + "]";
      assert.equal(await js(source + ".textContent"), label);
      await reach(source, "复制" + label, "Enter");
      await until(control("status") + ".innerText.includes('已复制独立节点') && !" + panel + ".querySelector('.tp-error')", label + " copied");
    }
    assert.equal(await js(control("model") + ".value"), "lab:moe-mla-4b");
    assert.match(await js(panel + ".innerText"), /此模型不适用/);
    await choose("TP03");
    await reach(control("model"), "模型选择");
    await key("ArrowUp");
    await until(control("model") + ".value==='dense'", "dense selection");
    await key("ArrowDown");
    await until(control("model") + ".value==='gqa'", "GQA selection");
    await type(control("ffn"), "6658", "前馈宽度");
    await type(control("ffn"), "6656", "恢复参考前馈宽度");
    await reach(control("demo"), "集合通信演示", "Space");
    await reach(control("next"), "演示第一轮", "Enter");
    await reach(control("prev"), "返回上一轮", "Space", true);
    await reach(control("next"), "再次执行归约轮", "Enter");
    await reach(control("next"), "执行收集轮", "Space");
    assert.match(await js(control("demo-output") + ".innerText"), /11, 22, 33, 44/);
    await run(3);
    assert.equal(await js(result(1)), "1024");
    assert.equal(await js(result(2)), "640");
    assert.equal(await js(result(4)), "640");
    await archive("TP03 · same-input comparison");
    await history();
    await until(control("verify") + "?.getClientRects().length", "first retained history");
    await choose("TP05");
    await reach(control("member-up-2"), "上移 Rank 2", "Space");
    assert.equal(await js(control("member-device-1") + ".value"), '["H1","gpu-1"]');
    await reach(control("member-down-1"), "下移 Rank 1", "Enter");
    assert.equal(await js(control("member-device-1") + ".value"), '["H2","gpu-0"]');
    await run(3);
    assert.equal(await js(result(4)), "1792");
    const detail = (id) => query('[data-testid="tp-' + id + '"]');
    await reach(detail("view-4"), "TP=4 详情", "Space");
    await reach(summarize("环与物理方向"), "展开物理方向", "Enter");
    await reach(detail("direction-0"), "定位 H1 到 H2", "Space");
    await until(detail("direction-0") + ".getAttribute('aria-pressed')==='true'", "direction located");
    await reach(detail("phase"), "选择集合阶段");
    await key("ArrowDown");
    await until(detail("phase") + ".value==='all-gather'", "All-Gather selected");
    await reach(detail("round"), "选择集合轮次");
    await key("ArrowDown");
    await until(detail("round") + ".value==='1'", "round two selected");
    if (manualIme) await manualName();
    else await archive("TP05 · " + "alternating host rank order ".repeat(2).trim());
    await reach(control("view-editor"), "当前配置", "Enter");
    await reach(control("setup"), "保留当前配置", "Enter");
    await history();
    await until(control("verify", 1) + "?.getClientRects().length", "two retained histories");
    await shot("native-before", panelSelector, "p33-");

    await dialog("保存 / 另存为", cancelled, true);
    await assert.rejects(fs.stat(cancelled), { code: "ENOENT" });
    await dialog("保存 / 另存为", saved);
    const text = await readNativeSave(saved, "native tensor v13");
    const document = JSON.parse(text);
    assert.equal(document.schemaVersion, 13);
    assert.equal(document.preTensorSchemaVersion, 12);
    for (const key of ["pipeline", "cluster", "routing", "scheduling"]) {
      assert.deepEqual(document[key], JSON.parse(original)[key], key + " history retained");
    }
    assert.equal(document.tensor.setups.length, 1);
    assert.equal(document.tensor.records.length, 2);
    assert.deepEqual(document.tensor.records.map(({ expected }) => expected.find(({ degree }) => degree === 4).end), [640, 1792]);
    assert.deepEqual(document.tensor.setups[0].source.settings.members.map(({ node, gpu }) => [node, gpu]),
      [["H1", "gpu-0"], ["H2", "gpu-0"], ["H1", "gpu-1"], ["H2", "gpu-1"]]);
    assert.equal(await fs.readFile(baseline, "utf8"), original);
    evidence.savedBytes = Buffer.byteLength(text);
    assert(evidence.savedBytes <= 1024 * 1024);
    evidence.checks.push("Native cancel created no file; v13 saved with v12 histories preserved");

    await restart();
    evidence.secondPid = getPid();
    assert.notEqual(evidence.secondPid, evidence.firstPid);
    await dialog("打开", saved);
    await status("idle");
    await open();
    await history();
    const count = panel + ".querySelectorAll('[data-testid=tensor-verify]').length";
    assert.equal(await js(count), 2);
    const reviews = "Array.from(" + panel + ".querySelectorAll('.tp-entry strong[role=status]'),entry=>entry.textContent.trim())";
    assert.deepEqual(await js(reviews), ["未复核", "未复核"]);
    for (let index = 0; index < 2; index++) {
      await reach(control("verify", index), "独立复算 " + (index + 1), "Enter");
      await until(reviews + "[" + index + "]==='复算一致'", "independently verified history " + (index + 1));
    }
    await reach(control("view-editor"), "当前草稿", "Enter");
    await reach(summarize("有向互连与候选环"), "展开有向互连", "Enter");
    await until(summarize("有向互连与候选环") + ".parentElement.open", "directed links expanded");
    await type(control("link-bandwidth-4"), "1024", "当前 H1 到 H2 带宽");
    await reach(summarize("有向互连与候选环"), "收起有向互连", "Enter", true);
    await reach(summarize("请求队列"), "展开请求", "Enter");
    await until(summarize("请求队列") + ".parentElement.open", "request queue expanded");
    await type(control("request-output-0"), "2", "当前输出长度");
    await reach(summarize("请求队列"), "收起请求", "Enter", true);
    await history();
    await reach(control("load", 1), "历史载入预览", "Enter");
    await until(control("confirm") + "?.getClientRects().length", "load preview dialog");
    await key("Escape");
    await until("!(" + control("confirm") + "?.getClientRects().length)", "Escape dismissed load preview");
    await until(active(control("load", 1)), "return to preview opener");
    assert.equal(await js(control("request-output-0") + ".value"), "2");
    await reach(control("load", 1), "重新预览", "Enter", true);
    await reach(control("confirm"), "确认载入", "Enter");
    assert.equal(await js(control("request-output-0") + ".value"), "1");
    assert.equal(await js(control("link-bandwidth-4") + ".value"), "1024");
    await run(3);
    assert.equal(await js(result(4)), "2560");
    assert.equal(await fs.readFile(saved, "utf8"), text);
    await shot("native-reopened", panelSelector, "p33-");
    await reach(control("close"), "返回工作区", "Enter");
    await until("!(" + panel + "?.getClientRects().length)&&" + active(tools), "return focus to experiment tools");
    evidence.checks.push("Independent production PID; idle and unverified on open; two manual reviews; preview Escape and confirmed load; rerun preserved saved file");
    evidence.pass = true;
    console.log("Phase 33 Windows production PASS", evidence.firstPid, evidence.secondPid, evidence.osImeTested);
  } catch (error) {
    evidence.error = String(error);
    throw error;
  } finally {
    await fs.writeFile(path.join(out, "p33-native-" + evidence.firstPid + ".json"), JSON.stringify(evidence, null, 2));
  }
}

if (require.main === module) {
  process.argv.push(process.argv.includes("--ime") ? "--p33-manual-ime" : "--tensor");
  require("./prefix-production-smoke.cjs");
}
module.exports = verifyProduction;
