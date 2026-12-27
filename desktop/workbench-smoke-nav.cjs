// Only shell navigation is shared: feature assertions remain in their original suites.
const toolEntry = '[aria-controls="workbench-tools"]';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const navigationDeadlineMs = 5000;

async function revealWorkbenchControl(js, content, expression, resolveOwner = view => require("electron").BrowserWindow.fromWebContents(view)) {
  const id = await js("("+expression+")?.closest('[hidden].workbench-popup,[hidden][data-workbench-section]')?.id??null");
  if (!id) return;
  const selector = JSON.stringify('[aria-controls="'+id+'"]');
  const panelId = JSON.stringify(id);
  const state = () => js("(()=>{const entry=document.querySelector("+selector+"),panel=document.getElementById("+panelId+");return {exists:Boolean(panel),hidden:panel?.hidden??null,entry: Boolean(entry),interactive:Boolean(entry&&entry.getClientRects().length&&!entry.disabled&&!entry.closest('[inert]')),focused:document.activeElement===entry&&Boolean(entry),documentFocused:document.hasFocus()}})()");
  const owner = resolveOwner(content);
  if (!owner) throw Error("No owner window for navigation to "+id);

  // Electron may return a newly loaded renderer before Windows has granted native
  // foreground focus. Focus the window and WebContents before the DOM button;
  // focusing WebContents after the button can discard that button's focus.
  owner.focus();
  content.focus();
  let observed;
  const focusDeadline = Date.now()+navigationDeadlineMs;
  while (Date.now() < focusDeadline) {
    observed = await state();
    if (observed.exists && observed.hidden === false) return;
    if (owner.isFocused() && content.isFocused() && observed.documentFocused && observed.interactive) {
      if (!observed.focused) {
        await js("void document.querySelector("+selector+")?.focus()");
        observed = await state();
      }
      if (observed.exists && observed.hidden && observed.focused && observed.interactive &&
          observed.documentFocused && owner.isFocused() && content.isFocused()) break;
    }
    await sleep(40);
  }
  if (!observed || !observed.exists || !observed.hidden || !observed.interactive || !observed.focused ||
      !observed.documentFocused || !owner.isFocused() || !content.isFocused()) {
    throw Error("Could not focus workbench control "+id+": "+JSON.stringify({ ...observed, nativeFocused:owner.isFocused(), webContentsFocused:content.isFocused() }));
  }

  // Exactly one genuine keyboard gesture. Never use a DOM click, force the panel
  // visible, or retry delivered input: any actual failure must fail the suite.
  for (const type of ["keyDown", "keyUp"]) content.sendInputEvent({type,keyCode:"Space"});
  const openDeadline = Date.now()+navigationDeadlineMs;
  while (Date.now() < openDeadline) {
    observed = await state();
    if (observed.exists && observed.hidden === false) return;
    await sleep(40);
  }
  throw Error("Could not navigate to "+id+": "+JSON.stringify(observed));
}
module.exports={revealWorkbenchControl,toolEntry};
