const assert=require("node:assert/strict");
const {createHash}=require("node:crypto");
const fs=require("node:fs/promises");
const os=require("node:os");
const path=require("node:path");
const panelSelector='[data-testid="balance-panel"]';
const query=s=>"document.querySelector("+JSON.stringify(s)+")";
const panel=query(panelSelector);
const test=(id,index=0)=>panel+"?.querySelectorAll("+JSON.stringify('[data-testid="balance-'+id+'"]')+")["+index+"]";
const editor=id=>panel+"?.querySelector("+JSON.stringify('[data-testid="expert-'+id+'"]')+")";
const visible=c=>"Boolean(("+c+")?.checkVisibility({contentVisibilityAuto:true}))";
const active=c=>"document.activeElement===("+c+")";
const count=panel+".querySelectorAll('[data-testid=balance-verify]').length";
const reviews="Array.from("+panel+".querySelectorAll('.tp-entry article p[role=status],article.tp-entry p[role=status]'),e=>e.textContent.trim())";
const digest=bytes=>createHash("sha256").update(bytes).digest("hex");
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function verifyProduction({js,dialog,status,wait,shot,dir,out,readNativeSave,restart,getPid,cdp,key}){
  const manual=process.argv.includes("--p36-manual-ime");
  const evidence={sha:process.env.P36_SHA||process.env.GITHUB_SHA||null,entry:"npm.cmd run desktop",platform:process.platform,os:os.release(),firstPid:getPid(),nativeDialogs:true,osImeTested:false,keyboard:[],checks:[]};
  const originalPath=path.resolve("examples/phase35-reference/EP11.llmlab");
  const baseline=path.join(dir,"EP11-copy.llmlab");
  const cancelled=path.join(dir,"p36-cancelled.llmlab");
  const saved=path.join(dir,"p36-native.llmlab");
  const until=(expression,label)=>wait(()=>js(expression),label);
  async function focusPage(){await cdp("Page.bringToFront");await cdp("Emulation.setFocusEmulationEnabled",{enabled:true});}
  async function reach(control,label,activation){
    await until(visible(control),label);
    for(let tabs=0;tabs<650;tabs++){
      if(await js(active(control))){
        assert(await js("document.hasFocus()&&document.activeElement.matches(':focus-visible')"),label+" visible keyboard focus");
        evidence.keyboard.push({label,tabs,activation:activation??null});if(activation)await key(activation);return;
      }
      await key("Tab");
    }
    throw Error("Keyboard could not reach "+label);
  }
  async function open(){
    await focusPage();await reach(query('[aria-controls="workbench-tools"]'),"experiment tools","Enter");
    await reach(query('[data-testid="toggle-expert"]'),"expert tool","Space");
    await reach(query('[data-testid="expert-balance-mode"]'),"balance mode","Enter");await until(visible(panel),"visible balance panel");
  }
  const view=name=>reach(test("view-"+name),name,"Space");
  async function choose(control,value,label){
    await reach(control,label);const options=await js("Array.from("+control+".options,o=>o.value)");
    const wanted=options.indexOf(value);assert(wanted>=0);
    for(let i=0;i<options.length;i++){const current=options.indexOf(await js(control+".value"));if(current===wanted)return;const dir=Math.sign(wanted-current);await key(dir>0?"ArrowDown":"ArrowUp");await until(control+".value==="+JSON.stringify(options[current+dir]),label+" updated");}
    throw Error("Unable to choose "+value);
  }
  async function sample(id){await view("editor");await choose(test("example"),id,"sample");await reach(test("example-preview"),"preview "+id,"Enter");await reach(test("confirm"),"confirm "+id,"Enter");await until(test("status")+".innerText.includes("+JSON.stringify(id)+")","loaded "+id);}
  async function type(control,value,label){await reach(control,label);await key("KeyA",2);await cdp("Input.insertText",{text:value});await until(control+".value==="+JSON.stringify(value),label+" edited");}
  async function confirm(control,label){await reach(control,label,"Enter");await until(visible(test("confirm")),label+" dialog");assert.match(await js(test("confirm")+".closest('dialog').innerText"),/UTF-8 B/);await reach(test("confirm"),"confirm "+label,"Enter");await until("!"+visible(test("confirm")),label+" confirmed");}
  async function run(expected){await reach(test("run"),"run comparison","Enter");await until(visible(test("summary")),"four result columns");assert.deepEqual(await js("Array.from("+test("summary")+".querySelectorAll('tbody tr'),r=>Number(r.cells[4].innerText.replaceAll(',','')))"),expected);}
  async function archive(name){await type(test("record-name"),name,"record name");await confirm(test("record"),"capture complete comparison");}
  async function human(condition,label){
    const end=Date.now()+120000;while(Date.now()<end){if(await js(condition))return;await delay(120);}throw Error("Manual step incomplete: "+label);
  }
  async function manualName(){
    const input=test("record-name");await reach(input,"Microsoft Pinyin name");await key("KeyA",2);
    await cdp("Emulation.setFocusEmulationEnabled",{enabled:false});
    await js("(()=>{const field="+input+";window.__balanceIme=[];for(const type of ['compositionstart','compositionupdate','compositionend','input','keydown'])field.addEventListener(type,event=>{if(window.__balanceIme.length<1000)window.__balanceIme.push({type,trusted:event.isTrusted,key:event.key,code:event.code,keyCode:event.keyCode,composing:event.isComposing,value:field.value,focused:document.hasFocus()&&document.activeElement===field});});})()");
    console.log("P36 MANUAL IME READY. 使用微软拼音输入「副本实验」，组合期间按 Enter，再按 Tab。120 秒。");
    try{await human("!("+active(input)+")&&"+input+".value==='副本实验'","Microsoft Pinyin and Tab");}
    finally{evidence.ime=await js("window.__balanceIme");}
    const events=evidence.ime;
    const first=events.findIndex(e=>e.type==="compositionstart"&&e.trusted&&e.focused);
    const enter=events.findIndex((e,i)=>i>first&&e.type==="keydown"&&e.trusted&&e.focused&&e.composing&&(e.key==="Enter"||e.code==="Enter"||e.keyCode===13));
    const committed=events.findIndex((e,i)=>i>enter&&e.trusted&&["input","compositionend"].includes(e.type)&&e.value==="副本实验");
    assert(first>=0&&enter>first&&committed>enter);
    assert(events.some((e,i)=>i>committed&&e.type==="keydown"&&e.trusted&&e.focused&&e.key==="Tab"));
    assert.equal(await js(count),1);assert.equal(await js(visible(test("confirm"))),false);
    await focusPage();await reach(test("record"),"explicit archive");
    await cdp("Emulation.setFocusEmulationEnabled",{enabled:false});
    await js("window.__balanceArchive=[];document.addEventListener('keydown',e=>{const id=e.target?.dataset?.testid;if(e.isTrusted&&document.hasFocus()&&['Enter',' '].includes(e.key)&&['balance-record','balance-confirm'].includes(id))window.__balanceArchive.push(id);},true)");
    console.log("P36 MANUAL ARCHIVE READY. 按 Enter 收录，再使用键盘确认。120 秒。");
    try{await human("window.__balanceArchive.includes('balance-confirm')&&!"+visible(test("confirm")),"explicit archive once");}
    finally{evidence.archiveKeys=await js("window.__balanceArchive");}
    assert.deepEqual(evidence.archiveKeys,["balance-record","balance-confirm"]);
    await focusPage();await view("history");assert.equal(await js(count),2);
    evidence.osImeTested=true;
  }
  try{
    if(manual)assert(evidence.sha,"Set P36_SHA for manual IME");
    const original=await fs.readFile(originalPath,"utf8");evidence.baseline={bytes:Buffer.byteLength(original),sha256:digest(original)};
    await fs.writeFile(baseline,original);await dialog("打开",baseline,false,true);await status("idle");
    await open();
    if(!manual){
      await view("editor");
      await reach(test("from-blank"),"preview blank","Enter");await key("Escape");await until("!"+visible(test("confirm")),"cancel blank preview");
      for(const kind of ["blank","workspace","cluster","hybrid","stored"]){
        await reach(test("from-"+kind),"preview "+kind,"Enter");await reach(test("confirm"),"copy "+kind,"Enter");await until("!"+visible(test("confirm")),"copied "+kind);
      }
      evidence.checks.push("Native visible source previews, blank cancellation, workspace/cluster/hybrid/stored EP independent copy");
    }
    await sample("LB02");await confirm(test("setup"),"retain LB02");await run([1536,576,896,896]);await archive("LB02 reference");
    await sample("LB03");await run([1152,1152,1344,1344]);
    if(manual)await manualName();else await archive("LB03 contrast");
    await view("history");await until(count+"===2","two records");
    await shot(manual?"ime-before":"native-before",panelSelector,"p36-");
    await dialog("保存 / 另存为",cancelled,true,true);await assert.rejects(fs.stat(cancelled),{code:"ENOENT"});
    await dialog("保存 / 另存为",saved,false,true);const text=await readNativeSave(saved,"native Balance v16");
    const doc=JSON.parse(text);const {balance,preBalanceSchemaVersion,...inner}=doc;
    assert.equal(doc.schemaVersion,16);assert.equal(preBalanceSchemaVersion,15);assert.deepEqual({...inner,schemaVersion:15},JSON.parse(original));
    assert.equal(balance.setups.length,1);assert.equal(balance.records.length,2);
    assert.deepEqual(balance.records.map(r=>r.expected.map(e=>e.metrics.end)),[[1536,576,896,896],[1152,1152,1344,1344]]);
    assert.equal(balance.records[1].name,manual?"副本实验":"LB03 contrast");
    assert.equal(await fs.readFile(originalPath,"utf8"),original);
    assert.equal(await fs.readFile(baseline,"utf8"),original);
    evidence.saved={bytes:Buffer.byteLength(text),sha256:digest(text)};assert(evidence.saved.bytes<=1048576);
    await fs.writeFile(path.join(out,manual?"p36-ime.llmlab":"p36-native.llmlab"),text);
    await restart();evidence.secondPid=getPid();assert.notEqual(evidence.firstPid,evidence.secondPid);
    await dialog("打开",saved,false,true);await status("idle");await open();
    await view("results");assert.equal(await js(visible(test("summary"))),false);
    await view("history");await until(count+"===2","reopened two records");assert.deepEqual(await js(reviews),["未复核","未复核"]);
    for(let i=0;i<2;i++){await reach(test("verify",i),"verify saved "+i,"Enter");await until(reviews+"["+i+"]==='复算一致'","independent replay "+i);}
    await view("editor");
    const links="Array.from("+panel+".querySelectorAll('summary')).find(s=>s.textContent.trim().startsWith('有向链路'))";
    if(!await js(links+"?.parentElement.open"))await reach(links,"directions","Enter");
    for(let i=0;i<2;i++)await type(editor("link-"+i+"-bandwidth"),"2048","slower direction");
    await view("history");await reach(test("load"),"load preview","Enter");await key("Escape");await until("!"+visible(test("confirm")),"cancel preview");await until(active(test("load")),"focus restored");
    await reach(test("load"),"preview again","Enter");await reach(test("confirm"),"confirm load","Enter");
    await run([2048,576,1152,1152]);
    await reach(test("record"),"third record refused","Enter");await until(panel+".querySelector('[role=alert]')?.innerText.includes('已有两条比较')","record limit");
    assert.equal(await fs.readFile(saved,"utf8"),text);
    await shot(manual?"ime-reopened":"native-reopened",panelSelector,"p36-");
    await reach(test("expert-mode"),"return to original expert mode","Enter");
    await reach(query('[data-testid="expert-view-history"]'),"old expert history","Enter");
    await reach(query('[data-testid="expert-verify"]'),"independent old EP recheck","Enter");
    await until(query('[data-testid="expert-panel"] .tp-entry strong[role=status]')+"?.textContent.trim()==='复算一致'","old EP replay");
    await reach(query('[data-testid="expert-close"]'),"close EP","Enter");
    await reach(query('[aria-controls="workbench-tools"]'),"experiment tools","Enter");
    await reach(query('[data-testid="toggle-hybrid"]'),"old HP history","Enter");
    await reach(query('[data-testid="hybrid-view-history"]'),"hybrid history","Enter");
    await reach(query('[data-testid="hybrid-verify"]'),"independent old HP recheck","Enter");
    await until(query('[data-testid="hybrid-panel"] .tp-entry strong[role=status]')+"?.textContent.trim()==='复算一致'","old HP replay");
    evidence.checks.push("native save and cancel, original v15 bytes, two independent processes, replays, cancelled load, changed network and third-record guard");
    evidence.pass=true;console.log("Phase 36 Windows production PASS",evidence.firstPid,evidence.secondPid,evidence.osImeTested);
  }catch(e){evidence.error=e.stack??String(e);await shot("production-failure",null,"p36-").catch(()=>{});throw e;}
  finally{await fs.writeFile(path.join(out,"p36-"+(manual?"ime-":"native-")+evidence.firstPid+".json"),JSON.stringify(evidence,null,2));}
}
if(require.main===module){process.argv.push(process.argv.includes("--ime")?"--p36-manual-ime":"--balance");require("./prefix-production-smoke.cjs");}
module.exports=verifyProduction;
