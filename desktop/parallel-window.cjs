const assert = require("node:assert/strict");
const { app, screen } = require("electron");
const { overflow, sleep } = require("./tensor-expert-driver.cjs");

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

function windowChecks({ win, ui, real, manual, report }) {
  const { evidence } = report;
  const contents = win.webContents;
  async function shot(label, control) {
    if (control) {
      await ui.reveal(control);
      await ui.wait(inViewport(control), "screenshot target in viewport " + label);
    }
    // Native capturePage can still expose the compositor frame from before navigation.
    await ui.js("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
    if (control) await ui.wait(inViewport(control), "settled screenshot target " + label);
    await report.shot(label, async () =>
      Buffer.from((await ui.cdp("Page.captureScreenshot", { format: "png" })).data, "base64"));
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
    contents.focus();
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

  return { shot, resize, observe };
}

module.exports = { windowChecks, inViewport };
