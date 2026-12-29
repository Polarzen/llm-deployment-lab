const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { trustedPointerClick } = require("./smoke-pointer.cjs");

const root = path.resolve(__dirname, "..");
const out = path.join(root, "dist/desktop-smoke");
const query = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
const id = (testId) => query(`[data-testid="${testId}"]`);
const wm = (name) => id("wm-" + name);
const visible = (control) => `Boolean((${control})?.checkVisibility({visibilityProperty:true,contentVisibilityAuto:true}))`;
const focused = (control) => `document.activeElement===(${control})`;
const textOf = (control) => `(${control})?.innerText.trim()`;
const dirty = `Boolean(${id("scheduling-dirty")})`;
const overflow = "document.documentElement.scrollWidth>document.documentElement.clientWidth";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const formatter = new Intl.NumberFormat("en-US");
const number = (value) => formatter.format(BigInt(value));
const columns = ["static", "ideal", "build-first", "drop-first"];
const keys = { Tab: 9, Enter: 13, Space: 32, Escape: 27, ArrowDown: 40, ArrowUp: 38, Home: 36, End: 35, KeyA: 65 };

const totals = {
  WM01: [5376, 4224, 5760, 5760],
  WM02: [7936, 6016, 397034, 397034],
  WM03: [5376, 4224, 5760, 5760],
  "WM03-minus": [5376, 4224, 5376, 5760],
  WM04: [1472, 1152, 2688, 2688],
  "WM04-reverse": [1216, 1120, 1893, 1893],
  WM05: [1344, 1088, 1861, 2624],
  "WM06-h4": [18560, 13952, 18560, 18560],
  WM07: [6656, 7808, 17024, 17024],
  WM08: [5376, 4224, 6912, 8438],
  WM09: [5376, 4224, 6912, 3069],
  "WM11-slow": [5376, 4224, 7286, 7286],
  WM12: [12621824, 15768704, 624015768764, 624015768764],
};

