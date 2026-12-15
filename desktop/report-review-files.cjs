const { fixedFile, readFile, writeFile, samePath, filters, limitText } = require("./sweep-files.cjs");

function attachReviewHandlers({window, ipcMain, dialog, checkSender, duringDialog, validation}) {
  const {readReviewReport, reportLimit, compareReports, reviewSummaryText, ReportReviewError} = validation;
  const input = {left:null,right:null};
  const activeFiles=()=>[input.left?.path,input.right?.path].filter(Boolean);
  const protectInputs=(filename,files=activeFiles())=>{
    if(files.some(p=>samePath(p,filename)))throw new Error("Active inputs are read-only.");
  };
  const epochs = {left:0,right:0};
  const side = (value) => {
    if(value!=="left"&&value!=="right") throw new Error("Unsupported report position.");
    return value;
  };
  ipcMain.handle("review:open", (event, key) => {
    checkSender(event);
    const at=side(key);
    return duringDialog(async()=>{
      const epoch=++epochs[at];
      const chosen=await dialog.showOpenDialog(window,{filters:filters(".json"),properties:["openFile","dontAddToRecent"]});
      if(epoch!==epochs[at])return {status:"stale"};
      if(chosen.canceled)return {status:"cancelled"};
      try{
        const path=fixedFile(chosen.filePaths[0],".json");
        const report=readReviewReport(await readFile(path,reportLimit,"Report","1 MiB"));
        if(epoch!==epochs[at])return {status:"stale"};
        input[at]={path,report};
        return {status:"ok",report};
      } catch(error){
        if(epoch!==epochs[at])return {status:"stale"};
        if(error instanceof ReportReviewError) return {status:"error",kind:error.kind,field:error.field,message:error.message};
        return {status:"error",kind:"file",field:"document",
          message:["Report exceeds 1 MiB.","Report is not valid UTF-8.","Report changed while opening."].includes(error.message)
            ?error.message:"Choose an unlinked, readable local JSON report."};
      }
    });
  });
  ipcMain.handle("review:clear", (event, key) => {
    checkSender(event);
    for(const at of key==="all"?["left","right"]:[side(key)]) { epochs[at]++;input[at]=null; }
  });
  ipcMain.handle("review:swap", (event) => {
    checkSender(event);
    if(!input.left||!input.right)throw new Error("Choose both reports first.");
    epochs.left++;epochs.right++;
    [input.left,input.right]=[input.right,input.left];
  });
  ipcMain.handle("review:save", (event, format) => {
    checkSender(event);
    if(format!=="md"&&format!=="json")throw new Error("Unsupported summary format.");
    return duringDialog(async()=>{
      const {left,right}=input;
      const stamp=[epochs.left,epochs.right];
      const protectedFiles=activeFiles();
      if(!left||!right)throw new Error("Choose both reports first.");
      const ext=format==="json"?".json":".md";
      const summary=compareReports(left.report,right.report);
      const text=limitText(reviewSummaryText(summary,format),reportLimit);
      const chosen=await dialog.showSaveDialog(window,{filters:filters(ext),defaultPath:"report-comparison"+ext});
      if(chosen.canceled)return {status:"cancelled"};
      try{
        const filename=fixedFile(chosen.filePath,ext);
        const guard=()=>{
          if(stamp[0]!==epochs.left||stamp[1]!==epochs.right)
            throw new Error("Report selection changed.");
          protectInputs(filename,protectedFiles);
        };
        guard();
        await writeFile(filename,text,guard);
        return {status:"saved"};
      }catch{return {status:"error",message:"Cannot save here. Neither an input report nor the existing target was replaced."};}
    });
  });
  return {protectInputs,activeFiles};
}
module.exports={attachReviewHandlers};
