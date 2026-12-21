const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { app, dialog, screen } = require("electron");
const { start } = require("./main.cjs");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function main() {
  app.setPath("userData", fs.mkdtempSync(path.join(require("node:os").tmpdir(), "p28-")));
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
  app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
  app.disableHardwareAcceleration();
  const win = await start({ offline: true }),
    wc = win.webContents;
  const js = (x) => wc.executeJavaScript(x);
  const dir = "dist/desktop-smoke";
  fs.mkdirSync(dir, { recursive: true });
  const q = (s) => "document.querySelector(" + JSON.stringify(s) + ")";
  const byName = (s) =>
    "[...document.querySelectorAll('button')].find(e=>!e.disabled&&e.textContent.trim()===" +
    JSON.stringify(s) +
    ")";
  async function wait(expr) {
    for (let i = 0; i < 150; i++) {
      if (await js("Boolean(" + expr + ")")) return;
      await sleep(30);
    }
    throw Error("Timeout " + expr);
  }
  async function click(expr) {
    await wait(expr);
    await js("void (" + expr + ").click()");
    await sleep(50);
  }
  const button = (s) => click(byName(s));
  const key = (keyCode, modifiers = []) => {
    for (const type of ["keyDown", "keyUp"]) wc.sendInputEvent({ type, keyCode, modifiers });
  };
  const cards = "[data-testid=scheduling-cards]";
  const pick = async (name) => {
    const file = path.resolve("dist/phase28/" + name + ".llmlab");
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    await button("打开");
    await wait(q("[aria-controls=workbench-files]") + ".getAttribute('aria-busy')==='false'");
    await button("已保存实验");
    await wait(q("[data-testid=schedule-records]"));
  };
  const set = async (label, v) => {
    const e = q('[aria-label="' + label + '"]');
    await js(
      "(()=>{const e=" +
        e +
        ";Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'" +
        v +
        "');e.dispatchEvent(new Event('input',{bubbles:true}));})()",
    );
  };
  const data = [];
  const capture = async (label) => {
    await js(q(cards) + ".scrollIntoView({block:'center'})");
    await sleep(150);
    const detail = await js(
      "Array.from(document.querySelectorAll('[data-testid=scheduling-cards] [data-device]'),e=>({...e.dataset}))",
    );
    data.push({
      label,
      bounds: win.getSize(),
      zoom: wc.getZoomFactor(),
      scale: screen.getDisplayMatching(win.getBounds()).scaleFactor,
      detail,
    });
    let image;
    for (let i = 0; i < 5 && !image; i++) {
      await js("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
      image = await wc.capturePage().catch(() => null);
    }
    assert(image && !image.isEmpty(), "window capture " + label);
    fs.writeFileSync(dir + "/p28-" + label + ".png", image.toPNG());
    return detail;
  };
  await wait(q(".react-flow__node"));
  await pick("four");
  await button("重新读取部署");
  await button("载入四请求示例");
  await button("比较调度");
  await wait(q(cards));
  for (const [w, h, z] of [
    [1380, 900, 1],
    [1040, 760, 1],
    [1040, 760, 1.25],
    [960, 680, 1],
  ]) {
    win.setSize(w, h);
    wc.setZoomFactor(z);
    await sleep(250);
    assert.deepEqual(win.getSize(), [w, h]);
    const rows = await capture("four-" + w + "-" + z);
    assert.equal(rows.length, 8);
    assert(rows.every((r) => r.required === "2147456000"));
    assert(await js("document.documentElement.scrollWidth<=document.documentElement.clientWidth"));
  }
  const locator = q(cards + " [data-device=g1] button");
  win.focus();
  wc.focus();
  await sleep(200);
  await js(locator + ".scrollIntoView({block:'center'});" + locator + ".focus()");
  await wait("document.activeElement===" + locator);
  key("Tab");
  await wait("document.activeElement!==" + locator);
  key("Tab", ["shift"]);
  await wait("document.activeElement===" + locator);
  key("Space");
  await wait(q("#located") + "?.dataset.selected==='g1'");
  await click(q("#back-origin"));
  await wait("document.activeElement===" + locator);
  await button("保存实验");
  await wait(q('[aria-label="实验名称"]'));
  assert.equal(await js(q('[aria-label="观察侧"]')+".value"), "left");
  await wc.insertText("双卡观察");
  await wait(q('[aria-label="实验名称"]') + ".value==='双卡观察'");
  key("Escape");
  await wait("!" + q('[aria-label="实验名称"]'));
  await pick("rejected");
  await button("重新读取部署");
  await button("载入四请求示例");
  await button("比较调度");
  const rejected = await capture("rejected");
  assert(rejected.every((r) => r.required === "0"));
  assert.equal(rejected[1].trialMargin, "-115464832");
  await pick("tie");
  await button("重新读取部署");
  await button("载入四请求示例");
  await set("实验公共前缀", 380);
  await button("比较调度");
  await click(q("[data-testid=schedule-continuous] tbody tr:nth-child(2) button"));
  assert((await capture("tie")).every((r) => r.trialMargin === "-18432"));
  for (const [file, name] of [
    ["fifo", "队首等待"],
    ["mixed", "双卡少一字节"],
    ["long", "长轴"],
    ["difference", "双卡基准"],
  ]) {
    await pick(file);
    await button(name);
    await button("按原条件复算");
    await wait(q(cards));
    const rows = await capture(file);
    if (file === "fifo") assert(rows.some((r) => r.trialMargin === "-18376704"));
    if (file === "mixed") {
      assert(rows.some((r) => r.trialMargin === "-1"));
      await button("双卡基准");
      await button("按原条件复算");
      await click(q("[data-testid=prefill-warm] [data-testid=reuse-origin]"));
      const clock = q("[data-testid=schedule-record-review] input[type=range]");
      await wait(clock + ".value==='2'");
      await click(q("[data-testid=prefill-warm] [data-testid=reuse-return]"));
      await wait(clock + ".value==='5'");
      for (const [t, kv] of [
        [3, 73728],
        [4, 73728],
        [7, 0],
      ]) {
        await set("复算跳转 t", t);
        await button("跳转到复算逻辑步");
        const snapshot = await capture("reuse-" + t);
        assert.equal(Number(snapshot.at(-1).kv), kv);
      }
      await button("写入后");
      await button("按原条件复算");
      await click(q("[data-testid=kv-coverage] summary"));
      for (const [label, expected] of [
        ["进入本步", 147456],
        ["写入后、释放前", 202752],
        ["释放后、补位前", 184320],
      ]) {
        await button(label);
        const samples = await capture("coverage-" + expected);
        assert.equal(Number(samples.at(-1).written), expected);
      }
    }
    if (file === "long")
      for (const t of [20481, 282049, 282560, 20481]) {
        await set("复算跳转 t", t);
        await button("跳转到复算逻辑步");
        await wait(
          q("[data-testid=schedule-record-review] input[type=range]") + ".value==='" + t + "'",
        );
        const measurements = await capture("jump-" + t);
        assert.equal(Number(measurements.at(-1).kv), t === 282560 ? 0 : 8703 * 9216);
      }
    if (file === "difference")
      assert.match(
        await js(q("[data-testid=schedule-record-difference]") + ".textContent"),
        /gpu.*required/,
      );
  }
  await pick("reordered");
  await button("同名卡换序");
  await button("按原条件复算");
  const history = "[data-testid=schedule-record-review] " + cards;
  await wait(q(history + " [data-device=g2]"));
  assert.equal(await js(q(history + " [data-device=g3]")), null);
  assert.equal(await js(q(history + " [data-device] button")), null);
  await button("载入到当前场景");
  const diff = "[data-testid=source-card-differences]";
  await wait(q(diff));
  const alignment = await js(q(diff)+".innerText");
  assert.match(alignment,/共同卡 g1：第 2 位 · 10 层 · 4294967296 B → 第 3 位 · 11 层 · 4293918720 B/);
  assert.match(await js(q(diff+" section:first-child")+".innerText"), /移除[^]*g2：/);
  assert.match(await js(q(diff+" section:last-child")+".innerText"), /新增[^]*g3：/);
  data.push({alignment, historicalDevice:"g2", historicalLocate:false, returnedSide:"left"});
  await button("取消替换");
  await button("载入到当前场景");
  const draftPrefix = q('[aria-label="实验公共前缀"]');
  await js(draftPrefix + ".focus()");
  key("A", ["control"]);
  await wc.insertText("381");
  await wait(draftPrefix + ".value==='381'");
  await button("确认载入");
  await wait("document.body.innerText.includes('请重新预检')");
  assert.equal(await js(draftPrefix + ".value"), "381");
  await wait("document.activeElement===" + q("[data-testid=schedule-load-record]"));
  data.push({ staleConfirmationBlocked: true, preservedPrefix: 381, focusRestored: true });
  for (const blocked of ["offline","detached","disabled"]) {
    await pick(blocked);
    await button("重新读取部署");
    const panel = q("[data-testid=request-scheduling]");
    await wait(panel+".innerText.includes('g1')");
    assert(await js(q("[data-testid=schedule-compare]")+".disabled"));
    data.push({blocked,reason:await js(panel+".innerText.split('\\n').find(s=>s.includes('g1'))")});
  }
  await pick("single");
  await button("双卡恰满");
  await button("按原条件复算");
  assert(
    await js(q("[data-testid=schedule-record-review]") + ".textContent.includes('已复核一致')"),
  );
  await button("载入到当前场景");
  await button("取消替换");
  await button("载入到当前场景");
  await button("确认载入");
  assert.equal(await js("document.querySelectorAll('[data-testid=prefill-result]').length"), 0);
  await button("比较调度");
  await wait(q("[data-testid=prefill-result]"));
  assert.equal(await js(q("[data-testid=prefill-result]") + "?.dataset.end"), "10");
  fs.writeFileSync(dir + "/p28-layout.json", JSON.stringify(data, null, 2));
  console.log("Phase 28 layout PASS");
}
main().then(
  () => app.exit(0),
  (error) => {
    console.error(error);
    app.exit(1);
  },
);
