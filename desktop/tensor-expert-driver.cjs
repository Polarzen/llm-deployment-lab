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
const te = (name) => id("te-" + name);
const visible = (control) => `Boolean((${control})?.checkVisibility({visibilityProperty:true,contentVisibilityAuto:true}))`;
const focused = (control) => `document.activeElement===(${control})`;
const textOf = (control) => `(${control})?.innerText.trim()`;
const dirty = `Boolean(${id("scheduling-dirty")})`;
const overflow = "document.documentElement.scrollWidth>document.documentElement.clientWidth";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const formatter = new Intl.NumberFormat("en-US");
const number = (value) => formatter.format(BigInt(value));
const columns = [1, 2, 4];
const keys = { Tab: 9, Enter: 13, Space: 32, Escape: 27, ArrowDown: 40, ArrowUp: 38, Home: 36, End: 35, KeyA: 65 };

const totals = {
  TE01: [27, 31, 33],
  TE02: [23, 19, 21],
  TE03: [null, 39, null],
  "TE03-same": [null, 54, null],
  TE04: [null, 29, 57],
  "TE04-manual": [null, 27, null],
  "TE05-fit": [null, 31, null],
  TE06: [null, 70, null],
  "TE06-wide": [null, 85, null],
  TE07: [null, 136, null],
  TE08: [288, null],
  TE10: [27, null, 33],
  "TE10-slow": [27, 37, 42],
  TE11: [27, 31, 33],
  "TE11-slow": [null, 27, null],
  "TE11-slow-restored": [null, 35, null],
  TE12: [null, null, 84828323840],
};

function digest(bytes) {
  return { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}

async function makeEvidence(mode, manual, phase = 39) {
  await fs.mkdir(out, { recursive: true });
  const sha = process.env[`P${phase}_SHA`] || process.env.GITHUB_SHA || null;
  const evidence = {
    sha, mode, pass: false,
    environment: { platform: process.platform, os: os.release(), versions: process.versions },
    build: {}, actions: [], screenshots: [], consoleExceptions: [], observations: {},
  };
  const prefix = `p${phase}-${mode}-${process.pid}`;
  async function initialise() {
    assert.equal(process.platform, "win32", `Phase ${phase} desktop evidence requires Windows`);
    if (manual) assert.match(process.env[`P${phase}_SHA`] ?? "", /^[a-f\d]{40}$/i, `Set P${phase}_SHA to the tested application commit`);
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
    console.log(`Phase ${phase} ${mode} ${evidence.pass ? "PASS" : "FAIL"}: ${path.relative(root, file)}`);
  }

  return { evidence, prefix, initialise, shot, finish };
}

function tensorExpertDriver(js, cdp, evidence, config = {}) {
  const controlId = config.controlId ?? te;
  const widths = config.columns ?? columns;
  async function wait(expression, label, timeout = 16000) {
    const deadline = Date.now() + timeout;
    do {
      const result = await js(expression);
      if (result) return result;
      await sleep(75);
    } while (Date.now() < deadline);
    throw Error(label + "\n" + await js(`${controlId("panel")}?.innerText.slice(-2800)??document.body.innerText.slice(-1200)`));
  }

  async function click(control, label) {
    evidence.actions.push(label);
    await wait(`${visible(control)}&&!(${control}).matches(':disabled')`, label);
    await trustedPointerClick(js, cdp, control, label);
  }

  const press = (name, label = (config.prefix ?? "te-") + name) => click(controlId(name), label);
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
    await click(id(config.entry ?? "expert-tensor-expert-mode"), "hybrid inference");
    await wait(visible(controlId("panel")), "visible inference workbench");
  }

  async function sample(name) {
    await press("editor");
    await select(controlId("fixture"), name, "sample");
    await press("preview", "preview " + name);
    await press("confirm", "confirm " + name);
    await wait(`${textOf(controlId("status"))}?.includes(${JSON.stringify(name)})`, "loaded " + name);
  }

  function columnTotal(width) {
    const control = controlId("total-" + width);
    return `(${control}?.matches('data')?${control}:${control}?.querySelector('data'))?.getAttribute('value')`;
  }

  async function comparison(expected, label, timeout = 120000) {
    assert(expected?.length >= 2 && expected.length <= widths.length, label + " expected TP totals");
    const values = `[${widths.slice(0, expected.length).map(columnTotal).join(",")}]`;
    const matching = expected.flatMap((value, index) => value == null ? [] : [`values[${index}]===${JSON.stringify(String(value))}`]);
    assert(matching.length > 0, label + " exact expected total");
    return wait(`(()=>{const values=${values};return ${matching.join("&&")}?values:null;})()`,
      "TP totals " + label, timeout);
  }

  async function run(name, expected = (config.totals ?? totals)[name]) {
    const start = performance.now();
    if (!(await js(visible(controlId("run"))))) await press("editor");
    await press("run", "run " + name);
    await fact(controlId("status"), /^比较完成/, "completed comparison " + name, 120000);
    if (!(await js(visible(controlId("overview"))))) await press("results");
    const amounts = await comparison(expected, name);
    evidence.observations[name] = { totals: amounts, elapsedMs: Math.round(performance.now() - start) };
    return evidence.observations[name];
  }

  const reveal = (control) => js(`(${control})?.scrollIntoView({block:'center',inline:'nearest'})`);
  return { js, cdp, wait, click, press, key, select, fill, fact, open, sample, run, comparison, reveal };
}

module.exports = { makeEvidence, tensorExpertDriver, out, root, digest, query, id, te, visible,
  focused, textOf, dirty, overflow, totals, number, sleep };
