const assert = require("node:assert/strict");
const { app, dialog } = require("electron");
const fs = require("node:fs/promises");
const path = require("node:path");
const { start } = require("./main.cjs");
const timer = setTimeout(() => { console.error("Desktop smoke timed out"); app.exit(1); }, 20000);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function run() {
  const target = path.resolve("dist/desktop-smoke");
  await fs.mkdir(target, {recursive:true});
  const project = path.join(target, "roundtrip.llmlab");
  dialog.showOpenDialog = async () => ({canceled:false, filePaths:[project]});
  dialog.showSaveDialog = async () => ({canceled:false, filePath:project});
  const window = await start();
  const view = window.webContents;
  const js = (source) => view.executeJavaScript(source);
  async function until(source) {
    for (let i=0;i<70;i++){if(await js(source))return;await pause(140);}
    throw new Error("Expected UI state was not observed: "+source);
  }
  const click = (label) => js(`Array.from(document.querySelectorAll("button")).find(b=>b.textContent.trim()===${JSON.stringify(label)}).click()`);
  const status = (expected) => `document.querySelector('[data-testid="simulation-status"]')?.textContent === ${JSON.stringify(expected)}`;
  const capture = async (name) => {
    const image=await view.capturePage();
    if(image.isEmpty())throw new Error("Empty screenshot");
    await fs.writeFile(path.join(target,name),image.toPNG());
  };
  await until("document.querySelectorAll('.react-flow__node').length === 7 && !!document.querySelector('.xterm')");
  const prefs=view.getLastWebPreferences();
  assert.equal(prefs.sandbox,true);
  assert.equal(prefs.contextIsolation,true);
  assert.equal(prefs.nodeIntegration,false);
  assert.equal(await js("typeof require==='undefined' && typeof process==='undefined'"),true);
  assert.equal(await js("window.open('https://example.invalid') === null"),true);
  assert.equal(await js("fetch('https://example.invalid').then(()=>false,()=>true)"),true);
  assert.equal(await js("JSON.stringify(Object.keys(window.projectFiles).sort())"),'["open","save"]');
  await click("Run");
  await until(status("ready"));
  await capture("01-ready.png");
  await click("Stop");
  await until(status("idle"));
  await js(`(()=>{const input=document.querySelector('input[name=context]');input.value='8192';input.form.requestSubmit();})()`);
  await until("document.querySelector('input[name=context]').value==='8192'");
  await click("Run");
  await until(status("failed"));
  await until("document.body.textContent.includes('GPU_MEMORY_EXCEEDED')");
  await capture("02-vram-exceeded.png");
  await click("保存 / 另存为");
  await until("document.body.textContent.includes('已保存 roundtrip.llmlab')");
  const saved=JSON.parse(await fs.readFile(project,"utf8"));
  assert.equal(saved.deployment.context,8192);
  assert.equal(saved.devices.length,7);
  assert.equal(Object.hasOwn(saved,"allocations"),false);
  await click("打开");
  await until(status("idle"));
  assert.equal(await js("document.querySelector('input[name=context]').value"),"8192");
  await js("document.querySelector('textarea.xterm-helper-textarea').focus()");
  for (const char of "config set context 4096") view.sendInputEvent({type:"char",keyCode:char});
  view.sendInputEvent({type:"keyDown",keyCode:"Enter"});
  view.sendInputEvent({type:"char",keyCode:"\r"});
  view.sendInputEvent({type:"keyUp",keyCode:"Enter"});
  await until("document.querySelector('input[name=context]').value==='4096'");
  await click("Step");
  await until(status("paused"));
  await until("document.body.textContent.includes('CONFIG_VALIDATED')");
  await capture("03-restored-step.png");
  console.log("DESKTOP_SMOKE_PASS | DOM, real window, ready, insufficient VRAM, file roundtrip, Shell-to-form, step, isolation");
}
run().then(()=>{clearTimeout(timer);app.exit(0);},(error)=>{clearTimeout(timer);console.error(error);app.exit(1);});