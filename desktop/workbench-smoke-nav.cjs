// Only shell navigation is shared: feature assertions remain in their original suites.
const toolEntry = '[aria-controls="workbench-tools"]';
async function revealWorkbenchControl(js, content, expression) {
  const id = await js("("+expression+")?.closest('[hidden].workbench-popup,[hidden][data-workbench-section]')?.id??null");
  if (!id) return;
  const selector = JSON.stringify('[aria-controls="'+id+'"]');
  await js("void document.querySelector("+selector+").focus()");
  content.focus();
  for (const type of ["keyDown", "keyUp"]) content.sendInputEvent({type, keyCode:"Space"});
  for (let i=0;i<30;i++){
    if(await js("!document.getElementById("+JSON.stringify(id)+")?.hidden")) return;
    await new Promise(resolve=>setTimeout(resolve,40));
  }
  throw Error("Could not navigate to "+id);
}
module.exports={revealWorkbenchControl,toolEntry};
