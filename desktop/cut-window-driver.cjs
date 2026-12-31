const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const shared = require("./triple-driver.cjs");
const { makeEvidence } = require("./tensor-expert-driver.cjs");
const { id, query, tr, visible, textOf } = shared;

const jw = name => id(`jw-${name}`);
const cell = (cut, window) => jw(`cell-${cut}-${window}`);
const trace = name => query(`[data-testid="jw-trace"] [data-testid="jw-${name}"]`);
const dataOf = control => `(${control}) ? {...(${control}).dataset} : null`;

function cutWindowDriver(js, cdp, evidence) {
  const ui = shared.tripleDriver(js, cdp, evidence);

  async function loadFixture(name) {
    if (!await js(visible(jw("fixture")))) await ui.press("cutwindow");
    await ui.select(jw("fixture"), name, "joint search sample");
    await ui.click(jw("preview-fixture"), `preview ${name}`);
    await ui.press("confirm", `confirm ${name}`);
    await ui.wait(`${textOf(tr("status"))}?.includes(${JSON.stringify(name)})`, `loaded ${name}`);
    if (!await js(visible(jw("run")))) await ui.press("cutwindow");
  }

  async function search(name) {
    const started = performance.now();
    await ui.click(jw("run"), `search ${name}`);
    await ui.wait(`(${jw("run")})?.disabled===false && !${visible(jw("stale"))} && ${visible(jw("results"))} &&
      /^联合搜索完成/.test(${textOf(tr("status"))} ?? "")`,
      `finished joint search ${name}`, 120000);
    const cells = await js(`(${jw("matrix")})?.querySelectorAll('[data-testid^="jw-cell-"]').length`);
    const result = { cells, elapsedMs: Math.round(performance.now() - started) };
    evidence.observations[name] = result;
    return result;
  }

  async function choose(cut, window) {
    await ui.click(cell(cut, window), `select (${cut},${window})`);
    await ui.wait(`(${cell(cut, window)})?.dataset.selected==="true"`, `selected (${cut},${window})`);
  }

  async function selectColumn(column) {
    await ui.click(jw(`column-${column}`), `select column ${column}`);
    await ui.wait(`(${jw("results")})?.dataset.column===${JSON.stringify(column)}`, `joint search column ${column}`);
  }

  async function key(name, modifiers = 0) {
    const code = { ArrowLeft: 37, ArrowRight: 39, Backspace: 8 }[name];
    if (!code) return ui.key(name, modifiers);
    const args = { key: name, code: name, modifiers, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code };
    await cdp("Input.dispatchKeyEvent", { type: "rawKeyDown", ...args });
    await cdp("Input.dispatchKeyEvent", { type: "keyUp", ...args });
  }

  async function peakLimit(value) {
    const control = jw("peak-limit");
    if (value === null) {
      await ui.click(control, "clear recommendation peak limit");
      await key("KeyA", 2);
      await key("Backspace");
    } else {
      await ui.fill(control, value, `recommendation peak limit ${value}`);
    }
    await ui.wait(`(${control}).value===${JSON.stringify(value === null ? "" : String(value))}`,
      "recommendation peak limit entered");
  }

  return {
    ...ui, key, loadFixture, search, choose, selectColumn, peakLimit,
    cellData: (cut, window) => js(dataOf(cell(cut, window))),
    recommendation: () => js(dataOf(jw("detail-recommendation"))),
  };
}

module.exports = {
  ...shared, jw, cell, trace, dataOf, cutWindowDriver,
  makeEvidence(mode, manual) {
    if (manual) {
      const options = { cwd: shared.root, encoding: "utf8", windowsHide: true };
      const git = (...args) => execFileSync("git", args, options).trim();
      const checkSource = () => {
        assert.equal(process.env.P42_SHA, git("rev-parse", "HEAD"), "P42_SHA must match HEAD");
        assert.equal(git("status", "--porcelain"), "", "manual acceptance needs a clean worktree");
      };
      checkSource();
      execFileSync(process.env.npm_node_execpath || "node", ["desktop/build.mjs"], options);
      checkSource();
    }
    return makeEvidence(mode, manual, 42);
  },
};
