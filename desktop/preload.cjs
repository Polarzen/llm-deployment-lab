const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("schedulingClose", Object.freeze({
  setDirty: (dirty) => {
    if (typeof dirty !== "boolean") throw new TypeError("Invalid scheduling dirty flag");
    if (ipcRenderer.sendSync("project:scheduling-dirty", dirty) !== true)
      throw new Error("Scheduling close guard did not accept the flag");
  },
}));
contextBridge.exposeInMainWorld("projectFiles", Object.freeze({
  open: () => ipcRenderer.invoke("project:open"),
  save: (content) => {
    if (typeof content !== "string" || content.length > 1024 * 1024) throw new TypeError("Invalid project content");
    return ipcRenderer.invoke("project:save", content);
  },
}));const bounded = (value,limit) => {
  if(typeof value!=="string" || value.length>limit)throw new TypeError("Invalid sweep content");
  return value;
};
contextBridge.exposeInMainWorld("sweepFiles",Object.freeze({
  open:()=>ipcRenderer.invoke("sweep:open-plan"),
  save:(text)=>ipcRenderer.invoke("sweep:save-plan",bounded(text,16384)),
  report:(format,text)=>{
    if(format!=="md"&&format!=="json")throw new TypeError("Invalid report format");
    return ipcRenderer.invoke("sweep:export-report",format,bounded(text,1048576));
  },
}));

contextBridge.exposeInMainWorld("reviewFiles",Object.freeze({
  open:(side)=>ipcRenderer.invoke("review:open",side),
  clear:(side)=>ipcRenderer.invoke("review:clear",side),
  swap:()=>ipcRenderer.invoke("review:swap"),
  save:(format)=>ipcRenderer.invoke("review:save",format)
}));
