const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { digest, out, root } = require("./triple-driver.cjs");

async function main() {
  const sha = process.env.GITHUB_SHA || process.env.P40_SHA;
  assert.match(sha ?? "", /^[a-f0-9]{40}$/i, "tested CI SHA");
  const files = await fs.readdir(out);
  const runs = {};
  const prefixes = {};
  for (const mode of ["windows", "native"]) {
    const summaries = files.filter(file => new RegExp(`^p40-${mode}-[0-9]+\\.json$`).test(file));
    assert.equal(summaries.length, 1, mode + " summary");
    const run = JSON.parse(await fs.readFile(path.join(out, summaries[0]), "utf8"));
    assert.equal(run.sha, sha);
    assert.equal(run.mode, mode);
    assert.equal(run.pass, true);
    assert.equal(run.environment.platform, "win32");
    assert.equal(run.manualStartedAt, undefined, "CI archives automated evidence only");
    assert(run.elapsedMs > 0, mode + " elapsed time");
    assert.deepEqual(run.consoleExceptions, []);
    assert(run.screenshots.length > 0, mode + " screenshots");
    assert.equal(new Set(run.screenshots).size, run.screenshots.length, mode + " distinct screenshots");
    const prefix = summaries[0].slice(0, -".json".length);
    prefixes[mode] = prefix;
    for (const file of run.screenshots) {
      assert(file.startsWith(prefix + "-"), mode + " screenshot belongs to this run");
      assert.match(file, new RegExp(`^p40-${mode}-[0-9]+-[a-z0-9.-]+\\.png$`));
      const png = await fs.readFile(path.join(out, file));
      assert(png.length > 24 && png.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")), file);
      assert(png.readUInt32BE(16) > 0 && png.readUInt32BE(20) > 0, "image dimensions " + file);
    }
    for (const file of ["desktop/renderer.js", "desktop-main/validation.cjs"]) {
      assert.deepEqual(run.build[file], digest(await fs.readFile(path.join(root, "dist", file))), file + " digest");
    }
    runs[mode] = run;
  }
  const matrix = runs.windows.windows;
  assert.deepEqual(matrix.map(({ targetDip, pageZoom }) => [...targetDip, pageZoom]),
    [[1380, 900, 1], [1040, 760, 1], [1040, 760, 1.25], [960, 680, 1]]);
  for (const check of matrix) {
    const { targetDip, actualDip, dpr, pageZoom, forced, rootOverflow } = check;
    assert.deepEqual(actualDip, targetDip);
    assert.equal(dpr, pageZoom);
    assert.equal(forced, true);
    assert.equal(rootOverflow, false);
    assert.equal(check.keyboardFocusVisible, true);
    assert.deepEqual([check.last.row, check.last.token, check.last.end], ["H", "8", "17904"]);
  }
  const observations = runs.windows.observations;
  assert.deepEqual(observations.TR01.totals, ["136", "99", "99"]);
  assert.deepEqual(observations.TR03.totals, ["136", "99", "96"]);
  assert.equal(observations.handoff.event.end, "37");
  assert.equal(observations.partial.sent, "8");
  assert.equal(observations.conflict.ready, "42");
  assert.equal(observations.conflict.start, "45");
  assert.equal(observations.previous.end, observations.conflict.start);
  assert.equal(observations.previous.direction, observations.conflict.direction);

  const native = runs.native;
  assert.equal(native.processes.length, 2);
  assert.equal(new Set(native.processes).size, 2);
  assert(native.processes.every(pid => Number.isSafeInteger(pid) && pid > 0), "valid Electron process IDs");
  assert.deepEqual(native.exits, native.processes.map(pid => ({ pid, code: 0, signal: null })));
  assert.deepEqual(native.reopened.checks, ["未复核", "未复核"]);
  assert.deepEqual(native.verified, ["复算一致", "复算一致"]);
  assert.deepEqual(native.original, native.demoted);
  assert.equal(native.cancelledSave, true);
  const saves = files.filter(file => /^p40-native-[0-9]+-saved\.llmlab$/.test(file));
  assert.equal(saves.length, 1, "native saved artifact");
  assert.equal(saves[0], prefixes.native + "-saved.llmlab");
  const saved = await fs.readFile(path.join(out, saves[0]));
  assert.deepEqual(digest(saved), native.saved);
  const project = JSON.parse(saved.toString("utf8"));
  assert.equal(project.schemaVersion, 20);
  assert.deepEqual(project.triple.records.map(record => record.name), native.reopened.names);

  const directory = path.join(root, "dist", "phase40");
  const reference = path.join(root, "examples", "phase40-reference");
  const manifestFile = "summary.json";
  const manifest = await fs.readFile(path.join(directory, manifestFile));
  assert.deepEqual(manifest, await fs.readFile(path.join(reference, manifestFile)));
  const { summary } = JSON.parse(manifest);
  const cases = new Set(summary.map(row => row.id));
  assert.equal(cases.size, summary.length, "distinct generated cases");
  for (let index = 1; index <= 12; index++) {
    const name = "TR" + String(index).padStart(2, "0");
    assert(cases.has(name), "generated " + name);
  }
  for (const { id, name, bytes, sha256 } of summary) {
    assert.match(id, /^TR[0-9]{2}(?:-[a-z0-9]+)*$/);
    assert.equal(name, id + ".llmlab");
    const example = await fs.readFile(path.join(directory, name));
    assert.deepEqual(digest(example), { bytes, sha256 }, name + " digest");
    assert.deepEqual(example, await fs.readFile(path.join(reference, name)), name + " reference bytes");
  }
  console.log("Phase 40 artifacts match tested CI SHA", sha);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
