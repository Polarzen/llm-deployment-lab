const { revealWorkbenchControl, toolEntry } = require("./workbench-smoke-nav.cjs");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { mkdtempSync, readFileSync, realpathSync, statSync } = require("node:fs");
const fs = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { app, dialog } = require("electron");
const { start } = require("./main.cjs");

const restart=process.argv.includes("--capacity-restart");
const folder=path.resolve("dist/desktop-smoke");
const file=path.join(folder,restart?"phase12-restart.json":"phase12-results.json");
const checkout=createHash("sha256").update(realpathSync(process.cwd())).digest("hex").slice(0,24);
const pointer=path.join(tmpdir(),"llmlab-p12-"+checkout+".json");
const prefix="llmlab-p12-profile-";
const a=(key,value)=>"["+key+"="+JSON.stringify(String(value))+"]";
const action=name=>a("data-action",name);
const field=name=>a("data-field",name);
const row=i=>a("data-sequence-row",i);
const seq="[data-adapter-sequence]", pane="[data-adapter-capacity]";
const viewFor=(which="current")=>pane+" "+a("data-capacity-view",which);
const card=(order,which)=>viewFor(which)+" "+a("data-capacity-order",order);
const amount=(base,name)=>base+" "+a("data-capacity-field",name);
const limit=(base,id)=>base+" "+a("data-capacity-limit",id);
const first=base=>base+" [data-capacity-first]";
const verify=order=>pane+" "+a("data-capacity-verification",order);
const orders=["release-first","allocate-first"];
const scratch=field("scratchMiB"), unknown=field("scratchUnknown"), selected=i=>row(i)+" "+action("sequence-select");
const mode=kind=>action("sensitivity-scope")+a("data-scope",kind);
const toggle=action("capacity-toggle"), scratchToggle=action("sensitivity-toggle");
const preview="[data-sensitivity-preview]";
const regexEsc=s=>s.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
const format=n=>Math.abs(n).toLocaleString("en-US");
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function newProfile(){
  assert(!app.commandLine.hasSwitch("user-data-dir"));
  if(!restart)return mkdtempSync(path.join(tmpdir(),prefix));
  const saved=JSON.parse(readFileSync(pointer,"utf8"));
  assert(Number.isSafeInteger(saved.pid)&&saved.pid>0&&saved.pid!==process.pid);
  assert.equal(path.resolve(path.dirname(saved.profile)),path.resolve(tmpdir()));
  assert(path.basename(saved.profile).startsWith(prefix)&&statSync(saved.profile).isDirectory());
  assert.deepEqual(JSON.parse(readFileSync(path.join(saved.profile,"phase12-marker.json"),"utf8")),{checkout,pid:saved.pid});
  return saved.profile;
}
const visibleStatus={"over-budget":/超预算/,"within-budget":/预算内/,"exact-budget":/恰满/,"at-least-over-budget":/至少超预算/,"insufficient-evidence":/证据不足/};
const vectors={
  full:[[8_886_165_504,8_349_294_592,-296_230_912,8475,"node:7","transition:2:3"],
    [8_997_314_560,8_460_443_648,-407_379_968,8581,"transition:6:7","transition:2:3"]],
  local:[[8_517_066_752,7_980_195_840,72_867_840,8123,"node:6",null],
    [8_628_215_808,8_091_344_896,-38_281_216,8229,"transition:5:6","transition:5:6"]],
};
async function run() {
  const profile=newProfile();
  app.setPath("userData",profile);
  app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
  if(!app.commandLine.hasSwitch("disable-features"))app.commandLine.appendSwitch("disable-features","CalculateNativeWinOcclusion");
  app.disableHardwareAcceleration();
  if(!restart)await fs.rm(pointer,{force:true});
  await fs.mkdir(folder,{recursive:true});
  await fs.rm(file,{force:true});
  const win=await start({offline:true});
  const content=win.webContents;
  const js=code=>content.executeJavaScript(code);
  const el=s=>"document.querySelector("+JSON.stringify(s)+")";
  const all=s=>"Array.from(document.querySelectorAll("+JSON.stringify(s)+"))";
  const get=(s,key)=>js(el(s)+"?.getAttribute("+JSON.stringify(key)+")??null");
  const val=s=>js(el(s)+"?.value");
  const checked=s=>js(el(s)+"?.checked");
  const visible=s=>js("Boolean("+el(s)+"?.getClientRects().length)");
  const has=s=>js("Boolean("+el(s)+")");
  async function until(expression, label=expression){
    for(let i=0;i<180;i++){
      if(await js("Boolean("+expression+")"))return;
      await sleep(30);
    }
    throw Error("Window state not reached: "+label);
  }
  const waitAttr=(s,k,v)=>until(el(s)+"?.getAttribute("+JSON.stringify(k)+")==="+JSON.stringify(String(v)),s+" "+k+"="+v);
  const focusIs=s=>until("document.activeElement==="+el(s),"focus "+s);
  const text=async s=>{await until(el(s)+"?.getClientRects().length",s);return js(el(s)+".innerText");};
  function key(keyCode,modifiers=[]){for(const type of ["keyDown","keyUp"])content.sendInputEvent({type,keyCode,modifiers});}
  async function ready(s){
    await revealWorkbenchControl(js,content,el(s));
    await until(el(s)+"?.getClientRects().length && !"+el(s)+".disabled",s);
    win.focus();content.focus();
  }
  async function focus(s){await ready(s);await js("void "+el(s)+".focus()");await focusIs(s);}
  async function press(s){await focus(s);key("Space");}
  async function click(s){
    await ready(s);
    const p=await js("(()=>{const e="+el(s)+";e.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});const r=e.getBoundingClientRect();"+
      "const x=Math.floor((Math.max(r.left,0)+Math.min(r.right,innerWidth))/2),y=Math.floor((Math.max(r.top,0)+Math.min(r.bottom,innerHeight))/2);return e.contains(document.elementFromPoint(x,y))?[x,y]:null})()");
    assert(p,"visible clickable control "+s);
    const [x,y]=p.map(coordinate=>Math.floor(coordinate*content.getZoomFactor()));
    content.sendInputEvent({type:"mouseMove",x,y});
    for(const type of ["mouseDown","mouseUp"])content.sendInputEvent({type,button:"left",x,y,clickCount:1});
  }
  async function closeAdapter(){
    await press("#close-adapter");
    // The workspace is inert until the overlay closes and restores focus.
    await until("!"+el("#adapter-panel")+" && !"+el("main")+".inert","adapter closed and workbench interactive");
    await focusIs(toolEntry);
  }
  async function named(label){
    await revealWorkbenchControl(js,content,all("button")+".find(b=>b.textContent.trim()==="+JSON.stringify(label)+")");
    const target="("+all("button")+".find(b=>b.getClientRects().length&&!b.disabled&&b.innerText.trim()==="+JSON.stringify(label)+"))";
    await until(target,"visible named button "+label);
    win.focus();content.focus();
    await js("void "+target+".focus()");
    await until("document.activeElement==="+target,"focused named button "+label);
    key("Space");
  }
  async function edit(s,v){
    await focus(s);
    // Select the real input text before sending native editing events. The hosted
    // Windows runner did not reliably route Ctrl+A immediately after focus.
    await js("void "+el(s)+".select()");
    await until(el(s)+".selectionStart===0 && "+el(s)+".selectionEnd==="+el(s)+".value.length",s+" selected input");
    if(v==="")key("Backspace");else await content.insertText(String(v));
    await until(el(s)+"?.value==="+JSON.stringify(String(v)),s+" draft");
  }
  async function choose(s,target){
    await focus(s);
    const delta=await js("(()=>{const e="+el(s)+";return Array.from(e.options).findIndex(o=>o.value==="+JSON.stringify(target)+")-e.selectedIndex})()");
    for(let i=0;i<Math.abs(delta);i++)key(delta<0?"Up":"Down");
    await until(el(s)+"?.value==="+JSON.stringify(target));
  }
  async function visibleFocus(s){
    await focusIs(s);
    const condition="document.activeElement==="+el(s)+" && (()=>{const e=document.activeElement,r=e.getBoundingClientRect();return e.matches(':focus-visible')&&r.bottom>0&&r.top<innerHeight&&r.right>0&&r.left<innerWidth})()";
    await until(condition,"visible keyboard focus: "+s);
    return js(condition);
  }
  async function tabTo(s){
    for(let i=0;i<250;i++){
      if(await js("document.activeElement==="+el(s))){assert(await visibleFocus(s),s);return;}
      await js("window.lastTabTarget=document.activeElement;void 0");
      key("Tab");
      await until("document.activeElement!==window.lastTabTarget","keyboard tab movement");
    }
    throw Error("Keyboard tab order missed "+s);
  }
  async function shot(name,s){
    await until(el(s)+"?.getClientRects().length",name);
    await js("void "+el(s)+".scrollIntoView({block:'center',inline:'nearest'})");
    await js("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))");
    const image=await content.capturePage();assert(!image.isEmpty());
    await fs.writeFile(path.join(folder,"p12-"+(restart?"restart-":"")+name+".png"),image.toPNG());
  }
  async function ax(s, role, re){
    const cdp=content.debugger;cdp.attach();
    try{
      const {root}=await cdp.sendCommand("DOM.getDocument",{depth:0});
      const {nodeId}=await cdp.sendCommand("DOM.querySelector",{nodeId:root.nodeId,selector:s});
      assert(nodeId>0);
      const {node}=await cdp.sendCommand("DOM.describeNode",{nodeId});
      const {nodes}=await cdp.sendCommand("Accessibility.getPartialAXTree",{backendNodeId:node.backendNodeId,fetchRelatives:false});
      const found=nodes.find(n=>n.backendDOMNodeId===node.backendNodeId);
      assert(found&&!found.ignored);
      const observed={name:found.name?.value,role:found.role?.value};
      assert.equal(observed.role,role);assert.match(observed.name,re);
      return observed;
    }finally{if(cdp.isAttached())cdp.detach();}
  }
  async function capture(base,k){
    const selector=amount(base,k),observed={value:await get(selector,"data-value"),text:await text(selector)};
    assert.match(observed.value??"",/^-?\d+$/);
    return {value:Number(observed.value),text:observed.text};
  }
  function check(observed,value,unit="B",signed=false){
    assert.equal(observed.value,value);
    const sign=value<0?"[-−]":signed&&value>0?"\\+":"";
    assert.match(observed.text,new RegExp("(?<![\\d,−+-])"+sign+regexEsc(format(value))+"\\s*"+unit+"\\b"));
  }
  async function startSequence(){
    // Activate from confirmed focus; OS scrolling and mouse hit-testing can race on hosted Windows.
    await press(action("sequence-example"));
    await until(el(row(7)));
    assert.equal(await get(action("transition-toggle"),"aria-expanded"),"false");
    assert(!await has(pane),"no capacity report before opening transition analysis");
    await press(action("transition-toggle"));
    await until(el(scratch)+" && "+el(unknown),"scratch controls mounted");
    assert.equal(await val(scratch),"");
    assert.equal(await checked(unknown),true);
    await press(scratchToggle);
    await waitAttr(mode("full"),"aria-pressed",true);
    assert.equal(await get(toggle,"aria-expanded"),"false");
    assert(!await has(viewFor()));
    await press(toggle);
    await waitAttr(toggle,"aria-expanded",true);
  }
  async function pick(i){await press(selected(i));await waitAttr(selected(i),"aria-pressed",true);}
  async function openLimits(base){
    const selector=base+" summary";
    if(await get(base+" details","open")===null)await click(selector);
    await until(el(base+" details")+".open",selector);
  }
  async function record(which,scope){
    const base=viewFor(which), r={title:await text(base+" > h6"),budget:{},cards:[]};
    for(const [k,v] of [["capacityBytes",8589934592],["reservedBytes",536870912],["otherBytes",0],["effectiveBytes",8053063680]]){
      r.budget[k]=await capture(base,k);check(r.budget[k],v);
    }
    for(const [i,order] of orders.entries()){
      const b=card(order,which);
      const [t,p,d,m,l,f]=vectors[scope][i];
      await openLimits(b);
      const actual={
        minimum:await capture(b,"minimumCapacityBytes"),peak:await capture(b,"pathBytes"),
        delta:await capture(b,"differenceBytes"),mib:await capture(b,"minimumCapacityMiB"),
        status:await get(b,"data-status"),text:await text(b+" > h6"),firstText:await text(first(b)),
        first:await get(first(b)+" [data-capacity-position]","data-capacity-position"),
        limits:await js(all(b+" [data-capacity-limit]")+".map(e=>({id:e.dataset.capacityLimit,text:e.innerText}))"),
      };
      check(actual.minimum,t);check(actual.peak,p);check(actual.delta,d,"B",true);check(actual.mib,m,"MiB");
      assert.equal(actual.status,d<0?"over-budget":"within-budget");assert.match(actual.text,visibleStatus[actual.status]);
      assert.equal(actual.first,f);
      if(f===null)assert.match(actual.firstText,/全程未超/);else assert.match(actual.firstText,/切换/);
      assert.deepEqual(actual.limits.map(x=>x.id),[l]);
      assert.match(actual.limits[0].text,l.startsWith("node")?/节点.*前反向/:/切换.*[\s\S]*步骤 2.*存活对象/);
      r.cards.push(actual);
    }
    return r;
  }
  async function replay(scope,order,allowScreenshot=true){
    const idx=orders.indexOf(order), b=card(order), q=verify(order);
    const button=b+" "+action("capacity-verify");
    await press(button);
    await focusIs(q+" h6");assert(await visibleFocus(q+" h6"));
    const boundary=[], [target,peak]=vectors[scope][idx];
    for(const [delta,status] of [[-1,"over-budget"],[0,"exact-budget"],[1,"within-budget"]]){
      const cell=q+" "+a("data-capacity-delta",delta);
      const actual={status:await get(cell,"data-status"),text:await text(cell),
        hypothetical:await capture(cell,"hypotheticalBytes"),margin:await capture(cell,"marginBytes"),peak:await capture(cell,"pathBytes"),
        first:await get(first(cell)+" [data-capacity-position]","data-capacity-position")};
      check(actual.hypothetical,target+delta);check(actual.margin,delta,"B",true);check(actual.peak,peak);
      assert.equal(actual.status,status);assert.match(actual.text,visibleStatus[status]);
      assert.equal(actual.first,delta!==-1?null:vectors[scope][idx][4]);
      boundary.push(actual);
    }
    if(scope==="local"&&idx===1&&allowScreenshot){
      await checkFit("oneByteReplay");
      await shot("boundary",q+" "+a("data-capacity-delta",0));
    }
    await tabTo(q+" "+action("capacity-return"));key("Space");
    await focusIs(button);assert(await visibleFocus(button));
    await until("!"+el(q),"verification cleared after return");
    assert(!await has(q));
    check(await capture(viewFor(),"capacityBytes"),8589934592);
    return boundary;
  }
  async function save(filename){
    dialog.showSaveDialog=async()=>({canceled:false,filePath:filename});
    await named("保存 / 另存为");
    for(let i=0;i<100;i++){
      try{return await fs.readFile(filename);}catch(error){if(error.code!=="ENOENT")throw error;}
      await sleep(40);
    }
    throw Error("Save did not produce "+filename);
  }

  const out={};
  console.log("P12_WINDOW_READY");
  // Only confirm known synthetic-fixture replacement; never inject finished panel state.
  dialog.showMessageBoxSync=()=>0;
  await js("void(window.confirm=()=>true)");
  assert(!await has(seq)&&!await has(pane)&&!await has("[data-capacity-verification]"),"fresh application state before resetting or loading an example");
  await click("#open-adapter");
  out.freshAdapter={ title:await text("#adapter-title"), sequenceMounted:await has(seq),
    capacityMounted:await has(pane), scratchMounted:await has(scratch), previewMounted:await has("[data-capacity-verification]") };
  assert.deepEqual([out.freshAdapter.sequenceMounted,out.freshAdapter.capacityMounted,out.freshAdapter.scratchMounted,out.freshAdapter.previewMounted],[false,false,false,false]);
  await closeAdapter();
  await named("新建");
  await click("#open-adapter");
  await startSequence();
  win.setContentSize(1040,760);content.setZoomFactor(1.25);
  assert.deepEqual(win.getContentSize(),[1040,760]);assert.equal(content.getZoomFactor(),1.25);
  const noWide="document.documentElement.scrollWidth<=document.documentElement.clientWidth+1 && (()=>{const p=document.querySelector('#adapter-panel');return p.scrollWidth<=p.clientWidth+1})()";
  await until(noWide,"no horizontal overflow");
  out.layout={window:win.getContentSize(),zoom:content.getZoomFactor(),noHorizontalOverflow:await js(noWide),scenarios:{}};
  const checkFit=async name=>{
    await until(noWide,"no horizontal overflow: "+name);
    out.layout.scenarios[name]=await js(noWide);
  };
  out.ax={toggle:await ax(toggle,"button",/需要多大显存/),full:await ax(mode("full"),"button",/完整路径/)};
  await press(action("transition-scratch-example"));
  await waitAttr(amount(card(orders[1]),"minimumCapacityBytes"),"data-value",8997314560);
  out.full=await record("current","full");
  await checkFit("fullExactBytes");
  console.log("P12_FULL_CAPTURED");
  out.fullReplay={};
  for(const order of orders)out.fullReplay[order]=await replay("full",order);
  await shot("full-path",viewFor()+" .ad-capacity-ledger");
  await pick(6);
  await focus(mode("full"));await tabTo(mode("adjacent"));key("Space");
  await waitAttr(mode("adjacent"),"aria-pressed",true);
  await waitAttr(amount(card(orders[1]),"minimumCapacityBytes"),"data-value",8628215808);
  out.local=await record("current","local");
  await checkFit("localExactBytes");
  console.log("P12_LOCAL_CAPTURED");
  out.localReplay={};
  for(const order of orders)out.localReplay[order]=await replay("local",order);
  await shot("local",viewFor()+" .ad-capacity-summary");
  const unit=seq+" "+field("unit");
  if(await has(unit)){
    for(const u of ["MiB","GiB","B"]){
      await choose(unit,u);
      check(await capture(card(orders[1]),"differenceBytes"),-38_281_216,"B",true);
      await waitAttr(mode("adjacent"),"aria-pressed",true);
    }
  }else throw Error("Sequence display unit is not accessible");

  await edit(scratch,214);
  await waitAttr(amount(card(orders[1]),"minimumCapacityBytes"),"data-value",8517066752);
  await openLimits(card(orders[1]));
  out.tied=await js(all(card(orders[1])+" [data-capacity-limit]")+".map(e=>[e.dataset.capacityLimit,e.innerText])");
  assert.deepEqual(out.tied.map(pair=>pair[0]),["transition:5:6","node:6"]);
  assert.match(out.tied[0][1],/切换 5 → 6/);assert.match(out.tied[1][1],/节点 6/);
  await checkFit("tiedLimits");
  await shot("ties",card(orders[1])+" details");
  await edit(scratch,320);
  await click(unknown);
  await waitAttr(card(orders[1]),"data-status","insufficient-evidence");
  await openLimits(card(orders[1]));
  const missing=card(orders[1])+" [data-capacity-missing]";
  console.log("P12_UNKNOWN_CAPTURE");
  out.unknown={bound:await capture(card(orders[1]),"capacityLowerBoundBytes"),missing:await text(missing),state:await get(card(orders[1]),"data-status")};
  check(out.unknown.bound,8_517_066_752);assert.match(out.unknown.missing,/切换 5 → 6.*切换暂存 S未知/);
  assert(!await has(card(orders[1])+" "+action("capacity-verify")));
  await checkFit("unknown");
  await shot("unknown",card(orders[1]));
  const boundButton=card(orders[1])+" "+action("capacity-inspect-bound"),boundPanel=verify(orders[1]);
  await press(boundButton);
  await waitAttr(boundPanel,"data-capacity-evidence","lower-bound");
  assert(await visibleFocus(boundPanel+" h6"));
  assert.match(await text(boundPanel+" > h6"),/下界证据/);
  out.lowerReplay=[];
  for(const delta of [-1,0,1]){
    const q=boundPanel+" "+a("data-capacity-delta",delta);
    const observed={status:await get(q,"data-status"),value:await capture(q,"hypotheticalBytes"),display:await text(q)};
    check(observed.value,8_517_066_752+delta);
    assert.equal(observed.status,delta===-1?"at-least-over-budget":"insufficient-evidence");
    if(delta===-1)check(await capture(q,"minimumExcessBytes"),1);else assert.match(observed.display,/精确预算差未知/);
    assert(!await has(amount(q,"marginBytes")));
    out.lowerReplay.push(observed);
  }
  await checkFit("lowerBoundReplay");
  await shot("unknown-boundary",boundPanel+" "+a("data-capacity-delta",0));
  await tabTo(boundPanel+" "+action("capacity-return"));key("Space");
  await focusIs(boundButton);
  await edit(field("sensitivityPreviewMiB"),320);
  await press(action("sensitivity-preview-mib"));
  await waitAttr(amount(card(orders[1],"hypothetical"),"minimumCapacityBytes"),"data-value",8628215808);
  out.hypothetical=await record("hypothetical","local");
  check(await capture(card(orders[1]),"capacityLowerBoundBytes"),8_517_066_752);
  await press(action("sensitivity-preview-close"));
  await until("!"+el(viewFor("hypothetical")));
  assert.equal(await checked(unknown),true);

  await press(action("transition-scratch-example"));
  await until(el(scratch)?.concat("?.value==='320' && !",el(unknown),"?.checked"),"320 MiB draft ready");
  await edit(scratch,271);
  // The input value changes before the calculated state commits. Traverse the
  // committed controls to avoid moving focus during the scratch update.
  await waitAttr("[data-sensitivity-current]","data-mib",271);
  await visibleFocus(scratch);
  await tabTo(mode("full"));
  key("Space");
  await waitAttr(mode("full"),"aria-pressed",true);
  const micro=row(1)+" "+field("microBatch"), microBefore=await val(micro);
  await edit(micro,"");
  const current= "[data-sensitivity-current]";
  await waitAttr(current,"data-input-state","known");
  await waitAttr(current,"data-mib",271);
  const inputObservation={text:await text(current),miB:await get(current,"data-mib"),state:await get(current,"data-input-state")};
  assert.match(inputObservation.text,/271 MiB/);
  await until(el(pane+" [data-capacity-invalid=sequence]")+" && !"+el(viewFor()),"invalid node clears complete-path capacity");
  assert(!await has(viewFor()));
  await checkFit("invalidNode");
  await press(mode("adjacent"));
  await until(el(viewFor()));
  const localObservation=await text(viewFor()+" .ad-capacity-summary");
  assert.match(localObservation,/原 5 → 6/);
  await press(mode("full"));
  await edit(micro,microBefore);
  await until(el(viewFor()));
  await edit(scratch,"");
  await waitAttr(current,"data-input-state","invalid");
  await until("!"+el(viewFor()),"invalid S clears current capacity");
  assert(!await has(viewFor()));
  const invalidObservation=await text(pane+" [data-capacity-invalid=scratch]");
  assert.match(invalidObservation,/草稿无效/);
  await checkFit("invalidScratch");
  await edit(field("sensitivityPreviewMiB"),320);
  await press(action("sensitivity-preview-mib"));
  const p=preview+" "+a("data-order","allocate-first")+" "+a("data-position","transition:6:7");
  await tabTo(p);key("Space");
  await waitAttr(selected(7),"aria-pressed",true);
  assert(await visibleFocus(selected(7)),"P11 fallback focus on selected visible row");
  assert(!await has(viewFor("hypothetical")),"old verification hidden after locating a new row");
  console.log("P12_PREREQUISITE_CAPTURE");
  out.prerequisite={inputObservation,localObservation,invalidObservation,
    focusedNodeVisible:await visibleFocus(selected(7)),focus:await ax(selected(7),"button",/选择节点 7/)};
  await shot("keyboard",selected(7));

  await edit(scratch,320);
  await waitAttr(amount(card(orders[1]),"minimumCapacityBytes"),"data-value",8997314560);
  await press(card(orders[1])+" "+action("capacity-verify"));
  await until(el(verify(orders[1])));
  await pick(6);
  assert(!await has(verify(orders[1])));
  await press(mode("adjacent"));
  const editOrder=card(orders[1]), verifyEdit=editOrder+" "+action("capacity-verify");
  await press(verifyEdit);await until(el(verify(orders[1])));
  await press(action("sequence-up"));
  await waitAttr(selected(5),"aria-pressed",true);
  assert(!await has(verify(orders[1])));
  await openLimits(editOrder);
  const moved={template:await text(viewFor()+" .ad-capacity-summary"),minimum:await capture(editOrder,"minimumCapacityBytes"),limit:await text(limit(editOrder,"transition:4:5"))};
  check(moved.minimum,8_628_215_808);assert.match(moved.limit,/切换 4 → 5/);
  await press(verifyEdit);await until(el(verify(orders[1])));
  await press(action("sequence-delete"));
  await until(all("[data-sequence-row]")+".length===6");
  assert(!await has(verify(orders[1])));
  const removed={template:await text(viewFor()+" .ad-capacity-summary"),minimum:await capture(editOrder,"minimumCapacityBytes")};
  check(removed.minimum,6_044_524_544);
  out.edits={moved,removed};
  await press(verifyEdit);await until(el(verify(orders[1])));
  await press(seq+" "+action("sequence-restore"));
  await press(action("sequence-confirm"));
  await until(all("[data-sequence-row]")+".length===1");
  await waitAttr(mode("full"),"aria-pressed",true);
  assert(!await has(verify(orders[1])));
  out.restored=await text(viewFor()+" .ad-capacity-summary");
  assert.match(out.restored,/完整路径/);
  out.edits.restored=await capture(editOrder,"minimumCapacityBytes");
  check(out.edits.restored,4_993_851_392);
  await press(seq+" "+action("sequence-example"));
  await press(action("sequence-confirm"));
  await until(all("[data-sequence-row]")+".length===7");
  await waitAttr(amount(card(orders[1]),"minimumCapacityBytes"),"data-value",8997314560);
  await click(unknown);
  await waitAttr(card(orders[1]),"data-status","at-least-over-budget");
  assert(!await has(verify(orders[1])));
  await press(toggle);
  await waitAttr(toggle,"aria-expanded",false);
  await until("!"+el(viewFor()),"closed capacity report");
  await press(action("sequence-return"));
  await focusIs(action("sequence-example"));
  await shot("returned","#adapter-title");
  await closeAdapter();

  if(!restart){
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[path.resolve("examples/phase2-migration/traced-ab-v2.llmlab")]});
    await named("打开");
    await until(all("button")+".some(b=>b.innerText.trim()==='恢复 B')");
    const unlock="main > header input[type=checkbox]";
    if(!await checked(unlock))await click(unlock);
    const baseline=await save(path.join(profile,"before.llmlab"));
    const project=()=>js(all("[data-testid=scenario-active],[data-testid=simulation-status],main small.message")+".map(e=>e.textContent)");
    const projectBefore=await project();
    const editor="[data-testid=config-editor]", draft=editor+" textarea";
    await js("void ("+el(editor)+".open=true)");
    await until(el(editor)+".open");
    await edit(draft,"capacity-unsaved");
    await js("void "+el(draft)+".setSelectionRange(1,6)");
    const pending=()=>js("(()=>{const t="+el(draft)+";return [t.value,t.selectionStart,t.selectionEnd,"+el(editor+" input")+".value,..."+all(editor+" .row button")+".slice(0,3).map(b=>b.disabled)]})()");
    const unsaved=await pending();
    assert.deepEqual(unsaved,["capacity-unsaved",1,6,"/config/deploy.json",false,true,true]);
    await click("#open-adapter");
    await edit(a("data-adapter-side","left")+" "+field("microBatch"),3);
    await edit(a("data-adapter-side","right")+" "+field("microBatch"),5);
    const drafts=()=>js(all("#adapter-panel input,#adapter-panel select")+".map(e=>[e.dataset.field,e.value,e.checked??null,e.disabled])");
    const before=await drafts();
    await startSequence();await pick(6);await press(mode("adjacent"));await press(action("transition-scratch-example"));
    await replay("local",orders[1],false);
    await press(action("sequence-return"));await focusIs(action("sequence-example"));
    assert.deepEqual(await drafts(),before);
    await closeAdapter();assert.deepEqual(await project(),projectBefore);
    assert.deepEqual(await pending(),unsaved);
    const after=await save(path.join(profile,"after.llmlab"));
    assert.deepEqual(after,baseline);
    await fs.writeFile(path.join(folder,"phase12-project-isolation.json"),JSON.stringify({
      originalBytes:baseline.length, afterBytes:after.length, sha256:createHash("sha256").update(after).digest("hex"),
      unsavedSelection:unsaved.slice(1,3),draftButtonsDisabled:unsaved.slice(4),comparedVisibleDraftControls:before.length, comparedWorkspaceLabels:projectBefore.length
    },null,2)+"\n");
  }

  // Leave real custom scratch, adjacent selection, and a byte preview active at shutdown.
  await click("#open-adapter");await startSequence();await pick(6);await press(mode("adjacent"));
  await click(unknown);await edit(scratch,271);
  await press(card(orders[1])+" "+action("capacity-verify"));
  await until(el(verify(orders[1])));
  await fs.writeFile(file,JSON.stringify(out,null,2)+"\n");
  if(restart)assert.deepEqual(await fs.readFile(file),await fs.readFile(path.join(folder,"phase12-results.json")));
  else{
    await fs.writeFile(path.join(profile,"phase12-marker.json"),JSON.stringify({checkout,pid:process.pid}));
    await fs.writeFile(pointer,JSON.stringify({profile,pid:process.pid}));
  }
  await fs.writeFile(path.join(folder,restart?"phase12-restart-process.json":"phase12-normal-process.json"),
    JSON.stringify({pid:process.pid,fromNormalProcess:restart?JSON.parse(readFileSync(pointer,"utf8")).pid:null,window:win.getContentSize(),zoom:content.getZoomFactor()},null,2)+"\n");
  win.destroy();
  console.log(restart?"PHASE12_RESTART_PASS":"PHASE12_DESKTOP_PASS");
}
const watchdog=setTimeout(()=>{console.error("Phase 12 desktop timeout");app.exit(1);},180000);
run().then(()=>{clearTimeout(watchdog);app.quit();},error=>{console.error(error);clearTimeout(watchdog);app.exit(1);});