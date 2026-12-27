// CDP smoke actions must wait for deferred focus/scroll and layout to settle.
// No DOM click, no synthetic DOM event, and no retry after real input delivery.
async function preparePointerTarget(resolve, doc = document, frame = () => new Promise(r => requestAnimationFrame(r))) {
  // Modal dismissal and invalid-input focus restoration can run on the next frame.
  await frame();
  await frame();
  const target = resolve();
  if (!target?.isConnected || target.disabled || !target.checkVisibility({contentVisibilityAuto:true})) return null;
  target.scrollIntoView({block:"center",inline:"nearest",behavior:"instant"});
  const point = () => {
    if (resolve() !== target || !target.isConnected || target.disabled) return null;
    const r = target.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    return r.width > 0 && r.height > 0 && target.contains(doc.elementFromPoint(x,y)) ? {x,y} : null;
  };
  const first = point();
  await frame();
  const second = point();
  await frame();
  const third = point();
  const same = (a,b) => a && b && a.x === b.x && a.y === b.y;
  return same(first,second) && same(second,third) ? third : null;
}
async function trustedPointerClick(js, cdp, control, label, options = {}) {
  const deadline = Date.now() + (options.timeoutMs ?? 5000);
  const pause = options.pause ?? (ms => new Promise(r=>setTimeout(r,ms)));
  let point;
  const probe = "(" + preparePointerTarget.toString() + ")(()=>(" + control + "))";
  while (Date.now() < deadline) {
    point = await js(probe);
    if (point) break;
    await pause(24);
  }
  if (!point) throw Error("Pointer target not stable or unobscured: " + label);
  // Verify the exact target at the moment of trusted input, not only at the
  // earlier hit-test. This also makes the diagnostic precise if the UI moves.
  const install = "(()=>{const el=(" + control + ");if(!el||el.disabled||!el.contains(document.elementFromPoint("+point.x+","+point.y+")))return false;" +
    "const result={down:false,click:false,wrong:[]};const listen=e=>{if(!e.isTrusted)return;const hit=e.composedPath().includes(el);if(e.type==='pointerdown')result.down=hit;else result.click=hit;if(!hit)result.wrong.push({type:e.type,target:e.target?.outerHTML?.slice(0,200)});};" +
    "document.addEventListener('pointerdown',listen,true);document.addEventListener('click',listen,true);globalThis.__llmSmokePointer={result,clear:()=>{document.removeEventListener('pointerdown',listen,true);document.removeEventListener('click',listen,true);delete globalThis.__llmSmokePointer;}};return true;})()";
  if (!await js(install)) throw Error("Pointer target changed before input: " + label);
  try {
    for (const type of ["mousePressed","mouseReleased"]) await cdp("Input.dispatchMouseEvent",{type,...point,button:"left",clickCount:1});
    const inputDeadline = Date.now() + (options.timeoutMs ?? 5000);
    let observed;
    do {
      observed = await js("globalThis.__llmSmokePointer?.result??null");
      if (observed?.down && observed.click && !observed.wrong.length) return;
      if (observed?.wrong.length) break;
      await pause(24);
    } while (Date.now() < inputDeadline);
    throw Error("Trusted click did not reach target: " + label + " " + JSON.stringify(observed));
  } finally {
    await js("globalThis.__llmSmokePointer?.clear()");
  }
}
module.exports={preparePointerTarget,trustedPointerClick};
