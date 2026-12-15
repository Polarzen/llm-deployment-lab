const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

function fixedFile(filename, extension) {
  if(typeof filename!=="string" || !/^[a-z]:[\\/]/i.test(filename) ||
    path.normalize(filename)!==filename ||
    path.extname(filename).toLowerCase()!==extension ||
    filename.slice(3).split(/[\\/]/).some(part=>
      /[:*?"<>|]/.test(part) || /[. ]$/.test(part) ||
      /^(?:con|nul|prn|aux|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))
    throw new Error("Choose a regular local "+extension+" file.");
  return filename;
}
const samePath=(a,b)=>a.toLowerCase()===b.toLowerCase();
async function checkedParent(filename) {
  const folder=path.dirname(filename);
  const resolved=await fs.realpath(folder);
  if(!/^[a-z]:[\\/]/i.test(resolved) || !samePath(resolved,folder))
    throw new Error("The selected path leaves the local folder.");
  let current=folder;
  while(current!==path.dirname(current)){
    const stat=await fs.lstat(current);
    if(!stat.isDirectory()||stat.isSymbolicLink()) throw new Error("Linked folders are not supported.");
    current=path.dirname(current);
  }
  return folder;
}
async function regular(filename,absent=false) {
  const stat=await fs.lstat(filename).catch((error)=>{
    if(absent && error.code==="ENOENT") return null;
    throw error;
  });
  if(stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink>1 ||
    !samePath(await fs.realpath(filename),filename))) throw new Error("Choose an unlinked regular file.");
  return stat;
}
const sameStat=(a,b)=>a&&b&&a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
async function readFileBytes(filename,max,noun="Plan",sizeLabel="16 KiB"){
  await checkedParent(filename);
  const stat=await regular(filename);
  if(stat.size>max) throw new Error(noun+" exceeds "+sizeLabel+".");
  const handle=await fs.open(filename,"r");
  try {
    const openStat=await handle.stat();
    if(!openStat.isFile() || !sameStat(stat,openStat) ||
      !sameStat(openStat,await regular(filename))) throw new Error(noun+" changed while opening.");
    const buffer=Buffer.alloc(max+1);
    let read=0;
    while(read<buffer.length){
      const {bytesRead}=await handle.read(buffer,read,buffer.length-read,read);
      if(bytesRead===0)break;
      read+=bytesRead;
    }
    if(read>max) throw new Error(noun+" exceeds "+sizeLabel+".");
    if(read!==openStat.size || !sameStat(openStat,await handle.stat()) ||
      !sameStat(openStat,await regular(filename))) throw new Error(noun+" changed while opening.");
    return buffer.subarray(0,read);
  } finally {await handle.close();}
}
async function readFile(filename,max,noun="Plan",sizeLabel="16 KiB"){
  const bytes=await readFileBytes(filename,max,noun,sizeLabel);
  try{return new TextDecoder("utf-8",{fatal:true}).decode(bytes);}
  catch{throw new Error(noun+" is not valid UTF-8.");}
}
async function writeFile(filename,content,guard=()=>{}){
  const folder=await checkedParent(filename);
  const before=await regular(filename,true);
  const temp=path.join(folder,".llmlab-"+randomUUID()+".tmp");
  let created=false;
  try {
    const handle=await fs.open(temp,"wx");
    created=true;
    try { await handle.writeFile(content,{encoding:"utf8"}); await handle.sync(); }
    finally {await handle.close();}
    await checkedParent(filename);
    const current=await regular(filename,true);
    if(Boolean(before)!==Boolean(current) || (current && (current.dev!==before.dev || current.ino!==before.ino ||
      current.mtimeMs!==before.mtimeMs || current.size!==before.size))) throw new Error("Target changed.");
    guard();
    await fs.rename(temp,filename);
  } catch (error) {
    if(created) await fs.unlink(temp).catch(()=>{});
    throw error;
  }
  return path.basename(filename);
}
function filters(ext){return [{name:"Simulation",extensions:[ext.slice(1)]}];}
function limitText(value,limit){
  if(typeof value!=="string"||Buffer.byteLength(value,"utf8")>limit) throw new Error("Invalid content or size limit exceeded.");
  return value;
}
function attachSweepHandlers({window,ipcMain,dialog,checkSender,duringDialog,validation,reviewGuards}) {
  const {planLimit,readSweepPlan,sweepPlanText,reportLimit,readSweepReport,sweepReportMarkdown}=validation;
  ipcMain.handle("sweep:open-plan",(event)=>{
    checkSender(event);
    return duringDialog(async()=>{
      const chosen=await dialog.showOpenDialog(window,{filters:filters(".llmplan"),properties:["openFile"]});
      if(chosen.canceled)return null;
      try {
        const content=await readFile(fixedFile(chosen.filePaths[0],".llmplan"),planLimit);
        return sweepPlanText(readSweepPlan(content));
      } catch(error){
        if(typeof error.code==="string" && /^E[A-Z0-9]+$/.test(error.code))
          throw new Error("Cannot open the selected experiment plan.");
        throw error;
      }
    });
  });
  const save=async(ext,content)=>{
    const active=reviewGuards.activeFiles();
    const chosen=await dialog.showSaveDialog(window,{filters:filters(ext),defaultPath:"experiment"+ext});
    if(chosen.canceled)return null;
    try {
      const file=fixedFile(chosen.filePath,ext);
      const protect=()=>{reviewGuards.protectInputs(file,active);reviewGuards.protectInputs(file);};
      protect();
      return await writeFile(file,content,protect);
    }
    catch {throw new Error("Cannot save the selected local file. The previous file was not replaced.");}
  };
  ipcMain.handle("sweep:save-plan",(event,content)=>{
    checkSender(event);
    const plan=readSweepPlan(limitText(content,planLimit));
    return duringDialog(()=>save(".llmplan",sweepPlanText(plan)));
  });
  ipcMain.handle("sweep:export-report",(event,format,content)=>{
    checkSender(event);
    if(format!=="json" && format!=="md")throw new Error("Unsupported report format.");
    const report=readSweepReport(limitText(content,reportLimit));
    const output=format==="json"?JSON.stringify(report,null,2)+"\n":sweepReportMarkdown(report);
    return duringDialog(()=>save(format==="json"?".json":".md",limitText(output,reportLimit)));
  });
}
module.exports={attachSweepHandlers,fixedFile,readFile,readFileBytes,writeFile,samePath,filters,limitText};
