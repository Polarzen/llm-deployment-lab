// Explicit Windows production-entry fixture run. The native file pickers are not mocked.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { spawn, execFile } = require("node:child_process");
const { promisify } = require("node:util");
const exec = promisify(execFile);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const scheduling = process.argv.includes("--scheduling");
const repairing = process.argv.includes("--repair-options");
const workbench = process.argv.includes("--workbench");
const reproduction = process.argv.includes("--reproduction");
const nativeKeyboard=process.argv.includes("--p28-keyboard");
const multiScheduling=nativeKeyboard||process.argv.includes("--multi-gpu-scheduling");
const p29Keyboard=process.argv.includes("--p29-keyboard")||process.argv.includes("--p29-manual-ime");
const multiSweep=p29Keyboard||process.argv.includes("--multi-gpu-sweep");
const routingProduction=process.argv.includes("--routing")||process.argv.includes("--p30-manual-ime");
const clusterProduction=process.argv.includes("--cluster")||process.argv.includes("--p31-manual-ime");
const pipelineProduction=process.argv.includes("--pipeline")||process.argv.includes("--p32-manual-ime");
const tensorProduction=process.argv.includes("--tensor")||process.argv.includes("--p33-manual-ime");
const hybridProduction=process.argv.includes("--hybrid")||process.argv.includes("--p34-manual-ime");
const rebalanceManual=process.argv.includes("--p37-manual-ime");
const rebalanceProduction=rebalanceManual||process.argv.includes("--rebalance");
const balanceProduction=process.argv.includes("--balance")||process.argv.includes("--p36-manual-ime");
const expertProduction=rebalanceProduction||balanceProduction||process.argv.includes("--expert")||process.argv.includes("--p35-manual-ime");
const sharding = expertProduction||hybridProduction||tensorProduction||pipelineProduction||clusterProduction||routingProduction||multiSweep||multiScheduling||process.argv.includes("--gpu-sharding");

