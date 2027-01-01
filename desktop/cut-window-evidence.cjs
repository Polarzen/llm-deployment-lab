const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { digest, out, root } = require("./cut-window-driver.cjs");
const { checkSavedProject, recordCases } = require("./cut-window-production.cjs");

const matrix = [[1380, 900, 1], [1040, 760, 1], [1040, 760, 1.25], [960, 680, 1]];
const windowScreens = ["jw01", "jw04", "jw01-limit", "jw02-ties", "jw12",
  ...matrix.flatMap(size => ["grid-", "grid-last-"].map(label => label + size.join("-")))];
const nativeScreens = ["before-save", "reopened-unverified", "reopened-and-verified"];
const buildFiles = ["desktop/renderer.js", "desktop-main/validation.cjs"];
const columns = ["serial", "pipeline", "shared"];
const projectIds = [
  "JW01", "JW01-single", "JW01-wide", "JW02", "JW03", "JW03-fit", "JW04", "JW04-minus",
  "JW05", "JW06", "JW07", "JW08", "JW08-off", "JW09", "JW09-zero", "JW10", "JW10-half",
  "JW10-mixed", "JW11", "JW12",
];

async function readRun(mode, files, sha, expectedScreens, build) {
  const summaries = files.filter(file => new RegExp(`^p42-${mode}-[1-9][0-9]*\\.json$`).test(file));
  assert.equal(summaries.length, 1, mode + " summary");
  const prefix = summaries[0].slice(0, -".json".length);
  const run = JSON.parse(await fs.readFile(path.join(out, summaries[0]), "utf8"));
  assert.equal(run.sha, sha, mode + " tested SHA");
  assert.equal(run.mode, mode);
  assert.equal(run.pass, true, mode + " reported pass");
  assert.equal(run.environment.platform, "win32");
  assert.match(run.environment.os, /^\d+\.\d+\.\d+/);
  for (const field of ["manualStartedAt", "manualCompletedAt", "assistedConfirmations", "ime"]) {
    assert.equal(run[field], undefined, mode + " automated evidence");
  }
  assert(Number.isSafeInteger(run.elapsedMs) && run.elapsedMs > 0, mode + " elapsed time");
  assert.deepEqual(run.consoleExceptions, [], mode + " renderer errors");
  assert.deepEqual(run.build, build, mode + " tested build digests");
  assert.equal(new Set(run.screenshots).size, run.screenshots.length, mode + " distinct screenshots");
  for (const label of expectedScreens) {
    assert(run.screenshots.includes(`${prefix}-${label}.png`), mode + " screenshot for " + label);
  }
  for (const file of run.screenshots) {
    assert(file.startsWith(prefix + "-"), mode + " screenshot belongs to this run");
    assert.match(file, new RegExp(`^p42-${mode}-[1-9][0-9]*-[a-z0-9.-]+\\.png$`));
    const png = await fs.readFile(path.join(out, file));
    assert(png.length > 33 && png.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) &&
      png.readUInt32BE(8) === 13 && png.toString("ascii", 12, 16) === "IHDR", file + " PNG header");
    assert(png.readUInt32BE(16) > 0 && png.readUInt32BE(20) > 0, file + " image dimensions");
  }
  return { prefix, run };
}

