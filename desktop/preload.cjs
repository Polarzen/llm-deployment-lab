const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("projectFiles", Object.freeze({
  onCloseStateRequest: (isDirty) => {
    if (typeof isDirty !== "function") throw new TypeError("Invalid project close callback");
    const answer = (_event, requestId) => {
      const dirty = isDirty();
      if (typeof requestId === "string" && typeof dirty === "boolean")
        ipcRenderer.send("project:close-state", requestId, dirty);
    };
    ipcRenderer.on("project:request-close-state", answer);
    return () => { ipcRenderer.removeListener("project:request-close-state", answer); };
  },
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
