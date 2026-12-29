const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { digest, out, root } = require("./migration-driver.cjs");

async function main() {
  const sha = process.env.GITHUB_SHA;
  assert.match(sha ?? "", /^[a-f0-9]{40}$/i, "tested CI SHA");
  const files = await fs.readdir(out);
  const runs = {};
  for (const mode of ["windows", "native"]) {
    const summaries = files.filter(file => new RegExp(`^p38-${mode}-[0-9]+\\.json$`).test(file));
    assert.equal(summaries.length, 1, mode + " summary");
    const run = JSON.parse(await fs.readFile(path.join(out, summaries[0]), "utf8"));
    assert.equal(run.sha, sha);
    assert.equal(run.mode, mode);
    assert.equal(run.pass, true);
    assert(run.elapsedMs > 0, mode + " elapsed time");
    assert.deepEqual(run.consoleExceptions, []);
    assert(run.screenshots.length > 0, mode + " screenshots");
    for (const file of run.screenshots) {
      assert.match(file, new RegExp(`^p38-${mode}-[0-9]+-[a-z0-9.-]+\\.png$`));
      const png = await fs.readFile(path.join(out, file));
      assert(png.length > 24 && png.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")), file);
      assert(png.readUInt32BE(16) > 0 && png.readUInt32BE(20) > 0, "image dimensions " + file);
    }
    for (const file of ["desktop/renderer.js", "desktop-main/validation.cjs"]) {
      assert.deepEqual(run.build[file], digest(await fs.readFile(path.join(root, "dist", file))), file + " digest");
    }
    runs[mode] = run;
  }
  assert.equal(runs.windows.windows.length, 4);
  assert.equal(new Set(runs.native.processes).size, 2);
  assert.deepEqual(runs.native.reopened.checks, ["未复核", "未复核"]);
  assert.deepEqual(runs.native.verified, ["复算一致", "复算一致"]);
  const save = files.find(file => /^p38-native-[0-9]+-saved\.llmlab$/.test(file));
  assert(save, "native saved artifact");
  assert.deepEqual(digest(await fs.readFile(path.join(out, save))), runs.native.saved);
  const generated = await fs.readdir(path.join(root, "dist", "phase38"), { recursive: true });
  assert(generated.length >= 12, "Phase 38 example artifacts");
  console.log("Phase 38 artifacts match tested CI SHA", sha);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
