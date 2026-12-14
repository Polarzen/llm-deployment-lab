const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("projectFiles", Object.freeze({
  open: () => ipcRenderer.invoke("project:open"),
  save: (content) => {
    if (typeof content !== "string" || content.length > 1024 * 1024) throw new TypeError("Invalid project content");
    return ipcRenderer.invoke("project:save", content);
  },
}));