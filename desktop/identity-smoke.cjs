const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { dialog } = require("electron");

module.exports = async function identityWindow({
  win,
  content,
  profile,
  folder,
  restart,
  js,
  el,
  all,
  until,
  get,
  val,
  text,
  key,
  focus,
  focusIs,
  press,
  named,
  edit,
  change,
  choose,
  visibleFocus,
  tabTo,
  shot,
  revision,
  state,
  waitAttr,
  save,
}) {
  const raw = {
    pid: process.pid,
    time: new Date().toISOString(),
    geometry: {},
    focus: [],
    theme: {},
    catalog: {},
    accessibility: {},
  };
  const business = {};
  const p15={}; const P15prefix=restart?"p15-wb-restart-":"p15-wb-normal-";
  const report = async () =>
    fs.writeFile(
      path.join(folder, restart ? "phase14-restart-process.json" : "phase14-normal-process.json"),
      JSON.stringify(raw, null, 2),
    );
  async function ax(selector, role, expected) {
    const cdp = content.debugger;
    cdp.attach();
    try {
      const { root } = await cdp.sendCommand("DOM.getDocument", { depth: 0 });
      const { nodeId } = await cdp.sendCommand("DOM.querySelector", {
        nodeId: root.nodeId,
        selector,
      });
      const { node } = await cdp.sendCommand("DOM.describeNode", { nodeId });
      const { nodes } = await cdp.sendCommand("Accessibility.getPartialAXTree", {
        backendNodeId: node.backendNodeId,
        fetchRelatives: false,
      });
      const item = nodes.find((n) => n.backendDOMNodeId === node.backendNodeId);
      assert(item && !item.ignored, selector);
      const result = {
        role: item.role.value,
        name: item.name.value,
        value: item.value?.value,
        expanded: item.properties?.find((p) => p.name === "expanded")?.value.value,
      };
      assert.equal(result.role, role);
      assert.match(result.name, expected);
      raw.accessibility[selector] = result;
      return result;
    } finally {
      cdp.detach();
    }
  }
  async function clicked(selector) {
    await js("void " + el(selector) + ".scrollIntoView({block:'center'})");
    await settle();
    const [x, y] = (
      await js(
        "(()=>{const e=" +
          el(selector) +
          ",r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()",
      )
    ).map((n) => Math.floor(n * content.getZoomFactor()));
    content.sendInputEvent({ type: "mouseMove", x, y });
    for (const type of ["mouseDown", "mouseUp"])
      content.sendInputEvent({ type, x, y, button: "left", clickCount: 1 });
  }
  async function disclosure(selector, mouse = false, photo) {
    const button = selector + " .identity button";
    if (mouse) await clicked(button);
    else await press(button);
    await waitAttr(button, "aria-expanded", true);
    const details = selector + " .identity-body";
    assert.equal(await get(button, "aria-controls"), await get(details, "id"));
    const value = await text(details);
    assert.equal(await js("getComputedStyle(" + el(details) + ").userSelect"), "text");
    if (photo) await shot(photo, details);
    if (mouse) await clicked(button);
    else key("Space");
    await waitAttr(button, "aria-expanded", false);
    if (mouse) await focusIs(button);
    else await focused(button);
    return value;
  }
  async function focused(selector) {
    await visibleFocus(selector);
    await settle();
    const m = await js("(" + measure.toString() + ")(" + JSON.stringify(selector) + ").focused");
    raw.focus.push({ selector, ...m });
    assert(m.visible, JSON.stringify(m));
  }
  const options = (s) => js(all(s + " option") + ".map(o=>[o.value,o.text,o.selected])");
  const details = async (selector) => {
    await js("void " + el(selector + " summary") + ".click()");
    await until(el(selector) + ".open");
  };
  const settle = () =>
    js("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
  async function capture(name) {
    await settle();
    const image = await content.capturePage();
    assert(!image.isEmpty());
    await fs.writeFile(
      path.join(folder, "p14-" + (restart ? "restart-" : "") + name + ".png"),
      image.toPNG(),
    );
  }
  function measure(selector) {
    const q = (s) => document.querySelector(s),
      panel = q("#inspector"),
      rect = panel.getBoundingClientRect();
    function metric(s) {
      const node = q(s);
      if (!node) return null;
      const r = node.getBoundingClientRect();
      let t = 0,
        l = 0,
        b = innerHeight,
        right = innerWidth;
      for (let p = node.parentElement; p; p = p.parentElement) {
        const box = p.getBoundingClientRect(),
          style = getComputedStyle(p);
        if (style.overflowY !== "visible") {
          t = Math.max(t, box.top + p.clientTop);
          b = Math.min(b, box.top + p.clientTop + p.clientHeight);
        }
        if (style.overflowX !== "visible") {
          l = Math.max(l, box.left + p.clientLeft);
          right = Math.min(right, box.left + p.clientLeft + p.clientWidth);
        }
      }
      const scroll = Math.max(0, r.bottom - b, t - r.top);
      const visible =
        scroll <= 0.5 &&
        r.left >= l - 0.5 &&
        r.right <= right + 0.5 &&
        r.height > 0 &&
        r.width > 0 &&
        [0.12, 0.5, 0.88].every((f) =>
          node.contains(document.elementFromPoint(r.x + r.width * f, r.y + r.height / 2)),
        );
      return {
        text: node.innerText,
        x: r.x,
        y: r.y,
        width: r.width,
        height: r.height,
        scroll,
        visible,
      };
    }
    return {
      focused: selector ? metric(selector) : null,
      view: [innerWidth, innerHeight],
      pageWidth: document.documentElement.scrollWidth,
      inspector: rect.height,
      scrollTop: panel.scrollTop,
      active: document.activeElement.innerText?.slice(0, 28),
      summary: metric("#workbench-failure-scope"),
      cause: metric("#workbench-failure"),
      locate: metric("#workbench-failure-device"),
      inspect: metric("#workbench-failure-evidence"),
      bill: metric("#outcome [data-account=gpu]"),
      ledger: metric("[data-ledger]"),
    };
  }
  async function geometry() {
    await settle();
    return {
      bounds: win.getBounds(),
      content: win.getContentSize(),
      zoom: content.getZoomFactor(),
      ...(await js("(" + measure.toString() + ")()")),
    };
  }
  async function shell(command) {
    const before = await revision();
    await focus("textarea.xterm-helper-textarea");
    for (const char of command) content.sendInputEvent({ type: "char", keyCode: char });
    content.sendInputEvent({ type: "keyDown", keyCode: "Enter" });
    content.sendInputEvent({ type: "char", keyCode: "\r" });
    content.sendInputEvent({ type: "keyUp", keyCode: "Enter" });
    await until(
      el(".diagnosis") + ".dataset.revision!==" + JSON.stringify(before),
      "virtual command commit",
    );
  }
  const openProject = async (data, name) => {
    const filePath = path.join(profile, name + ".llmlab");
    await fs.writeFile(filePath, JSON.stringify(data));
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
    await named("打开");
    await until(
      el("[aria-label=项目名称]") + ".value===" + JSON.stringify(data.a.workspace.name),
      "opened " + name,
    );
    await settle();
  };
  assert.equal(
    await js(
      all(".identity [aria-expanded=true], [data-current-event], #located").concat([]) + ".length",
    ),
    0,
  );
  const initial = JSON.parse(await save("reference"));
  const fixed = structuredClone(initial);
  const workspace = fixed.a.workspace;
  workspace.name = "Fixed";
  for (const [i, d] of workspace.devices.entries()) {
    const prev = d.id;
    d.id = "00000000-0000-4000-8000-00000000000" + i;
    for (const edge of workspace.connections)
      for (const k of ["from", "to"]) if (edge[k] === prev) edge[k] = d.id;
    for (const e of workspace.environments) if (e.deviceId === prev) e.deviceId = d.id;
    for (const k of ["engineDeviceId", "modelDeviceId"])
      if (workspace.deployment[k] === prev) workspace.deployment[k] = d.id;
  }
  delete fixed.a.configOrigin;
  workspace.deployment.context = 8192;

  for (const [name, width, height, zoom] of [
    ["normal", 1380, 900, 1],
    ["narrow100", 1040, 760, 1],
    ["narrow125", 1040, 760, 1.25],
  ]) {
    console.log("Geometry", name);
    win.setBounds({ x: 12, y: 12, width, height });
    content.setZoomFactor(zoom);
    // Give each reload its own visible identity so the previous failed run cannot satisfy the open wait.
    fixed.a.workspace.name = "Fixed-" + name;
    await openProject(fixed, "fixed-" + name);
    await state("idle");
    await waitAttr(".diagnosis", "data-count", 0);
    await named("Run");
    await state("failed");
    // Sample the natural terminal state before any test-induced focus or scroll.
    const g = await geometry();
    raw.geometry[name] = g;
    await capture(name + "-failure");
    await report();
    assert.equal(g.zoom, zoom);
    if (width === 1040) assert.deepEqual(win.getSize(), [width, height]);
    assert(g.view[0] >= g.pageWidth);
    for (const control of [g.cause, g.locate, g.inspect])
      assert(control.visible && control.scroll === 0, JSON.stringify(control));
    assert.match(g.cause.text, /GPU 显存不足.*483,807,232 B/);
    assert.match(g.summary.text, /存储未验证/);
    assert(!g.summary.text.includes("00000000-0000-"));
    assert.equal(await js("document.activeElement.innerText"), "Run");
    raw.catalog[name] = await options("[name=model]");
    assert.equal(await val("[name=model]"), "gqa");
    await press("#inspect-event");
    await focused("[data-current-event]");
    assert.equal(await get("[data-current-event]", "data-current-event"), "5");
    await tabTo("#event-locate");
    key("Space");
    await focused("#located");
    raw.geometry[name + "Target"] = await geometry();
    await capture(name + "-ledger");
    const node = "#located > .identity button";
    await tabTo(node);
    const label = await ax(node, "button", /查看身份/);
    assert.equal(label.expanded, false);
    assert(
      (await disclosure("#located", false, name + "-expanded")).includes(
        workspace.devices.find((d) => d.kind === "gpu").id,
      ),
    );
    key("Tab", ["shift"]);
    await focused("#back-origin");
    key("Space");
    await focused("#event-locate");
    await tabTo("#back-event");
    key("Space");
    await focused("#inspect-event");
    await capture(name + "-returned");
    await clicked("#inspect-event");
    await focusIs("[data-current-event]");
    await clicked("#event-locate");
    await focusIs("#located");
    await disclosure("#located", true);
    await clicked("#back-origin");
    await focusIs("#event-locate");
    await clicked("#back-event");
    await focusIs("#inspect-event");
    if (name === "narrow125") {
      await edit("[name=size]", 12);
      await change("应用设备");
      await named("Run");
      await state("ready");
      await press("#comparison button");
      await waitAttr("#comparison button", "aria-expanded", true);
      await shot("fixed-comparison", "#changes > section");
    }
  }
  await report();

  console.log("Repro");
  const ref = structuredClone(initial);
  ref.a.workspace.name = "Direct";
  ref.a.workspace.devices.find((d) => d.kind === "ram").capacityBytes = 4294967296;
  await openProject(ref, "direct");
  await shell("config set context 8192");
  await shell("simulate");
  await state("failed");
  await press(".events li:last-child button");
  await until(el("[data-current-event]") + "?.innerText.includes('已选 #6')");
  await details("[data-testid=timeline] details");
  await press("#event-locate");
  await focused("#located");
  await shell("llama-server --model /models/gqa.gguf -c 4096 --gpu-layers 0");
  await waitAttr(".diagnosis", "data-count", 2);
  await settle();
  await focusIs("textarea.xterm-helper-textarea");
  business.replaced = await text("[data-current-event]");
  assert.match(business.replaced, /运行 2.*跟随最新 #6.*SYSTEM_MEMORY_EXCEEDED/);
  assert.equal(await js(el("[data-testid=timeline] details") + ".open"), false);
  assert.equal(await js(all(".located-edge,#back-origin") + ".length"), 0);
  await press("#comparison button");
  await waitAttr("#comparison button", "aria-expanded", true);
  business.direct = await text("#changes");
  assert.match(business.direct, /GPU_MEMORY_EXCEEDED/);
  assert.match(business.direct, /-4,241,903,616 B/);
  await shot("direct", "#changes");
  for (const software of ["llama.cpp", "ollama"]) {
    const os = structuredClone(initial);
    os.a.workspace.name = software;
    os.a.workspace.environments[0].software = [];
    os.a.workspace.deployment.engine = software;
    delete os.a.configOrigin;
    await openProject(os, software);
    const rev = await revision();
    await press("#preflight button");
    const control = '[data-register="' + software + '"]';
    await focused(control);
    assert.equal(await revision(), rev);
    await shot("register-" + software, control);
    key("Space");
    await until("!" + el("#preflight"));
    assert.equal(Number(await revision()), Number(rev) + 1);
    await named("Run");
    await state("ready");
    await named("Stop");
    await state("idle");
  }
  const cpu = structuredClone(initial);
  cpu.a.workspace.name = "CPU";
  cpu.a.workspace.deployment.gpuLayers = 0;
  cpu.a.workspace.connections = cpu.a.workspace.connections.filter((e) => e.to !== "gpu");
  delete cpu.a.configOrigin;
  await openProject(cpu, "cpu");
  await named("Run");
  await state("ready");
  await details("#check-bill");
  const bill = "#check-bill [data-account=gpu]";
  business.cpu = await text(bill);
  assert.match(business.cpu, /未挂载/);
  assert.doesNotMatch(business.cpu, /恰满/);
  await shot("cpu", bill);
  await named("Stop");
  await state("idle");
  const exact = structuredClone(fixed);
  exact.a.workspace.name = "Full";
  exact.a.workspace.devices.find((d) => d.kind === "gpu").capacityBytes = 9073741824;
  await openProject(exact, "exact");
  await named("Run");
  await state("ready");
  await details("#check-bill");
  business.exact = await text(bill);
  assert.match(business.exact, /恰满/);
  await named("Stop");
  await state("idle");
  const edge = structuredClone(ref);
  edge.a.workspace.name = "Reconnect";
  delete edge.a.configOrigin;
  edge.a.workspace.deployment.gpuLayers = 0;
  await openProject(edge, "edge");
  await named("Run");
  await state("failed");
  await choose("[name=linkId]", "has-gpu");
  const original = await disclosure(".layout form:has([name=linkId])");
  assert(original.includes("has-gpu") && original.includes("host") && original.includes("gpu"));
  await change("断开连接");
  await press("#comparison button");
  await waitAttr("#comparison button","aria-expanded",true);
  const stale='[data-lost-edge="has-gpu"]';
  p15.lost=await text(stale);
  assert.match(p15.lost,/CONTAINS.*重接不会恢复旧跳转/);
  assert.match(await disclosure(stale),/has-gpu/);
  await capture(P15prefix+"lost-edge");
  await choose("[name=targetNode]", "gpu");
  await change("连接设备");
  assert.match(await text(stale),/原连接曾断开/);
  await press("#comparison button");
  await waitAttr("#comparison button","aria-expanded",false);
  await named("Run");
  await state("failed");
  await press("#comparison button");
  await waitAttr("#comparison button", "aria-expanded", true);
  business.reconnect = await text("#changes");
  assert.match(business.reconnect, /资源池关系已变/);
  assert.match(business.reconnect, /RAM[\s\S]*预算差变化 0 B/);
  const unchanged='[data-unchanged-pool="ram"]';
  await until(el(unchanged)+"&&!"+el(unchanged)+".open","unchanged RAM details collapsed");
  await clicked(unchanged+" summary");
  await until(el(unchanged)+".open","unchanged RAM details expanded");
  await clicked(unchanged+" summary");
  p15.ram=true;
  await shot("reconnected", "#changes");
  await report();

  const metadata = "[name=model]",
    layout = "[data-field=layoutId]";
  const custom = "long-local-" + "x".repeat(60) + "-8b";
  const catalog = [
    ["dense", "合成 Dense · 4B"],
    ["gqa", "合成 GQA · 4B"],
    ["qwen3-0.6b", "Qwen3-0.6B"],
    ["qwen3-4b", "Qwen3-4B"],
    ["qwen3-8b", "Qwen3-8B"],
    ["qwen3-14b", "Qwen3-14B"],
    ["qwen3-32b", "Qwen3-32B"],
    ["qwen2.5-72b", "Qwen2.5-72B"],
    ["synthetic-mqa", "合成 MQA · 4B"],
    ["lab:moe-gqa-4b", "合成 MoE GQA · 4B"],
    ["lab:moe-mla-4b", "合成 MoE MLA · 4B"],
  ];
  for (const list of Object.values(raw.catalog))
    assert.deepEqual(
      list.map(([id, label]) => [id, label]),
      catalog,
    );
  await named("参考实验");
  await until(el(".diagnosis") + ".dataset.count==='0'");
  await settle();
  await edit(
    "[name=modelJson]",
    JSON.stringify({
      id: custom,
      parameters: 7500000000,
      architecture: "gqa",
      layers: 32,
      hidden: 4096,
      heads: 32,
      kvHeads: 8,
      headDim: 128,
      maxContext: 32768,
    }),
  );
  await change("登记模型");
  business.specs = [];
  for (const [id, label] of catalog) {
    await choose(metadata, id);
    await settle();
    assert.equal(await text("[data-scale]"), label);
    const detail = await disclosure("div:has(> [data-scale])");
    assert(detail.includes(id) && /[0-9],[0-9]{3}/.test(detail));
    business.specs.push([await val(metadata), await text("[data-scale]"), detail]);
  }
  await choose(metadata, "qwen3-0.6b");
  assert.match(await disclosure("div:has(> [data-scale])"), /751,632,384/);
  await choose(metadata, custom);
  await change("应用部署");
  const saved = JSON.parse(await save("custom"));
  assert.equal(saved.a.workspace.deployment.model, custom);
  saved.a.workspace.name = "Reopen";
  await openProject(saved, "custom-saved");
  assert.equal(await val(metadata), custom);
  const specDetails = await disclosure("div:has(> [data-scale])", false, "model-details");
  assert(specDetails.includes(custom) && specDetails.includes("7,500,000,000"));
  business.model = await options(metadata);
  assert.match(business.model.at(-1)[1], / · 7\.5B$/);
  assert(!business.model.at(-1)[1].includes("8b"));
  await edit("[name=context]", 7777);
  await ax(metadata, "combobox", /模型/);
  const styles = async (name, selector, checkBorder = false) => {
    await until(el(selector) + "?.getClientRects().length", name);
    const sample = await js("(" + readStyle.toString() + ")(" + JSON.stringify(selector) + ")");
    raw.theme[name] = sample;
    assert.equal(sample.scheme, "dark");
    assert(sample.bgL < 0.15 && sample.textRatio >= 4.5, JSON.stringify(sample));
    if (checkBorder) assert(sample.borderRatio >= 3, JSON.stringify(sample));
  };
  function readStyle(selector) {
    const node = document.querySelector(selector);
    const css = getComputedStyle(node);
    let parent = node;
    while (getComputedStyle(parent).backgroundColor === "rgba(0, 0, 0, 0)")
      parent = parent.parentElement;
    const background = getComputedStyle(parent).backgroundColor;
    function luminance(color) {
      const [r, g, b] = color
        .match(/\d+/g)
        .map((n) => Number(n) / 255)
        .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return r * 0.2126 + g * 0.7152 + b * 0.0722;
    }
    const bgL = luminance(background);
    const ratio = (color) =>
      (Math.max(bgL, luminance(color)) + 0.05) / (Math.min(bgL, luminance(color)) + 0.05);
    return {
      selector,
      scheme: css.colorScheme,
      background,
      color: css.color,
      image: css.backgroundImage,
      border: css.borderColor,
      outline: css.outlineColor,
      bgL,
      textRatio: ratio(css.color),
      borderRatio: ratio(css.borderColor),
      focusRatio: ratio(css.outlineColor),
    };
  }
  async function fits(selector) {
    const actual = await js(
      "(()=>{const e=" +
        el(selector) +
        ",c=getComputedStyle(e),ctx=document.createElement('canvas').getContext('2d');ctx.font=c.font;return {text:e.selectedOptions[0].text,width:ctx.measureText(e.selectedOptions[0].text).width,available:e.clientWidth-parseFloat(c.paddingLeft)-parseFloat(c.paddingRight)-20}})()",
    );
    assert(actual.width <= actual.available, JSON.stringify(actual));
    return actual;
  }

  for (const [name, width, height, zoom] of [
    ["normal", 1380, 900, 1],
    ["narrow", 1040, 760, 1.25],
  ]) {
    console.log("Theme", name);
    win.setSize(width, height);
    content.setZoomFactor(zoom);
    await settle();
    await styles(name + "main", "#inspector");
    await styles(name + "select", metadata, true);
    await press('[aria-controls="workbench-tools"]');
    await styles(name + "button", "#open-adapter", true);
    raw.catalog[name + "Custom"] = {
      options: await options(metadata),
      selected: await fits(metadata),
    };
    await shot(name + "-model", metadata);
    await press("#open-adapter");
    await until(el("#adapter-panel"));
    await settle();
    const panel = "#adapter-panel";
    await styles(name + "page", panel);
    await styles(name + "plan", ".ad-plan");
    await styles(name + "layout", layout, true);
    const base = "[data-base-count]",
      rank = "[data-field=rank]",
      method = "[data-field=method]";
    await ax(layout, "combobox", /共享合成布局/);
    for (const [id, parameters, scale] of [
      ["wide-gqa-v1", "5802037248", "约 5.8B"],
      ["small-mha-v1", "483968", "约 0.000484B"],
    ]) {
      await choose(layout, id);
      await waitAttr(base, "data-base-count", parameters);
      if (id === "small-mha-v1") {
        // The switch deliberately retains the previous 32-layer draft.
        await until(el(".ad-error"));
        await shot(name + "-retained-range", ".ad-error");
        for (const side of ["left", "right"])
          await edit("[data-adapter-side=" + side + "] [data-field=lastLayer]", "2");
        await until("!" + el(".ad-error"));
      }
      const current = await fits(layout);
      assert.equal(current.text, "合成 " + id + " · " + scale);
      raw.catalog[name + id] = { options: await options(layout), current, count: await text(base) };
      business[name + id] = await js(
        all(".ad-plan [data-output]") +
          ".filter(e=>e.getClientRects().length).map(e=>[e.dataset.output,e.dataset.value])",
      );
      assert(business[name + id].length > 5);
      await shot(name + "-" + id, layout);
    }
    await edit(rank, "4");
    await edit("[data-field=lastLayer]", "1");
    await choose(method, "qlora");
    assert.equal(await get(base, "data-base-count"), "483968");
    await choose(layout, "wide-gqa-v1");
    await waitAttr(base, "data-base-count", "5802037248");
    await edit(rank, "0");
    await styles(name + "error", ".ad-error");
    await shot(name + "-error", rank);
    await edit(rank, "8");
    await until("!" + el(".ad-error"));
    await styles(name + "focus", rank, true);
    assert(raw.theme[name + "focus"].focusRatio >= 3);
    await choose(method, "lora");
    await details("[data-advanced]");
    await styles(name + "disabled", "[data-field=dequantization]:disabled", true);
    const unknown = "[data-field=forwardWorkspaceMiBUnknown]";
    if (!(await js(el(unknown) + ".checked"))) await press(unknown);
    await styles(name + "unknown", ".ad-unknown");
    await shot(name + "-unknown", ".ad-unknown");
    await press(unknown);
    const steps = [
      ["sequence-example", ".ad-sequence"],
      ["transition-toggle", ".ad-transition"],
      ["sensitivity-toggle", ".ad-sensitivity"],
      ["capacity-toggle", ".ad-capacity"],
    ];
    for (const [action, selector] of steps) {
      await press("[data-action=" + action + "]");
      await styles(name + action, selector);
      await shot(name + "-" + action, selector + " button");
      assert(await js("document.documentElement.scrollWidth<=innerWidth"));
    }
    business[name + "ThemeValues"] = await js(
      all("[data-adapter-capacity] [data-capacity-field]") +
        ".map(e=>[e.dataset.capacityField,e.innerText])",
    );
    assert(business[name + "ThemeValues"].length > 3);
    raw.theme[name + "Charts"] = await js(
      all(
        ".ad-bar i,.ad-seq-track i,.ad-transition-track i,.ad-sensitivity-track i,.ad-capacity-bar i",
      ) +
        ".filter(e=>e.getClientRects().length).map(e=>[e.className,getComputedStyle(e).backgroundColor,getComputedStyle(e).backgroundImage])",
    );
    assert(raw.theme[name + "Charts"].length > 5);
    await press("#close-adapter");
    await focusIs('[aria-controls="workbench-tools"]');
    assert.equal(await val(metadata), custom);
    assert.equal(await val("[name=context]"), "7777");
    await report();
  }

  console.log("Duplicate identities");
  await choose("[name=model]", "gqa");
  await edit("[name=context]", 8192);
  await change("应用部署");
  await named("Run");
  await state("failed");
  assert.match(await text("#outcome"), /483,807,232 B/);
  await named("参考实验");
  await until(el("[name=context]") + ".value==='4096'");
  const random = [];
  const model = "[name=modelDeviceId]",
    target = "[name=targetNode]",
    fault = "[name=faultTarget]";
  for (let i = 0; i < 2; i++) {
    await change("模型");
    random.push(await get("#located", "data-selected"));
    await edit("[name=label]", "本地模型");
    await change("应用设备");
  }
  const [first, second] = random;
  assert(first && second && first !== second);
  const node = (id) => '.react-flow__node[data-id="' + id + '"]';
  const names = await options(model);
  const labels = random.map((id) => names.find((o) => o[0] === id)[1]);
  assert.notEqual(labels[0], labels[1]);
  for (const [i, id] of random.entries()) {
    assert(labels[i].includes(id.slice(-6)));
    const caption = node(id) + " [data-role]";
    // React Flow may mount a node before its caption is paintable.
    await until(
      el(caption) + "?.innerText===" + JSON.stringify(labels[i]),
      "visible canvas caption for " + id,
    );
    assert.equal(await text(caption), labels[i]);
  }
  await choose(model, second);
  await choose("[name=linkId]", "loads");
  await change("断开连接");
  await choose("[name=edgeType]", "LOADS");
  await choose("[name=sourceNode]", "engine");
  await choose(target, second);
  const selectRow = (selector) => ".target:has(" + selector + ")";
  const secondDetails = await disclosure(selectRow(target));
  assert(secondDetails.includes(second));
  assert(!secondDetails.includes(first));
  await change("连接设备");
  // The workspace revision commits before React Flow finishes measuring its endpoints.
  const newEdge =
    '.react-flow__edge[data-from="engine"][data-relation="LOADS"][data-to="' + second + '"]';
  await until(el(newEdge) + "?.dataset.edgeId", "canvas LOADS edge to the selected model");
  const link = await get(newEdge, "data-edge-id");
  assert(link && link !== "loads");
  await choose("[name=linkId]", link);
  const description = await disclosure("form:has([name=linkId])", false, "edge");
  assert([link, second, "LOADS", "engine"].every((id) => description.includes(id)));
  await edit("[name=context]", 8192);
  await change("应用部署");
  assert.equal(await val(model), second);
  await shot("duplicate", model);
  const axName = await ax(model, "combobox", /模型设备/);
  assert.equal(axName.value, labels[1]);
  const long = "中".repeat(120);
  await edit("[name=label]", long);
  await change("应用设备");
  assert.equal(await val(model), second);
  const longDetails = await disclosure(selectRow(model), false, "long");
  assert(longDetails.includes(long) && longDetails.includes(second));
  assert(await js("document.documentElement.scrollWidth<=innerWidth"));
  await edit("[name=label]", "本地模型");
  await change("应用设备");
  await details("[data-testid=fault-panel]");
  await choose("[name=faultKind]", "metadata-missing");
  await choose(fault, second);
  await edit("[name=faultId]", "missing14");
  await edit("[name=faultParameter]", "kvHeads");
  for (const s of [model, target, fault]) {
    const observed = (await options(s)).filter((o) => random.includes(o[0]));
    assert.deepEqual(observed, [
      [first, labels[0], false],
      [second, labels[1], true],
    ]);
  }
  await change("添加虚拟故障");
  const faultEntry = await text("[data-fault-id=missing14]");
  assert(faultEntry.includes("missing14") && faultEntry.includes(labels[1]));
  await named("Run");
  await state("failed");
  await press("#locate-failure");
  await focused("#located");
  assert.equal(await get("#located", "data-selected"), second);
  assert((await text("#outcome")).includes(labels[1]));
  await press("#related");
  await focused("[data-current-event]");
  assert.equal(await val("[aria-label=设备]"), second);
  await press("#back-event");
  await focused("#related");
  await named("Reset");
  await state("idle");
  await change("清除故障");
  const baseline = await save("duplicate-before");
  const savedPlan = JSON.parse(baseline).a.workspace;
  assert.equal(savedPlan.deployment.modelDeviceId, second);
  assert(
    savedPlan.connections.some((e) => e.id === link && e.from === "engine" && e.to === second),
  );
  await named("Run");
  await state("failed");
  assert.match(await text("#outcome"), /483,807,232 B/);
  await named("Reset");
  await state("idle");
  assert.equal(await save("duplicate-after"), baseline);
  await shell("gpu set --vram 12GiB");
  await named("Run");
  await state("ready");
  assert.match(await text("#outcome"), /9,073,741,824 B/);
  await press("#comparison button");
  await waitAttr("#comparison button", "aria-expanded", true);
  const pair = await js(all("[data-history]") + ".map(e=>e.dataset.history)");
  const diff = await text("#changes");
  assert(diff.includes("+3,811,160,064 B") && diff.includes("-483,807,232 B"));
  await named("Stop");
  await state("idle");
  assert.equal(await text("#changes"), diff);
  raw.duplicate = {
    random,
    labels,
    link,
    description,
    secondDetails,
    longDetails,
    faultEntry,
    selected: await val(model),
    pair,
    diff,
  };
  business.duplicate = { selectedIndex: random.indexOf(raw.duplicate.selected), pair, diff };
  await named("冻结 A 并复制 B");
  await until(el("[data-testid=scenario-active]") + ".innerText==='B'");
  assert.equal(await get(".diagnosis", "data-count"), "0");
  assert.equal(
    await js(all("#located,[data-current-event],.identity [aria-expanded=true]") + ".length"),
    0,
  );
  await named("场景 A");
  await until(el("[data-testid=scenario-active]") + ".innerText.includes('冻结')");
  assert.equal(await get(".diagnosis", "data-count"), "2");
  assert(
    await js(el("[name=context]") + ".form.querySelector('button:not([type=button])').disabled"),
  );
  await named("参考实验");
  await until(el(".diagnosis") + ".dataset.count==='0'");
  win.setSize(1380, 900);
  content.setZoomFactor(1);
  await settle();
  // Exercise actual controls through distinct fixed fixture IDs, then save/reopen.
  const collision=structuredClone(initial);
  collision.a.workspace.name="Phase 15 caption collision";
  const c=collision.a.workspace.devices.find(d=>d.kind==="cpu");
  c.name="CPU";c.enabled=false;
  collision.a.workspace.devices.push({...c,id:"cpu-enabled-parens",name:"CPU（禁用）",enabled:true});
  await openProject(collision,"p15-collision");
  const colliding=async selector=>(await options(selector)).filter(row=>[c.id,"cpu-enabled-parens"].includes(row[0]));
  for(const selector of ["[name=sourceNode]","[name=targetNode]"]){
    const choices=await colliding(selector);
    assert.equal(choices.length,2);assert.notEqual(choices[0][1],choices[1][1]);
    await choose(selector,"cpu-enabled-parens");assert.equal(await val(selector),"cpu-enabled-parens");
  }
  p15.labels=(await colliding("[name=targetNode]")).map(row=>row[1]);
  await choose("[name=edgeType]","CONTAINS");
  await choose("[name=sourceNode]","host");
  await change("连接设备");
  const collisionSave=JSON.parse(await save("p15-collision-saved"));
  assert(collisionSave.a.workspace.connections.some(e=>e.kind==="CONTAINS"&&e.from==="host"&&e.to==="cpu-enabled-parens"));
  collisionSave.a.workspace.name="Phase 15 caption collision reopened";
  await openProject(collisionSave,"p15-collision-reopened");
  await choose("[name=targetNode]","cpu-enabled-parens");
  assert.equal(await val("[name=targetNode]"),"cpu-enabled-parens");
  await until(el('.react-flow__edge[data-from="host"][data-to="cpu-enabled-parens"]'));
  p15.collisionReopened=true;
  const repro=structuredClone(fixed);
  repro.a.workspace.name="Phase 15 timeline and canvas";
  await openProject(repro,"p15-events");
  await named("Run");await state("failed");
  await choose("[aria-label=阶段]","配置");
  await press("#inspect-event");await focused("#hidden-event");
  assert.equal(await val("[aria-label=阶段]"),"配置");
  await capture(P15prefix+"hidden-event");
  await press("#back-event");await focused("#inspect-event");
  assert.equal(await val("[aria-label=阶段]"),"配置");
  await press("#inspect-event");await focused("#hidden-event");
  await press("#hidden-event");
  // Removing the filter can briefly leave neither the placeholder nor the event mounted.
  await waitAttr("[data-current-event]","data-current-event",5);
  await choose("[aria-label=阶段]","配置");await focused("[aria-label=阶段]");
  await press("#back-event");await focused("#inspect-event");
  assert.equal(await val("[aria-label=阶段]"),"配置");
  await choose("[aria-label=阶段]","");
  p15.hiddenEvent=true;
  const gpuId=repro.a.workspace.devices.find(d=>d.kind==="gpu").id;
  const canvasNode='.react-flow__node[data-id="'+gpuId+'"]';
  await until(el(canvasNode)+"?.getClientRects().length","GPU canvas node");
  await clicked(canvasNode);await focusIs("#located");
  await press("#related");await focused("[data-current-event]");
  await press("#event-locate");await focusIs("#located");
  await press("#back-origin");await focused("#event-locate");
  await press("#back-event");await focused("#related");
  assert.equal(await get("#located","data-selected"),gpuId);
  await press("#back-origin");await focusIs(canvasNode);
  p15.canvasReturn=true;

  // Natural terminal updates leave the user in place. Explicit results still align only the current scene and run.
  await js(`(()=>{
    const native=HTMLElement.prototype.scrollIntoView;
    window.__phase15Align=[];
    HTMLElement.prototype.scrollIntoView=function(...args){
      if(this.id==="outcome")window.__phase15Align.push([document.querySelector('[data-testid=scenario-active]')?.textContent?.[0],this.textContent.match(/运行 ([0-9]+)/)?.[1]]);
      return native.apply(this,args);
    };
  })()`);
  await named("Stop"); await state("idle");
  await named("冻结 A 并复制 B"); await until(el("[data-testid=scenario-active]")+".innerText==='B'");
  await named("Run");await state("failed");
  await settle();
  assert.deepEqual(await js("window.__phase15Align"),[]);
  assert.equal(await js("document.activeElement?.textContent.trim()"),"Run");
  await press("#workbench-failure");await focusIs("#outcome");
  await named("Stop");await state("idle");
  await named("场景 A");await until(el("[data-testid=scenario-active]")+".innerText.includes('冻结')");
  await settle();
  assert.deepEqual(await js("window.__phase15Align"),[["B","1"]]);
  await named("Run");await state("failed");
  await settle();
  assert.deepEqual(await js("window.__phase15Align"),[["B","1"]]);
  assert.equal(await js("document.activeElement?.textContent.trim()"),"Run");
  await press("#workbench-failure");await focusIs("#outcome");
  assert.deepEqual(await js("window.__phase15Align"),[["B","1"],["A","2"]]);
  p15.noImplicitAlign=true;
  p15.align=await js("window.__phase15Align");
  await capture(P15prefix+"new-terminal");
  const historyExample=structuredClone(saved);
  historyExample.a.workspace.name="Phase 15 long historical model";
  historyExample.a.workspace.deployment.context=8192;
  delete historyExample.a.configOrigin;
  await openProject(historyExample,"p15-long-history");
  await named("Run");await state("failed");
  await press("#comparison button");
  await waitAttr("#comparison button","aria-expanded",true);
  const item='[data-history]';
  const full=item+' .identity button[aria-label$="历史模型"]';
  await until(el(full)+"?.getClientRects().length","history model disclosure");
  assert.equal(await js(el(item)+"?.innerText.includes("+JSON.stringify(custom)+")"),false);
  await clicked(full);
  await until(el(item)+"?.innerText.includes("+JSON.stringify(custom)+")","original historical model ID");
  assert(await js("document.documentElement.scrollWidth<=innerWidth"));
  p15.longHistory=custom;
  await capture(P15prefix+"long-history");

  // Phase 25: a location from failure #1 must not bind itself to the same
  // event number or the same virtual GPU in the next run.
  await openProject(repro,"p25-reset-located");
  await named("Run");await state("failed");
  await press("#inspect-event");
  await waitAttr("[data-current-event]","data-current-event",5);
  await press("#event-locate");await focusIs("#located");
  assert.equal(await get("#located","data-selected"),gpuId);
  await named("Reset");await state("idle");
  await until("!"+el("#back-origin")+" && !"+el("#back-event")+" && "+all(".located-edge,.react-flow__node.located")+".length===0","old location cleared");
  await named("Run");await state("failed");
  await waitAttr("[data-current-event]","data-current-event",6);
  assert.match(await text("[data-current-event]"),/运行 2.*跟随最新 #6/);
  assert(await js(all(".events li button")+".some(b=>b.textContent.startsWith('5. '))"),"new run contains the same event number");
  assert.equal(await js(all("#back-origin,#back-event,.located-edge,.react-flow__node.located")+".length"),0);
  await press("#inspect-event");
  await waitAttr("[data-current-event]","data-current-event",5);
  assert.match(await text("[data-current-event]"),/运行 2.*已选 #5/);
  p15.phase25Origin={newRun:2,state:"failed",before:6,explicit:5,oldBindingCleared:true};
  await capture(P15prefix+"p25-new-origin");
  raw.phase15=p15;business.phase15=p15;
  await fs.writeFile(path.join(folder,"phase15-workbench-"+(restart?"restart":"normal")+".json"),JSON.stringify({pid:process.pid,p15},null,2));
  await report();

  return { business, raw };
};
