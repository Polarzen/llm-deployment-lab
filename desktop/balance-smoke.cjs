const assert=require("node:assert/strict");
const fs=require("node:fs/promises");
const {mkdtempSync}=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {app,screen}=require("electron");
const {start}=require("./main.cjs");
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const query=s=>"document.querySelector("+JSON.stringify(s)+")";
const panel=query('[data-testid="balance-panel"]');
const test=id=>panel+"?.querySelector("+JSON.stringify('[data-testid="balance-'+id+'"]')+")";
const editor=id=>panel+"?.querySelector("+JSON.stringify('[data-testid="expert-'+id+'"]')+")";
const visible=c=>"Boolean(("+c+")?.checkVisibility({contentVisibilityAuto:true}))";
const real=process.argv.includes("--real-scale");
const out=path.resolve("dist/desktop-smoke");
async function main(){
  assert.equal(process.platform,"win32");
  app.setPath("userData",mkdtempSync(path.join(os.tmpdir(),"p36-balance-")));
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
  await fs.mkdir(out,{recursive:true});
  const evidence={sha:process.env.P36_SHA||process.env.GITHUB_SHA||null,mode:real?"real-system-scale":"unattended",pid:process.pid,platform:process.platform,os:os.release(),electron:process.versions.electron,windows:[],cases:{}};
  let wc;
  async function shot(name){await fs.writeFile(path.join(out,"p36-"+(real?"real-":"")+name+".png"),(await wc.capturePage()).toPNG());}
  try{
    if(real)assert(evidence.sha,"Set P36_SHA matching tested commit");
    const win=await start({offline:true});wc=win.webContents;wc.debugger.attach("1.3");
    const js=x=>wc.executeJavaScript(x);
    const cdp=(method,params)=>wc.debugger.sendCommand(method,params);
    async function wait(expression,label,limit=20000){
      const until=Date.now()+limit;
      while(Date.now()<until){if(await js(expression))return;await delay(40);}
      throw Error(label+"\n"+await js(panel+"?.innerText.slice(-2500)??document.body.innerText.slice(-1000)"));
    }
    async function click(control,label=control){
      await wait(visible(control)+"&&!"+control+".disabled",label);
      const coordinate=await js("(()=>{const el="+control+";el.scrollIntoView({block:'center',inline:'nearest'});const r=el.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return el.contains(document.elementFromPoint(x,y))?{x,y}:null})()");
      assert(coordinate,label+" unobscured");
      for(const type of ["mousePressed","mouseReleased"])await cdp("Input.dispatchMouseEvent",{type,...coordinate,button:"left",clickCount:1});
    }
    async function select(control,value){
      await wait(visible(control),"select "+value);
      await js("(()=>{const e="+control+";e.scrollIntoView({block:'center'});Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,"+JSON.stringify(value)+");e.dispatchEvent(new Event('change',{bubbles:true}));})()");
      await wait(control+".value==="+JSON.stringify(value),"selected "+value);
    }
    async function fill(control,value){
      await click(control);
      await wait("document.activeElement===("+control+")","focused");
      await cdp("Input.dispatchKeyEvent",{type:"rawKeyDown",key:"a",code:"KeyA",modifiers:2,windowsVirtualKeyCode:65});
      await cdp("Input.dispatchKeyEvent",{type:"keyUp",key:"a",code:"KeyA",modifiers:2,windowsVirtualKeyCode:65});
      await cdp("Input.insertText",{text:String(value)});
      await wait(control+".value==="+JSON.stringify(String(value)),"filled "+value);
    }
    // Read computed colors from actual Electron DOM, not CSS source or screenshots alone.
    async function auditTheme(label,root=panel){
      const result=await js("("+(()=>{
        const scope=document.querySelector('[data-testid="__THEME_SCOPE__"]');
        const rgba=value=>{const m=value.match(/[0-9.]+/g);return m?m.map(Number):[0,0,0,0];};
        const luminance=rgb=>rgb.slice(0,3).map(x=>{x/=255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4;}).reduce((a,v,i)=>a+v*[.2126,.7152,.0722][i],0);
        const opaque=el=>{for(let node=el;node;node=node.parentElement){const c=rgba(getComputedStyle(node).backgroundColor);if(c.length===3||c[3]>.99)return c;}return [15,24,36];};
        const visible=el=>el.getClientRects().length>0&&el.checkVisibility({visibilityProperty:true,contentVisibilityAuto:true});
        const elements=[scope,...scope.querySelectorAll('section,article,header,dialog,th,td,button,input,select,textarea,label,summary,p,h2,h3,pre,.tp-shell,.tp-nav,.tp-history,.expert-card,.expert-section')].filter(visible);
        const violations=[];let checked=0, minContrast=Infinity,maxSurface=0;
        for(const el of elements){const css=getComputedStyle(el),bg=opaque(el),lum=luminance(bg);maxSurface=Math.max(maxSurface,lum);
          if(lum>.2)violations.push({tag:el.tagName,text:(el.innerText||el.value||'').slice(0,50),reason:'light surface',background:css.backgroundColor});
          const hasText=Array.from(el.childNodes).some(n=>n.nodeType===Node.TEXT_NODE&&n.textContent.trim())||el.matches('button,input:not([type="checkbox"]),select,textarea');
          if(hasText&&!el.matches(':disabled')&&css.opacity==='1'){const fg=luminance(rgba(css.color)),ratio=(Math.max(lum,fg)+.05)/(Math.min(lum,fg)+.05);checked++;minContrast=Math.min(minContrast,ratio);if(ratio<4.5)violations.push({tag:el.tagName,text:(el.innerText||el.value||'').slice(0,50),reason:'low contrast',contrast:ratio,color:css.color,background:bg});}
        }
        return {scheme:getComputedStyle(scope).colorScheme,checked,surfaces:elements.length,minContrast,maxSurface,violations:violations.slice(0,16)};
      }).toString().replace('__THEME_SCOPE__',root===panel?'balance-panel':'expert-panel')+")()");
      assert.equal(result.scheme,"dark",label);assert(result.checked>0&&result.surfaces>0,label);assert.deepEqual(result.violations,[],label+" "+JSON.stringify(result));
      evidence.theme??={};evidence.theme[label]=result;
    }
    async function choose(id){
      await click(test("view-editor"));await select(test("example"),id);await click(test("example-preview"));
      await click(test("confirm"),"confirm example "+id);await wait(test("status")+".innerText.includes("+JSON.stringify(id)+")","loaded "+id);
    }
    async function run(expected){
      await click(test("run"));await wait(visible(test("summary")),"four columns",120000);
      const values=await js("Array.from("+test("summary")+".querySelectorAll('tbody tr'),row=>row.cells[4].innerText)");
      assert.deepEqual(values.map(v=>v==="受阻"?null:Number(v.replaceAll(",",""))),expected);
      return values;
    }
    async function jump(step){await fill(test("step"),step);await click(test("jump"));await wait(test("observation")+".innerText.includes("+JSON.stringify(step.toLocaleString("en-US"))+")","jump "+step);}
    async function resize(width,height,zoom){
      let requested=[width,height];const tolerance=real?2:0;
      for(let n=0;n<4;n++){win.setSize(...requested);await delay(125);const actual=win.getSize();if(actual.every((v,i)=>Math.abs(v-[width,height][i])<=tolerance))break;requested=requested.map((v,i)=>v+[width,height][i]-actual[i]);}
      wc.setZoomFactor(zoom);await delay(150);
      const bounds=win.getBounds(), actual=win.getSize(), pixels=screen.dipToScreenRect(win,bounds), scale=screen.getDisplayMatching(bounds).scaleFactor;
      const dpr=await js("devicePixelRatio"),overflow=await js("document.documentElement.scrollWidth>document.documentElement.clientWidth");
      evidence.windows.push({targetDip:[width,height],actualDip:actual,pixels,displayScale:scale,pageZoom:wc.getZoomFactor(),dpr,rootOverflow:overflow,forced:app.commandLine.hasSwitch("force-device-scale-factor")});
      assert(actual.every((v,i)=>Math.abs(v-[width,height][i])<=tolerance));assert.equal(overflow,false);
      if(real){assert.equal(scale,1.25);assert.equal(dpr,1.25);assert.equal(app.commandLine.hasSwitch("force-device-scale-factor"),false);}
      else assert.equal(dpr,zoom);
    }
    await click(query('[aria-controls="workbench-tools"]'),"experiment tools");
    await click(query('[data-testid="toggle-expert"]'),"expert");
    await click(query('[data-testid="expert-balance-mode"]'),"balance mode");
    await wait(visible(panel),"balance visible");
    if(real) await resize(1040,760,1);
    await auditTheme("empty editor");
    await click(test("from-current"));await auditTheme("confirmation dialog");await click(test("cancel"),"cancel current EP source preview");
    await click(test("from-current"));await click(test("confirm"),"copy current EP");
    await choose("LB02");
    await auditTheme("populated editor");
    await click(editor("card-0-down"),"preview logical rank exchange");
    assert.match(await js(test("confirm")+".closest('dialog').innerText"),/R0/);
    await click(test("cancel"),"cancel exchange");
    await click(editor("card-0-down"));await click(test("confirm"));
    await choose("LB02");
    await fill(test("budget"),"0x2");await click(test("run"));await wait(panel+".querySelector('[role=alert]')?.innerText.includes('十进制')","illegal budget rejected");
    await fill(test("budget"),"1");
    await wait(panel+".innerText.includes('手动表冲突')","lower budget preserves conflicting draft");
    await select(test("expert-choice"),"1");await click(test("copy-1"));
    evidence.cases.LB02one=await run([1536,1088,992,992]);
    await choose("LB02");
    evidence.cases.LB02=await run([1536,576,896,896]);
    await select(test("column"),"manual-balanced");await jump(4);
    const decisions=await js(test("decisions")+".innerText");
    assert.match(decisions,/C\/1\/1\/2/);assert.match(decisions,/4000/);
    assert.equal(await js(test("matrix")+".querySelectorAll('tbody tr').length"),2);
    await auditTheme("four column results");
    await shot("lb02-candidates");
    await choose("LB04");await select(test("plan-step"),"3");
    assert.match(await js(test("plan-detail")+".innerText"),/"expert":0/);
    await click(test("copy-auto"));await click(test("cancel"));
    await click(test("copy-auto"));await click(test("confirm"));
    evidence.cases.LB04=await run([1536,704,672,672]);
    await choose("LB05");
    await click(test("sample-heat"));await click(test("cancel"));
    evidence.cases.LB05old=await run([1536,1536,1536,1536]);
    await click(test("view-editor"));await click(test("sample-heat"));await click(test("confirm"));
    evidence.cases.LB05new=await run([1536,1536,1536,896]);
    await choose("LB06");
    const node=editor("node-N1")+".querySelector('summary')";
    if(!await js(node+".parentElement.open"))await click(node);
    const pressure=editor("node-N1-gpu-0-pressure-balance-pressure-gpu-0");
    const oldPressure=Number(await js(pressure+".value"));assert.equal(oldPressure,8589934592-6401163263);
    evidence.cases.LB06before=await run([1536,864,1184,1184]);
    await click(test("view-editor"));await fill(pressure,oldPressure-1);
    evidence.cases.LB06after=await run([1536,576,896,896]);
    await choose("LB07");evidence.cases.LB07=await run([null,288,288,288]);
    await choose("LB09-table");evidence.cases.LB09=await run([1056,1152,1152,1152]);
    await select(test("column"),"manual-local");await jump(13);
    assert.match(await js(test("packets")+".innerText"),/B\/1\/1\/2/);
    await shot("lb09-direction");
    await choose("LB12");evidence.cases.LB12=await run([17180381184,12885364736,12885364736,12885364736]);await jump(4294967296);await shot("long-clock");
    await choose("LB12-candidates");evidence.cases.LB12candidates=await run([4608,4608,4608,4608]);await select(test("column"),"manual-balanced");await click(test("locate"));assert.match(await js(test("decisions")+".innerText"),/R7 u=/);await shot("eight-candidates");
    await choose("LB12-grid");
    const sizes=real?[[1040,760,1]]:[[1380,900,1],[1040,760,1],[1040,760,1.25],[960,680,1]];
    for(const [width,height,zoom] of sizes){
      await resize(width,height,zoom);
      assert.equal(await js(panel+".querySelectorAll('[data-testid^=balance-heat-]').length"),64);
      await select(test("expert-choice"),"63");
      await wait(visible(test("copy-0")),"last expert and Rank 0");
      await js(test("heat-63")+".scrollIntoView({block:'center',inline:'nearest'})");await wait(visible(test("heat-63")),"last heat field");
      await shot("grid-"+width+"-"+height+"-"+zoom);
    }
    await click(test("run"));await click(test("stop"),"cancel maximum comparison");await wait(test("status")+".innerText.includes('已取消')","cancelled");
    await click(test("run"));await wait(visible(test("summary")),"grid comparison",120000);
    const actual=await js("Array.from("+test("summary")+".querySelectorAll('tbody tr'),r=>Number(r.cells[4].innerText.replaceAll(',','')))");
    assert.deepEqual(actual,[79872,79872,86016,79872]);evidence.cases.LB12grid=actual;
    await select(test("column"),"manual-balanced");await click(test("locate"));
    await wait(test("matrix")+".querySelectorAll('tbody tr').length===8","eight rank matrix");
    assert.equal(await js(test("matrix")+".querySelector('tbody tr').cells.length"),9);
    await shot("grid-result");
    await click(test("record"));await click(test("confirm"));await click(test("verify"));await click(test("stop"),"cancel independent replay");await wait(test("status")+".innerText.includes('已取消')","cancel replay");
    assert.equal(await js(panel+".querySelectorAll('[data-testid=balance-verify]').length"),1);
    await auditTheme("archived history");await shot("history-dark");
    await click(test("expert-mode"));await wait(visible(query('[data-testid="expert-panel"]')),"legacy expert mode visible");
    await auditTheme("legacy expert",query('[data-testid="expert-panel"]'));await shot("legacy-expert-dark");
    evidence.pass=true;console.log("Phase 36 balance Windows smoke PASS");
  }catch(e){evidence.error=e.stack??String(e);if(wc)await shot("failure").catch(()=>{});throw e;}
  finally{await fs.writeFile(path.join(out,"p36-"+(real?"real-":"windows-")+process.pid+".json"),JSON.stringify(evidence,null,2));}
}
main().then(()=>app.exit(0),e=>{console.error(e);app.exit(1);});