function digest(bytes) {
  return { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}

async function makeEvidence(mode, manual) {
  await fs.mkdir(out, { recursive: true });
  const sha = process.env.P38_SHA || process.env.GITHUB_SHA || null;
  const evidence = {
    sha, mode, pass: false,
    environment: { platform: process.platform, os: os.release(), versions: process.versions },
    build: {}, actions: [], screenshots: [], consoleExceptions: [], observations: {},
  };
  const prefix = `p38-${mode}-${process.pid}`;
  async function initialise() {
    assert.equal(process.platform, "win32", "Phase 38 desktop evidence requires Windows");
    if (manual) assert.match(sha ?? "", /^[a-f\d]{40}$/i, "Set P38_SHA to the tested application commit");
    for (const file of ["desktop/renderer.js", "desktop-main/validation.cjs"]) {
      evidence.build[file] = digest(await fs.readFile(path.join(root, "dist", file)));
    }
    if (manual) evidence.manualStartedAt = new Date().toISOString();
  }
  async function shot(label, capture) {
    const bytes = await capture();
    assert(bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")), label + " PNG");
    const filename = `${prefix}-${label}.png`;
    await fs.writeFile(path.join(out, filename), bytes);
    evidence.screenshots.push(filename);
  }
  async function finish(start) {
    evidence.elapsedMs = Math.round(performance.now() - start);
    const file = path.join(out, prefix + ".json");
    await fs.writeFile(file, JSON.stringify(evidence, null, 2) + "\n");
    console.log(`Phase 38 ${mode} ${evidence.pass ? "PASS" : "FAIL"}: ${path.relative(root, file)}`);
  }
  return { evidence, prefix, initialise, shot, finish };
}

function migrationDriver(js, cdp, evidence) {
  async function wait(expression, label, timeout = 16000) {
    const deadline = Date.now() + timeout;
    do {
      const result = await js(expression);
      if (result) return result;
      await sleep(75);
    } while (Date.now() < deadline);
    throw Error(label + "\n" + await js(`${wm("panel")}?.innerText.slice(-2800)??document.body.innerText.slice(-1200)`));
  }

  async function click(control, label) {
    evidence.actions.push(label);
    await wait(`${visible(control)}&&!(${control}).matches(':disabled')`, label);
    await trustedPointerClick(js, cdp, control, label);
  }

  const press = (name, label = "wm-" + name) => click(wm(name), label);

  async function key(name, modifiers = 0) {
    const code = keys[name];
    assert(code, "Unknown key " + name);
    const text = name === "Space" ? " " : name === "Enter" ? "\r" : "";
    const args = { key: { Space: " ", KeyA: "a" }[name] ?? name, code: name, modifiers,
      windowsVirtualKeyCode: code, nativeVirtualKeyCode: code };
    await cdp("Input.dispatchKeyEvent", { type: "rawKeyDown", ...args });
    if (text) await cdp("Input.dispatchKeyEvent", { type: "char", ...args, text, unmodifiedText: text });
    await cdp("Input.dispatchKeyEvent", { type: "keyUp", ...args });
  }

  async function select(control, value, label) {
    await wait(visible(control), label);
    // Use the native select keyboard behavior. Focus only the visible field.
    await js(`(()=>{const field=(${control});field.scrollIntoView({block:'center',inline:'nearest'});field.focus();})()`);
    assert.equal(await js(focused(control)), true, label + " keyboard focus");
    const options = await js(`Array.from((${control}).options,o=>o.value)`);
    const wanted = options.indexOf(String(value));
    let current = options.indexOf(await js(`(${control}).value`));
    assert(wanted >= 0 && current >= 0, label + " option " + value + " is available");
    const edge = wanted < options.length / 2 ? 0 : options.length - 1;
    if (Math.abs(wanted - current) > 1 + Math.abs(wanted - edge)) {
      await key(edge === 0 ? "Home" : "End");
      current = edge;
      await wait(`(${control}).value===${JSON.stringify(options[current])}`, label + " endpoint");
    }
    while (current !== wanted) {
      const direction = Math.sign(wanted - current);
      await key(direction > 0 ? "ArrowDown" : "ArrowUp");
      current += direction;
      await wait(`(${control}).value===${JSON.stringify(options[current])}`, label + " choice");
    }
    evidence.actions.push(`${label} = ${value}`);
  }

  async function fill(control, value, label) {
    const expected = String(value);
    await click(control, label);
    await wait(focused(control), label + " focus");
    await key("KeyA", 2);
    await cdp("Input.insertText", { text: expected });
    await wait(`(${control}).value===${JSON.stringify(expected)}`, label + " input");
  }

  async function fact(control, match, label, timeout) {
    return wait(`(()=>{const text=${textOf(control)};return ${visible(control)}&&${match}.test(text)?text:null;})()`, label, timeout);
  }

  async function open() {
    await click(query('[aria-controls="workbench-tools"]'), "experiment tools");
    await click(id("toggle-expert"), "expert placement");
    await click(id("expert-balance-mode"), "expert replication and balance");
    await click(id("balance-rebalance-mode"), "dynamic rebalance");
    await click(id("rebalance-migration-mode"), "expert weight migration");
    await wait(visible(wm("panel")), "visible migration workbench");
  }

  async function sample(name) {
    await press("editor");
    await select(wm("fixture"), name, "sample");
    await press("preview", "preview " + name);
    await press("confirm", "confirm " + name);
    await wait(`${textOf(wm("status"))}?.includes(${JSON.stringify(name)})`, "loaded " + name);
  }

  const totalsExpression = `[${columns.map((column) =>
    `${wm("total-" + column)}?.querySelector('data')?.getAttribute('value')`).join(",")}]`;
  async function comparison(expected, label, timeout = 120000) {
    assert.equal(expected.length, columns.length);
    const expectedText = expected.map(String);
    return wait(`(()=>{const values=${totalsExpression};return values.every((v,i)=>v===${JSON.stringify(expectedText)}[i])?values:null;})()`,
      "four totals " + label, timeout);
  }

  async function run(name, expected = totals[name]) {
    const start = performance.now();
    await press("run", "run " + name);
    await fact(wm("status"), /^比较完成/, "completed comparison " + name, 120000);
    const amounts = await comparison(expected, name);
    evidence.observations[name] = { totals: amounts, elapsedMs: Math.round(performance.now() - start) };
    return evidence.observations[name];
  }

  const reveal = (control) => js(`(${control})?.scrollIntoView({block:'center',inline:'nearest'})`);
  return { js, cdp, wait, click, press, key, select, fill, fact, open, sample, run, comparison, reveal };
}

module.exports = { makeEvidence, migrationDriver, out, root, digest, query, id, wm, visible,
  focused, textOf, dirty, overflow, totals, number, sleep };
