const assert=require("node:assert/strict");
const path=require("node:path");
const fs=require("node:fs/promises");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
module.exports=async({pid,js,cdp,key,dialog,wait,shot,status,dir,out,engineeringPaths})=>{
 if(process.argv.includes("--p28-ime"))throw Error("OS IME must be tested manually; automated system key injection was removed.");
 const evidence={sha:process.env.P28_SHA??null,pid,engineeringPaths,actions:[],ime:[],osImeTested:false};
 const q=selector=>"document.querySelector("+JSON.stringify(selector)+")";
 const tid=id=>q("[data-testid="+id+"]");
 const named=(title,root="document")=>"Array.from("+root+".querySelectorAll('button')).find(e=>!e.disabled&&e.textContent.trim()==="+JSON.stringify(title)+")";
 const go=async(expr,name,reverse=false,press="Space")=>{
  await wait(()=>js("Boolean("+expr+")"),name);
  for(let i=0;i<450;i++){
   const ok=await js("document.activeElement===("+expr+")");
   if(ok){
    evidence.actions.push({name,reverse,tabs:i,press,visible:await js("document.activeElement.matches(':focus-visible')")});
    console.log(name,i);
    if(press)await key(press);
    await sleep(75);
    return;
   }
   await key("Tab",reverse?8:0);
  }
  throw Error("Not reachable by keyboard: "+name);
 };
 const stamp=async()=>fs.writeFile(path.join(out,"p28-keyboard-"+pid+".json"),JSON.stringify(evidence,null,2));
 try{
 await dialog("打开",path.resolve("dist/phase28/mixed.llmlab"),false,true);
 await status("idle");
 await cdp("Page.bringToFront");
 await go(q("[data-testid=request-scheduling] summary"),"请求调度",false,"Enter");
 await go(tid("schedule-sample"),"四请求");
 const prefix=q('[aria-label="实验公共前缀"]');
 await go(prefix,"修改实验前缀",true,null);await key("KeyA",2);
 for(const digit of "380")await key(digit);
 assert.equal(await js(prefix+".value"),"380");
 await go(tid("schedule-compare"),"比较调度",false,"Enter");
 const cards=tid("scheduling-cards");
 await go(q("[data-testid=schedule-continuous] tbody tr:nth-child(2) button"),"选择 B");
 await go(q("[data-testid=scheduling-cards] > button:nth-of-type(2)"),"选择 g1",true);
 await go(q("[data-testid=scheduling-cards] article:last-child button:nth-of-type(2)"),"显存阻塞");
 await wait(()=>js(cards+".innerText.includes('g1 缺 18,432 B')"),"G1 trial");
 await go(q("[data-testid=scheduling-cards] article:last-child .scheduling-ledger"),"账单",false,null);
 const locate=q("[data-testid=scheduling-cards] article:last-child [data-device=g1] button");
 await go(locate,"定位 g1");
 await wait(()=>js("document.querySelector('#located')?.dataset.selected==='g1'"),"g1 selected");
 await go(q("#back-origin"),"返回来源",false,"Enter");
 await wait(()=>js("document.activeElement==="+locate),"return focus");
 await go(tid("schedule-save-record"),"保存实验",true);
 const box=q('[aria-label="实验名称"]');
 await wait(()=>js("document.activeElement==="+box),"experiment name");
 const title="28";
 // OS IME evidence requires manual input. This fixture only uses the app-scoped keyboard.
 await key("2");await key("8");await key("Tab");
 assert.equal(await js(box+".value"),title);
 await go(named("收录到工程"),"收录",false,"Enter");
 await wait(()=>js(tid("schedule-records")+".innerText.includes("+JSON.stringify(title)+")"),"collected");
 await go(tid("schedule-reproduce"),"复算",false,"Enter");
 await wait(()=>js(tid("schedule-record-review")+".innerText.includes('已复核一致')"),"replay");
 await key("Escape");await sleep(100);
 const target=path.join(dir,"keyboard.llmlab");
 await dialog("保存 / 另存为",target,false,true);
 const file=JSON.parse(await fs.readFile(target,"utf8"));
 const record=file.scheduling.records.at(-1).record;
 assert.equal(record.name,title);
 assert.equal(record.checkpoint.side,"right");
 assert.equal(record.checkpoint.deviceId,"g1");
 assert.equal(record.checkpoint.requestId,"B");
 evidence.saved={schema:file.schemaVersion,point:record.checkpoint,name:record.name};
 await dialog("打开",target,false,true);
 await status("idle");
 await go(q("[aria-controls=workbench-tools]"),"实验工具");
 await go(tid("open-saved-experiments"),"已保存实验");
 await go(named(title,tid("schedule-records")),"选择重开后的记录");
 await go(tid("schedule-reproduce"),"重开后复算",false,"Enter");
 await wait(()=>js(tid("schedule-record-review")+".innerText.includes('已复核一致')"),"reopened replay");
 evidence.reopened=true;
 evidence.pass=true;
 console.log("P28 production keyboard PASS",pid);
 }finally{await stamp()}
};