function checkWindows(run) {
  assert.match(run.environment.versions.electron, /^\d+\.\d+\.\d+/);
  assert.equal(run.exitCode, 0, "automated window exit");
  assert.deepEqual(run.windows.map(({ targetDip, pageZoom }) => [...targetDip, pageZoom]), matrix);
  for (const check of run.windows) {
    const { targetDip, actualDip, dpr, pageZoom, forced, rootOverflow, pixelBounds, localScroll } = check;
    assert.deepEqual(actualDip, targetDip);
    assert.equal(dpr, pageZoom);
    assert.equal(forced, true);
    assert.equal(rootOverflow, false);
    assert(pixelBounds.width > 0 && pixelBounds.height > 0, "measured window pixel bounds");
    assert.equal(check.keyboardFocusVisible, true);
    assert.equal(check.selected, "true");
    assert.deepEqual(check.matrixEndpoints, [[1, 1], [15, 8]]);
    assert.deepEqual([check.numbers.time, check.numbers.peak], [17904, 38704]);
    assert.match(check.numbers.displayed, /17,904/);
    assert(localScroll.width > 0 && localScroll.content >= localScroll.width, "matrix scroll region");
    if (targetDip[0] === 960 || pageZoom > 1) assert(localScroll.content > localScroll.width, "local overflow");
    if (localScroll.content > localScroll.width) assert(localScroll.left > 0, "local matrix scroll");
  }
  const facts = run.observations;
  assert.deepEqual(facts.jw01, { times: [446, 384, 409, 316], cutSaved: 62, windowSaved: 37,
    jointSaved: 130, interaction: 31, peakSaved: 544 });
  assert.deepEqual(facts.jw04?.windows, [
    { window: 2, rank: 1, batch: 2, required: 1744, capacity: 1632, gap: 112 },
    { window: 3, rank: 1, batch: 1, required: 1632, capacity: 1632, gap: 0 },
    { window: 4, rank: 1, batch: 1, required: 1744, capacity: 1632, gap: 112 },
  ]);
  assert.deepEqual(facts.jw01Limit, { recommended: [2, 2], time: 384, peak: 1744,
    selected: [2, 3], selectedTime: 384, selectedPeak: 1856, witness: [2, 2], peakGap: 112 });
  assert.deepEqual(facts.jw01DeliveryC, { window2: 322, window3: 254 });
  assert.deepEqual(facts.apply, { cancelledUnchanged: true, confirmed: [2, 2], bothFieldsChanged: [3, 3] });
  assert.deepEqual(facts.jw03, { before: "blocked", after: "completed", stale: true, required: 1968 });
  assert.deepEqual(facts.jw02, { tied: [[3, 2], [2, 2]], time: 254, peak: 2512 });
  assert.deepEqual(facts.jw06, { recommendations: [[2, 4], [3, 2], [3, 4]] });
  assert.equal(facts.jw07.ready, 248);
  assert.equal(facts.jw07.start, 344);
  assert(Number.isSafeInteger(facts.jw07.previous) && facts.jw07.previous > 0);
  assert.equal(facts.jw07.returned, true);
  assert.deepEqual(facts.faultBoundary, { at316: "completed", at315: "interrupted" });
  assert.equal(facts.cancelled.noCapture, true);
  assert.equal(facts.cancelled.retainedCells, 12);
  const { done, total } = facts.cancelled.progress;
  assert.equal(total, "120");
  assert(Number.isInteger(Number(done)) && Number(done) >= 0 && Number(done) < Number(total));
  assert.deepEqual(facts.jw12, { row: "H", token: "8", layer: "16", step: "17904" });
  assert.deepEqual(facts.sceneIsolation, { leftRunning: "A", active: "B", cells: 1, end: 68 });
  assert.deepEqual(facts.originalEntries, { manual: true, cutSearch: true, workbench: true });
}

async function checkNative(run, prefix, files, original) {
  assert.equal(run.entry, "electron desktop/launch.cjs");
  assert.match(run.electron, /^\d+\.\d+\.\d+/);
  assert(Date.parse(run.finishedAt) >= Date.parse(run.startedAt), "native timestamps");
  assert.equal(run.driverPid, Number(prefix.slice("p42-native-".length)));
  assert.equal(run.driverExitCode, 0);
  assert.equal(run.processes.length, 2);
  const [first, second] = run.processes;
  assert.equal(new Set([first, second, run.driverPid]).size, 3, "distinct driver and Electron processes");
  assert(run.processes.every(pid => Number.isSafeInteger(pid) && pid > 0), "valid Electron PIDs");
  assert.deepEqual(run.exits, run.processes.map(pid => ({ pid, code: 0, signal: null })));
  assert.deepEqual(run.nativeDialogs.filter(dialog => dialog.kind === "picker")
    .map(({ pid, label, sample, cancel }) => ({ pid, label, sample, cancel })), [
    { pid: first, label: "打开", sample: "CS01-copy.llmlab", cancel: false },
    { pid: first, label: "保存 / 另存为", sample: "cancelled.llmlab", cancel: true },
    { pid: first, label: "保存 / 另存为", sample: "JW-saved.llmlab", cancel: false },
    { pid: second, label: "打开", sample: "JW-saved.llmlab", cancel: false },
    { pid: second, label: "保存 / 另存为", sample: "CS01-demoted.llmlab", cancel: false },
  ]);
  for (const dialog of run.nativeDialogs) {
    if (dialog.kind === "picker") {
      assert.match(dialog.proof, dialog.cancel
        ? /^Native picker: posted Cancel to owned file dialog$/
        : /^Native picker: verified (UI Automation filename and invoked|Win32 filename and posted) confirmation$/);
    } else {
      assert.equal(dialog.kind, "renderer");
      assert(run.processes.includes(dialog.pid));
      assert.equal(dialog.type, "confirm");
      assert.equal(dialog.accept, true);
    }
  }
  assert.equal(run.cancelledSave, true);
  assert.deepEqual(Object.keys(run.sourcePreviews), ["draft", "v20", "v21", "v22"]);
  assert.deepEqual(run.historyFirstDelivery, { before: "待复算", after: "130" });
  assert.match(run.thirdRecordRejection, /2\s*条|上限/);
  const names = recordCases.map(spec => spec.name);
  assert.deepEqual(run.reopened.names, names);
  assert.deepEqual(run.reopened.checks, ["历史值 · 未复核", "历史值 · 未复核"]);
  assert.deepEqual(run.verified, ["复算一致", "复算一致"]);
  assert.deepEqual(run.reopened.sources, [
    "场景 A · 4 层 · 4 行 · 基准 (1,2) · 12 个候选",
    "场景 A · 4 层 · 4 行 · 基准 (2,2) · 12 个候选",
  ]);
  assert.deepEqual(run.reopened.preferences, [
    "独立流水 · 最快完成 · 峰值上限 1,744 B",
    "共享流水 · 最低峰值 · 峰值上限 2,512 B",
  ]);
  assert.deepEqual(run.original, digest(original));
  for (const kind of ["saved", "demoted"]) {
    const projects = files.filter(file => new RegExp(`^p42-native-[1-9][0-9]*-${kind}\\.llmlab$`).test(file));
    assert.deepEqual(projects, [`${prefix}-${kind}.llmlab`], "native " + kind + " artifact");
    const bytes = await fs.readFile(path.join(out, projects[0]));
    assert.deepEqual(digest(bytes), run[kind], kind + " artifact digest");
    if (kind === "saved") {
      assert.deepEqual(await checkSavedProject(bytes, original, names), run.reopened.ids);
    } else {
      assert.deepEqual(bytes, original, "demoted native artifact is byte-for-byte CS01");
    }
  }
}

