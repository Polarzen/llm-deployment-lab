const { app, BrowserWindow, dialog, ipcMain, session } = require("electron");
const fs = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const renderer = path.resolve(__dirname, "../dist/desktop/index.html");
const rendererUrl = pathToFileURL(renderer).href;
const outputRootUrl = pathToFileURL(path.dirname(renderer) + path.sep).href;
const limit = 1024 * 1024;
const filters = [{ name: "LLM Deployment Lab", extensions: ["llmlab"] }];
let window;
let dialogPending = false;

function checkSender(event) {
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== rendererUrl) {
    throw new Error("Invalid project request origin");
  }
}

function localFile(filename) {
  if (typeof filename !== "string" || !path.isAbsolute(filename) || filename.startsWith("\\\\") ||
      !/^[a-zA-Z]:[\\/]/.test(filename) || filename.slice(2).includes(":") ||
      path.extname(filename).toLowerCase() !== ".llmlab") throw new Error("Choose a local .llmlab file.");
  return filename;
}

async function duringDialog(callback) {
  if (dialogPending) throw new Error("Another project dialog is open");
  dialogPending = true;
  try { return await callback(); } finally { dialogPending = false; }
}

function attachProjectHandlers(validateExperiment) {
  ipcMain.handle("project:open", async (event) => {
    checkSender(event);
    return duringDialog(async () => {
      const selection = await dialog.showOpenDialog(window, { filters, properties: ["openFile"] });
      if (selection.canceled) return null;
      const filename = localFile(selection.filePaths[0]);
      const stat = await fs.lstat(filename).catch(() => { throw new Error("Cannot open the selected project."); });
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Choose a regular .llmlab file.");
      if (stat.size > limit) throw new Error("Project exceeds 1 MiB");
      const handle = await fs.open(filename, "r").catch(() => { throw new Error("Cannot open the selected project."); });
      let content;
      try {
        const buffer = Buffer.alloc(limit + 1);
        let length = 0;
        while (length < buffer.length) {
          const read = await handle.read(buffer, length, buffer.length - length, length)
            .catch(() => { throw new Error("Cannot read the selected project."); });
          if (read.bytesRead === 0) break;
          length += read.bytesRead;
        }
        if (length > limit) throw new Error("Project exceeds 1 MiB");
        try { content = new TextDecoder("utf-8", {fatal: true}).decode(buffer.subarray(0, length)); }
        catch { throw new Error("Project is not valid UTF-8."); }
      } finally {
        await handle.close().catch(() => { throw new Error("Cannot finish reading the selected project."); });
      }
      validateExperiment(content);
      return content;
    });
  });
  ipcMain.handle("project:save", async (event, content) => {
    checkSender(event);
    if (typeof content !== "string" || Buffer.byteLength(content, "utf8") > limit) throw new Error("Project exceeds 1 MiB");
    return duringDialog(async () => {
      const choice = await dialog.showSaveDialog(window, { filters, defaultPath:"experiment.llmlab" });
      if (choice.canceled) return null;
      const filename = localFile(choice.filePath);
      validateExperiment(content);
      const temp = path.join(path.dirname(filename), `.llmlab-${randomUUID()}.tmp`);
      let created = false;
      try {
        const writer=await fs.open(temp,"wx");
        created=true;
        try { await writer.writeFile(content,{encoding:"utf8"}); }
        finally { await writer.close(); }
        await fs.rename(temp, filename);
      } catch {
        if (created) await fs.unlink(temp).catch(() => {});
        throw new Error("Cannot save the project to the selected location. The previous file was not replaced.");
      }
      return path.basename(filename);
    });
  });
}

async function start({offline=false}={}) {
  await app.whenReady();
  const isolated = session.fromPartition("llmlab-desktop");
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  isolated.setPermissionCheckHandler(() => false);
  if (offline) isolated.enableNetworkEmulation({offline:true});
  isolated.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !details.url.startsWith(outputRootUrl) }));
  isolated.on("will-download", (event) => event.preventDefault());
  window = new BrowserWindow({
    backgroundColor:"#0f1824",
    width: 1380, height: 900, minWidth: 960, minHeight: 680, title:"LLM Deployment Lab 鈥?Simulation",
    webPreferences:{ session:isolated, preload:path.join(__dirname,"preload.cjs"), sandbox:true,
      contextIsolation:true, nodeIntegration:false, webSecurity:true, webviewTag:false, backgroundThrottling:!offline },
  });
  // Synchronize just the dirty flag from the trusted main frame before
  // the edit becomes visible. Native window close never waits on Chromium.
  const guardWindow = window;
  let schedulingDirty = false;
  let closePromptOpen = false;
  let allowClose = false;
  const reportCloseState = (event, dirty) => {
    let accepted = false;
    try {
      checkSender(event);
      if (typeof dirty === "boolean") {
        schedulingDirty = dirty;
        accepted = true;
      }
    } catch {
      // An untrusted frame must not change the flag.
    } finally {
      event.returnValue = accepted;
    }
  };
  ipcMain.on("project:scheduling-dirty", reportCloseState);
  guardWindow.on("closed", () => ipcMain.removeListener("project:scheduling-dirty", reportCloseState));
  guardWindow.on("close", event => {
    if (allowClose) return;
    if (dialogPending || closePromptOpen) { event.preventDefault(); return; }
    if (!schedulingDirty) return;
    event.preventDefault();
    closePromptOpen = true;
    dialog.showMessageBox(guardWindow, {
      type:"warning",
      title:"调度实验尚未保存",
      message:"调度实验有未写入文件的改动。要退出并放弃这些改动吗？",
      buttons:["继续编辑","退出并放弃"],
      defaultId:0,
      cancelId:0,
      noLink:true,
    }).then(choice => {
      if (choice.response === 1 && !guardWindow.isDestroyed()) {
        allowClose = true;
        guardWindow.close();
      }
    }).catch(error => {
      console.error("Cannot display the unsaved scheduling warning.", error);
    }).finally(() => { closePromptOpen = false; });
  });
  window.webContents.setWindowOpenHandler(() => ({action:"deny"}));
  window.webContents.on("will-navigate",(event)=>event.preventDefault());
  window.webContents.on("will-attach-webview",(event)=>event.preventDefault());
  const validation = require("../dist/desktop-main/validation.cjs");
  attachProjectHandlers(validation.validateExperiment);
  const { attachSweepHandlers } = require("./sweep-files.cjs");
  const reviewGuards = require("./report-review-files.cjs").attachReviewHandlers({ window, ipcMain, dialog, checkSender, duringDialog, validation });
  attachSweepHandlers({ window, ipcMain, dialog, checkSender, duringDialog, validation, reviewGuards });
  await window.loadFile(renderer);
  return window;
}

if (require.main === module) start().catch((error) => { console.error(error); app.exit(1); });
app.on("window-all-closed", () => app.quit());
module.exports = { start };