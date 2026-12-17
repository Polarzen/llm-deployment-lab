param([int]$Owner,[string]$File)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class Phase18Dialogs {
  private delegate bool EnumProc(IntPtr h, IntPtr data);
  [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr h, EnumProc f, IntPtr data);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] private static extern int GetDlgCtrlID(IntPtr h);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr h,StringBuilder name,int size);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] private static extern IntPtr SendMessage(IntPtr h,uint m,IntPtr w,string value);
  [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
  public static string Class(IntPtr h){var s=new StringBuilder(100);GetClassName(h,s,s.Capacity);return s.ToString();}
  public static bool Use(IntPtr dialog,string file){
    IntPtr edit=IntPtr.Zero, ok=IntPtr.Zero;
    EnumChildWindows(dialog,delegate(IntPtr h,IntPtr d){var cls=Class(h);var id=GetDlgCtrlID(h);if(cls=="Edit"&&(id==1001||id==1148))edit=h;if(cls=="Button"&&id==1)ok=h;return true;},IntPtr.Zero);
    if(edit==IntPtr.Zero||ok==IntPtr.Zero)return false;
    SendMessage(edit,12,IntPtr.Zero,file);
    return PostMessage(ok,245,IntPtr.Zero,IntPtr.Zero);
  }
  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc f, IntPtr data);
  [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr h, uint option);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  public static IntPtr[] Owned(uint pid) {
    var result=new List<IntPtr>();
    EnumWindows(delegate(IntPtr h, IntPtr d){
      uint actual, parent=0; GetWindowThreadProcessId(h,out actual);
      IntPtr owner=GetWindow(h,4);
      if(owner!=IntPtr.Zero) GetWindowThreadProcessId(owner,out parent);
      if(actual==pid||parent==pid)result.Add(h);
      return true;
    },IntPtr.Zero);
    return result.ToArray();
  }
}
"@
$known=@();$classes=@()
for($i=0;$i -lt 50;$i++){
  foreach($h in [Phase18Dialogs]::Owned($Owner)){
    try {
      $class=[Phase18Dialogs]::Class($h)
      if($class -and $class -notin $classes){$classes+=$class}
      if($class -ne '#32770' -or ![Phase18Dialogs]::IsWindowVisible($h)){continue}
      $dlg=[Windows.Automation.AutomationElement]::FromHandle($h)
      if(!$dlg){continue}
      $members=$dlg.FindAll([Windows.Automation.TreeScope]::Subtree,[Windows.Automation.Condition]::TrueCondition)
      $field=$null;$submit=$null
      $known=@()
      foreach($item in $members){
        $c=$item.Current
        $known+= ('{0}/{1}/{2}' -f $c.ControlType.ProgrammaticName,$c.AutomationId,$c.ClassName)
        if($c.ControlType -eq [Windows.Automation.ControlType]::Edit -and ($c.AutomationId -in @('1001','1148') -or $c.Name -match 'File name|文件名')){$field=$item}
        if($c.ControlType -eq [Windows.Automation.ControlType]::Button -and ($c.AutomationId -eq '1' -or $c.Name -match '^(Open|Save|打开|保存)(\s*\(.*\))?$')){$submit=$item}
      }
      if($field -and $submit){
        $value=$null;$invoke=$null
        if($field.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern,[ref]$value) -and
          $submit.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern,[ref]$invoke) -and
          !$value.Current.IsReadOnly -and $submit.Current.IsEnabled){
          $value.SetValue($File)
          if($value.Current.Value -eq $File){
            Write-Output 'Native picker: verified UI Automation filename and invoked confirmation'
            $invoke.Invoke()
            exit 0
          }
        }
      }
      if([Phase18Dialogs]::Use($h,$File)){
        Write-Output 'Native picker: Win32 filename and confirmation'
        exit 0
      }
    }catch [Windows.Automation.ElementNotAvailableException]{continue}
  }
  Start-Sleep -Milliseconds 150
}
Write-Output ('Native picker unavailable; window classes: ' + ($classes -join ', ') + '; controls: ' + ($known -join ', '))
exit 3
