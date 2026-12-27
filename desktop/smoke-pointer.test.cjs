const assert = require("node:assert/strict");
const {test} = require("node:test");
const {preparePointerTarget,trustedPointerClick} = require("./smoke-pointer.cjs");

function fixture(moveAt) {
  let frames=0, y=50, target;
  const doc = {elementFromPoint:(_x,pointY)=>pointY===y?target:null};
  target={isConnected:true,disabled:false,checkVisibility:()=>true,scrollIntoView(){},
    getBoundingClientRect:()=>({left:0,top:y-10,width:20,height:20}),contains:el=>el===target};
  return {resolve:()=>target,doc,target,frame:async()=>{if(++frames===moveAt)y=90;}};
}
test("waits for deferred dialog focus before measuring center",async()=>{
  const f=fixture(1);
  assert.deepEqual(await preparePointerTarget(f.resolve,f.doc,f.frame),{x:10,y:90});
});
test("rejects a center moved by deferred scroll rather than clicking stale coordinates",async()=>{
  const f=fixture(3);
  assert.equal(await preparePointerTarget(f.resolve,f.doc,f.frame),null);
  assert.deepEqual(await preparePointerTarget(f.resolve,f.doc,f.frame),{x:10,y:90});
});
test("does not press an obscured target or retry a genuinely misdirected gesture",async()=>{
  let probes=0, presses=[];
  const js=async expression=>{
    if(expression.startsWith("(async function preparePointerTarget")) return ++probes===1?null:{x:10,y:90};
    if(expression.includes("const el=")) return true;
    if(expression.includes("?.clear()"))return;
    return {down:false,click:false,wrong:[{type:"pointerdown",target:"other"}]};
  };
  await assert.rejects(trustedPointerClick(js,async(_m,params)=>presses.push(params), "target","run",{pause:async()=>{}}),/Trusted click did not reach target/);
  assert.equal(probes,2);
  assert.deepEqual(presses.map(p=>p.type),["mousePressed","mouseReleased"]);
  assert.equal(presses[0].y,90);
});
test("one delivered trusted gesture succeeds without repeating input",async()=>{
  const presses=[];
  const js=async expression=>{
    if(expression.startsWith("(async function preparePointerTarget")) return {x:10,y:20};
    if(expression.includes("const el="))return true;
    if(expression.includes("?.clear()"))return;
    return {down:true,click:true,wrong:[]};
  };
  await trustedPointerClick(js,async(_m,p)=>presses.push(p),"target","input");
  assert.equal(presses.length,2);
});