async function main() {
  assert.equal(process.platform, "win32");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), repairing ? "llmlab-p24-production-" : scheduling ? "llmlab-p19-production-" : "llmlab-p18-production-"));
  const out = path.join("dist", "desktop-smoke");
  await fs.mkdir(out, { recursive: true });
  const file = path.join(dir, repairing ? "repair-production.llmlab" : scheduling ? "scheduling-production.llmlab" : "prefix-production.llmlab");
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  const applicationLog=[];
  const launchDesktop = () => {
    const child=spawn("cmd.exe", ["/d", "/c", 'npm.cmd run desktop -- --user-data-dir="'+dir+'" --remote-debugging-port='+port],
      { stdio:reproduction?["ignore","pipe","pipe"]:"ignore", windowsHide:true });
    for(const stream of [child.stdout,child.stderr]){
      stream?.on("data",chunk=>{applicationLog.push(String(chunk));if(applicationLog.length>100)applicationLog.shift();});
    }
    return child;
  };
  let launch = launchDesktop();
  const deadline=setTimeout(()=>{console.error('Production validation timed out');process.exitCode=1;launch.kill();socket?.close();},rebalanceManual?480000:sharding?310000:reproduction?210000:90000);
  let socket, pid, productionProbe;
  try {
    async function wait(test, label) {
      for (let i=0;i<120;i++) {
        const value = await test();
        if(value) return value;
        await delay(100);
      }
      throw new Error("Production window did not reach "+label);
    }
    // A native save can still hold a Windows file handle when the picker
    // returns. Retry transient reads without weakening the content assertions.
    const readNativeSave = async (target, label) => {
      const result = await wait(async () => {
        try {
          return { bytes: await fs.readFile(target, "utf8") };
        } catch (error) {
          if (error.code === "ENOENT" || error.code === "EBUSY") return null;
          throw error;
        }
      }, label);
      return result.bytes;
    };
    let seq=0;
    const calls=new Map(), confirmations=[], engineeringPaths=[];
    let allowRecordDeletion=false;
    async function connect(){
      const url = await wait(async()=> {
        try { const targets=await (await fetch("http://127.0.0.1:"+port+"/json/list")).json();return targets.find(x=>x.type==="page"&&x.url.startsWith("file:"))?.webSocketDebuggerUrl; }catch{return null;}
      },"local production page");
      console.log('Production target connected');
      const {stdout}=await exec("powershell.exe",["-NoProfile","-Command","(Get-NetTCPConnection -LocalPort "+port+" -State Listen | Select-Object -First 1).OwningProcess"]);
      pid=Number(stdout.trim());assert(pid>0);
      socket=new WebSocket(url);
      await new Promise((resolve,reject)=>{socket.addEventListener("open",resolve,{once:true});socket.addEventListener("error",reject,{once:true});});
      socket.addEventListener("message",({data})=>{
        const m=JSON.parse(data), cb=calls.get(m.id);
        if(sharding&&m.method==='Runtime.exceptionThrown')
          console.error("Phase 27 renderer exception",m.params.exceptionDetails.exception?.description??m.params.exceptionDetails.text);
        if(m.method==='Page.javascriptDialogOpening'){
          const accepted=m.params.type==='confirm'&&(m.params.message==='加载参考实验并替换当前工作区？'||((scheduling||workbench)&&m.params.message==='新建实验并替换当前工作区？')||
            ((pipelineProduction||tensorProduction||hybridProduction||expertProduction)&&m.params.message.startsWith('打开工程并替换当前工作区？'))|| (clusterProduction&&(m.params.message.startsWith("替换本次集群草稿？")||m.params.message.startsWith("复制节点 ")))|| (reproduction&&(m.params.message.startsWith("从冻结的 A 恢复 B？")||(allowRecordDeletion&&m.params.message.startsWith("删除实验「")))));
          confirmations.push({message:m.params.message,accepted});
          void cdp('Page.handleJavaScriptDialog',{accept:accepted}).catch(()=>{});
        }
        if(cb){calls.delete(m.id);m.error?cb[1](new Error(m.error.message)):cb[0](m.result);}
      });
      socket.addEventListener('close',()=>{for(const [,reject] of calls.values())reject(new Error('Production DevTools connection closed'));calls.clear();});
      await cdp('Page.enable');
      if(sharding)await cdp('Runtime.enable');
    }
    function cdp(method,params={}){return new Promise((resolve,reject)=>{const id=++seq;const timeout=setTimeout(()=>{calls.delete(id);reject(new Error('Timed out: '+method));},6000);calls.set(id,[(r)=>{clearTimeout(timeout);resolve(r)},(e)=>{clearTimeout(timeout);reject(e)}]);socket.send(JSON.stringify({id,method,params}));});}
    async function js(expression){const r=await cdp("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description??expression);return r.result.value;}
    productionProbe=js;
    async function reveal(expression) {
      const id=await js("("+expression+")?.closest('[hidden].workbench-popup,[hidden][data-workbench-section]')?.id??null");
      if(!id)return false;
      const toggle=JSON.stringify('[aria-controls="'+id+'"]');
      const point=await js("(()=>{const e=document.querySelector("+toggle+");const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()");
      for(const type of ["mousePressed","mouseReleased"])await cdp("Input.dispatchMouseEvent",{type,...point,button:"left",clickCount:1});
      await wait(()=>js("!document.getElementById("+JSON.stringify(id)+").hidden"),"show "+id);
      return true;
    }
    async function button(label) {
      const revealed=await reveal('Array.from(document.querySelectorAll("button")).find(e=>e.textContent.trim()==='+JSON.stringify(label)+')');
      const node='Array.from(document.querySelectorAll("button")).find(e=>!e.disabled&&e.getClientRects().length&&e.innerText.trim()==='+JSON.stringify(label)+')';
      await wait(()=>js('Boolean('+node+')'),label);
      if(!workbench&&!((reproduction||sharding)&&["打开","保存 / 另存为","参考实验"].includes(label))){await js('void ('+node+').click()');return;}
      const point=await js("(()=>{const b="+node+";b.scrollIntoView({block:'nearest',inline:'nearest'});const r=b.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;return b.contains(document.elementFromPoint(x,y))?{x,y}:null})()");
      assert(point,"visible native pointer target: "+label);
      for(const type of ["mousePressed","mouseReleased"])await cdp("Input.dispatchMouseEvent",{type,...point,button:"left",clickCount:1});
      if(["打开","保存 / 另存为","参考实验"].includes(label))engineeringPaths.push({label,method:"pointer",activationCount:revealed?2:1,selections:revealed?["工程",label]:[label]});
    }
    async function engineeringKey(label) {
      // Bring the production page forward after a native file modal or restart.
      await cdp("Page.bringToFront");
      // A closed Win32 picker can leave the WebContents temporarily inactive
      // on a hosted desktop. Route CDP keyboard input to this test page; this
      // changes no element focus, visibility, or application/renderer state.
      await cdp("Emulation.setFocusEmulationEnabled",{enabled:true});
      await js("(()=>{window.__p25KeyEvents=[];if(window.__p25KeyProbe)return;window.__p25KeyProbe=true;for(const name of ['keydown','keyup','click'])document.addEventListener(name,e=>{if(!window.__p25KeyEvents)return;const t=e.target;window.__p25KeyEvents.push([name,e.key,t?.id||t?.getAttribute?.('aria-controls')||t?.tagName,document.hasFocus()]);if(window.__p25KeyEvents.length>20)window.__p25KeyEvents.shift();},true)})()");
      const focus=[];
      const sendKey=async (name,code)=>{
        const key=name==="Space"?" ":name;
        const event={key,code:name,windowsVirtualKeyCode:code,nativeVirtualKeyCode:code};
        await cdp("Input.dispatchKeyEvent",{type:"rawKeyDown",...event});
        const text=name==="Space"?" ":name==="Enter"?"\r":"";
        if(text)await cdp("Input.dispatchKeyEvent",{type:"char",...event,text,unmodifiedText:text});
        await cdp("Input.dispatchKeyEvent",{type:"keyUp",...event});
      };
      async function navigate(expression,activation="Space"){
        for(let i=0;i<160;i++){
          const target=await js("(()=>{const a=document.activeElement;return {reached:a==="+expression+",label:a?.id||a?.name||a?.getAttribute('aria-label')||a?.innerText?.trim()?.slice(0,40)||a?.tagName};})()");
          focus.push(target.label);
          if(target.reached){
            await wait(()=>js("document.hasFocus()&&document.activeElement==="+expression),"focused control before "+activation+" for "+label);
            await sendKey(activation,activation==="Enter"?13:32);return;
          }
          await sendKey("Tab",9);
        }
        throw new Error("Cannot reach engineering command by keyboard: "+label);
      }
      const menu="document.querySelector('[aria-controls=workbench-files]')";
      let count=1;
      if(await js("document.getElementById('workbench-files').hidden")){
        await navigate(menu,"Enter");
        try{await wait(()=>js("!document.getElementById('workbench-files').hidden"),"file menu by keyboard");}
        catch(error){console.error(JSON.stringify({label,focus,actual:await js("({focused:document.hasFocus(),active:document.activeElement?.outerHTML?.slice(0,200),expanded:document.querySelector('[aria-controls=workbench-files]')?.getAttribute('aria-expanded'),events:window.__p25KeyEvents})")}));throw error;}
        count++;
      }
      const item="Array.from(document.querySelectorAll('#workbench-files button')).find(e=>!e.disabled&&e.getClientRects().length&&e.textContent.trim()==="+JSON.stringify(label)+")";
      // Do not await the renderer after the final Space: it may be stopped by a native modal.
      await navigate(item);
      engineeringPaths.push({label,method:"keyboard",activationCount:count,focus});
    }
    async function input(name,value) {
      const q=JSON.stringify("[name="+name+"]"), v=JSON.stringify(String(value));
      await reveal("document.querySelector("+q+")");
      await js('(()=>{const e=document.querySelector('+q+');const C=e instanceof HTMLSelectElement?HTMLSelectElement:HTMLInputElement;Object.getOwnPropertyDescriptor(C.prototype,"value").set.call(e,'+v+');e.dispatchEvent(new Event(C===HTMLSelectElement?"change":"input",{bubbles:true}));})()');
      await wait(()=>js('document.querySelector('+q+').value==='+v),name+":"+value);
    }
    const summary='document.querySelector("[data-testid=shared-prefix-summary]")';
    const status='document.querySelector("#outcome")';
    async function row(s,n,margin,label){
      await wait(()=>js(summary+'?.dataset.prefix==='+JSON.stringify(String(s))+' && '+summary+'.dataset.slots==='+JSON.stringify(String(n))),"physical slots");
      assert.equal(await js(summary+'.dataset.margin'),String(margin));
      await button("应用部署");await button("Run");
      return await wait(()=>js('(()=>{const x='+status+'?.innerText;return x&&x.includes('+JSON.stringify(label)+')?x:null})()'),label);
    }
    async function shot(label, selector, prefix){
      if(selector){await reveal("document.querySelector("+JSON.stringify(selector)+")");await js('document.querySelector('+JSON.stringify(selector)+')?.scrollIntoView({block:"center"})');}
      const image=await cdp("Page.captureScreenshot",{format:"png"});
      await fs.writeFile(path.join(out,(prefix??(scheduling?"p19-production-":"p18-production-"))+label+".png"),Buffer.from(image.data,"base64"));
    }
    async function dialog(label,target=file,cancel=false,keyboard=false,whileOpen,selector){
      // A native modal may stop the renderer while the browser remains responsive.
      const activation=typeof selector==="function"?selector():selector?js("void ("+selector+").click()"):keyboard?engineeringKey(label):button(label);
      const script=await fs.readFile(path.resolve("desktop/prefix-production-dialog.ps1"),"utf8");
      const command="& {\n"+script+"\n} -Owner "+pid+" -File '"+target.replaceAll("'","''")+"'"+(["保存 / 另存为","另存多卡计划","导出多卡 JSON 报告","导出多卡 Markdown 报告","另存 json","另存 md"].includes(label)?" -Saving":"")+(cancel?" -Cancel":"");
      try {
        const select=async()=>{
          if(whileOpen){
            await wait(()=>js("document.querySelector('[aria-controls=workbench-files]')?.getAttribute('aria-busy')==='true'"),
              "native file read pending");
            await whileOpen();
          }
          return exec("powershell.exe",["-NoProfile","-EncodedCommand",Buffer.from(command,"utf16le").toString("base64")],{timeout:16000});
        };
        const [, status] = await Promise.all([activation,select()]);
        console.log(label, status.stdout.trim());
        if(workbench||sharding)await wait(()=>js("document.querySelector('[aria-controls=workbench-files]')?.getAttribute('aria-busy')==='false'"),"file operation finished: "+label);
      } catch(e) {
        console.log(JSON.stringify({label,pid,nativeError:[e.stdout,e.stderr,e.signal,e.code,e.message?.split(' -EncodedCommand')[0]].filter(Boolean).join(' ').slice(0,3500),renderer:await js('document.querySelector(".message")?.innerText').catch(()=>null)}));
        throw new Error(label+' native dialog failed');
      }
    }
    await connect();
    console.log('Production input path started');
    if(!nativeKeyboard&&!hybridProduction&&!expertProduction)await button("参考实验");
    if(sharding){
      const status = async value => wait(()=>js("document.querySelector('[data-testid=simulation-status]')?.textContent==="+JSON.stringify(value)),value);
      const count = async () => js("[...document.querySelectorAll('.react-flow__node')].filter(n=>n.querySelector('[data-role=gpu]')).length");
      const active = (title) => "Array.from(document.querySelectorAll('button')).find(e=>!e.disabled&&e.textContent.trim()==="+JSON.stringify(title)+")";
      async function key(name, modifiers = 0) {
        const codes={Space:32,Enter:13,Tab:9,Escape:27,KeyA:65,ArrowDown:40,ArrowUp:38,ArrowLeft:37,ArrowRight:39};
        const digit=/^[0-9]$/.test(name);
        const n=digit?name.charCodeAt(0):codes[name], k=name==="Space"?" ":name==="KeyA"?"a":name;
        const event={key:k,code:digit?"Digit"+name:name,modifiers,windowsVirtualKeyCode:n,nativeVirtualKeyCode:n};
        await cdp("Input.dispatchKeyEvent",{type:"rawKeyDown",...event});
        if(name==="Space"||name==="Enter"||digit){
          const text=digit?name:name==="Space"?" ":"\r";
          await cdp("Input.dispatchKeyEvent",{type:"char",...event,text,unmodifiedText:text});
        }
        await cdp("Input.dispatchKeyEvent",{type:"keyUp",...event});
      }
      const focusKeyboard = async (expr) => {
        await cdp("Page.bringToFront");
        await cdp("Emulation.setFocusEmulationEnabled",{enabled:true});
        await wait(()=>js("Boolean("+expr+")"),"control: "+expr);
        await reveal(expr);
        await js('(()=>{const e='+expr+';e.scrollIntoView({block:"center"});e.focus()})()');
        await wait(()=>js("document.hasFocus() && document.activeElement===("+expr+")"),"focused "+expr);
      };
      const keyboard=async(expr,name="Enter")=>{await focusKeyboard(expr);await key(name);};
      const selectCard = async id=>{
        const selector='#gpu-sharding fieldset label[title='+JSON.stringify(id)+'] input';
        const checkbox='document.querySelector('+JSON.stringify(selector)+')';
        await wait(()=>js(checkbox+'?.disabled===false'),"connected and eligible GPU "+id);
        await keyboard(checkbox,"Space");
        await wait(()=>js(checkbox+'?.checked===true'),"checked GPU "+id);
      };
      const row = (i)=>'document.querySelectorAll("#gpu-sharding [data-shard-device] input")['+i+']';
      const layer = async (i,n)=> {
        await focusKeyboard(row(i));await key("KeyA",2);
        for(const digit of String(n))await key(digit);
        await wait(()=>js("Number(JSON.parse(document.querySelector('[name=gpuPlacement]').value).shards["+i+"].layers)==="+n),"typed layer count committed in draft "+n);
        assert.equal(await js('('+row(i)+').value'),String(n));
      };
      const results = (title) => js("Array.from(document.querySelectorAll("+JSON.stringify(".gpu-card-ledger[aria-label="+JSON.stringify(title)+"] summary")+")).map(e=>e.textContent)");
      const cards = () => js("[...document.querySelectorAll('.react-flow__node')].filter(n=>n.querySelector('[data-role=gpu]')).map(n=>n.dataset.id)");
      const newCard=async()=>{
        const before=await cards();
        await button("GPU");
        const id=await wait(async()=> (await cards()).find(id=>!before.includes(id)),"new GPU identity");
        await wait(()=>js("document.querySelector('#located')?.dataset.selected==="+JSON.stringify(id)),"new GPU selected");
        await input("sourceNode","host");await input("targetNode",id);await button("连接设备");
        await wait(()=>js("Array.from(document.querySelectorAll('[data-edge-id]')).some(e=>e.dataset.from==='host'&&e.dataset.to==="+JSON.stringify(id)+"&&e.dataset.relation==='CONTAINS')"),"host connected to "+id);
        return id;
      };
      async function selectDevice(id){
        const node='document.querySelector('+JSON.stringify('.react-flow__node[data-id='+JSON.stringify(id)+']')+')';
        await wait(()=>js('Boolean('+node+')'),"visible topology device "+id);
        await keyboard(node);
        await wait(()=>js("document.querySelector('#located')?.dataset.selected==="+JSON.stringify(id)), "selected "+id);
      }
      const configured=async()=>{
        const wire=await js("document.querySelector('[name=gpuPlacement]').value");
        if(wire)assert(JSON.parse(wire).shards.every(row=>Number.isSafeInteger(row.layers)&&row.layers>0));
        await keyboard(active("应用部署"));
        await wait(()=>js("document.querySelector('.workbench-applied')?.dataset.gpuPlacement==="+JSON.stringify(wire)+" && !document.querySelector('.workbench-applied button.warn')"),
          "explicit deployment configuration applied");
      };
      const stop=async()=>{await button("Stop");await status("idle");};
      const run=async value=>{await button("Run");await status(value);return results("本轮逐卡检查与实际新增");};
      const gpuAllocated=()=>js("document.querySelector('#deployment-ledger').dataset.gpuAllocated");
      if(p29Keyboard){await require("./p29-keyboard.cjs")({js,button,dialog,status,wait,shot,dir,out,pid,cdp,key});return;}
      if(expertProduction||hybridProduction||tensorProduction||pipelineProduction||routingProduction||clusterProduction){
        const restart=async()=>{const previous=pid;await cdp("Browser.close").catch(error=>{if(error.message!=="Production DevTools connection closed")throw error;});await wait(()=>{try{process.kill(previous,0);return false;}catch(error){if(error.code==="ESRCH")return true;throw error;}},"first production process exited");launch=launchDesktop();pid=undefined;await connect();assert.notEqual(previous,pid);};
        await require(rebalanceProduction?"./rebalance-production.cjs":balanceProduction?"./balance-production.cjs":expertProduction?"./expert-production.cjs":hybridProduction?"./hybrid-production.cjs":tensorProduction?"./tensor-production.cjs":pipelineProduction?"./p32-production.cjs":clusterProduction?"./p31-production.cjs":"./p30-production.cjs")({js,button,dialog,status,wait,shot,dir,out,readNativeSave,restart,getPid:()=>pid,cdp,key});return;
      }
      if(multiSweep){
        const restart=async()=>{const previous=pid;await cdp("Browser.close").catch(error=>{if(error.message!=="Production DevTools connection closed")throw error;});await wait(()=>{try{process.kill(previous,0);return false;}catch(error){if(error.code==="ESRCH")return true;throw error;}},"first production process exited");launch=launchDesktop();pid=undefined;await connect();assert.notEqual(previous,pid);};
        await require("./p29-production.cjs")({js,button,dialog,status,wait,shot,dir,out,readNativeSave,restart,getPid:()=>pid});return;
      }
      if(nativeKeyboard){
        await require("./p28-keyboard.cjs")({pid,js,cdp,key,dialog,wait,shot,status,dir,out,engineeringPaths});
        return;
      }
      if(multiScheduling){
        const source=path.resolve("dist/phase28/mixed.llmlab");
        await dialog("打开",source);await status("idle");
        await button("已保存实验");
        await wait(()=>js("document.querySelector('[data-testid=schedule-records]')?.innerText.includes('双卡基准')"),"mixed v9");
        await button("重新读取部署");await button("载入四请求示例");await button("比较调度");
        const current="[data-testid=scheduling-cards]";
        const field=async(label,value)=>js("(()=>{const e=document.querySelector('[aria-label="+label+"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,"+JSON.stringify(value)+");e.dispatchEvent(new Event('input',{bubbles:true}));})()");
        const results=[];
        for(const [prefix,last] of [[384,4],[380,8],[381,4]]){
          if(prefix!==384){await field("实验公共前缀",String(prefix));await button("比较调度");}
          await wait(()=>js("document.querySelector('[data-testid=schedule-continuous]')?.dataset.last==='"+last+"'"),"Q02 "+prefix);
          if(prefix===380)await keyboard("document.querySelector('[data-testid=schedule-continuous] tbody tr:nth-child(2) button')","Space");
          const actual=await js("[...document.querySelectorAll('[data-testid=scheduling-cards] tr[data-device]')].map(e=>({...e.dataset}))");
          if(prefix===380)assert.equal(actual[3].trialMargin,"-18432");
          assert.equal(actual.length,4);
          assert.equal(Number(actual[1].required),prefix===380?4150994944:prefix===381?4294967296:4294912000);
          results.push({prefix,last,actual});
          await shot("batch-"+prefix,current,"p28-");
        }
        await button("保存实验");await field("实验名称","双卡批次");await button("收录到工程");
        await wait(()=>js("document.querySelector('[data-testid=schedule-records]')?.innerText.includes('双卡批次')"),"collected");
        assert(await js("document.querySelector('[data-testid=scheduling-file-version]').textContent.includes('v9')"));
        await dialog("保存 / 另存为",file,true);
        assert.equal(await fs.stat(file).then(()=>true,()=>false),false);
        await dialog("保存 / 另存为",file);
        const bytes=await readNativeSave(file,"mixed v9 saved");
        const saved=JSON.parse(bytes);
        assert.equal(saved.schemaVersion,9);assert.equal(saved.scheduling.records.length,6);
        const prior=pid;
        await cdp("Browser.close").catch(error=>{if(error.message!=="Production DevTools connection closed")throw error;});
        await wait(()=>{try{process.kill(prior,0);return false;}catch(error){if(error.code==="ESRCH")return true;throw error;}},"first process exited");
        launch=launchDesktop();pid=undefined;await connect();assert.notEqual(prior,pid);
        await dialog("打开",file);await status("idle");await button("已保存实验");
        await wait(()=>js("[...document.querySelectorAll('[data-testid=schedule-records] li')].filter(e=>e.innerText.includes('未复核')).length===6"),"unreviewed");
        const reviews=[];
        for(const [name,last] of [["单卡历史",7],["双卡恰满",7],["双卡少一字节",9],["写入后",5],["双卡批次",4]]){
          await button(name);await button("按原条件复算");
          await wait(()=>js("document.querySelector('[data-testid=schedule-record-review]')?.innerText.includes('已复核一致')"),name);
          const pair=await js("[...document.querySelectorAll('[data-testid=schedule-record-review] .schedule-side')].map(e=>Number(e.dataset.last))");
          assert.equal(pair[1],last);if(name==="单卡历史")assert.equal(pair[0],10);
          if(name==="写入后")assert(await js("Boolean(document.querySelector('[data-testid=schedule-record-review] [data-device=g1][data-written=\"202752\"]'))"));
          reviews.push({name,pair});await shot(name,"[data-testid=schedule-record-review]","p28-");
        }
        await button("载入到当前场景");await button("取消替换");await button("载入到当前场景");await button("确认载入");await button("比较调度");
        assert.equal(await gpuAllocated(),"0");
        assert.equal(await fs.readFile(file,"utf8"),bytes);
        const invalid=path.join(dir,"invalid-v9.llmlab");
        const broken=JSON.parse(bytes);
        broken.scheduling.records[1].record.source.sharding.pools[1].deviceId="gpu";
        await fs.writeFile(invalid,JSON.stringify(broken));
        await dialog("打开",invalid);
        assert(await js("document.querySelector('[data-testid=schedule-records]')?.innerText.includes('双卡批次')"));
        assert.equal(await fs.readFile(file,"utf8"),bytes);
        // The second desktop must save a new record without overwriting its input.
        const rerunName="交接复跑";
        const pair=await js("[...document.querySelectorAll('.schedule-side')].filter(e=>!e.closest('[data-testid=schedule-record-review]')).map(e=>Number(e.dataset.last))");
        assert.deepEqual(pair,[6,4]);
        await js("[...document.querySelectorAll('[data-testid=schedule-continuous] tbody tr:nth-child(2) button')].find(e=>!e.closest('[data-testid=schedule-record-review]')).click()");
        await js("[...document.querySelectorAll('[data-testid=scheduling-cards] > button:nth-of-type(2)')].find(e=>!e.closest('[data-testid=schedule-record-review]')).click()");
        await button("保存实验");await field("实验名称",rerunName);await button("收录到工程");
        await wait(()=>js("document.querySelector('[data-testid=schedule-records]').innerText.includes('交接复跑')"),"second collection");
        const copy=path.join(dir,"rerun.llmlab");
        await dialog("保存 / 另存为",copy);
        const copyBytes=await readNativeSave(copy,"second native save");
        const reread=JSON.parse(copyBytes);
        assert.equal(reread.schemaVersion,9);
        assert.deepEqual(reread.a,saved.a);
        assert.equal(reread.scheduling.records.length,7);
        assert.deepEqual(reread.scheduling.records.slice(0,6),saved.scheduling.records);
        const row=reread.scheduling.records.at(-1).record;
        const original=saved.scheduling.records.at(-1).record;
        assert.equal(row.name,rerunName);
        assert.deepEqual(row.checkpoint,{deviceId:"g1",side:"right",requestId:"B",step:0});
        for(const key of ["source","input","expected"])assert.deepEqual(row[key],original[key]);
        assert.equal(await fs.readFile(file,"utf8"),bytes);
        await dialog("打开",copy);await status("idle");await button("已保存实验");
        await button(rerunName);await button("按原条件复算");
        await wait(()=>js("document.querySelector('[data-testid=schedule-record-review]')?.innerText.includes('已复核一致')"),"second save replay");
        const replay=await js("[...document.querySelectorAll('[data-testid=schedule-record-review] .schedule-side')].map(e=>Number(e.dataset.last))");
        assert.deepEqual(replay,pair);
        assert.equal(await gpuAllocated(),"0");
        const digest=s=>require("node:crypto").createHash("sha256").update(s).digest("hex");
        await fs.writeFile(path.join(out,"p28-handoff.json"),JSON.stringify({
          sha:process.env.P28_SHA||process.env.GITHUB_SHA,prior,pid,firstExited:true,unreviewed:6,reviews,
          originalSha256:digest(bytes),nativeCopySha256:digest(copyBytes),originalUnchanged:true,
          schema:reread.schemaVersion,count:7,name:row.name,checkpoint:row.checkpoint,pair,replay,
          sceneAndPreviousRecordsUnchanged:true,sourceInputExpectedEqual:true,idle:true,gpuAllocated:0
        },null,2));
        await fs.writeFile(path.join(out,"p28-native.json"),JSON.stringify({prior,pid,results,reviews,cancelledSave:true,invalidProtected:true,size:Buffer.byteLength(bytes),engineeringPaths},null,2));
        await fs.writeFile(path.join(out,"p28-native.llmlab"),bytes);
        // A fixed batch is still running at t=1, so B has no left-side trial.
        // Continuous scheduling retries B and its second card alone is short.
        await dialog("打开",source);await status("idle");await button("已保存实验");
        await button("重新读取部署");await button("载入四请求示例");
        await field("实验公共前缀","380");await button("比较调度");
        await js("document.querySelector('[data-testid=schedule-next]').click()");
        const live=current+":not([data-testid=schedule-record-review] *)";
        const pickRequest=async side=>js("document.querySelector('[data-testid=schedule-"+side+"] tbody tr:nth-child(2) button').click()");
        const assertObservation=async(selector,side,id)=>{
          const panel="document.querySelector("+JSON.stringify(selector)+")";
          await wait(()=>js(panel+"?.dataset.observationSide==="+JSON.stringify(side)+"&&"+panel+".dataset.observationDevice==="+JSON.stringify(id)),"observation "+side+" "+id);
          assert(await js(panel+".querySelector('button[aria-pressed=true]').textContent.includes("+JSON.stringify(id)+")"));
          const rows=await js("[..."+panel+".querySelectorAll('tr[aria-current=true]')].map(row=>row.dataset.device)");
          assert.deepEqual(rows,[id,id]);
        };
        await pickRequest("continuous");
        await assertObservation(live,"right","g1");
        assert.equal(await js("document.querySelector("+JSON.stringify(live+" article:last-child [data-device=g1]") +").dataset.trialMargin"),"-18432");
        await pickRequest("fixed");
        await assertObservation(live,"left","gpu");
        await button("保存实验");
        const preview="document.querySelector('[data-testid=schedule-observation-preview]')";
        const sideSelect=async value=>{
          await js("(()=>{const e=document.querySelector('[aria-label=观察侧]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(e,"+JSON.stringify(value)+");e.dispatchEvent(new Event('change',{bubbles:true}));})()");
        };
        for(const [side,id] of [["right","g1"],["left","gpu"],["right","g1"]]){
          await sideSelect(side);
          await assertObservation(live,side,id);
          await wait(()=>js(preview+"?.dataset.device==="+JSON.stringify(id)+"&&"+preview+".dataset.side==="+JSON.stringify(side)),"save observation preview");
        }
        await field("实验名称","左右观察卡差异");await button("收录到工程");
        const observationFile=path.join(dir,"side-observation.llmlab");
        await dialog("保存 / 另存为",observationFile);
        const observationBytes=await readNativeSave(observationFile,"side-specific native save");
        const observation=JSON.parse(observationBytes).scheduling.records.at(-1).record;
        assert.deepEqual(observation.checkpoint,{deviceId:"g1",side:"right",requestId:"B",step:1});
        const observationPid=pid;
        await cdp("Browser.close").catch(error=>{if(error.message!=="Production DevTools connection closed")throw error;});
        await wait(()=>{try{process.kill(observationPid,0);return false;}catch(error){if(error.code==="ESRCH")return true;throw error;}},"observation process exited");
        launch=launchDesktop();pid=undefined;await connect();assert.notEqual(observationPid,pid);
        await dialog("打开",observationFile);await status("idle");await button("已保存实验");
        await button("左右观察卡差异");await button("按原条件复算");
        const historical="[data-testid=schedule-record-review] "+current;
        await assertObservation(historical,"right","g1");
        await wait(()=>js("document.querySelector('[data-testid=schedule-record-review] input[type=range]')?.value==='1'"),"stored logic step");
        await wait(()=>js("document.querySelector('[data-testid=schedule-record-review]')?.innerText.includes('已复核一致')"),"observation replay");
        await js("document.querySelector("+JSON.stringify(historical+" > button:first-of-type") +").click()");
        await assertObservation(historical,"right","gpu");
        await button("回到记录中的观察点");
        await assertObservation(historical,"right","g1");
        await fs.writeFile(path.join(out,"p28-side-observation.json"),JSON.stringify({sha:process.env.P28_SHA||process.env.GITHUB_SHA,previousPid:observationPid,pid,checkpoint:observation.checkpoint,previewMatched:true,reopened:true,restoreMatched:true},null,2));
        console.log("Phase 28 side observation PASS",observationPid,pid);
        console.log("Phase 28 native PASS",prior,pid);return;
      }
      await run("ready");
      const baseline=await gpuAllocated();assert.equal(baseline,"8536870912");await stop();
      await input("context",8192);await button("应用部署");
      await run("failed");assert.equal(await gpuAllocated(),"0");
      assert.match(await js("document.querySelector('#workbench-failure')?.textContent"),/483,807,232 B/);
      await stop();
      const g1=await newCard();
      await wait(()=>js("Boolean(document.querySelector('.workbench-preflight'))"),"M01 no silent selection after a second GPU is attached");
      await button("Run");await status("idle");
      await button("部署");
      await selectCard("gpu");await keyboard(active("均分层数"),"Space");await configured();
      const explicitSingle=await run("failed");assert.match(explicitSingle[0],/483,807,232 B/);await stop();
      await button("部署");await selectCard(g1);await keyboard(active("均分层数"),"Space");await configured();
      const equalDual=await run("ready");
      assert.equal(equalDual.length,2);assert(equalDual.every(row=>row.includes("余 4,053,063,680 B")));
      assert.equal(await gpuAllocated(),"9073741824");
      await stop();assert.equal(await gpuAllocated(),"0");
      const alias="双卡同名验收";
      await selectDevice("gpu");await input("label",alias);await button("应用设备");
      await selectDevice(g1);await input("label",alias);await input("size",4);await button("应用设备");
      await wait(()=>js("document.querySelector("+JSON.stringify("#gpu-sharding fieldset label[title="+JSON.stringify(g1)+"]")+")?.textContent.includes('4,294,967,296 B')"),"second GPU saved at 4 GiB");
      await button("部署");
      await configured(); await button("Run"); await status("failed");
      const failed=await results("本轮逐卡检查与实际新增");
      assert.match(failed[1],/241,903,616 B/);
      const canvasCard=id=>js(`(()=>{const e=document.querySelector(${JSON.stringify('.react-flow__node[data-id='+JSON.stringify(id)+'] .gpu-canvas-role')});return e&&[e.dataset.firstLayer,e.dataset.lastLayer,e.dataset.cardState];})()`);
      assert.deepEqual(await canvasCard(g1),["17","32","不足"]);
      await shot("16-16-failed",'[aria-label="本轮逐卡检查与实际新增"]',"p27-production-");
      const cardSelector='[data-card-ledger='+JSON.stringify(g1)+']';
      // The history and current diagnosis deliberately render the same stable GPU IDs.
      // Use the current run's ledger, not the first matching row in a collapsed history comparison.
      const liveDiagnosis='#workbench-diagnosis .gpu-card-ledger[aria-label="本轮逐卡检查与实际新增"] '+cardSelector;
      const diagnosisSummary='document.querySelector('+JSON.stringify(liveDiagnosis+' > summary')+')';
      const resourceOrigin='document.querySelector('+JSON.stringify(liveDiagnosis+' [data-card-resource]')+')';
      await reveal(diagnosisSummary);
      if(!await js(diagnosisSummary+'.parentElement.open'))await keyboard(diagnosisSummary,"Space");
      await keyboard(resourceOrigin);
      const resourceSummary='document.querySelector('+JSON.stringify('#workbench-resources '+cardSelector+' summary')+')';
      await wait(()=>js('document.activeElement===('+resourceSummary+')'),"M02 exact per-card resource row receives focus");
      await keyboard(active("返回逐卡诊断"));
      await wait(()=>js('document.activeElement===('+resourceOrigin+')'),"M02 per-card resource return restores focus");
      await button("定位故障设备");
      await wait(()=>js("document.querySelector('#located')?.dataset.selected==="+JSON.stringify(g1)),"M02 exact fault device");
      assert.equal(await js("document.querySelector('#located b')?.textContent.includes("+JSON.stringify(alias)+")"),true);
      await keyboard('document.querySelector("#back-origin")');
      await wait(()=>js("document.activeElement?.id==='workbench-failure-device'"),"M02 return to focused diagnosis control");
      await shot("same-name-located",".workbench-toolbar","p27-production-");
      await keyboard(active("Stop"));await status("idle");await keyboard(active("部署"));
      await layer(0,20);await layer(1,12);await configured();
      await keyboard(active("Run"));await status("ready");
      const other=await results("本轮逐卡检查与实际新增");assert.match(other[1],/余 892,314,112 B/);
      await stop();await button("部署");await layer(0,17);await layer(1,15);await configured();
      const selectedRow=id=>'document.querySelector('+JSON.stringify('#gpu-sharding [data-shard-device='+JSON.stringify(id)+']')+')';
      await keyboard(selectedRow(g1)+'.querySelector("[aria-label^=上移]")',"Space");await configured();
      const reordered=await run("ready");
      assert.match(reordered[0],/层 1–15/);assert.match(reordered[0],/余 41,650,816 B/);
      await stop();await button("部署");await layer(0,17);await layer(1,15);await configured();
      const reorderedFailure=await run("failed");assert.match(reorderedFailure[0],/缺 525,458,048 B/);
      await button("定位故障设备");await wait(()=>js("document.querySelector('#located')?.dataset.selected==="+JSON.stringify(g1)),"M02 same-name card ID after reorder");
      await stop();await button("部署");
      await keyboard(selectedRow(g1)+'.querySelector("[aria-label^=下移]")',"Space");
      await layer(0,17);await layer(1,15);
      await configured();
      await button("Run");await status("ready");
      const ready=await results("本轮逐卡检查与实际新增");
      assert.match(ready[1],/41,650,816 B/);
      assert.deepEqual(await canvasCard(g1),["18","32","已分配"]);
      const allocated=await js("document.querySelector('#deployment-ledger').dataset.gpuAllocated");
      assert.equal(allocated,"9073741824");
      assert.equal(await js("document.querySelector('#outcome [data-run-committed-bytes]')?.dataset.runCommittedBytes"),allocated);
      await shot("17-15-ready",'[aria-label="本轮逐卡检查与实际新增"]',"p27-production-");
      await button("Stop");await status("idle");
      assert.equal(await js("document.querySelector('#deployment-ledger').dataset.gpuAllocated"),"0");
      assert.deepEqual(await canvasCard(g1),["18","32","未分配"]);
      assert.equal(await js("Boolean(document.querySelector('#workbench-diagnosis [aria-label=\"上次逐卡检查（只读）\"]')) && !document.querySelector('#workbench-diagnosis [data-card-resource]')"),true);
      const traceCheckbox='document.querySelector("[aria-label=\'保存时附带轨迹\']")';
      await reveal(traceCheckbox);await js('void ('+traceCheckbox+').click()');
      await dialog("保存 / 另存为");
      const nativeBytes=await readNativeSave(file,"native GPU sharding save");
      const project=JSON.parse(nativeBytes);
      assert.equal(project.schemaVersion,8);
      assert.deepEqual(project.a.workspace.deployment.gpuPlacement.shards.map(r=>[r.deviceId,r.layers]),[["gpu",17],[g1,15]]);
      assert.equal(project.a.trace.versions.schemaVersion,6);
      const bill=project.a.trace.expected.events.find(e=>e.type==="RESOURCE_CHECK_COMPLETED").after.capacity.gpuShards;
      assert.deepEqual(bill.map(r=>r.requiredBytes),[4820425344,4253316480]);
      const reopenInNewProcess=async target=>{
        const prior=pid;
        await cdp("Browser.close").catch(error=>{if(error.message!=="Production DevTools connection closed")throw error;});
        await wait(()=>{try{process.kill(prior,0);return false;}catch(error){if(error.code==="ESRCH")return true;throw error;}},"previous process exited");
        launch=launchDesktop();pid=undefined;await connect();
        assert.notEqual(pid,prior);
        await dialog("打开",target);await status("idle");
        return [prior,pid];
      };
      const initialPids=await reopenInNewProcess(file);
      await wait(async()=>await count()===2,"restored topology");
      assert.equal(await js("document.querySelector('#deployment-ledger').dataset.gpuAllocated"),"0");
      await button("隔离重放轨迹");
      const replay=await wait(()=>js('document.querySelector("[data-testid=trace-verdict]")?.innerText.includes("重放一致")&&document.querySelector("[data-testid=trace-verdict]").innerText'),"isolated replay");
      await shot("reopened-replay","[data-testid=trace-verdict]","p27-production-");
      await button("Run");await status("ready");await button("Stop");await status("idle");
      assert.equal(await fs.readFile(file,"utf8"),nativeBytes);
      const same=await js("document.querySelector('#deployment-ledger').dataset.gpuAllocated");
      assert.equal(same,"0");
      const productionEvidence={entry:"npm.cmd run desktop",platform:process.platform,pids:initialPids,
        schema:project.schemaVersion,isolatedReplay:replay,nativeDialogs:true,cardId:g1,failed,ready,bill,
        allocated,afterStop:same,fileUnchanged:true,m02:{other,reordered,reorderedFailure,sameNameLocation:g1},m01:{baseline,explicitSingle,equalDual,stopReleasedAll:true}};
      const writeEvidence=()=>fs.writeFile(path.join(out,"phase27-production.json"),JSON.stringify(productionEvidence,null,2));
      await writeEvidence();
      await selectDevice("gpu");await input("size",4);await button("应用设备");
      await button("部署");await layer(0,16);await layer(1,16);await configured();
      await button("固定分片反查最大上下文");
      await wait(()=>js("document.querySelector('#gpu-sharding')?.innerText.includes('最大可行上下文 4500')"),"M03 fixed-shard inverse 4500");
      assert((await results("下一点 4501")).every(row=>row.includes("缺 10,240 B")));
      await button("将最大值填入草稿");await configured();
      const at4500=await run("ready");
      assert.equal(at4500.length,2);assert(at4500.every(row=>row.includes("余 55,296 B")));
      await stop();await button("部署");await input("context",4501);await configured();
      const at4501=await run("failed");
      assert.equal(at4501.length,2);assert(at4501.every(row=>row.includes("缺 10,240 B")));
      assert.equal(await gpuAllocated(),"0");
      productionEvidence.m03={max:4500,next:4501,at4500,at4501};await writeEvidence();
      await stop();await button("部署");await input("context",4500);await configured();
      const faultPanel='document.querySelector("[data-testid=fault-panel]")';
      async function showFaultPanel(){
        await reveal(faultPanel);
        if(!await js(faultPanel+'.open'))await js('void '+faultPanel+'.querySelector("summary").click()');
        await wait(()=>js(faultPanel+'.open && '+faultPanel+'.getClientRects().length>0'),"M04 visible virtual fault controls");
      }
      async function clearPressure(){
        await showFaultPanel();await button("清除故障");
        await wait(()=>js("!document.querySelector('[data-fault-id=p27-native-pressure]')"),"M04 removed targeted pressure");
      }
      async function pressure(bytes){
        await showFaultPanel();
        await input("faultId","p27-native-pressure");await input("faultTarget",g1);
        await input("faultParameter",bytes);await button("添加虚拟故障");
        await wait(()=>js("!!document.querySelector('[data-fault-id=p27-native-pressure]')"),"M04 committed target pressure "+bytes);
      }
      await pressure(55296);
      const exact=await run("ready");
      assert.match(exact[0],/余 55,296 B/);assert.match(exact[1],/余 0 B/);
      await stop();await clearPressure();await pressure(55297);
      const gap=await run("failed");
      assert.match(gap[0],/余 55,296 B/);assert.match(gap[1],/缺 1 B/);
      assert.equal(await gpuAllocated(),"0");
      await shot("one-byte-pressure",'[aria-label="本轮逐卡检查与实际新增"]',"p27-production-");
      productionEvidence.m04={equivalentPressureOnly:true,target:g1,exact,gap};await writeEvidence();
      await stop();await clearPressure();await button("部署");
      await input("context",8192);await input("gpuLayers",24);await layer(0,12);await layer(1,12);await configured();
      const ram=await run("ready");
      assert.equal(await gpuAllocated(),"6805306368");
      const ramBill=await js("document.querySelector('#check-bill [data-account=ram]')?.textContent");
      assert.match(ramBill,/引擎新增 2,268,435,456 B/);
      await stop();
      productionEvidence.m06={ram,ramBill};await writeEvidence();
      await selectDevice("os");await button("登记 sglang");await button("登记 vllm");
      await button("部署");await input("model","lab:moe-mla-4b");
      await input("engine","sglang");await input("parallel",2);await input("gpuLayers",32);
      await input("sharedPrefixTokens",381);await layer(0,16);await layer(1,16);await configured();
      const frameworkEvidence=[];
      for(const [framework,prefix,expected,slots,margin] of [
        ["sglang",381,"ready","16003","余 0 B"],
        ["vllm",381,"failed","16016","缺 239,616 B"],
        ["vllm",384,"ready","16000","余 55,296 B"],
      ]){
        if(frameworkEvidence.length){
          await button("部署");await input("engine",framework);await input("sharedPrefixTokens",prefix);
          await configured();
        }
        const cards=await run(expected);
        assert.equal(cards.length,2);assert(cards.every(card=>card.includes(margin)));
        const check=await js("document.querySelector('#check-bill')?.textContent");
        assert(check?.includes("槽位 "+slots));
        frameworkEvidence.push({framework,prefix,expected,slots,margin,cards});
        await stop();
      }
      await button("部署");await input("gpuLayers",30);
      const apply='[...document.querySelectorAll("#workbench-deploy button")].find(e=>e.textContent.trim()==="应用部署")';
      await wait(()=>js('('+apply+')?.disabled===true'),"M08 incompatible partial offload blocked");
      await input("gpuLayers",32);await input("precision","int8");
      await wait(()=>js('('+apply+')?.disabled===true'),"M08 incompatible precision blocked");
      await input("precision","fp16");
      productionEvidence.m08={cases:frameworkEvidence,incompatibleLayerCountRejected:true,incompatiblePrecisionRejected:true};await writeEvidence();
      await input("engine","llama.cpp");await input("model","gqa");
      await input("parallel",1);await input("sharedPrefixTokens",0);await configured();
      const addSmallCard=async()=>{const id=await newCard();await selectDevice(id);
        await input("size",4);await button("应用设备");return id;};
      const g2=await addSmallCard();await button("部署");
      await selectCard(g2);await keyboard(active("均分层数"),"Space");
      const order=()=>js("[...document.querySelectorAll('#gpu-sharding [data-shard-device]')].map(e=>[e.dataset.shardDevice,e.querySelector('input').value])");
      const trio=await order();assert.deepEqual(trio,[["gpu","11"],[g1,"11"],[g2,"10"]]);
      await configured();
      const three=await run("ready");assert.equal(three.length,3);
      await stop();
      const g3=await addSmallCard();await button("部署");
      assert.deepEqual(await order(),trio);
      await selectCard(g3);await keyboard(active("均分层数"),"Space");
      const layout=await js("[...document.querySelectorAll('#gpu-sharding [data-shard-device]')].map(e=>[e.dataset.shardDevice,e.querySelector('input').value])");
      assert.deepEqual(layout,[[ "gpu","8" ],[g1,"8"],[g2,"8"],[g3,"8"]]);
      await configured();
      await button("GPU");
      await wait(()=>js("document.body.textContent.includes('At most four GPUs are supported')"),"M05 fifth GPU rejected");
      assert.equal(await count(),4);
      const four=await run("ready");assert.equal(four.length,4);
      assert(four.every(row=>row.includes("余 2,026,531,840 B")));
      await stop();
      productionEvidence.m05={trio,three,layout,four,fifthRejected:true};await writeEvidence();
      await dialog("打开",file,true);
      assert.equal(await count(),4);
      const invalid=path.join(dir,"invalid.llmlab");
      await fs.writeFile(invalid,"{");
      await dialog("打开",invalid);
      assert.equal(await count(),4);
      assert.equal(await fs.readFile(file,"utf8"),nativeBytes);
      await button("部署");
      const beforeConfirmations=confirmations.length;
      await dialog("打开",file,false,false,()=>input("context",4096));
      const caught=confirmations.slice(beforeConfirmations).find(r=>r.message.includes("打开工程并替换当前工作区？"));
      assert(caught?.message.includes("以下未应用编辑")&&!caught.accepted);
      assert.equal(await count(),4);
      assert.equal(await js("document.querySelector('[name=context]').value"),"4096");
      await input("context",8192);
      productionEvidence.nativeInvalidAndCancelledPreservedTopology=true;
      productionEvidence.nativeLateDraftProtected=true;await writeEvidence();
      await selectDevice("gpu");await input("size",8);await button("应用设备");
      await button("部署");await button("清空分片草稿");
      await selectCard("gpu");await selectCard(g1);await button("均分层数");await configured();
      const scene = (value)=>wait(()=>js("document.querySelector('[data-testid=scenario-active]')?.textContent.startsWith("+JSON.stringify(value)+")"),"scenario "+value);
      await button("冻结 A 并复制 B");await scene("B");
      await button("部署");await layer(0,17);await layer(1,15);await configured();
      const sceneB=await run("ready");assert.match(sceneB[1],/余 41,650,816 B/);await stop();
      await button("场景 A");await scene("A");
      const sceneA=await run("failed");assert.match(sceneA[1],/缺 241,903,616 B/);await stop();
      await button("场景 B");await scene("B");
      if(!await js('('+traceCheckbox+').checked')){
        await reveal(traceCheckbox);await js('void ('+traceCheckbox+').click()');
      }
      const ab=path.join(dir,"phase27-ab.llmlab");
      await dialog("保存 / 另存为",ab);
      const abBytes=await readNativeSave(ab,"native two-scene save");
      const savedAB=JSON.parse(abBytes);
      assert.equal(savedAB.schemaVersion,8);
      assert.deepEqual(savedAB.a.workspace.deployment.gpuPlacement.shards.map(r=>[r.deviceId,r.layers]),[["gpu",16],[g1,16]]);
      assert.deepEqual(savedAB.b.workspace.deployment.gpuPlacement.shards.map(r=>[r.deviceId,r.layers]),[["gpu",17],[g1,15]]);
      assert.equal(savedAB.a.trace.versions.schemaVersion,6);
      assert.equal(savedAB.b.trace.versions.schemaVersion,6);
      const abPids=await reopenInNewProcess(ab);await scene("B");
      assert.equal(await gpuAllocated(),"0");
      const reviewTrace=async()=>{
        await button("隔离重放轨迹");
        return wait(()=>js('document.querySelector("[data-testid=trace-verdict]")?.innerText.includes("重放一致")&&document.querySelector("[data-testid=trace-verdict]").innerText'),"M09 isolated scene replay");
      };
      const bReplay=await reviewTrace();
      const reopenedB=await run("ready");assert.deepEqual(reopenedB,sceneB);await stop();
      await button("场景 A");await scene("A");
      const aReplay=await reviewTrace();
      const reopenedA=await run("failed");assert.deepEqual(reopenedA,sceneA);await stop();
      assert.equal(await gpuAllocated(),"0");assert.equal(await fs.readFile(ab,"utf8"),abBytes);
      productionEvidence.m09={sceneA,sceneB,traceSchemas:[6,6],pids:abPids,aReplay,bReplay,reopenedA,reopenedB,fileUnchanged:true};await writeEvidence();
      const oldInput=path.resolve(out,"phase27-phase26-source.llmlab");
      const oldBytes=await fs.readFile(oldInput,"utf8").catch(error=>{
        if(error.code==="ENOENT"&&!process.env.CI)return null;throw error;
      });
      if(oldBytes){
        const old=JSON.parse(oldBytes);
        assert.equal(old.schemaVersion,7);
        const review='document.querySelector("[data-testid=schedule-record-review]")';
        await dialog("打开",oldInput);await status("idle");
        await button("已保存实验");await button("重复文档边界");await button("按原条件复算");
        async function reuse(){
          return wait(()=>js(`(()=>{const e=${review};
           if(!e?.innerText.includes("已复核一致"))return null;
           const c=e.querySelector('[data-testid=prefill-cold]'),w=e.querySelector('[data-testid=prefill-warm]');
           return c&&w?[c.dataset.input,w.dataset.input,c.dataset.last,w.dataset.last]:null;
          })()`),"M10 review results");
        }
        const original=await reuse();assert.deepEqual(original,["18","10","10","7"]);
        const next=await newCard();await button("部署");
        await selectCard("gpu");await selectCard(next);await button("均分层数");await configured();
        const migrated=path.join(dir,"phase27-mixed.llmlab");
        const included=await js('('+traceCheckbox+').checked');
        if(included){await reveal(traceCheckbox);await js('void ('+traceCheckbox+').click()');}
        await dialog("保存 / 另存为",migrated);
        const migratedBytes=await readNativeSave(migrated,"M10 mixed scheduling archive");
        const mixed=JSON.parse(migratedBytes);
        assert.equal(mixed.schemaVersion,8);
        assert.deepEqual(mixed.scheduling,old.scheduling);
        const mixedPids=await reopenInNewProcess(migrated);
        await button("已保存实验");await button("重复文档边界");await button("按原条件复算");
        const reopened=await reuse();assert.deepEqual(reopened,original);
        await button("载入到当前场景");
        await button("取消替换");await button("载入到当前场景");await button("确认载入");
        assert.equal(await gpuAllocated(),"0");
        assert.equal(await fs.readFile(oldInput,"utf8"),oldBytes);
        assert.equal(await fs.readFile(migrated,"utf8"),migratedBytes);
        productionEvidence.m10={original,reopened,pids:mixedPids,oldVersion:7,mixedVersion:8,archiveUnchanged:true,multiGpuLoadConfirmed:true};
        await writeEvidence();
      }
      // Fresh reference scene after the archive path: independently test inactive
      // GPU faults, live topology guards, the CPU route, and a real v8 downgrade.
      await button("参考实验");
      await wait(async()=>await count()===1,"fresh auxiliary reference workspace");
      await stop();await status("idle");
      const auxiliary=await newCard();
      await button("部署");await input("gpuLayers",0);await configured();
      await button("Run");await status("ready");assert.equal(await gpuAllocated(),"0");
      assert.match(await js("document.querySelector('#check-bill [data-account=ram]')?.textContent"),/引擎新增 8,536,870,912 B/);
      await stop();await button("部署");await input("gpuLayers",32);
      await selectCard("gpu");await button("均分层数");await configured();
      await showFaultPanel();
      await input("faultKind","gpu-unavailable");await input("faultId","p27-unused");
      await input("faultTarget",auxiliary);await button("添加虚拟故障");
      await wait(()=>js("!!document.querySelector('[data-fault-id=p27-unused]')"),"M04 unselected card fault");
      await run("ready");assert.equal(await gpuAllocated(),"8536870912");await stop();
      await button("部署");await selectCard(auxiliary);await button("均分层数");await configured();
      const unavailable=await run("failed");assert.match(unavailable[1],/不可用/);
      assert.equal(await gpuAllocated(),"0");await stop();await showFaultPanel();
      await button("清除故障");await wait(()=>js("!document.querySelector('[data-fault-id=p27-unused]')"),"M04 clear unavailability");
      await selectDevice(auxiliary);await button("禁用");
      await wait(()=>js("document.querySelector('.workbench-preflight')?.textContent.includes('启动检查')"),"disabled selected GPU is preflight-blocked");
      await button("Run");await status("idle");
      await wait(()=>js("document.querySelector('.message')?.textContent.includes('Selected GPU is disabled')"),"M04 disabled GPU rejection");
      assert.equal(await gpuAllocated(),"0");
      await selectDevice(auxiliary);await button("启用");
      const link=await js("Array.from(document.querySelectorAll('[data-edge-id]')).find(e=>e.dataset.from==='host'&&e.dataset.to==="+JSON.stringify(auxiliary)+")?.dataset.edgeId");
      assert(link);await input("linkId",link);await button("断开连接");
      await button("Run");await status("idle");
      await wait(()=>js("document.querySelector('.message')?.textContent.includes('Selected GPU is not attached')"),"M04 disconnected GPU rejection");
      await input("sourceNode","host");await input("targetNode",auxiliary);await button("连接设备");
      await button("Step");await status("paused");assert.equal(await gpuAllocated(),"0");
      assert.equal(await js("document.querySelector('#device-palette .palette button')?.disabled"),true);
      await button("Reset");await status("idle");assert.equal(await gpuAllocated(),"0");
      await button("Step");await status("paused");await button("Resume");await status("ready");
      assert.equal(await gpuAllocated(),"8536870912");await stop();assert.equal(await gpuAllocated(),"0");
      await selectDevice(auxiliary);await button("删除");
      await wait(()=>js("document.querySelector('.message')?.textContent.includes('Remove the explicit GPU binding')"),"M04 cannot delete a bound card");
      assert.equal(await count(),2);
      await button("部署");await button("清空分片草稿");await input("gpuLayers",0);await configured();
      await selectDevice(auxiliary);await button("删除");await wait(async()=>await count()===1,"M09 unbound GPU removed");
      await button("部署");await input("gpuLayers",32);await configured();
      await reveal(traceCheckbox);
      if(await js('('+traceCheckbox+').checked'))await js('void ('+traceCheckbox+').click()');
      const downgraded=path.join(dir,"phase27-downgraded.llmlab");
      await dialog("保存 / 另存为",downgraded);
      const downgradeBytes=await readNativeSave(downgraded,"native single GPU downgrade");
      const downgrade=JSON.parse(downgradeBytes);
      assert(downgrade.schemaVersion>=2&&downgrade.schemaVersion<=6);
      assert(!downgrade.a.workspace.deployment.gpuPlacement);
      const downgradePids=await reopenInNewProcess(downgraded);
      assert.equal(await count(),1);assert.equal(await gpuAllocated(),"0");
      await button("Run");await status("ready");assert.equal(await gpuAllocated(),"8536870912");
      await stop();assert.equal(await fs.readFile(downgraded,"utf8"),downgradeBytes);
      productionEvidence.auxiliary={cpuWithTwoCards:true,unselectedFaultDoesNotBlock:true,unavailable,
        disabledAndDisconnectedBlocked:true,boundDeleteRejected:true,stepResetResumeAndRelease:true,
        downgrade:{schemaVersion:downgrade.schemaVersion,pids:downgradePids,fileUnchanged:true}};
      await writeEvidence();
      return;
    }
    if(workbench){
      const scene=()=>js("document.querySelector('[data-testid=scenario-active]')?.textContent");
      const status=async value=>wait(()=>js("document.querySelector('[data-testid=simulation-status]')?.textContent==="+JSON.stringify(value)),value);
      const field=(name)=>js("document.querySelector('[name="+name+"]')?.value");
      const graph=()=>js("JSON.stringify({nodes:[...document.querySelectorAll('.react-flow__node')].map(n=>[n.dataset.id,n.style.transform]).sort(),edges:[...document.querySelectorAll('[data-edge-id]')].map(e=>[e.dataset.edgeId,e.dataset.from,e.dataset.to,e.dataset.relation]).sort()})");
      await button("冻结 A 并复制 B"); await wait(async()=>(await scene())==="B","copied B");
      await input("context",8192); await button("应用部署"); await button("Run"); await status("failed");
      const sceneEvidence=()=>js("JSON.stringify({revision:document.querySelector('.diagnosis')?.dataset.revision,status:document.querySelector('[data-testid=simulation-status]')?.textContent,gpu:document.querySelector('#deployment-ledger')?.dataset.gpuAllocated,events:[...document.querySelectorAll('.events li')].map(e=>e.textContent),history:[...document.querySelectorAll('[data-history]')].map(e=>e.dataset.history)})");
      const failedBEvidence=await sceneEvidence();
      await button("比较修复方案");
      assert.equal(await js("!!document.querySelector('#repair-comparison')"),true);
      // Delay only the first frame queued synchronously by the real location click.
      // Release that exact callback after the independent A workspace is active.
      await js("("+(()=>{document.addEventListener("click",event=>{
        if(!event.target.closest?.("#workbench-failure-device"))return;
        const frame=window.requestAnimationFrame;
        const probe=window.__phase25HeldLocator={callback:null,replayed:false};
        window.requestAnimationFrame=function(callback){
          if(!probe.callback){probe.callback=callback;return -1001;}
          return frame.call(window,callback);
        };
        setTimeout(()=>{window.requestAnimationFrame=frame},0);
      },{capture:true,once:true})}).toString()+")()");
      await button("定位故障设备");
      await wait(()=>js("Boolean(window.__phase25HeldLocator?.callback)"),"real failure locator queued a frame");
      await button("场景 A"); await wait(async()=>(await scene()).includes("冻结"),"frozen A");
      assert.equal(await field("context"),"4096");
      const signature=()=>js("JSON.stringify({focus:document.activeElement?.id||document.activeElement?.textContent?.trim(),active:document.querySelector('[data-workbench-section]:not([hidden])')?.id,highlight:document.querySelectorAll('.located-edge').length,target:document.querySelector('#located')?.dataset.selected})");
      const cleanA=await sceneEvidence(), originalFocus=await signature();
      await js("(()=>{const probe=window.__phase25HeldLocator;probe.callback(performance.now());probe.replayed=true})()");
      await delay(110);
      assert.equal(await js("window.__phase25HeldLocator.replayed"),true);
      assert.equal(await sceneEvidence(),cleanA,"late locator cannot change A deployment data");
      assert.equal(await signature(),originalFocus,"late B locator cannot steal the active A section or focus");
      await js("delete window.__phase25HeldLocator");
      assert.equal(await js("!!document.querySelector('#repair-comparison')"),false);
      await button("Run"); await status("running"); await button("场景 B");
      assert.match(await scene(),/A.*冻结/);
      await button("Pause"); await status("paused"); await button("场景 B");
      assert.match(await scene(),/A.*冻结/); await status("paused");
      await button("Resume"); await status("ready"); await button("Stop"); await status("idle");
      await button("Run"); await status("running");
      await button("Stop"); await status("idle");
      await button("场景 B"); await wait(async()=>(await scene())==="B","B isolated");
      await status("failed");
      await delay(620);
      assert.equal(await sceneEvidence(),failedBEvidence,"stopped A timer cannot change B revision, events, ledger or history");
      assert.equal(await js("!!document.querySelector('.located-edge,#back-origin')"),false,"no stale locator in B");
      assert.equal(await field("context"),"8192");
      assert.equal(await js("!!document.querySelector('#repair-comparison')"),false);
      await button("恢复 B");
      await wait(()=>confirmations.some(c=>c.message.startsWith("从冻结的 A 恢复 B")&&!c.accepted),"explicit cancel restore B");
      assert.equal(await field("context"),"8192");
      await input("context",4500); await button("应用部署"); await button("Run"); await status("ready"); await button("Stop"); await status("idle");
      const beforeGraph=await wait(async()=>{const encoded=await graph();const state=JSON.parse(encoded);return state.nodes.length===7&&state.edges.length===6&&state.nodes.every(([,position])=>position.includes("translate"))?encoded:null;},"seven positioned nodes and six directed edges before saving").catch(async error=>{console.error(JSON.stringify({beforeSave:JSON.parse(await graph()),layout:await js("({page:document.visibilityState,viewport:document.querySelector('.react-flow__viewport')?.outerHTML?.slice(0,300),renderedEdgeWrappers:document.querySelectorAll('.react-flow__edge').length,handles:Array.from(document.querySelectorAll('.react-flow__handle')).map(h=>[h.dataset.nodeid,h.style.display,h.getBoundingClientRect().width])})")}));throw error;});
      await dialog("保存 / 另存为");
      const bytes=await wait(async()=>{try{return await fs.readFile(file,"utf8");}catch(error){if(error.code==="ENOENT")return null;throw error;}},"saved workbench project");
      const project=JSON.parse(bytes); assert.equal(project.a.workspace.deployment.context,4096); assert.equal(project.b.workspace.deployment.context,4500);
      const stableState=()=>js("JSON.stringify({revision:document.querySelector('.diagnosis')?.dataset.revision, applied:document.querySelector('.workbench-applied > small')?.textContent, ledger:document.querySelector('#deployment-ledger')?.textContent, events:document.querySelector('.events')?.textContent, history:document.querySelector('#history-list')?.textContent})");
      const beforeNavigation=await stableState();
      for(const label of ["设备","资源","诊断","部署"])await button(label);
      assert.equal(await stableState(),beforeNavigation,"section navigation preserves committed evidence");
      const afterNavigation=path.join(dir,"phase25-navigated.llmlab");
      await dialog("保存 / 另存为",afterNavigation,false,true);
      const identical=await wait(async()=>{try{return await fs.readFile(afterNavigation,"utf8");}catch(error){if(error.code==="ENOENT")return null;throw error;}},"saved after navigation");
      assert.equal(identical,bytes,"same export options produce byte-identical projects after navigation");
      const cancelledSave=path.join(dir,"phase25-cancelled-save.llmlab");
      await dialog("保存 / 另存为",cancelledSave,true);
      await assert.rejects(fs.access(cancelledSave),{code:"ENOENT"});
      assert.equal(await stableState(),beforeNavigation);
      const firstPid=pid;
      await cdp("Browser.close").catch(error=>{if(error.message!=="Production DevTools connection closed")throw error;});
      await wait(()=>{try{process.kill(firstPid,0);return false;}catch(error){if(error.code==="ESRCH")return true;throw error;}},"production process exit");
      launch=launchDesktop();pid=undefined;await connect();
      assert.notEqual(pid,firstPid);await dialog("打开",file,false,true);
      await wait(async()=>(await scene())==="B","reopened active B");
      await wait(async()=>(await field("context"))==="4500","reopened B");
      await status("idle");
      await wait(async()=>(await graph())===beforeGraph,"all reopened node positions and six directed edges are rendered").catch(async error=>{console.error(JSON.stringify({expectedGraph:JSON.parse(beforeGraph),actualGraph:JSON.parse(await graph())}));throw error;});
      assert.equal(await js("!!document.querySelector('#repair-comparison,#repair-result,#outcome')"),false);
      await shot("reopened","[name=context]","p25-production-");
      await button("Run");await status("ready");
      assert.equal(await js("document.getElementById('deployment-ledger').dataset.gpuAllocated"),"8589824000");
      assert.equal(await fs.readFile(file,"utf8"),bytes);
      await button("Stop");await status("idle");
      await button("新建");await status("unconfigured");
      await input("context",4097);await engineeringKey("参考实验");
      await wait(()=>confirmations.some(c=>c.message.includes("未应用编辑不会保存：部署配置")&&!c.accepted),"blank-workspace dirty draft confirmation canceled");
      assert.equal(await field("context"),"4097");
      assert.equal(await js("document.querySelectorAll('.react-flow__node').length"),0);
      const invalidFile=path.join(dir,"phase25-invalid.llmlab");
      await fs.writeFile(invalidFile,"{not valid JSON");
      const invalidBefore=await stableState();
      await dialog("打开",invalidFile,true);
      assert.equal(await field("context"),"4097");
      assert.equal(await stableState(),invalidBefore);
      await dialog("打开",invalidFile);
      await wait(()=>js("/invalid|unexpected|expected|json|非法/i.test(document.querySelector('.message')?.textContent??'')"),"invalid native open produces an import error");
      assert.equal(await field("context"),"4097");
      assert.equal(await stableState(),invalidBefore,"invalid native import preserves the current blank workspace");

      for(const label of ["打开","保存 / 另存为","参考实验"]){
        for(const method of ["pointer","keyboard"]){
          const path=engineeringPaths.find(e=>e.label===label&&e.method===method);
          assert(path&&path.activationCount<=2,label+" "+method+" reaches the original UI within two activations");
        }
      }
      const {stdout:revision}=await exec("git",["rev-parse","HEAD"]);
      await fs.writeFile(path.join(out,"phase25-production.json"),JSON.stringify({sha:revision.trim(),entry:"npm.cmd run desktop",pids:[firstPid,pid],nativeDialogs:true,identicalAfterNavigation:true,invalidImportPreservedDraft:true,cancelOpenAndSave:true,runningAndPausedSceneSwitchRefused:true,stoppedATickLeavesFailedBUnchanged:true,delayedBLocatorLeavesFrozenAFocusUnchanged:true,contextA:4096,contextB:4500,gpuBytes:8589824000,graph:JSON.parse(beforeGraph),engineeringPaths,confirmations},null,2));
      return;
    }
    if (repairing) {
      const sel = (selector) => 'document.querySelector('+JSON.stringify(selector)+')';
      const click = async selector => {
        const element=sel(selector);
        await reveal(element);
        await wait(()=>js('Boolean('+element+'&&!'+element+'.disabled)'),selector);
        await js('void '+element+'.click()');
      };
      const result=sel("#repair-result");
      const bill=sel("#outcome");
      await input("context",8192);
      await button("应用部署");await button("Run");
      await wait(()=>js(bill+'?.innerText.includes("483,807,232 B")'),"baseline failure");
      await click("#compare-repair");await click('[data-repair-option="context"]');
      await click("#repair-review");
      await wait(()=>js("document.activeElement?.id==='repair-confirm'"),"visible confirm focus");
      const enter={key:"Enter",code:"Enter",windowsVirtualKeyCode:13,nativeVirtualKeyCode:13};
      await cdp("Input.dispatchKeyEvent",{...enter,type:"rawKeyDown"});
      await cdp("Input.dispatchKeyEvent",{...enter,type:"char",text:"\r",unmodifiedText:"\r"});
      await cdp("Input.dispatchKeyEvent",{...enter,type:"keyUp"});
      const before=await wait(()=>js(result+'?.innerText.includes("预计与实际的已检查字节和分配一致")&&'+result+'.innerText'),"accepted 4500-token repair");
      assert.match(before,/8,589,824,000 B/);
      await dialog("保存 / 另存为");
      const bytes=await wait(async()=>{try{return await fs.readFile(file,"utf8");}catch(error){if(error.code==="ENOENT")return null;throw error;}},"saved repair project");
      const project=JSON.parse(bytes);
      const firstPid=pid;
      await cdp("Browser.close").catch(error=>{if(error.message!=="Production DevTools connection closed")throw error;});
      await wait(()=>{try{process.kill(firstPid,0);return false;}catch(error){if(error.code==="ESRCH")return true;throw error;}},"production process exit");
      launch=launchDesktop();pid=undefined;await connect();
      assert.notEqual(pid,firstPid);
      await dialog("打开");
      await wait(()=>js(sel("[name=context]")+'?.value==="4500"'),"reopened applied field");
      assert(await js('!'+result+'&&!'+sel("#repair-comparison")+'&&!'+bill));
      assert.equal(await fs.readFile(file,"utf8"),bytes);
      await shot("reopened-idle","[name=context]","p24-production-");
      await button("Run");
      const after=await wait(()=>js(bill+'?.innerText.includes("实际新增分配")&&'+bill+'.innerText'),"manual rerun after reopen").catch(async error=>{
        console.error("Phase 24 reopened evidence",await js("["+bill+"?.innerText,document.querySelector('.message')?.innerText]"));
        throw error;
      });
      await click("#check-bill summary");
      const ledger=await js(sel("#check-bill")+'.innerText');
      assert.match(ledger,/8,589,824,000 B/);
      await shot("reopened-manual-run","#check-bill","p24-production-");
      await fs.writeFile(path.join(out,"phase24-production.json"),JSON.stringify({
        entry:"npm.cmd run desktop",pids:[firstPid,pid],project:project.schemaVersion,nativeDialogs:true,
        stoppedOnReopen:true,noComparisonOrRestoreReopened:true,appliedContext:4500,before,after,ledger,
      },null,2));
      console.log("Phase 24 Windows production PASS",pid);
      return;
    }
    await input("engine","sglang");
    await button("定位登记操作系统"); await button("登记 sglang"); await button("返回推理框架");
    await input("model","lab:moe-mla-4b");await input("context",8192);await input("parallel",scheduling?3:2);
    if (reproduction) {
      const test = id => 'document.querySelector("[data-testid='+id+']")';
      const schedule = test("request-scheduling");
      const hasActive = 'Boolean('+test("prefill-result")+'||'+test("scheduling-result")+')';
      const from = (root, id) => root+'?.querySelector("[data-testid='+id+']")';
      const setLabel = async (label,value) => {
        const node='document.querySelector('+JSON.stringify('[aria-label="'+label+'"]')+')';
        await js(`(()=>{const e=${node};const p=e instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(p,"value").set.call(e,${JSON.stringify(String(value))});
          e.dispatchEvent(new Event(e instanceof HTMLSelectElement?"change":"input",{bubbles:true}));})()`);
        await wait(()=>js(node+'.value==='+JSON.stringify(String(value))),label);
      };
      const toggleSchedule=async()=>{
        if(!await js(schedule+'.open'))await js('void '+schedule+'.querySelector("summary").click()');
      };
      const setTrace=async enabled=>{
        const checkbox=`document.querySelector('[aria-label="保存时附带轨迹"]')`;
        await reveal(checkbox);
        if(await js(checkbox+'.checked')!==enabled)await js('void '+checkbox+'.click()');
        await wait(()=>js(checkbox+'.checked==='+enabled),"save trace option "+enabled);
      };
      const settleFile=()=>wait(()=>js("document.querySelector('[aria-controls=workbench-files]')?.getAttribute('aria-busy')==='false'"),"native project operation complete");
      const readFile=target=>readNativeSave(target,target);
      const saveRecord=async name=>{
        await button("保存实验");await setLabel("实验名称",name);await button("收录到工程");
        await wait(()=>js(test("schedule-records")+'?.innerText.includes('+JSON.stringify(name)+')'),"record "+name);
        await wait(()=>js('Boolean('+test("scheduling-dirty")+')'),"pending write");
      };
      const pressure=async (id,bytes)=>{
        const panel=test("fault-panel");
        await reveal(panel);
        if(!await js(panel+'.open'))await js('void '+panel+'.querySelector("summary").click()');
        await input("faultId",id);await input("faultParameter",bytes);await button("添加虚拟故障");
        await wait(()=>js('Boolean(document.querySelector('+JSON.stringify('[data-fault-id="'+id+'"]')+'))'),"virtual pressure "+bytes);
      };
      await input("sharedPrefixTokens",384);
      await button("应用部署");
      await wait(()=>js(summary+'?.dataset.prefix==="384"'),"applied batch configuration");
      await toggleSchedule();
      await button("载入四请求示例");await button("比较调度");
      await wait(()=>js(test("schedule-fixed")+'?.dataset.last==="6"'),"batch result");
      await button("退出并清空实验");
      const legacy=path.join(dir,"phase26-legacy.llmlab");
      await dialog("保存 / 另存为",legacy);
      const legacyData=JSON.parse(await readFile(legacy));
      assert.equal(legacyData.schemaVersion,6);assert.equal(legacyData.scheduling,undefined);
      await settleFile();
      await toggleSchedule();await button("载入四请求示例");await button("比较调度");
      const batchResult=test("scheduling-result");
      assert.equal(await js(`Boolean(${batchResult}?.querySelector('[data-testid^="kv-"]'))`),false,"E01 has no invented KV trajectory");
      await saveRecord("批次四请求");

      await input("parallel",3);await input("sharedPrefixTokens",0);await button("应用部署");
      await button("重新读取部署");
      await setLabel("对照视角","prefill");await button("载入三请求示例");await setLabel("实验公共前缀",0);
      await button("比较调度");
      await wait(()=>js(test("prefill-chunked")+'?.dataset.last==="5"'),"prefill result");
      await button("下一步");await button("下一步");
      await js('void '+test("kv-coverage")+'.querySelector("summary").click()');
      await button("写入后、释放前");
      await button("查看请求 C");
      await saveRecord("预填充预算");
      await button("到结束");
      await wait(()=>js(test("schedule-next")+'?.disabled===true'),"E02 terminal disables next step");
      assert.equal(await js(test("prefill-result")+'.dataset.step'),"7");
      const e02TerminalNoNext=true;

      await input("parallel",2);await input("sharedPrefixTokens",384);await button("应用部署");
      await pressure("phase26-limit",589492224);
      await button("重新读取部署");
      await setLabel("对照视角","prefill");await setLabel("预填充比较对象","reuse");await button("载入重复文档示例");
      await button("比较调度");
      await wait(()=>js(from(test("prefill-result"),"prefill-warm")+'?.dataset.last==="7"'),"exact-capacity reuse");
      assert.equal(await js(from(test("prefill-result"),"prefill-warm")+'.dataset.peak'),"8000442368");
      await saveRecord("重复文档边界");
      await shot("saved", "[data-testid=schedule-records]", "p26-production-");
      await dialog("保存 / 另存为",file,true);await settleFile();
      assert(await js('Boolean('+test("scheduling-dirty")+')'));
      await assert.rejects(fs.access(file),(e)=>e.code==="ENOENT");

      await button("冻结 A 并复制 B");
      await wait(()=>js(test("scenario-active")+'?.textContent==="B"'),"A copied to B");
      await pressure("phase26-extra-byte",1);
      await button("已保存实验");await button("重复文档边界");
      await button("载入到当前场景");
      await wait(()=>js(test("schedule-load-confirm")+'?.innerText.includes("8,000,442,367")'),"exact 1-byte source difference");
      await button("按原条件复算");
      const review=test("schedule-record-review");
      await wait(()=>js(from(review,"prefill-warm")+'?.dataset.last==="7"'),"historical isolation");
      await button("取消替换");await button("载入到当前场景");await button("确认载入");
      assert.equal(await js(hasActive),false);
      await button("比较调度");
      await wait(()=>js(from(test("prefill-result"),"prefill-warm")+'?.dataset.last==="9"'),"current result at minus one byte");
      await saveRecord("少一字节");
      await button("恢复 B");
      await wait(()=>confirmations.some(item=>item.accepted&&item.message.startsWith("从冻结的 A 恢复 B？")),"accepted B restore");
      await wait(()=>js(`!document.querySelector('[data-fault-id="phase26-extra-byte"]')`),"restored B excludes extra pressure");
      const contextBefore=await js('document.querySelector("[name=context]").value');
      await input("context",123);
      const formalState=()=>js(`JSON.stringify({
        draft:document.querySelector("[name=context]").value,
        status:${test("simulation-status")}.textContent,
        ledger:document.querySelector("#deployment-ledger")?.textContent,
        events:[...document.querySelectorAll(".events li")].map(e=>e.textContent),
        faults:[...document.querySelectorAll("[data-fault-id]")].map(e=>[e.dataset.faultId,e.textContent])
      })`);
      const beforeHistoricalReview=await formalState();
      assert.equal(JSON.parse(beforeHistoricalReview).draft,"123");
      await button("已保存实验");await button("少一字节");await button("按原条件复算");
      await wait(()=>js(from(review,"prefill-warm")+'?.dataset.last==="9"'),"B keeps prior evidence after restore");
      assert.equal(await formalState(),beforeHistoricalReview,"historical review must not change the live ledger, events, draft or faults");
      const historicalReviewIsolated=true;
      await input("context",contextBefore);
      await button("场景 A");
      await wait(()=>js(test("scenario-active")+'?.textContent.includes("冻结")'),"A stays frozen");
      await button("Run");
      await wait(()=>js('["ready","failed"].includes('+test("simulation-status")+'?.textContent)'),"A simulated deployment reaches a terminal result");
      await button("Stop");
      await wait(()=>js(test("simulation-status")+'?.textContent==="idle"'),"A stopped");
      await button("场景 B");
      await wait(()=>js(test("scenario-active")+'?.textContent==="B"'),"B active again");
      const withTrace=path.join(dir,"phase26-with-trace.llmlab");
      await setTrace(true);await dialog("保存 / 另存为",withTrace);await settleFile();
      const traced=JSON.parse(await readFile(withTrace));
      assert.equal(traced.schemaVersion,7);assert.equal(traced.baseSchemaVersion,6);assert(traced.a.trace);
      await setTrace(false);
      await dialog("保存 / 另存为",file);await settleFile();
      const data=await readFile(file), project=JSON.parse(data);
      assert.equal(project.schemaVersion,7);assert.equal(project.baseSchemaVersion,6);
      assert.deepEqual(project.scheduling.records.map(row=>row.expected.right.summary.last),[4,5,7,9]);
      assert.deepEqual(project.scheduling.records.map(row=>row.scene),["A","A","A","B"]);
      assert.equal(project.active,"B");assert.equal(project.a.trace,undefined);
      assert.deepEqual(project.scheduling,traced.scheduling);
      assert.deepEqual(project.scheduling.records[1].checkpoint,{side:"right",requestId:"C",step:2,phase:"write"});
      let e02Reopened;
      const e03=project.scheduling.records[2].expected;
      const cache=e03.right.reuse;
      assert.deepEqual([e03.left.summary.input,e03.right.summary.input], [18,10]);
      assert.deepEqual([e03.left.summary.last,e03.right.summary.last], [10,7]);
      assert.deepEqual(cache.publication,{id:"A",step:2});
      assert.deepEqual(cache.lookups.filter(row=>row.hit>0).map(row=>[row.id,row.step,row.hit,row.work]),
        [["B",5,4,2],["C",5,4,2]]);
      assert.deepEqual([cache.idleSteps,cache.idleBytes,cache.clearedAt,cache.finalReserved],
        [2,147456,7,0]);
      let e03AfterRestart;


      const firstPid=pid;
      const closeScript=await fs.readFile(path.resolve("desktop/prefix-production-dialog.ps1"),"utf8");
      assert.equal(await js('Boolean('+test("scheduling-dirty")+')'),false,"clean process shutdown after confirmed save");
      await cdp("Browser.close").catch(error=>{if(error.message!=="Production DevTools connection closed")throw error;});
      try {
        await wait(()=>{try{process.kill(firstPid,0);return false;}catch(error){if(error.code==="ESRCH")return true;throw error;}},"first reproduction process exit");
      } catch (error) {
        console.error("Production close state", await js('({dirty:!!document.querySelector("[data-testid=scheduling-dirty]"),busy:document.querySelector("[aria-controls=workbench-files]")?.getAttribute("aria-busy")})').catch(()=>null),applicationLog.join("").slice(-4500));
        throw error;
      }
      launch=launchDesktop();pid=undefined;await connect();
      assert.notEqual(pid,firstPid);
      await dialog("打开",legacy);await settleFile();
      await button("已保存实验");
      assert(await js(test("schedule-records")+'?.innerText.includes("尚未主动收录实验")'));
      assert.equal(await js(hasActive),false);
      await dialog("打开",withTrace);await settleFile();
      await button("已保存实验");await button("少一字节");await button("按原条件复算");
      await wait(()=>js(from(review,"prefill-warm")+'?.dataset.last==="9"'),"trace-bearing file independently reproduces B record");
      await button("场景 A");
      await wait(()=>js(test("scenario-active")+'?.textContent.includes("冻结")'),"trace-bearing file restores frozen A");
      await button("隔离重放轨迹");
      const traceVerdict=await wait(()=>js(test("trace-verdict")+'?.innerText.includes("重放一致")&&'+test("trace-verdict")+'.innerText'),"A imported deployment trace independently replays");
      await dialog("打开",file);await settleFile();
      assert.equal(await js(hasActive),false);
      assert(await js('Array.from(document.querySelectorAll("[data-testid=timeline] button")).some(button=>button.innerText.trim()==="隔离重放轨迹"&&button.disabled)'),"no deployment trace after opening untraced B");
      await button("已保存实验");
      await wait(()=>js(test("schedule-records")+'?.innerText.match(/未复核/g)?.length===4'),"all records unreviewed on disk read");
      const results=[];
      const reopenedAdmission = {};
      for(const [name,side,end] of [["批次四请求","schedule-continuous",4],["预填充预算","prefill-chunked",5],["重复文档边界","prefill-warm",7],["少一字节","prefill-warm",9]]){
        await button(name);await button("按原条件复算");
        await wait(()=>js(from(review,side)+'?.dataset.last==='+JSON.stringify(String(end))),"reopened "+name);
        assert(await js(review+'?.innerText.includes("已复核一致")'));
        results.push({name,end});
        if(name==="预填充预算"){
          const coverage=from(review,"kv-coverage"), right=from(coverage,"kv-chunked");
          await setLabel("复算跳转 t",0);
          await button("跳转到复算逻辑步");
          await wait(()=>js(review+'.querySelector("input[type=range]").value==="0"'),"E02 moved away from stored checkpoint");
          await button("回到记录中的观察点");
          await wait(()=>js(review+'.querySelector("input[type=range]").value==="2"'),"E02 restored saved t=2");
          if(!await js(coverage+".open"))await js('void '+coverage+'.querySelector("summary").click()');
          const readCoverage=()=>js(`[${right}.dataset.reserved,${right}.dataset.touched,${right}.dataset.written,${right}.dataset.phase]`);
          const write=await readCoverage();
          assert.deepEqual(write,["17","11","11","write"]);
          assert.equal(await js(`${right}.querySelector('[data-kv-row="C"] button')?.getAttribute("aria-pressed")`),"true");
          assert.match(await js(from(right,"kv-change")+".textContent"),/释放 C：预留 −2 槽\s*\/\s*73,728 B/);
          await button("进入本步");
          const start=await readCoverage();
          assert.deepEqual(start,["17","8","8","start"]);
          await button("释放后、补位前");
          const release=await readCoverage();
          assert.deepEqual(release,["15","10","10","release"]);
          assert.equal(await js(`Boolean(${right}.querySelector('[data-kv-row="C"]'))`),false);
          e02Reopened={checkpoint:project.scheduling.records[1].checkpoint,start,write,release};
        }
        if(name==="重复文档边界"||name==="少一字节"){
          const requestC=await js(`(()=>{
            const table=${from(review,side)}?.querySelector("table");
            const headers=Array.from(table?.tHead?.rows[0]?.cells??[],cell=>cell.textContent.trim());
            const row=Array.from(table?.tBodies[0]?.rows??[]).find(candidate=>candidate.cells[0]?.textContent.trim()==="C");
            return {admission:row?.cells[headers.indexOf("开始")]?.textContent.trim(),
              completion:row?.cells[headers.indexOf("完成")]?.textContent.trim()};
          })()`);
          assert.deepEqual(requestC,name==="少一字节"?{admission:"7",completion:"9"}:{admission:"5",completion:"7"});
          reopenedAdmission[name]={request:"C",admission:Number(requestC.admission),completion:Number(requestC.completion)};
          if(name==="重复文档边界"){
            const cold=from(review,"prefill-cold"),warm=from(review,"prefill-warm");
            const lifecycle=from(warm,"reuse-summary");
            assert.deepEqual(await js(`[${cold}.dataset.input,${warm}.dataset.input,${cold}.dataset.last,${warm}.dataset.last,${warm}.dataset.hits]`),
              ["18","10","10","7","8"]);
            assert.match(await js(lifecycle+".textContent"),/请求命中 2 \/ 3/);
            assert.match(await js(lifecycle+".textContent"),/空闲保留 147,456 B \/ 2 步/);
            await button("首次发布 · A · t = 2");
            await wait(()=>js(`${warm}.dataset.retained==="4"`),"E03 re-opened cache publication");
            await button("实验清空 · t = 7");
            await wait(()=>js(`${warm}.dataset.retained==="0"`),"E03 re-opened cache release");
            e03AfterRestart=true;
          }

        }
      }
      assert.equal(await js(hasActive),false);
      assert.equal(await fs.readFile(file,"utf8"),data);
      // Hand the exact native Phase 26 output to the subsequent Phase 27 compatibility check.
      await fs.writeFile(path.join(out,"phase27-phase26-source.llmlab"),data);
      await shot("reopened", "[data-testid=schedule-record-review]", "p26-production-");
      const changedFile=path.join(dir,"phase26-difference.llmlab");
      const changed=JSON.parse(data);
      changed.scheduling.records[2].expected.right.summary.peak.bill.required++;
      await fs.writeFile(changedFile,JSON.stringify(changed));
      await dialog("打开",changedFile);await settleFile();
      await button("已保存实验");await button("重复文档边界");await button("按原条件复算");
      const discrepancy=await wait(()=>js(test("schedule-record-difference")+'?.innerText'),"legal checksum difference");
      assert.match(discrepancy,/expected\.right\.summary\.peak\.bill\.required/);
      assert(discrepancy.includes("8,000,442,369")&&discrepancy.includes("8,000,442,368"));
      const corruptFile=path.join(dir,"phase26-invalid.llmlab");
      await fs.writeFile(corruptFile,data.replace('"schemaVersion": 7','"schemaVersion": 7, "schemaVersion": 7'));
      await dialog("打开",corruptFile);await settleFile();
      assert.match(await js('document.querySelector(".workbench-announcement").textContent'),/duplicate/i);
      assert.equal(await js(test("schedule-record-difference")+'?.innerText'),discrepancy);
      assert.equal(await fs.readFile(file,"utf8"),data);
      await shot("1-byte-difference", "[data-testid=schedule-record-difference]", "p26-production-");
      const resavedDifference=path.join(dir,"phase26-difference-resaved.llmlab");
      await dialog("保存 / 另存为",resavedDifference);await settleFile();
      const resaved=JSON.parse(await readFile(resavedDifference));
      assert.deepEqual(resaved.scheduling,changed.scheduling);
      await dialog("打开",resavedDifference);await settleFile();
      await button("已保存实验");await button("重复文档边界");
      const selectedRecord=test("schedule-records")+'.querySelector(\'[aria-pressed="true"]\')';
      await wait(()=>js(selectedRecord+'?.closest("li").innerText.includes("未复核") && !'+review),"resaved selected record starts unreviewed with no old result");
      await button("按原条件复算");
      await wait(()=>js(test("schedule-record-difference")+'?.innerText==='+JSON.stringify(discrepancy)),"resaved mismatch reproduces exact byte difference");
      assert.deepEqual(JSON.parse(await fs.readFile(changedFile,"utf8")),changed);
      const legalDifferenceVariants=[];
      for(const [kind,index,mutate,expectedPath] of [
        ["changed-arrival",2,row=>{row.input.rows[1].arrivalStep++;},/^expected\.(left|right)\.(summary|requests)/],
        ["changed-fifo-order",2,row=>{
          assert.equal(row.input.rows[1].arrivalStep,row.input.rows[2].arrivalStep);
          for(const rows of [row.input.rows,row.expected.left.requests,row.expected.right.requests]){
            [rows[1],rows[2]]=[rows[2],rows[1]];
          }
        },/^expected\.(left|right)\.requests\[/],
        ["changed-hit",2,row=>{row.expected.right.reuse.lookups[1].hit++;},/^expected\.right\.reuse\.lookups\[1\]\.hit ·/],
        ["changed-observation",1,row=>{assert(row.expected.checkpoint);row.expected.checkpoint.written++;},/^expected\.checkpoint\.written ·/],
      ]){
        const variant=JSON.parse(data);
        const record=variant.scheduling.records[index];
        mutate(record);
        const variantPath=path.join(dir,"phase26-"+kind+".llmlab");
        const variantData=JSON.stringify(variant);
        await fs.writeFile(variantPath,variantData);
        await dialog("打开",variantPath);await settleFile();
        await button("已保存实验");await button(record.name);
        await wait(()=>js(selectedRecord+'?.closest("li").innerText.includes("未复核") && !'+review),kind+" starts unreviewed");
        await button("按原条件复算");
        const result=await wait(()=>js(test("schedule-record-difference")+'?.innerText'),kind+" legal mismatch");
        assert.match(result,expectedPath,kind);
        assert.equal(await fs.readFile(variantPath,"utf8"),variantData);
        assert.equal(await fs.readFile(file,"utf8"),data);
        await shot(kind,"[data-testid=schedule-record-difference]","p26-production-");
        legalDifferenceVariants.push({kind,result});
      }
      const rejectedArchiveVariants=[];
      const workspaceEvidence=()=>js(`JSON.stringify({
        name:document.querySelector('[aria-label="项目名称"]').value,
        scene:${test("scenario-active")}.textContent,
        records:${test("schedule-records")}.innerText,
        selected:${selectedRecord}?.innerText,
        dirty:Boolean(${test("scheduling-dirty")}),
        active:${hasActive},
        discrepancy:${test("schedule-record-difference")}?.textContent
      })`);
      const beforeInvalid=await workspaceEvidence();
      for(const [kind,mutate,error] of [
        ["duplicate-request-id",raw=>{const rows=raw.scheduling.records[2].input.rows;rows[1].id=rows[0].id;},/重复/],
        ["out-of-range-t",raw=>{raw.scheduling.records[2].input.budget=32769;},/每步预算 T/],
        ["invalid-checkpoint-side",raw=>{const row=raw.scheduling.records[2];row.checkpoint={side:"center",requestId:row.input.rows[0].id,step:0,phase:"start"};},/checkpoint/],
        ["unsupported-rule",raw=>{raw.scheduling.records[2].rules.scheduling="unknown-test-rule";},/rules\.scheduling/],
        ["unsupported-base-version",raw=>{raw.baseSchemaVersion=1;},/Unsupported experiment schema version/],
        ["unknown-record-field",raw=>{raw.scheduling.records[2].unknownRecordField=true;},/unknownRecordField/],
        ["excessive-depth",raw=>{
          raw.scheduling.records[2].extra=Array.from({length:21}).reduce(value=>[value],null);
        },/JSON nesting limit exceeded/i],
        ["broken-request-reference",raw=>{
          const row=raw.scheduling.records[1];
          assert(row.checkpoint);
          row.checkpoint.requestId="missing-test-request";
        },/checkpoint/],
      ]){
        const raw=JSON.parse(data);
        mutate(raw);
        const badPath=path.join(dir,"phase26-"+kind+".llmlab");
        await fs.writeFile(badPath,JSON.stringify(raw));
        await dialog("打开",badPath);await settleFile();
        const message=await js('document.querySelector(".workbench-announcement").textContent');
        assert.match(message,error,kind);
        assert.equal(await workspaceEvidence(),beforeInvalid,kind+" must preserve workspace and prior review");
        assert.equal(await fs.readFile(file,"utf8"),data,kind+" must preserve original archive");
        rejectedArchiveVariants.push({kind,message});
      }
      // Native picker/IPC boundary on the same UTF-8 project. A separate
      // project test constructs the boundary using legal Chinese file content.
      const ceiling=1024*1024;
      const boundaryPath=path.join(dir,"phase26-at-size-limit.llmlab");
      const oversizedPath=path.join(dir,"phase26-over-size-limit.llmlab");
      assert(Buffer.byteLength(data)<ceiling);
      const boundaryData=data+" ".repeat(ceiling-Buffer.byteLength(data));
      await fs.writeFile(boundaryPath,boundaryData);
      await fs.writeFile(oversizedPath,boundaryData+" ");
      const nativeByteBoundary={exact:(await fs.stat(boundaryPath)).size,over:(await fs.stat(oversizedPath)).size};
      assert.deepEqual(nativeByteBoundary,{exact:ceiling,over:ceiling+1});
      await dialog("打开",boundaryPath);await settleFile();
      await button("已保存实验");
      await wait(()=>js(test("schedule-records")+'?.innerText.match(/未复核/g)?.length===4'),"exactly 1 MiB archive preserves all four records");
      await button("重复文档边界");await button("按原条件复算");
      await wait(()=>js(review+'?.innerText.includes("已复核一致")'),"exactly 1 MiB archive recomputes");
      const beforeOversized=await workspaceEvidence();
      await dialog("打开",oversizedPath);await settleFile();
      nativeByteBoundary.rejection=await js('document.querySelector(".workbench-announcement").textContent');
      assert.match(nativeByteBoundary.rejection,/Project exceeds 1 MiB/i);
      assert.equal(await workspaceEvidence(),beforeOversized,"excess byte must preserve workspace and prior review");
      assert.equal(await fs.readFile(boundaryPath,"utf8"),boundaryData);
      assert.equal(await fs.readFile(oversizedPath,"utf8"),boundaryData+" ");
      assert.equal(await fs.readFile(file,"utf8"),data);
      await dialog("打开",file);await settleFile();
      await button("已保存实验");await button("批次四请求");await button("重命名");
      const rename=`document.querySelector('form[aria-label="重命名记录"] input')`;
      await js(`(()=>{const e=${rename};Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,"批次改名");
        e.dispatchEvent(new Event("input",{bubbles:true}));})()`);
      await button("确认改名");
      await wait(()=>js(test("schedule-records")+'?.innerText.includes("批次改名")'),"renamed experiment");
      await dialog("打开",legacy);await settleFile();
      assert(confirmations.some(item=>!item.accepted&&item.message.startsWith("打开工程并替换当前工作区？")&&item.message.includes("调度实验改动尚未写入")));
      assert(await js(test("schedule-records")+'?.innerText.includes("批次改名")'));
      assert(await js('Boolean('+test("scheduling-dirty")+')'));
      const beforeDirtyClose=await workspaceEvidence();
      const closeCommand="& {\n"+closeScript+"\n} -Owner "+pid+" -KeepDirty";
      await fs.writeFile(path.join(out,"phase26-native-archive-boundaries.json"),JSON.stringify({
        platform:process.platform,pid,rejectedArchiveVariants,nativeByteBoundary,
      },null,2));
      assert.equal(await js("navigator.userActivation.hasBeenActive"),true,"native close requires prior user interaction");
      let dirtyClose;
      try {
        dirtyClose=await exec("powershell.exe",["-NoProfile","-EncodedCommand",Buffer.from(closeCommand,"utf16le").toString("base64")],{timeout:16500});
      } catch (error) {
        const details=String(error.stderr??error.stdout??error.code).slice(0,4200)+"\n"+applicationLog.join("").slice(-3000);
        throw new Error("Native dirty-close driver failed: "+details);
      }
      assert.match(dirtyClose.stdout,/Native dirty close: verified the owned warning dialog/);
      assert.equal(await workspaceEvidence(),beforeDirtyClose,"cancelling native close preserves the unsaved rename and workspace");
      assert.equal(await fs.readFile(file,"utf8"),data);
      await button("删除记录");
      await wait(()=>confirmations.some(item=>item.message.includes("删除实验「批次改名」")&&!item.accepted),"cancelled named delete");
      assert(await js(test("schedule-records")+'?.innerText.includes("批次改名")'));
      allowRecordDeletion=true;
      for(let left=3;left>=0;left--){
        await button("删除记录");
        await wait(()=>js(test("schedule-records")+'?.querySelectorAll("li > button").length==='+left),"remaining records "+left);
      }
      assert(await js('Boolean('+test("scheduling-dirty")+')'));
      const empty=path.join(dir,"phase26-empty.llmlab");
      await dialog("保存 / 另存为",empty);await settleFile();
      const emptied=JSON.parse(await readFile(empty));
      assert.equal(emptied.schemaVersion,6);assert.equal(emptied.scheduling,undefined);
      assert.equal(await fs.readFile(file,"utf8"),data);
      await fs.writeFile(path.join(out,"phase26-production.json"),JSON.stringify({
        entry:"npm.cmd run desktop", platform:process.platform, pids:[firstPid,pid],
        nativeDialogs:true, savedSize:Buffer.byteLength(data), afterRestart:results, e02Checkpoint:{...e02Reopened,terminalNoNext:e02TerminalNoNext,batchHasNoKv:true}, reopenedAdmission, e03Cache:{publication:cache.publication,lookups:cache.lookups,idleBytes:cache.idleBytes,idleSteps:cache.idleSteps,clearedAt:cache.clearedAt,finalReserved:cache.finalReserved,afterRestart:e03AfterRestart},
        noActiveRun:true, beforeReviewUnreviewed:true, originalFileUnchanged:true, discrepancy, resavedDifferenceReproduced:true, invalidFilePreservedCurrentReview:true, rejectedArchiveVariants, legalDifferenceVariants, nativeByteBoundary, cleanCloseBeforeRestart:true, nativeDirtyClosePreserved:true, traceOnOff:true, traceVerdict, restoreBKeptEvidence:true,historicalReviewIsolated, renameCancelDeleteAndV6:true, engineeringPaths, confirmations,
      },null,2));
      console.log("Phase 26 Windows native file and independent restart PASS",pid);
      return;
    }
    if (scheduling) {
      const panel = 'document.querySelector("[data-testid=request-scheduling]")';
      const result = 'document.querySelector("[data-testid=scheduling-result]")';
      const fixed = 'document.querySelector("[data-testid=schedule-fixed]")';
      const continuous = 'document.querySelector("[data-testid=schedule-continuous]")';
      await input("sharedPrefixTokens",384);
      await button("应用部署");
      await wait(()=>js('document.querySelector("[data-testid=shared-prefix-summary]")?.dataset.prefix==="384"'),"prefix applied");
      console.log("Phase 19 production native save");
      await dialog("保存 / 另存为");
      let project;
      try {
        project = await wait(async()=>{try{return JSON.parse(await fs.readFile(file,"utf8"));}catch(e){if(e.code==="ENOENT")return null;throw e;}},"native save");
      } catch (error) {
        console.error("Native save did not produce the fixture",JSON.stringify({
          renderer: await js('document.querySelector(".message")?.innerText').catch(()=>null),
          fixtureDirectory: (await fs.readdir(dir)).filter(name=>name.endsWith(".llmlab")),
        }));
        throw error;
      }
      assert.equal(project.schemaVersion,6);
      async function compare() {
        await js(panel+'?.querySelector("summary").click()');
        await button("载入四请求示例");
        await button("比较调度");
        await wait(()=>js(fixed+'?.dataset.last==="6" && '+continuous+'?.dataset.last==="4"'),"comparison");
        await button("下一步");
        await wait(()=>js(result+'?.dataset.step==="1"'),"step one");
        return await js('['+fixed+','+continuous+'].map(n=>({last:n.dataset.last,wait:n.dataset.wait,active:n.dataset.active,remaining:n.dataset.remaining}))');
      }
      const p20 = 'document.querySelector("[data-testid=prefill-result]")';
      const set = async (label,val) => {
        const sel='document.querySelector('+JSON.stringify('[aria-label="'+label+'"]')+')';
        await js(`(()=>{const e=${sel};
          const proto=e instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto,"value").set.call(e,${JSON.stringify(String(val))});
          e.dispatchEvent(new Event(e instanceof HTMLSelectElement?"change":"input",{bubbles:true}));})()`);
      };
      async function runPrefill() {
        await set("对照视角","prefill");
        await button("载入三请求示例");
        await set("实验公共前缀",0);
        await button("比较调度");
        await wait(()=>js(p20+'?.dataset.end==="7"'),"prefill budget comparison");
        await button("下一步");
        await wait(()=>js(p20+'?.dataset.step==="1"'),"prefill step one");
        const read = ()=>js(p20+'.querySelectorAll("[data-allocations]").length===2&&Array.from('+p20+'.querySelectorAll("[data-allocations]"),e=>({last:e.dataset.last,peak:e.dataset.peak,unused:e.dataset.unused,allocations:JSON.parse(e.dataset.allocations)}))');
        const first=await read();
        await button("下一步");
        await wait(()=>js(p20+'?.dataset.step==="2"'),"prefill step two");
        const second=await read();
        assert.deepEqual(first.map(e=>[e.last,e.peak,e.unused]),[["7","8000331776","3"],["5","8000626688","0"]]);
        assert.deepEqual(second[1].allocations,[{id:"A",input:0,decode:1},{id:"B",input:1,decode:0},{id:"C",input:1,decode:0}]);
        return {first,second};
      }
      const before = await compare();
      assert.deepEqual(before,[{last:"6",wait:"5",active:"A",remaining:"287944704"},{last:"4",wait:"0",active:"A,C",remaining:"110592"}]);
      await shot("before-close","[data-testid=scheduling-result]");
      const beforePrefill=await runPrefill();
      await shot("before-close","[data-testid=prefill-chunked]","p20-production-");
      assert(!JSON.stringify(project).includes("prefill-budget-v1"));
      const activeFile=path.join(dir,"phase21-active.llmlab");
      const coverageRoot='document.querySelector("[data-testid=kv-coverage]")';
      const inspectCoverage=async()=>{
        await set("每步预算 T",5);
        await set("实验公共前缀",1);
        await set("C 输入 Token",2);
        await button("比较调度");
        await button("下一步");
        await button("下一步");
        await wait(()=>js(p20+'?.dataset.step==="2"'),"distinct active experiment");
        await js('void '+coverageRoot+'.querySelector("summary").click()');
        await button("写入后、释放前");
        const data=await js('Array.from('+coverageRoot+'.querySelectorAll("[data-phase]"),e=>[e.dataset.reserved,e.dataset.written,e.dataset.phase])');
        assert.deepEqual(data,[["16","11","write"],["16","11","write"]]);
        return data;
      };
      const warm='document.querySelector("[data-testid=prefill-warm]")';
      const kvWarm='document.querySelector("[data-testid=kv-warm]")';
      async function runReuse() {
        await set("对照视角","prefill");
        await set("预填充比较对象","reuse");
        await button("载入重复文档示例");
        await button("比较调度");
        await wait(()=>js(warm+'?.dataset.last==="7"'),"prefix comparison");
        const cold=await js('['+warm+'.dataset.retained,JSON.parse('+warm+'.dataset.allocations)]');
        assert.deepEqual(cold,["0",[{id:"A",input:4,decode:0}]]);
        for(let step=1;step<=5;step++) {
          await button("下一步");
          await wait(()=>js(p20+'?.dataset.step==='+JSON.stringify(String(step))),"prefix step "+step);
        }
        if(!await js(coverageRoot+'.open')) await js('void '+coverageRoot+'.querySelector("summary").click()');
        const state=await js('['+warm+'.dataset.last,'+warm+'.dataset.hits,'+warm+'.dataset.retained,'+kvWarm+'.dataset.reserved,'+kvWarm+'.dataset.written]');
        assert.deepEqual(state,["7","8","4","12","4"]);
        return {cold,state};
      }
      const coverageBefore=await inspectCoverage();
      await shot("active-save","[data-testid=kv-chunked]","p21-production-");
      await dialog("保存 / 另存为",activeFile);
      const liveBytes=await readNativeSave(activeFile,"active experiment file");
      const liveProject=JSON.parse(liveBytes);
      assert.deepEqual(liveProject,project);
      const reuseFile=path.join(dir,"phase22-active.llmlab");
      const reuseBefore=await runReuse();
      await shot("active-save","[data-testid=kv-warm]","p22-production-");
      await dialog("保存 / 另存为",reuseFile);
      const reuseBytes=await readNativeSave(reuseFile,"Phase 22 saved project");
      assert.equal(reuseBytes,liveBytes);
      const firstPid=pid;
      // Close the real production window and wait for the owning process to exit.
      await cdp("Browser.close").catch(error=>{
        if(error.message!=="Production DevTools connection closed")throw error;
      });
      await wait(()=>{try{process.kill(firstPid,0);return false;}catch(error){if(error.code==="ESRCH")return true;throw error;}},"original production process exit");
      launch=launchDesktop();
      pid=undefined;
      await connect();
      assert.notEqual(pid,firstPid);
      assert.equal(await js('Boolean('+result+')'),false);
      console.log("Phase 19 production native open");
      await dialog("打开",activeFile);
      await wait(()=>js('document.querySelector("[name=sharedPrefixTokens]")?.value==="384"'),"native open");
      assert.equal(await js('Boolean('+result+')'),false);
      assert.equal(await js('Boolean('+p20+')'),false);
      assert.equal(await js('Boolean('+coverageRoot+')'),false);
      assert.equal(await fs.readFile(activeFile,"utf8"),liveBytes);
      const after=await compare();
      assert.deepEqual(after,before);
      await shot("reopened","[data-testid=scheduling-result]");
      const afterPrefill=await runPrefill();
      assert.deepEqual(afterPrefill,beforePrefill);
      await shot("reopened","[data-testid=prefill-chunked]","p20-production-");
      const coverageAfter=await inspectCoverage();
      assert.deepEqual(coverageAfter,coverageBefore);
      await shot("same-file-reopened","[data-testid=kv-chunked]","p21-production-");
      await fs.writeFile(path.join(out,"phase21-production.json"),JSON.stringify({
        file:path.basename(activeFile),pids:[firstPid,pid],bytes:Buffer.byteLength(liveBytes),
        schema:liveProject.schemaVersion,probe:{budget:5,prefix:1,step:2,requests:[["A",4,5],["B",4,2],["C",2,1]]},
        coverageBefore,coverageAfter,formalStateUnchanged:true,temporaryStateNotRestored:true,nativeDialogs:true,
      },null,2));
      await fs.writeFile(path.join(out,"phase20-production.json"),JSON.stringify({
        entry:"npm.cmd run desktop",pids:[firstPid,pid],before:beforePrefill,after:afterPrefill,
        applied:{engine:"sglang",parallel:3,prefix:384},probe:{budget:4,prefix:0},project:project.schemaVersion,
        confirmations,nativeDialogs:true,
      },null,2));
      await fs.writeFile(path.join(out,"phase19-production.json"),JSON.stringify({
        entry:"npm.cmd run desktop",pids:[firstPid,pid],before,after,project:project.schemaVersion,confirmations,nativeDialogs:true,
      },null,2));
      const secondPid=pid;
      await cdp("Browser.close").catch(error=>{if(error.message!=="Production DevTools connection closed")throw error;});
      await wait(()=>{try{process.kill(secondPid,0);return false;}catch(error){if(error.code==="ESRCH")return true;throw error;}},"second production process exit");
      launch=launchDesktop();
      pid=undefined;
      await connect();
      assert.notEqual(pid,firstPid);
      assert.notEqual(pid,secondPid);
      await dialog("打开",reuseFile);
      await wait(()=>js('document.querySelector("[name=sharedPrefixTokens]")?.value==="384"'),"Phase 22 native open");
      await js(panel+'?.querySelector("summary").click()');
      await wait(()=>js(panel+'.open'),"scheduling opens after restart");
      const defaults=await js('['+panel+'.dataset.experimentMode,'+panel+'.dataset.prefillView,'+panel+'.dataset.experimentBudget,'+panel+'.dataset.experimentPrefix,'+panel+'.dataset.clock,'+panel+'.dataset.observation,'+panel+'.dataset.experimentRequests,Boolean('+p20+'),Boolean('+coverageRoot+')]');
      assert.deepEqual(defaults,["batch","classic","4","384","0","start","0",false,false]);
      assert.equal(await fs.readFile(reuseFile,"utf8"),reuseBytes);
      const reuseAfter=await runReuse();
      assert.deepEqual(reuseAfter,reuseBefore);
      await shot("same-file-reopened","[data-testid=kv-warm]","p22-production-");
      await fs.writeFile(path.join(out,"phase22-production.json"),JSON.stringify({
        file:path.basename(reuseFile),pids:[firstPid,pid],bytes:Buffer.byteLength(reuseBytes),schema:liveProject.schemaVersion,
        defaults,reuseBefore,reuseAfter,nativeDialogs:true,projectBytesUnchanged:true,
      },null,2));
      console.log("Phase 22 Windows production PASS",pid);
      return;
    }
    const rows=[await row(0,16384,-14045184,"本次未新增分配")];
    await shot("no-prefix","#outcome");await button("Reset");
    await button("查最小前缀");
    const min=await js('document.querySelector("[data-testid=minimum-prefix]").innerText');
    assert.match(min,/381 Token[\s\S]*380/);
    await input("sharedPrefixTokens",381);
    rows.push(await row(381,16003,0,"实际新增分配"));
    await button("Stop");
    await input("engine","vllm");await button("定位登记操作系统");await button("登记 vllm");await button("返回推理框架");
    await button("查最小前缀");
    assert.match(await js('document.querySelector("[data-testid=minimum-prefix]").innerText'),/384 Token[\s\S]*383/);
    await input("sharedPrefixTokens",384);
    rows.push(await row(384,16000,110592,"实际新增分配"));
    await button("Stop");await input("sharedPrefixTokens",4096);
    await button("查最大上下文");
    const reverse=await js('document.querySelector("[data-testid=maximum-prefix-context]").innerText');
    assert.match(reverse,/10048 Token[\s\S]*10049/);
    await shot("capacity","[data-testid=maximum-prefix-context]");
    rows.push(await row(4096,12288,136949760,"实际新增分配"));
    await js('document.querySelector("[aria-label=\'保存时附带轨迹\']").click()');
    console.log('Production native save');
    await dialog("保存 / 另存为");
    const project=await wait(async()=>{try{return JSON.parse(await fs.readFile(file,"utf8"));}catch{return null;}},"native save");
    assert.equal(project.schemaVersion,6);
    const trace=project.a.trace;
    assert.equal(trace.expected.events.find(e=>e.type==="KV_CACHE_ESTIMATED").diagnostic.inputs.slots,12288);
    assert.equal(trace.expected.events.find(e=>e.type==="RESOURCE_CHECK_COMPLETED").after.capacity.gpu.requiredBytes,8452984832);
    await button("Stop");await dialog("打开");
    await wait(()=>js('document.querySelector("[data-testid=timeline]")?.innerText.includes("已导入")'),"native open");
    assert.equal(await js('document.querySelector("[name=sharedPrefixTokens]").value'),"4096");
    await button("隔离重放轨迹");
    const replay=await wait(()=>js('document.querySelector("[data-testid=trace-verdict]")?.innerText.includes("重放一致")&&document.querySelector("[data-testid=trace-verdict]").innerText'),"isolated replay");
    await shot("replay","[data-testid=trace-verdict]");
    const evidence={entry:"npm.cmd run desktop",pid,rows,min,reverse,project:project.schemaVersion,replay,confirmations,nativeDialogs:true};
    await fs.writeFile(path.join(out,"phase18-production.json"),JSON.stringify(evidence,null,2));
    console.log("Phase 18 Windows production PASS",pid);
  } catch (error) {
    if(sharding && socket?.readyState===WebSocket.OPEN){
      console.error("Phase 27 controls",await productionProbe(`({
        message:document.querySelector('.message')?.textContent,
        section:document.querySelector('.workbench-sections button[aria-pressed=true]')?.textContent,
        active:document.activeElement?.outerHTML?.slice(0,200),
        cards:[...document.querySelectorAll('#gpu-sharding fieldset label')].map(l=>({title:l.title, label:l.textContent, selected:l.firstChild?.checked, disabled:l.firstChild?.disabled})),
        deployment:document.querySelector('.workbench-applied')?.innerText
      })`).catch(()=>null));
    }
    throw error;
  } finally {
    clearTimeout(deadline);
    socket?.close();
    if(pid)await exec("taskkill.exe",["/PID",String(pid),"/T","/F"]).catch(()=>{});
    else if(launch.pid)await exec("taskkill.exe",["/PID",String(launch.pid),"/T","/F"]).catch(()=>{});
  }
}
main().catch((error)=>{console.error(error);process.exitCode=1;});
