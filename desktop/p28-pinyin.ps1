param([Parameter(Mandatory=$true)][int]$Owner,[switch]$Toggle)
$ErrorActionPreference='Stop'
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class TestKeyboard {
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint id);
 [DllImport("user32.dll")] public static extern IntPtr GetKeyboardLayout(uint id);
 [DllImport("user32.dll")] public static extern int GetKeyboardLayoutList(int n,[Out] IntPtr[] list);
 [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
 [DllImport("user32.dll")] public static extern void keybd_event(byte vk,byte scan,uint flags,UIntPtr extra);
}
"@
function Get-TestLayout {
 $handle=[TestKeyboard]::GetForegroundWindow()
 [uint32]$proc=0
 $thread=[TestKeyboard]::GetWindowThreadProcessId($handle,[ref]$proc)
 if ($proc -ne $Owner -or $handle -ne (Get-Process -Id $Owner).MainWindowHandle){throw "Test foreground mismatch. Same PID: $($proc -eq $Owner). Sent keys: $script:sent"}
 return [TestKeyboard]::GetKeyboardLayout($thread).ToInt64() -band 65535
}
$script:sent=0
function Send-TestKey([byte]$Code) {
 if((Get-TestLayout) -ne 2052){throw 'The test window has no Chinese input locale.'}
 [TestKeyboard]::keybd_event($Code,0,0,[UIntPtr]::Zero)
 Start-Sleep -Milliseconds 25
 [TestKeyboard]::keybd_event($Code,0,2,[UIntPtr]::Zero)
 $script:sent++
 Start-Sleep -Milliseconds 160
}
$window=(Get-Process -Id $Owner).MainWindowHandle
if(!$window.ToInt64()){throw 'Missing test window'}
[void][TestKeyboard]::SetForegroundWindow($window)
Start-Sleep -Milliseconds 400
for($i=0; $i -lt 240 -and [TestKeyboard]::GetForegroundWindow() -ne $window; $i++){
 Start-Sleep -Milliseconds 250
}
if((Get-TestLayout) -ne 2052){
 $layouts=New-Object IntPtr[] 32
 $count=[TestKeyboard]::GetKeyboardLayoutList(32,$layouts)
 $chinese=$layouts|Where-Object {($_.ToInt64() -band 65535) -eq 2052}|Select-Object -First 1
 if(!$chinese){throw 'No installed Chinese keyboard layout'}
 $target=(Get-Process -Id $Owner).MainWindowHandle
 [void][TestKeyboard]::PostMessage($target,0x50,[IntPtr]::Zero,$chinese)
 Start-Sleep -Milliseconds 500
}
if($Toggle){Send-TestKey 16}
foreach($letter in 'SHIYAN'.ToCharArray()){Send-TestKey ([byte]$letter)}
Start-Sleep -Milliseconds 500
Send-TestKey 32
Start-Sleep -Milliseconds 250
Send-TestKey 9
Write-Output (Get-TestLayout)
