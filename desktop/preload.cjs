const { contextBridge, ipcRenderer } = require("electron");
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
contextBridge.exposeInMainWorld("classroomFiles",Object.freeze({
  status:()=>ipcRenderer.invoke("classroom:status"),
  open:()=>ipcRenderer.invoke("classroom:open"),
  clear:()=>ipcRenderer.invoke("classroom:clear"),
  invalidate:()=>ipcRenderer.invoke("classroom:invalidate"),
  prepare:(request)=>ipcRenderer.invoke("classroom:prepare",request),
  saveManifest:(request)=>ipcRenderer.invoke("classroom:save-manifest",request),
  reference:()=>ipcRenderer.invoke("classroom:reference"),
  check:(request)=>ipcRenderer.invoke("classroom:check",request),
  previewEvidence:(format)=>ipcRenderer.invoke("classroom:preview-evidence",format),
  saveEvidence:(format)=>ipcRenderer.invoke("classroom:save-evidence",format),
}));
