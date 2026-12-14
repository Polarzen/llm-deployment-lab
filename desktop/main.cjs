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
      !/^[a-zA-Z]:[\\/]/.test(filename) || path.extname(filename).toLowerCase() !== ".llmlab") throw new Error("Choose a local .llmlab file.");
  return filename;
}

async function duringDialog(callback) {
  if (dialogPending) throw new Error("Another project dialog is open");
  dialogPending = true;
  try { return await callback(); } finally { dialogPending = false; }
}

function attachProjectHandlers() {
  ipcMain.handle("project:open", async (event) => {
    checkSender(event);
    return duringDialog(async () => {
      const selection = await dialog.showOpenDialog(window, { filters, properties: ["openFile"] });
      if (selection.canceled) return null;
      const filename = localFile(selection.filePaths[0]);
      const stat = await fs.lstat(filename);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > limit) throw new Error("Invalid project file or size");
      const handle = await fs.open(filename, "r");
      try {
        const buffer = Buffer.alloc(limit + 1);
        let length = 0;
        while (length < buffer.length) {
          const read = await handle.read(buffer, length, buffer.length - length, length);
          if (read.bytesRead === 0) break;
          length += read.bytesRead;
        }
        if (length > limit) throw new Error("Project exceeds 1 MiB");
        return new TextDecoder("utf-8", {fatal: true}).decode(buffer.subarray(0, length));
      } finally {
        await handle.close();
      }
    });
  });
  ipcMain.handle("project:save", async (event, content) => {
    checkSender(event);
    if (typeof content !== "string" || Buffer.byteLength(content, "utf8") > limit) throw new Error("Project exceeds 1 MiB");
    return duringDialog(async () => {
      const choice = await dialog.showSaveDialog(window, { filters, defaultPath:"experiment.llmlab" });
      if (choice.canceled) return null;
      const filename = localFile(choice.filePath);
      const temp = path.join(path.dirname(filename), `.llmlab-${randomUUID()}.tmp`);
      try {
        await fs.writeFile(temp, content, {encoding:"utf8", flag:"wx"});
        await fs.rename(temp, filename);
      } catch (error) {
        await fs.unlink(temp).catch(() => {});
        throw error;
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
    width: 1380, height: 900, minWidth: 960, minHeight: 680, title:"LLM Deployment Lab • Simulation",
    webPreferences:{ session:isolated, preload:path.join(__dirname,"preload.cjs"), sandbox:true,
      contextIsolation:true, nodeIntegration:false, webSecurity:true, webviewTag:false, backgroundThrottling:!offline },
  });
  window.webContents.setWindowOpenHandler(() => ({action:"deny"}));
  window.webContents.on("will-navigate",(event)=>event.preventDefault());
  window.webContents.on("will-attach-webview",(event)=>event.preventDefault());
  attachProjectHandlers();
  await window.loadFile(renderer);
  return window;
}

if (require.main === module) start().catch((error) => { console.error(error); app.exit(1); });
app.on("window-all-closed", () => app.quit());
module.exports = { start };