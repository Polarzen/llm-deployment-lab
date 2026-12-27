const assert = require("node:assert/strict");
const { test } = require("node:test");
const vm = require("node:vm");
const { revealWorkbenchControl } = require("./workbench-smoke-nav.cjs");

function fixture({ alreadyOpen = false, reacts = true } = {}) {
  const panel = { id: "workbench-tools", hidden: !alreadyOpen };
  let nativeFocused = false, pageFocused = false, pressed = false;
  let windowFocusCalls = 0, webFocusCalls = 0;
  const events = [];
  const document = {
    activeElement: null,
    hasFocus: () => pageFocused,
    getElementById: id => id === panel.id ? panel : null,
    querySelector: selector => selector === '[aria-controls="workbench-tools"]' ? entry : null,
  };
  const entry = {
    disabled: false,
    getClientRects: () => [{}],
    closest: () => null,
    focus() {
      // Native foreground acquisition is asynchronous; early DOM focus is lost.
      if (nativeFocused && pageFocused) document.activeElement = entry;
    },
  };
  const target = { closest: () => panel.hidden ? panel : null };
  const win = {
    focus() {
      windowFocusCalls++;
      setTimeout(() => { nativeFocused = true; }, 25);
    },
    isFocused: () => nativeFocused,
  };
  const content = {
    isFocused: () => nativeFocused && pageFocused,
    focus() {
      webFocusCalls++;
      document.activeElement = null;
      setTimeout(() => { pageFocused = true; }, 40);
    },
    sendInputEvent(event) {
      const valid = nativeFocused && pageFocused && document.activeElement === entry;
      events.push({ ...event, valid });
      if (!valid) return;
      if (event.type === "keyDown") pressed = true;
      if (event.type === "keyUp" && pressed) {
        pressed = false;
        if (reacts) panel.hidden = !panel.hidden;
      }
    },
  };
  const js = async expression => vm.runInNewContext(expression, { document, target });
  return {
    panel, js, content, events, resolveOwner: view => { assert.equal(view, content); return win; },
    counts: () => ({ windowFocusCalls, webFocusCalls }),
  };
}

test("workbench: wait for native and renderer focus before exactly one real Space pair", async () => {
  const f = fixture();
  await revealWorkbenchControl(f.js, f.content, "target", f.resolveOwner);
  assert.equal(f.panel.hidden, false);
  assert.deepEqual(f.events, [
    { type: "keyDown", keyCode: "Space", valid: true },
    { type: "keyUp", keyCode: "Space", valid: true },
  ]);
  assert.deepEqual(f.counts(), { windowFocusCalls: 1, webFocusCalls: 1 });
});

test("workbench: already-open target is left alone", async () => {
  const f = fixture({ alreadyOpen: true });
  await revealWorkbenchControl(f.js, f.content, "target", f.resolveOwner);
  assert.equal(f.panel.hidden, false);
  assert.deepEqual(f.events, []);
  assert.deepEqual(f.counts(), { windowFocusCalls: 0, webFocusCalls: 0 });
});

test("workbench: delivered input that does not open the panel still fails, without retrying or bypassing it", async () => {
  const f = fixture({ reacts: false });
  await assert.rejects(revealWorkbenchControl(f.js, f.content, "target", f.resolveOwner), /Could not navigate to workbench-tools/);
  assert.equal(f.panel.hidden, true);
  assert.deepEqual(f.events, [
    { type: "keyDown", keyCode: "Space", valid: true },
    { type: "keyUp", keyCode: "Space", valid: true },
  ]);
});
