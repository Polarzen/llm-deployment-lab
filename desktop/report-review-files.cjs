const { fixedFile, readFileBytes, readFile, writeFile, samePath, filters, limitText } = require("./sweep-files.cjs");

function attachReviewHandlers({window, ipcMain, dialog, checkSender, duringDialog, validation}) {
  const {reportSnapshot, reportLimit, compareReports, reviewSummaryText, ReportReviewError} = validation;
  let manifestInput=null;
  let checked=null;
  let preparedInput=null;
  let referenceViewed=false;
  let generation=0;
  const changed=()=>{generation++;checked=null;preparedInput=null;referenceViewed=false;};
  const stale=()=>({status:"stale"});
  const noOutput=()=>({status:"error",message:"保存未完成；原输入和原有目标未改变。"});
  const activeFiles=()=>[input.left?.path,input.right?.path,manifestInput?.file].filter(Boolean);
  const protectInputs=(filename,files=activeFiles())=>{
    if(files.some(p=>samePath(p,filename)))throw new Error("Active inputs are read-only.");
  };
  const verifiedInputs=()=>({left:input.left??undefined,right:input.right??undefined});
  const safeStatus=()=>{
    if(!manifestInput)return {state:"no-manifest"};
    const {manifest,fingerprint}=manifestInput;
    const bound=validation.bindClassroom(manifest,verifiedInputs());
    const {state,failures}=bound;
    return {manifest,fingerprint,state,failures,
      swapped:bound.swapped??false,reason:bound.reason??null};
  };
  const input = {left:null,right:null};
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
        const bytes=await readFileBytes(path,reportLimit,"Report","1 MiB");
        const snapshot=reportSnapshot(bytes);
        if(epoch!==epochs[at])return {status:"stale"};
        input[at]={path,...snapshot};changed();
        return {status:"ok",report:snapshot.report};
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
    if(key==="all")manifestInput=null;
    changed();
  });
  ipcMain.handle("review:swap", (event) => {
    checkSender(event);
    if(!input.left||!input.right)throw new Error("Choose both reports first.");
    epochs.left++;epochs.right++;
    [input.left,input.right]=[input.right,input.left];changed();
  });
  ipcMain.handle("review:save", (event, format) => {
    checkSender(event);
    if(format!=="md"&&format!=="json")throw new Error("Unsupported summary format.");
    return duringDialog(async()=>{
      const {left,right}=input;
      const stamp=[epochs.left,epochs.right,generation];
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
          if(stamp[0]!==epochs.left||stamp[1]!==epochs.right||stamp[2]!==generation)
            throw new Error("Report selection changed.");
          protectInputs(filename,protectedFiles);
        };
        guard();
        await writeFile(filename,text,guard);
        return {status:"saved"};
      }catch{return {status:"error",message:"Cannot save here. Neither an active input nor the existing target was replaced."};}
    });
  });
  ipcMain.handle("classroom:status",(event)=>{checkSender(event);return safeStatus();});
  ipcMain.handle("classroom:invalidate",(event)=>{checkSender(event);generation++;checked=null;preparedInput=null;});
  ipcMain.handle("classroom:clear",(event)=>{checkSender(event);manifestInput=null;changed();});
  ipcMain.handle("classroom:open",(event)=>{
    checkSender(event);
    const stamp=generation;
    return duringDialog(async()=>{
      const selection=await dialog.showOpenDialog(window,{filters:filters(".json"),properties:["openFile","dontAddToRecent"]});
      if(stamp!==generation)return stale();
      if(selection.canceled)return {status:"cancelled"};
      let file,text;
      try{
        file=fixedFile(selection.filePaths[0],".json");
        text=await readFile(file,validation.classroomManifestLimit,"Manifest","16 KiB");
      }catch{
        return stamp!==generation?stale():{status:"error",message:"无法读取清单。请选择未链接的本地 JSON，至多 16 KiB，使用有效 UTF-8。"};
      }
      if(stamp!==generation)return stale();
      try{
        const manifest=validation.readClassroomManifest(text);
        manifestInput={file,manifest,fingerprint:validation.manifestFingerprint(manifest)};
        changed();
        return {status:"ok",...safeStatus()};
      }catch(error){return {status:"error",message:error.message};}
    });
  });
  function requirePair() {
    if(!input.left||!input.right)throw new Error("请先明确选择左右两份报告。");
    return verifiedInputs();
  }
  ipcMain.handle("classroom:prepare",(event,request)=>{
    checkSender(event);
    try{
      preparedInput=null;
      const normalized=validation.lessonRequest(bounded(request));
      const result=validation.prepareClassroom(normalized,requirePair());
      if(result.ok)preparedInput={stamp:generation,normalized};
      return result;
    }
    catch{return {ok:false,reason:"需选择有效左右报告及受限题型与焦点。"};}
  });
  function bounded(request){
    if(!request||typeof request!=="object"||Array.isArray(request)||JSON.stringify(request).length>1024)
      throw new Error("输入不符合课堂限制。");
    return request;
  }
  async function guardedSave(text,ext,defaultPath,limit){
    const stamp=generation;
    const protectedFiles=activeFiles();
    return duringDialog(async()=>{
      const chosen=await dialog.showSaveDialog(window,{filters:filters(ext),defaultPath,properties:["dontAddToRecent"]});
      if(stamp!==generation)return stale();
      if(chosen.canceled)return {status:"cancelled"};
      try{
        const file=fixedFile(chosen.filePath,ext);
        const guard=()=>{
          if(stamp!==generation)throw new Error("Stale operation.");
          protectInputs(file,protectedFiles);
        };
        guard();await writeFile(file,limitText(text,limit),guard);
        return {status:"saved"};
      }catch{return noOutput();}
    });
  }
  ipcMain.handle("classroom:save-manifest", (event,request)=>{
    checkSender(event);
    try{
      const normalized=validation.lessonRequest(bounded(request));
      if(!preparedInput||preparedInput.stamp!==generation||
        JSON.stringify(preparedInput.normalized)!==JSON.stringify(normalized))
        return {status:"error",message:"预览已经失效，请重新预览当前输入。"};
      const prepared=validation.prepareClassroom(normalized,requirePair());
      if(!prepared.ok)return {status:"error",message:prepared.reason};
      return guardedSave(JSON.stringify(prepared.manifest,null,2)+"\n",".json","classroom-manifest.json",validation.classroomManifestLimit);
    }catch{return noOutput();}
  });
  ipcMain.handle("classroom:reference",(event)=>{
    checkSender(event);
    if(!manifestInput)return {status:"error",message:"未选课堂清单。"};
    const binding=validation.bindClassroom(manifestInput.manifest,verifiedInputs());
    if(binding.state!=="ready")return {status:"error",message:"输入未核对或题型不适用。"};
    referenceViewed=true;
    return {status:"ok",expected:binding.evaluation.expected,evidence:binding.evaluation.evidence};
  });
  ipcMain.handle("classroom:check",(event,request)=>{
    checkSender(event);generation++;checked=null;
    try{
      if(!manifestInput)throw new Error("未选课堂清单。");
      const boundedRequest=bounded(request);
      const evidence=validation.classroomEvidence(manifestInput.manifest,verifiedInputs(),boundedRequest,referenceViewed);
      checked={request:boundedRequest,viewed:referenceViewed};
      return {status:"ok",outcome:evidence.outcome};
    }catch(error){return {status:"error",message:error.message};}
  });
  ipcMain.handle("classroom:preview-evidence",(event,format)=>{
    checkSender(event);
    try{
      if(format!=="json"&&format!=="md")throw new Error("Unsupported format.");
      if(!checked||!manifestInput)throw new Error("Check current answer first.");
      const evidence=validation.classroomEvidence(manifestInput.manifest,verifiedInputs(),checked.request,checked.viewed);
      referenceViewed=true;
      return {status:"ok",text:validation.classroomEvidenceText(evidence,format)};
    }catch{return {status:"error",message:"请先核对本次作答。"};}
  });
  ipcMain.handle("classroom:save-evidence",(event,format)=>{
    checkSender(event);
    try{
      if(!checked||!manifestInput||(format!=="json"&&format!=="md"))return noOutput();
      const evidence=validation.classroomEvidence(manifestInput.manifest,verifiedInputs(),checked.request,checked.viewed);
      return guardedSave(validation.classroomEvidenceText(evidence,format),"."+format,"classroom-evidence."+format,validation.classroomEvidenceLimit);
    }catch{return noOutput();}
  });

  return {protectInputs,activeFiles};
}
module.exports={attachReviewHandlers};