async function checkExamples(original) {
  const directory = path.join(root, "dist", "phase42");
  const reference = path.join(root, "examples", "phase42-reference");
  const manifest = await fs.readFile(path.join(directory, "summary.json"));
  assert.deepEqual(manifest, await fs.readFile(path.join(reference, "summary.json")), "reference manifest bytes");
  const { legacySha256, totals, summary } = JSON.parse(manifest);
  assert.equal(legacySha256, digest(original).sha256, "manifest CS01 digest");
  assert.deepEqual(totals, { candidates: 330, completed: 675, blocked: 156, interrupted: 159 });
  assert.deepEqual(summary.map(row => row.id).sort(), [...projectIds].sort());
  assert.deepEqual((await fs.readdir(directory)).filter(file => file.endsWith(".llmlab")).sort(),
    projectIds.map(id => id + ".llmlab").sort());
  const counted = { candidates: 0, completed: 0, blocked: 0, interrupted: 0 };
  for (const { id, name, bytes, sha256, originalBaseline, effectiveBaseline, candidates, counts } of summary) {
    assert.equal(name, id + ".llmlab");
    const example = await fs.readFile(path.join(directory, name));
    assert.deepEqual(digest(example), { bytes, sha256 }, name + " digest");
    assert.deepEqual(example, await fs.readFile(path.join(reference, name)), name + " reference bytes");
    const project = JSON.parse(example);
    assert.equal(project.schemaVersion, 22, id);
    assert.equal(project.cutWindow.records.length, 1, id);
    const [{ source, expected }] = project.cutWindow.records;
    const windows = source.rows.length;
    assert.deepEqual(originalBaseline, { cut: source.cut, window: source.window }, id);
    assert.deepEqual(effectiveBaseline, { cut: source.cut, window: Math.min(source.window, windows) }, id);
    assert.equal(candidates, (source.layers - 1) * windows, id);
    assert.equal(expected.length, candidates, id);
    const observed = { completed: 0, blocked: 0, interrupted: 0 };
    for (const [index, { cut, window, runs }] of expected.entries()) {
      const cuts = source.layers - 1;
      assert.deepEqual([cut, window], [index % cuts + 1, Math.floor(index / cuts) + 1], id + " canonical coordinate");
      assert.deepEqual(runs.map(run => run.column), columns, id + " three columns");
      for (const run of runs) {
        assert(Object.hasOwn(observed, run.status), id + " status");
        observed[run.status]++;
      }
    }
    assert.deepEqual(counts, observed, id + " status counts");
    counted.candidates += candidates;
    for (const [status, count] of Object.entries(observed)) counted[status] += count;
  }
  assert.deepEqual(counted, totals);
}

async function main() {
  const sha = process.env.GITHUB_SHA || process.env.P42_SHA;
  assert.match(sha ?? "", /^[a-f0-9]{40}$/i, "tested SHA");
  if (process.env.P42_SHA) assert.equal(process.env.P42_SHA, sha, "same SHA in both environment variables");
  const files = await fs.readdir(out);
  const build = Object.fromEntries(await Promise.all(buildFiles.map(async file =>
    [file, digest(await fs.readFile(path.join(root, "dist", file)))])));
  const original = await fs.readFile(path.join(root, "examples/phase41-reference/CS01.llmlab"));
  const windows = await readRun("windows", files, sha, windowScreens, build);
  const native = await readRun("native", files, sha, nativeScreens, build);
  checkWindows(windows.run);
  await checkNative(native.run, native.prefix, files, original);
  await checkExamples(original);
  console.log("Phase 42 automated artifacts match tested SHA", sha);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
