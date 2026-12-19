const assert = require("node:assert/strict");
const { dialog, screen } = require("electron");
const path = require("node:path");
const { readFile } = require("node:fs/promises");

module.exports = async ({win,content,profile,js,el,all,until,get,val,text,key,focus,focusIs,named,edit,change,choose,visibleFocus,tabTo,shot,revision,save})=>{
  const raw={pid:process.pid,electron:process.versions.electron,platform:process.platform,viewports:[],focus:[]};
  const business=[];
  const phase20={business:[],raw:{pid:process.pid,electron:process.versions.electron,platform:process.platform,viewports:[],keyboard:[]}};
  const mode="[aria-label='对照视角']", tokenBudget="[aria-label='每步预算 T']";
  const newResult="[data-testid=prefill-result]", whole="[data-testid=prefill-whole]", chunk="[data-testid=prefill-chunked]";
  async function assertPanelLayout(selector) {
    const layout = await js(`(()=>{
      const panel=document.querySelector('${"[data-testid=request-scheduling]"}');
      const head=document.querySelector(${JSON.stringify(selector+" h3")});
      const clip=panel.getBoundingClientRect(), hr=head.getBoundingClientRect(), foot=document.querySelector('.foot').getBoundingClientRect();
      const view=document.querySelector('.layout').getBoundingClientRect(), css=[innerWidth,innerHeight];
      const point=Math.max(foot.top+3,Math.min(foot.bottom-3,(foot.top+foot.bottom)/2));
      const shellOwner=document.elementFromPoint(Math.min(innerWidth-4,foot.left+10),point);
      return {css,section:clip.toJSON(),header:hr.toJSON(),foot:foot.toJSON(),main:view.toJSON(),
        titlePosition:getComputedStyle(head).position,
        insideShell:!!shellOwner?.closest('.foot'),overlap:clip.bottom>foot.top+1||view.bottom>clip.top+1};
    })()`);
    assert.equal(layout.titlePosition,"static");
    assert.equal(layout.overlap,false,JSON.stringify(layout));
    assert.equal(layout.insideShell,true,JSON.stringify(layout));
    return layout;
  }
  const coverage="[data-testid=kv-coverage]", kvChunk="[data-testid=kv-chunked]";
  const phase21={business:[],raw:{pid:process.pid,viewports:[]}};
  const phase22={business:[],raw:{pid:process.pid,viewports:[],keyboard:[]}};
  const kvValues=async(selector=kvChunk)=>js(el(selector)+"&&Array.from(['reserved','written','touched','phase','done'],k=>"+el(selector)+".dataset[k])");
  async function kvKey(selector,value) {
    const target=selector+(value===1?":nth-of-type(2)":value===2?":nth-of-type(3)":"");
    await tabTo(target);
    key("Space");
  }
  async function coverageEvidence(index) {
    const current="[aria-label='逻辑步 t']";
    await edit(current,1); key("Return");
    await tabTo(coverage+" > summary"); key("Space");
    await kvKey(coverage+" .kv-controls > button",2);
    await check(kvChunk,"data-phase","release");
    await named("下一步");
    await check(newResult,"data-step",2);
    await check(kvChunk,"data-phase","start");
    assert.deepEqual((await kvValues()).slice(0,2),["17","8"]);
    await tabTo(coverage+" .kv-controls > button:last-child"); key("Space");
    await edit(current,2);
    key("Return");
    await check(newResult,"data-step",2);
    const fold=coverage+" > summary", stage=coverage+" .kv-controls > button";
    await tabTo(fold);
    key("Space");
    await check(kvChunk,"data-phase","start");
    const enter=await kvValues();
    assert.deepEqual(enter,["17","8","8","start","C"]);
    await kvKey(stage,1);
    await check(kvChunk,"data-phase","write");
    const write=await kvValues();
    assert.deepEqual(write,["17","11","11","write","C"]);
    await kvKey(stage,2);
    await check(kvChunk,"data-phase","release");
    await check(kvChunk+" .kv-cursor","data-kv-boundary",3);
    const release=await kvValues();
    assert.deepEqual(release,["15","10","10","release","C"]);
    await shot("coverage-"+index,kvChunk+" .kv-counts","p21-");
    await kvKey(kvChunk+" .kv-peaks > button",2);
    await check(newResult,"data-step",3);
    await check(kvChunk,"data-written",12);
    const peak=await kvValues();
    await tabTo(coverage+" .kv-controls > button:last-child");
    key("Space");
    await focusIs(fold);
    await tabTo(current);
    key("End");
    await edit(current,7);
    key("Return");
    await check(newResult,"data-step",7);
    const endpoint=await js(`(()=>{const row=[...${el(whole)}.querySelectorAll("tbody tr")].find(x=>x.cells[0].textContent==="C");
      const m=row.querySelector(".first-end-mark"),p=m.parentElement.getBoundingClientRect(),r=m.getBoundingClientRect(),style=getComputedStyle(m);
      return {first:row.cells[4].textContent,end:row.cells[5].textContent,inside:r.left>=p.left&&r.right<=p.right+1&&r.width>0,visible:style.visibility==="visible"&&style.display!=="none"};})()`);
    assert.deepEqual(endpoint,{first:"7",end:"7",inside:true,visible:true});
    await shot("endpoint-"+index,whole+" .first-end-mark","p21-");
    phase21.business.push({enter,write,release,peak,endpoint});
    phase21.raw.viewports.push({pid:process.pid,content:win.getContentBounds(),zoom:content.getZoomFactor(),layout:await assertPanelLayout(chunk)});
  }
  async function prefillEvidence(index) {
    await choose("[name=engine]","sglang");
    await edit("[name=parallel]",3);
    await edit("[name=sharedPrefixTokens]",0);
    await change("应用部署");
    const rev=await revision();
    await edit("[name=parallel]",2);
    await show();
    await until(el(panel+" [data-testid=schedule-draft]")+"?.textContent.includes('未应用')");
    await focus(panel+" > summary");
    await tabTo(mode);
    key("Tab",["shift"]);
    await until("document.activeElement?.textContent.trim()==='退出并清空实验'","reverse tab from mode");
    key("Tab");
    await focusIs(mode);
    key("Down");
    await until(el(mode)+".value==='prefill'","native arrow to prefill");
    await tabTo(tokenBudget);
    const keyboard=await js(`(()=>{
      const e=document.activeElement,r=e.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
      return {label:e.getAttribute("aria-label"),visible:e.matches(":focus-visible"),hit:hit===e,rect:r.toJSON()};
    })()`);
    assert.equal(keyboard.label,"每步预算 T");
    assert.equal(keyboard.visible,true);
    assert.equal(keyboard.hit,true,JSON.stringify(keyboard));
    phase20.raw.keyboard.push(keyboard);
    await named("载入三请求示例");
    assert.equal(await val(tokenBudget),"4");
    await named("比较调度");
    await check(whole,"data-last",7);
    await check(chunk,"data-last",5);
    assert.match(await text(panel+" [data-testid=schedule-source]"),/3 并发/);
    const steps=[];
    for (let t=0;t<=7;t++) {
      if(t>0)await named("下一步");
      await check(newResult,"data-step",t);
      const pair=await js("["+el(whole)+","+el(chunk)+"].map(node=>({"+
        "last:Number(node.dataset.last),peak:Number(node.dataset.peak),"+
        "allocation:JSON.parse(node.dataset.allocations),unused:node.dataset.unused??null,"+
        "rows:Array.from(node.querySelectorAll('tbody tr'),r=>[r.cells[0].textContent,...Array.from(r.cells).slice(2).map(c=>c.textContent)]),"+
        "events:Array.from(node.querySelectorAll('details[open] li'),e=>e.textContent)}))");
      steps.push(pair);
      if(t===1) {
        assert.match(await text(whole),/需要 4，本步还剩 3，差 1 Token/);
        assert.equal(pair[1].unused,"0");
        assert.deepEqual(pair[1].allocation,[{id:"A",input:0,decode:1},{id:"B",input:3,decode:0}]);
        await focus(chunk+" tbody tr:nth-child(2) button");
        key("Space");
        await until(el(whole+" [data-testid=prefill-selected]")+"?.textContent.includes('B ·')");
        await shot("view-"+index+"-t1",whole+" [data-testid=prefill-step-budget]","p20-");
      }
      if(t===2) {
        assert.equal(pair[1].unused,"1");
        assert.deepEqual(pair[1].allocation,[{id:"A",input:0,decode:1},{id:"B",input:1,decode:0},{id:"C",input:1,decode:0}]);
        await shot("view-"+index+"-t2",chunk+" [data-testid=prefill-step-budget]","p20-");
      }
    }
    assert.deepEqual(steps[2][1].rows,[["A","0","0","1","5"],["B","1","1","3","4"],["C","1","2","3","3"]]);
    assert.deepEqual(steps[2].map(row=>row.peak),[8000331776,8000626688]);
    const layout=await assertPanelLayout(chunk);
    const focusInfo=await js("(()=>{const el=document.activeElement,r=el.getBoundingClientRect();return {label:el.textContent||el.getAttribute('aria-label'),visible:el.matches(':focus-visible'),hit:document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===el,rect:r.toJSON()}})()");
    phase20.raw.keyboard.push({...focusInfo,stage:"at-end"});
    phase20.raw.viewports.push({outer:win.getBounds(),content:win.getContentBounds(),osScale:screen.getDisplayMatching(win.getBounds()).scaleFactor,pageZoom:content.getZoomFactor(),layout});
    await edit("[aria-label='逻辑步 t']",2);
    key("Return");
    await check(newResult,"data-step",2);
    await named("上个变化");
    await check(newResult,"data-step",1);
    await named("下个变化");
    await check(newResult,"data-step",2);
    await edit(tokenBudget,5);
    await until("!"+el(newResult));
    await named("比较调度");
    await check(whole,"data-last",5);
    await check(chunk,"data-last",5);
    await edit(tokenBudget,3);
    await named("比较调度");
    await check(chunk,"data-last",6);
    const unsupported=await text("[data-testid=prefill-whole-unavailable]");
    assert.match(unsupported,/最小可行 T = 4.*A 需要 4 Token.*B 需要 4 Token/s);
    if(index===2)await shot("whole-unavailable","[data-testid=prefill-whole-unavailable]","p20-");
    await edit(tokenBudget,4);
    await named("比较调度");
    await check(whole,"data-last",7);
    await check(chunk,"data-last",5);
    assert.equal(await revision(),rev);
    assert.equal(await val("[name=parallel]"),"2");
    assert.equal(await get("#deployment-ledger","data-gpu-allocated"),"0");
    await coverageEvidence(index);
    const saved=await save("prefill-"+index);
    assert(!saved.includes("prefill-budget-v1"));
    await named("退出并清空实验");
    await focusIs(panel+" > summary");
    phase20.business.push({steps,budget5:[5,5],budget3:{end:6,unsupported}});
  }

  async function reuseEvidence(index) {
    const summary=panel+" > summary", view="[aria-label='预填充比较对象']";
    const warm="[data-testid=prefill-warm]",cold="[data-testid=prefill-cold]", kv="[data-testid=kv-warm]";
    const sample="[data-testid=schedule-sample]", compareButton="[data-testid=schedule-compare]";
    const exit="[data-testid=schedule-exit]", next="[data-testid=schedule-next]";
    await edit("[name=sharedPrefixTokens]",384);
    await change("应用部署");
    await focus(summary);
    const revisionBefore=await revision();
    const keyboard=[];
    async function visit(selector) {
      await tabTo(selector);
      const evidence=await js(`(()=>{const e=document.activeElement,r=e.getBoundingClientRect();return {name:e.getAttribute("aria-label")??e.textContent.trim(),rect:r.toJSON(),viewport:[innerWidth,innerHeight],focused:e.matches(":focus-visible")}})()`);
      assert(evidence.focused&&evidence.rect.bottom>0&&evidence.rect.top<evidence.viewport[1],JSON.stringify(evidence));
      keyboard.push(evidence);
    }
    await focusIs(summary); // Previous workflow returns focus to the stable entry.
    key("Return");
    await until(el(panel)+".open");
    await visit(mode); key("Down"); await until(el(mode)+".value==='prefill'");
    await visit(view);
    key("Tab",["shift"]); await focusIs(tokenBudget);
    key("Tab"); await focusIs(view);
    key("Down"); await until(el(view)+".value==='reuse'");
    await visit(sample); key("Space");
    await until(el(prefix)+".value==='4'");
    await visit(compareButton); key("Space");
    try { await check(warm,"data-last",7); await check(cold,"data-last",10); }
    catch (error) { console.error("Phase22 comparison state",await js(`(()=>{const e=${el(panel)};return {attrs:{...e.dataset},alert:e.querySelector('[role=alert]')?.textContent,source:e.querySelector('[data-testid=schedule-source]')?.textContent,sides:[...e.querySelectorAll('[data-last]')].map(n=>[n.dataset.testid,n.dataset.last])}})()`)); throw error; }
    await check(warm,"data-hits",8);
    const fold=coverage+" > summary";
    await visit(fold); key("Space");
    await check(kv,"data-reserved",8);
    const captures=[];
    const collect=async(t)=>{
      await check(newResult,"data-step",t);
      const state=await js(`[${el(cold)},${el(warm)},${el(kv)}].map((e,i)=>i<2?[e.dataset.input,e.dataset.retained,JSON.parse(e.dataset.allocations)]:[e.dataset.reserved,e.dataset.written,e.dataset.touched])`);
      captures.push([t,state]);
      return state;
    };
    for(let t=1;t<=10;t++){
      await visit(next); key("Space");
      await check(newResult,"data-step",t);
      if([1,2,3,5,6,7,10].includes(t))await collect(t);
      if(t===3)await check(kv,"data-reserved",4);
      if(t===5)await check(kv,"data-written",4);
    }
    assert.deepEqual(captures.map(([t,s])=>[t,s[1][1],...s[2]]),[
      [1,"0","8","4","4"],[2,"4","8","6","6"],[3,"4","4","4","4"],
      [5,"4","12","4","4"],[6,"4","12","8","8"],[7,"0","0","0","0"],[10,"0","0","0","0"],
    ]);
    const b=warm+" tbody tr:nth-child(2) th button";
    await visit(b); key("Space");
    await visit(warm+" [data-testid=reuse-origin]"); key("Space");
    await check(newResult,"data-step",2);
    assert.match(await text(warm+" [data-testid=reuse-lookup]"),/从 A 在边界 2 发布的前缀复用 4/);
    await visit(warm+" [data-testid=reuse-return]"); key("Space");
    await check(newResult,"data-step",5);
    await check(b,"aria-pressed","true");
    const locate=panel+" [data-testid=schedule-locate-deployment]";
    const clockBefore=await get(panel,"data-clock"), observation=await get(panel,"data-observation");
    await visit(locate); key("Space");
    await focusIs("[name=engine]");
    assert.equal(await val("[name=sharedPrefixTokens]"),"384");
    await visit("#workbench-return-schedule"); key("Space");
    await focusIs(locate);
    await visit(summary); key("Return");
    await until("!"+el(panel)+".open");
    key("Return"); await until(el(panel)+".open");
    await check(panel,"data-clock",clockBefore);
    await check(panel,"data-observation",observation);
    await check(panel,"data-experiment-prefix",4);
    await check(b,"aria-pressed","true");
    await check(cold,"data-input",18);
    await check(warm,"data-input",10);
    assert.equal(await revision(),revisionBefore);
    await shot("hits-"+index,kv+" .kv-counts","p22-");
    await visit(exit); key("Space");
    await focusIs(summary);
    assert.equal(await revision(),revisionBefore);
    await until("!"+el(newResult));
    phase22.business.push({captures,revUnchanged:true,workbench:{formalPrefix:384,experimentPrefix:4,request:"B",clock:Number(clockBefore),observation,coldInput:18,warmInput:10,coldLast:10,warmLast:7}});
    phase22.raw.keyboard.push(keyboard.filter((_,i)=>i<8||i>=keyboard.length-3));
    phase22.raw.viewports.push({outer:win.getBounds(),content:win.getContentBounds(),osScale:screen.getDisplayMatching(win.getBounds()).scaleFactor,pageZoom:content.getZoomFactor(),css:keyboard[0].viewport});
  }
  const panel="[data-testid=request-scheduling]", result="[data-testid=scheduling-result]";
  const fixed="[data-testid=schedule-fixed]", continuous="[data-testid=schedule-continuous]";
  const prefix="[aria-label='实验公共前缀']";
  const check=async (selector,attr,value)=>{
    await until(el(selector)+"?.getAttribute("+JSON.stringify(attr)+")==="+JSON.stringify(String(value)),selector+" "+attr+" "+value);
    assert.equal(await get(selector,attr),String(value));
  };
  async function apply(engine) {
    await choose("[name=engine]",engine);
    const register='[data-register="'+engine+'"]';
    await named("定位登记操作系统");
    await until(el(register)+"?.getClientRects().length",engine+" registration");
    await focusIs(register);
    // Wait for the locator’s scheduled focus, not only for the registration
    // control to mount, before triggering the reverse keyboard path.
    await js("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
    await focusIs(register);
    await change("登记 "+engine);
    const back="#workbench-device button[data-return-framework]";
    await tabTo(back);
    let point, previous;
    for(let tries=0;tries<100;tries++){
      point=await js(`(()=>{const button=${el(back)};if(!button||button.disabled)return null;
        const r=button.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
        return button.contains(document.elementFromPoint(x,y))?[x,y]:null;})()`);
      if(point&&previous&&point.every((value,i)=>Math.abs(value-previous[i])<.25))break;
      previous=point;point=null;
      await new Promise(resolve=>setTimeout(resolve,35));
    }
    assert(point,"registered OS return is a stable pointer target");
    const [x,y]=point.map(value=>Math.round(value*content.getZoomFactor()));
    content.sendInputEvent({type:"mouseMove",x,y});
    for(const type of ["mouseDown","mouseUp"])content.sendInputEvent({type,button:"left",clickCount:1,x,y});
    await until(el("#workbench-deploy")+"&&!"+el("#workbench-deploy")+".hidden","returned to the deployment section");
    // The return action deliberately restores the engine's focus on the next frame.
    // Observe that contract before starting another keyboard interaction.
    await focusIs("[name=engine]");
    await choose("[name=model]","lab:moe-mla-4b");
    await edit("[name=context]",8192);
    await edit("[name=parallel]",2);
    await edit("[name=sharedPrefixTokens]",384);
    await change("应用部署");
  }
  async function show(){
    await focus(panel+" > summary");
    key("Space");
    await until(el(panel)+".open", "scheduling opens with the keyboard");
  }
  async function compare(a,b,w){
    await named("比较调度");
    await check(fixed,"data-last",a);
    await check(continuous,"data-last",b);
    await check(fixed,"data-wait",w);
  }
  async function readSides() {
    return js("["+el(fixed)+","+el(continuous)+"].map(n=>({"+
      "summary:n.querySelector('h3 + p').textContent,"+
      "table:Array.from(n.querySelectorAll('tbody tr'),r=>[r.dataset.status,...Array.from(r.cells,c=>c.textContent)]),"+
      "active:n.dataset.active.split(',').filter(Boolean),ended:n.dataset.finished,"+
      "bill:n.querySelector('[data-testid=schedule-bill]').textContent,"+
      "events:Array.from(n.querySelectorAll('details[open] li'),e=>e.textContent)}))");
  }
  async function timeline() {
    await named("回到开始");
    const steps=[];
    for(let t=0;t<=6;t++){
      if(t>0)await named("下一步");
      await check(result,"data-step",t);
      const [fixedState,continuousState]=await readSides();
      steps.push({t,fixed:fixedState,continuous:continuousState});
    }
    assert.match(steps[0].fixed.bill,/8,589,824,000 B/);
    assert.deepEqual(steps[1].fixed.active,["A"]);
    assert.deepEqual(steps[1].continuous.active,["A","C"]);
    assert(steps[1].fixed.events.some(x=>x.includes("完成并释放")));
    assert(steps[1].continuous.events.some(x=>x.includes("C 本步准入")));
    assert.equal(steps[5].continuous.events.length,0);
    assert(steps[6].fixed.events.some(x=>x.includes("局部占用 0 B")));
    return steps;
  }
  async function dragPane(handle, pane, axis, delta) {
    const rect=()=>js(`document.querySelector(${JSON.stringify(pane)}).getBoundingClientRect()[${JSON.stringify(axis==="x"?"width":"height")}]`);
    const before=await rect();
    const point=await js(`(()=>{const node=document.querySelector(${JSON.stringify(handle)});
      const r=node.getBoundingClientRect(),x=Math.round(r.left+r.width/2),y=Math.round(r.top+r.height/2);
      return {x,y,hit:document.elementFromPoint(x,y)===node};})()`);
    assert(point.hit,handle+": drag grip must receive native pointer input");
    const {x,y}=point, endX=x+(axis==="x"?delta:0),endY=y+(axis==="y"?delta:0);
    const mouse=(type,x,y,clickCount=1)=>content.sendInputEvent({type,x,y,button:"left",clickCount,modifiers:type==="mouseMove"?["leftButtonDown"]:[]});
    mouse("mouseDown",x,y);
    mouse("mouseMove",endX,endY);
    mouse("mouseUp",endX,endY);
    await until(`Math.abs(document.querySelector(${JSON.stringify(pane)}).getBoundingClientRect()[${JSON.stringify(axis==="x"?"width":"height")}]-${before})>=10`,handle+" native drag");
    const after=await rect();
    assert(after>before,handle+" should grow the selected panel");
    await focus(handle);
    key(axis==="x"?(delta>0?"Right":"Left"):(delta>0?"Down":"Up"));
    await until(`document.querySelector(${JSON.stringify(pane)}).getBoundingClientRect()[${JSON.stringify(axis==="x"?"width":"height")} ]>${after}`,handle+" keyboard drag");
    const resetPoint=await js(`(()=>{const r=${el(handle)}.getBoundingClientRect();return [Math.round(r.x+r.width/2),Math.round(r.y+r.height/2)]})()`);
    mouse("mouseDown",...resetPoint,1); mouse("mouseUp",...resetPoint,1);
    mouse("mouseDown",...resetPoint,2); mouse("mouseUp",...resetPoint,2);
    const property={"#device-palette":"--palette-user","#inspector":"--inspector-user","#workspace-shell":"--shell-user","#workspace-foot":"--foot-user","#scheduling-slot":"--scheduling-user"}[pane];
    await until(`!Array.from(document.querySelectorAll(".layout,.foot,main")).some(e=>e.style.getPropertyValue(${JSON.stringify(property)}))`,handle+" native double-click reset");
  }
  const startWidths=[[1380,900,1],[1040,760,1],[1040,760,1.25]];
  for(const [i,[width,height,zoom]] of startWidths.entries()){
    win.setSize(width,height);
    content.setZoomFactor(zoom);
    await named("参考实验");
    await until(el("[name=engine]")+"?.value==='llama.cpp'");
    await apply("sglang");
    const rev=await revision();
    if(i===0) {
      await dragPane(".split-palette","#device-palette","x",32);
      await dragPane(".split-inspector","#inspector","x",-32);
      await dragPane(".split-shell","#workspace-shell","x",32);
      await dragPane(".split-foot","#workspace-foot","y",-32);
      assert.equal(await revision(),rev);
    }
    const layout=await js("(()=>{const q=s=>document.querySelector(s).getBoundingClientRect();return [q('.layout').bottom,q('.scheduling-slot').top,q('.scheduling-slot').bottom,q('.foot').top,q('.foot').height]})()");
    assert(layout[0]<=layout[1]+1&&layout[2]<=layout[3]+1&&layout[4]>=125,JSON.stringify(layout));
    await show();
    if(i===0) {
      // Shrink first, since the responsive default may already be at its upper bound.
      await js(`document.querySelector("main").style.setProperty("--scheduling-user","190px")`);
      await dragPane(".split-scheduling","#scheduling-slot","y",-32);
      assert.equal(await revision(),rev);
    }
    await named("载入四请求示例");
    await compare(6,4,5);
    await check(continuous,"data-remaining",110592);
    await named("下一步");
    await check(result,"data-step",1);
    await check(fixed,"data-active","A");
    await check(continuous,"data-active","A,C");
    await check("[data-testid=schedule-step-delta]","data-remaining-delta",-287834112);
    const controls=all(continuous+" tr button")+".find(x=>x.textContent==='C')";
    await until(controls);
    await js("void "+controls+".setAttribute('data-p19-request','C')");
    await focus("[data-p19-request='C']");
    key("Space");
    await until(el(fixed+" [data-testid=schedule-selected]")+"?.textContent.includes('等待当前批次结束')");
    await named("上一步");
    await check(result,"data-step",0);
    await edit("[aria-label='逻辑步 t']",1);
    await named("跳转");
    await check(result,"data-step",1);
    await shot("view-"+i,result+" > h3");
    const focusEvidence=await js("(()=>{const e=document.activeElement,r=e.getBoundingClientRect();return {control:e.name||e.getAttribute('aria-label')||e.innerText,focusVisible:e.matches(':focus-visible'),rect:r.toJSON(),viewport:[innerWidth,innerHeight],scroll:[scrollX,scrollY]}})()");
    raw.focus.push(focusEvidence);
    raw.viewports.push({outer:win.getBounds(),content:win.getContentBounds(),osScale:screen.getDisplayMatching(win.getBounds()).scaleFactor,pageZoom:content.getZoomFactor(),css:focusEvidence.viewport});
    await assertPanelLayout(fixed);
    const baselineTimeline=await timeline();
    await edit(prefix,0);
    await until("!"+el(result),"invalidated by prefix");
    await compare(8,8,12);
    assert.match(await text("[data-testid=schedule-step-delta]"),/各请求准入、完成或拒绝均一致/);
    assert.match(await text(continuous),/14,045,184 B/);
    await edit(prefix,381);
    await compare(6,4,5);
    await check(continuous,"data-remaining",0);
    await edit("[aria-label='C 输入 Token']","1e3");
    await named("比较调度");
    assert.match(await text(panel+" [role=alert]"),/C/);
    await until("!"+el(result));
    await edit("[aria-label='C 输入 Token']",8191);
    await named("恢复部署前缀");
    await check(prefix,"aria-label","实验公共前缀");
    assert.equal(await val(prefix),"384");
    await compare(6,4,5);
    assert.equal(await revision(),rev);
    assert.equal(await get("#deployment-ledger","data-gpu-allocated"),"0");
    const data = await save("scheduling-"+i);
    assert(!data.includes("batch-scheduling-v1"));
    const filePath=path.join(profile,"scheduling-"+i+".llmlab");
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[filePath]});
    await named("打开");
    await until("!"+el(panel)+".open");
    await show();
    await until("!"+el(result));
    await named("载入四请求示例");
    await compare(6,4,5);
    await apply("vllm");
    await until("!"+el(result),"previous framework result invalidated");
    await named("重新读取部署");
    await edit(prefix,381);
    await compare(8,8,12);
    assert.match(await text(continuous),/479,232 B/);
    await edit(prefix,384);
    await compare(6,4,5);
    await named("到结束");
    await check(result,"data-step",6);
    await check(continuous,"data-finished","true");
    await named("退出并清空实验");
    await focusIs(panel+" > summary");
    await readFile(filePath);
    await prefillEvidence(i);
    await reuseEvidence(i);
    business.push({fixed:6,continuous:4,serial:8,vllm381Gap:479232,sharedRemaining:110592,gpuAllocated:0,timeline:baselineTimeline});
  }
  // Exercise the UI cap in the narrow, zoomed window with real input.
  await show();
  await named("重置实验");
  await edit(prefix,0);
  const editor=panel+" [aria-label='编辑请求表']";
  for(let i=1;i<=32;i++){
    await named("新增请求");
    await until(all(editor+" tbody tr")+".length==="+i,"request editor row "+i);
  }
  assert.equal(await js(all(panel+" button")+".find(b=>b.textContent==='新增请求').disabled"),true);
  await edit("[aria-label='F1 到达步']",4096);
  await edit("[aria-label='F1 输出 Token']",512);
  await named("比较调度");
  await check(fixed,"data-last",4608);
  await check(continuous,"data-last",4608);
  await named("到结束");
  await check(result,"data-step",4608);
  const tail=continuous+" tbody tr:last-child button";
  await focus(tail);
  assert(await visibleFocus(tail));
  key("Space");
  await until(el(continuous+" [data-testid=schedule-selected]")+"?.textContent.includes('F1 · 完成')");
  const cap=await js("["+el(fixed)+","+el(continuous)+"].map(n=>({rows:n.querySelectorAll('tbody tr').length,tail:Array.from(n.querySelector('tbody tr:last-child').cells,c=>c.textContent),summary:n.querySelector('h3 + p').textContent,finished:n.dataset.finished}))");
  for(const side of cap){
    assert.equal(side.rows,32);
    assert.deepEqual([side.tail[0],...side.tail.slice(2)],["F1","4096","4096","4608","0"]);
    assert.match(side.summary,/完成 32 · 拒绝 0 · 输出 543 Token/);
    assert.equal(side.finished,"true");
  }
  await shot("maximum-workload", tail);
  business.push({maximumWorkload:cap,end:4608});
  // Reuse the legacy 32 rows; compare a much longer interval without storing a row for every Token.
  await edit("[name=context]",16384);
  await edit("[name=parallel]",1);
  await change("应用部署");
  const refresh=all("button")+".find(e=>e.textContent.trim()==='重新读取部署'&&e.getClientRects().length)";
  const refreshPoint=await js("(()=>{const b="+refresh+";b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return b.contains(document.elementFromPoint(x,y))?{x,y}:null})()");
  assert(refreshPoint,"visible scheduling refresh at the edited deployment");
  const zoom=content.getZoomFactor(),x=Math.round(refreshPoint.x*zoom),y=Math.round(refreshPoint.y*zoom);
  content.sendInputEvent({type:"mouseMove",x,y});
  for(const type of ["mouseDown","mouseUp"])content.sendInputEvent({type,x,y,button:"left",clickCount:1});
  await until(el("[data-testid=schedule-source]")+"?.textContent.includes('16384 Token / 1 并发') && !"+el("[data-testid=schedule-compare]")+".disabled","updated scheduling source: 16384 tokens, concurrency 1").catch(async error=>{console.error(JSON.stringify(await js("({source:"+el("[data-testid=schedule-source]")+"?.textContent,problem:"+el("[data-testid=request-scheduling] [role=status]")+"?.textContent,context:"+el("[name=context]")+"?.value,parallel:"+el("[name=parallel]")+"?.value,applicationMessage:"+el(".message")+"?.textContent})")));throw error;});
  await choose(mode,"prefill");
  await edit(tokenBudget,1);
  const identities=await js(all(editor+" tbody th")+".map(x=>x.textContent)");
  assert.equal(identities.length,32);
  for(const id of identities){
    await edit("[aria-label='"+id+" 到达步']",4096);
    await edit("[aria-label='"+id+" 输入 Token']",8191);
    await edit("[aria-label='"+id+" 输出 Token']",512);
  }
  await named("比较调度");
  await check(chunk,"data-last",282560);
  assert.match(await text("[data-testid=prefill-whole-unavailable]"),/最小可行 T = 8191/);
  async function to(t){
    await edit("[aria-label='逻辑步 t']",t);
    key("Return");
    await check(newResult,"data-step",t);
  }
  await to(20481);
  const early=await get(chunk,"data-allocations");
  assert.match(early,/"id":"B".*"input":1/);
  await to(282049);
  const late=await get(chunk,"data-allocations");
  assert.match(late,/"id":"F1".*"decode":1/);
  await named("到结束");
  await check(newResult,"data-step",282560);
  const final=await text(chunk+" [data-testid=prefill-step-budget]");
  assert.match(final,/已结束/);
  await to(20481);
  assert.equal(await get(chunk,"data-allocations"),early);
  await shot("long-interval",chunk+" [data-testid=prefill-step-budget]","p20-");
  phase20.business.push({long:{rows:identities.length,firstJump:20481,lastFirst:282049,end:282560,early,late}});
  await tabTo(coverage+" > summary");
  key("Space");
  await check(kvChunk,"data-phase","start");
  await kvKey(kvChunk+" .kv-peaks > button",2);
  await check(newResult,"data-step",12797);
  await check(kvChunk,"data-written",8702);
  const peakLong=await kvValues();
  await to(282049);
  await check(kvChunk,"data-phase","start");
  await check(kvChunk,"data-written",8191);
  await kvKey(coverage+" .kv-controls > button",1);
  await check(kvChunk,"data-written",8192);
  await to(282560);
  await check(kvChunk,"data-written",0);
  await to(12797);
  await check(kvChunk,"data-phase","start");
  await kvKey(kvChunk+" .kv-peaks > button",2);
  await check(newResult,"data-step",12797);
  await check(kvChunk,"data-phase","write");
  await check(kvChunk,"data-written",8702);
  assert.deepEqual(await kvValues(),peakLong);
  await shot("long-peak",kvChunk+" .kv-counts","p21-");
  phase21.business.push({long:{at:12798,peak:peakLong,final:282560}});
  await choose("[aria-label='预填充比较对象']","reuse");
  await edit(prefix,4096);
  await named("比较调度");
  const warmLong="[data-testid=prefill-warm]";
  await check(warmLong,"data-end",155584);
  await check(warmLong,"data-hits",126976);
  await to(12287);
  await check(warmLong,"data-retained",4096);
  await to(155584);
  await check(warmLong,"data-retained",0);
  await to(12798);
  assert.match(await text(warmLong+" [data-testid=prefill-step-budget]"),/预填充 B 1/);
  phase22.business.push({longEnd:155584,firstHit:12798,retained:4096,hits:126976});
  const virtual=async(command)=>{
    const before=await revision();
    await focus("textarea.xterm-helper-textarea");
    for(const char of command) content.sendInputEvent({type:"char",keyCode:char});
    content.sendInputEvent({type:"keyDown",keyCode:"Enter"});
    content.sendInputEvent({type:"char",keyCode:"\r"});
    content.sendInputEvent({type:"keyUp",keyCode:"Enter"});
    await until(el(".diagnosis")+".dataset.revision!=="+JSON.stringify(before),"virtual fixture command");
  };
  await named("参考实验");
  await until(el("[name=engine]")+"?.value==='llama.cpp'","reference experiment applied");
  await apply("vllm");
  await edit("[name=sharedPrefixTokens]",0);
  await change("应用部署");
  await show();
  await choose(mode,"prefill");
  await named("载入三请求示例");
  for (const id of ["B","C"]) {
    await tabTo('[aria-label="删除 '+id+'"]');
    key("Space");
    await until("!"+el('[aria-label="删除 '+id+'"]'));
  }
  await edit("[aria-label='A 输入 Token']",16);
  await edit("[aria-label='A 输出 Token']",3);
  await edit(tokenBudget,16);
  await named("比较调度");
  await tabTo(coverage+" > summary");
  key("Space");
  await kvKey(coverage+" .kv-controls > button",1);
  await check(kvChunk,"data-touched",16);
  await check(kvChunk+" .kv-cursor","data-kv-boundary",1);
  const firstPage=await kvValues();
  await named("下一步");
  await check(newResult,"data-step",1);
  await check(kvChunk,"data-phase","start");
  await check(kvChunk,"data-touched",16);
  const pageNext=kvChunk+' button[data-kv-jump="next-page"]';
  await tabTo(pageNext);
  key("Space");
  await check(newResult,"data-step",1);
  await check(kvChunk,"data-touched",32);
  await check(kvChunk,"data-written",17);
  await check(kvChunk+" .kv-cursor","data-kv-boundary",2);
  const graph=await get(kvChunk+" .kv-line-touched","d");
  assert(!graph.includes(" L "), "A discrete KV page cannot be interpolated");
  const graphX=6+2/3*308;
  assert(graph.includes("H "+graphX+" V 10"),graph);
  assert.equal(await get(kvChunk+" .kv-cursor","d"),"M "+graphX+" 4 V 72");
  const secondPage=await kvValues();
  await shot("page-16-to-17",kvChunk+" .kv-counts","p21-");
  await choose("[aria-label='预填充比较对象']","reuse");
  await named("载入重复文档示例");
  await tabTo('[aria-label="删除 C"]'); key("Space");
  await until("!"+el('[aria-label="删除 C"]'));
  await edit(tokenBudget,8);
  await edit("[aria-label='A 输入 Token']",18);
  await edit("[aria-label='B 输入 Token']",18);
  const pageRuns=[];
  for(const [s,last,h,slots] of [[15,9,0,0],[16,7,16,16],[17,7,16,16]]) {
    await edit(prefix,s); await named("比较调度");
    await check(warmLong,"data-last",last); await check(warmLong,"data-hits",h);
    await to(4);
    await tabTo(coverage+" > summary"); key("Space");
    await check("[data-testid=kv-warm]","data-reserved",slots);
    pageRuns.push([s,last,h,slots]);
  }
  phase22.business.push({vllm:pageRuns});
  await shot("vllm-idle", "[data-testid=kv-warm] .kv-counts", "p22-");
  await named("参考实验");
  await until(el("[name=engine]")+"?.value==='llama.cpp'","reference experiment applied");
  await apply("sglang");
  await edit("[name=parallel]",3);
  await edit("[name=sharedPrefixTokens]",0);
  await change("应用部署");
  await virtual("fault add vram-pressure p21-budget gpu 589381632");
  await show();
  await choose(mode,"prefill");
  await named("载入三请求示例");
  await named("比较调度");
  await to(2);
  await tabTo(coverage+" > summary");
  key("Space");
  assert.match(await text(panel+" [data-testid=schedule-source]"),/8,000,552,960 B/);
  assert.match(await text(kvChunk+" [data-testid=kv-shortage]"),/C.*8 槽.*15 槽.*2 槽.*73,728 B/);
  const exactBudget=await kvValues();
  await virtual("fault disable p21-budget");
  await virtual("fault add vram-pressure p21-minus gpu 589381633");
  await named("重新读取部署");
  await named("比较调度");
  await to(1);
  await tabTo(coverage+" > summary");
  key("Space");
  assert.match(await text(panel+" [data-testid=schedule-source]"),/8,000,552,959 B/);
  assert.match(await text(kvChunk+" [data-testid=kv-shortage]"),/B.*差 1 B/);
  phase21.business.push({firstPage,secondPage,exactBudget,minusOne:await kvValues()});
  await virtual("fault disable p21-minus");
  await edit("[name=parallel]",2); await change("应用部署");
  await virtual("fault add vram-pressure p22-budget gpu 589492224");
  await named("重新读取部署");
  await choose("[aria-label='预填充比较对象']","reuse");
  await named("载入重复文档示例"); await named("比较调度");
  await check(warmLong,"data-last",7);
  await to(5);
  await tabTo(coverage+" > summary"); key("Space");
  await check("[data-testid=kv-warm]","data-reserved",12);
  assert.match(await text(panel+" [data-testid=schedule-source]"),/8,000,442,368 B/);
  await edit("[aria-label='每步预算 T']",2);
  await named("比较调度");
  await to(5);
  const warmWait=await text(warmLong+" > ul");
  assert.match(warmWait,/C.*本步预算用完.*尚未查找前缀/);
  assert.doesNotMatch(warmWait,/需要|差.*Token/);
  await tabTo(warmLong+" tbody tr:nth-child(3) th button"); key("Space");
  await to(6);
  assert.match(await text(warmLong+" [data-testid=reuse-lookup]"),/首次获配 t = 6.*复用 4 个位置.*仍需处理 2/);
  phase22.business.push({budgetWaitAt:5,lookupAt:6,waitExcludesWork:true});
  await edit("[aria-label='每步预算 T']",4);
  await virtual("fault disable p22-budget");
  await virtual("fault add vram-pressure p22-minus gpu 589492225");
  await named("重新读取部署"); await named("比较调度");
  await check(warmLong,"data-last",9);
  await to(5);
  await tabTo(coverage+" > summary"); key("Space");
  assert.match(await text("[data-testid=kv-warm] [data-testid=kv-shortage]"),/C.*差 1 B/);
  await to(7);
  await check("[data-testid=kv-warm]","data-written",4);
  await shot("minus-one", "[data-testid=kv-warm] .kv-counts", "p22-");
  phase22.business.push({budget:8000442368,below:8000442367,exactEnd:7,belowEnd:9,delayedHit:7});
  await named("参考实验");
  await until(el("[name=engine]")+"?.value==='llama.cpp'","reference experiment applied");
  await apply("sglang");
  await change("引擎");
  await change("模型");
  await show();
  const bindings=[];
  for(const field of ["engineDeviceId","modelDeviceId"]) {
    const selector="[name="+field+"]";
    const previous=await val(selector), rev=await revision();
    const values=await js("Array.from("+el(selector)+".options,o=>o.value)");
    const alternative=values.find(value=>value&&value!==previous);
    assert(alternative,"second real virtual device for "+field);
    await choose(selector,alternative);
    await until(el(panel+" [data-testid=schedule-draft]"));
    await named("重新读取部署");
    assert.equal(await val(selector),alternative);
    assert.equal(await revision(),rev);
    assert.match(await text(panel+" [data-testid=schedule-source]"),/SGLang.*2 并发/);
    await choose(selector,previous);
    await until("!"+el(panel+" [data-testid=schedule-draft]"));
    bindings.push(field);
  }
  phase21.business.push({bindings});
  return {business,raw,phase20,phase21,phase22};
};
