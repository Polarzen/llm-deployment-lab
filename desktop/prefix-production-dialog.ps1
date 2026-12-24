param([int]$Owner,[string]$File,[switch]$Saving,[switch]$Cancel,[switch]$KeepDirty)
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
  [DllImport("user32.dll",EntryPoint="SendMessageW",CharSet=CharSet.Unicode)] private static extern IntPtr SendText(IntPtr h,uint m,IntPtr w,string value);
  [DllImport("user32.dll",EntryPoint="SendMessageW",CharSet=CharSet.Unicode)] private static extern IntPtr ReadText(IntPtr h,uint m,IntPtr w,StringBuilder value);
  [DllImport("user32.dll",EntryPoint="SendMessageW")] private static extern IntPtr SendNumber(IntPtr h,uint m,IntPtr w,IntPtr l);
  [DllImport("user32.dll")] private static extern IntPtr GetParent(IntPtr h);
  [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);
  public static bool CloseWindow(IntPtr h){return PostMessage(h,0x0010,IntPtr.Zero,IntPtr.Zero);}
  public static string Caption(IntPtr h){
    var text=new StringBuilder(1024);
    ReadText(h,0xD,new IntPtr(text.Capacity),text);
    return text.ToString().Replace("&","").Trim();
  }
  public static string ChildCaptions(IntPtr dialog){
    var items=new List<string>();
    EnumChildWindows(dialog,delegate(IntPtr h,IntPtr d){
      if(IsWindowVisible(h)){
        var name=Caption(h);
        if(name.Length>0)items.Add(Class(h)+": "+name);
      }
      return true;
    },IntPtr.Zero);
    return string.Join("; ",items);
  }
  public static bool KeepEditing(IntPtr dialog,string keep,string discard){
    var keepButtons=new List<IntPtr>(); var discardButtons=new List<IntPtr>();
    EnumChildWindows(dialog,delegate(IntPtr h,IntPtr d){
      if(IsWindowVisible(h)&&IsWindowEnabled(h)&&Class(h)=="Button"){
        var label=Caption(h);
        if(label==keep)keepButtons.Add(h);
        if(label==discard)discardButtons.Add(h);
      }
      return true;
    },IntPtr.Zero);
    return keepButtons.Count==1&&discardButtons.Count==1&&PostMessage(keepButtons[0],0x00F5,IntPtr.Zero,IntPtr.Zero);
  }
  public static string Class(IntPtr h){var s=new StringBuilder(100);GetClassName(h,s,s.Capacity);return s.ToString();}
  private static int FilenameScore(IntPtr edit,IntPtr dialog){
    for(IntPtr p=edit;p!=IntPtr.Zero&&p!=dialog;p=GetParent(p)){
      if(GetDlgCtrlID(p)==1148)return 10; // File name combo / extended combo, not search.
      if(Class(p)=="ComboBoxEx32")return 5;
    }
    return 0;
  }
  public static bool Cancel(IntPtr dialog){
    IntPtr cancel=IntPtr.Zero;
    EnumChildWindows(dialog,delegate(IntPtr h,IntPtr data){
      if(IsWindowVisible(h)&&IsWindowEnabled(h)&&Class(h)=="Button"&&GetDlgCtrlID(h)==2){
        cancel=h;return false;
      }
      return true;
    },IntPtr.Zero);
    return cancel!=IntPtr.Zero&&PostMessage(cancel,0x00F5,IntPtr.Zero,IntPtr.Zero);
  }
  public static bool Use(IntPtr dialog,string file,bool saving){
    IntPtr edit=IntPtr.Zero, ok=IntPtr.Zero;int best=0;
    var controls=new List<string>();
    var loneCombos=new List<IntPtr>();
    EnumChildWindows(dialog,delegate(IntPtr h,IntPtr d){
      if(!IsWindowVisible(h)||!IsWindowEnabled(h))return true;
      var cls=Class(h);var id=GetDlgCtrlID(h);
      if(cls=="Edit"){
        var score=FilenameScore(h,dialog);
        controls.Add(id+"/"+Class(GetParent(h))+"/"+GetDlgCtrlID(GetParent(h))+"/"+score);
        if(id==1001&&Class(GetParent(h))=="ComboBox")loneCombos.Add(h);
        if(score>best){best=score;edit=h;}
      }
      if(cls=="Button"&&id==1)ok=h;
      return true;
    },IntPtr.Zero);
    Console.WriteLine("Visible native edit controls (id / parent / score): "+string.Join(", ",controls));
    if(edit==IntPtr.Zero&&loneCombos.Count==1){
      var former=new StringBuilder(32768);
      ReadText(loneCombos[0],0xD,new IntPtr(former.Capacity),former);
      // In this common-dialog variant the only visible combo edit has no
      // stable ancestor ID; validate its default value against app behavior.
      if(saving?(new List<string>{"experiment.llmlab","experiment.llmplan","experiment.json","experiment.md","experiment","report-comparison.json","report-comparison.md","report-comparison"}.Exists(x=>string.Equals(former.ToString(),x,StringComparison.OrdinalIgnoreCase))):former.Length==0)edit=loneCombos[0];
      Console.WriteLine("Unique native filename edit matches expected starting value: "+(edit!=IntPtr.Zero));
    }
    if(edit==IntPtr.Zero||ok==IntPtr.Zero)return false;
    SendNumber(edit,0xB1,IntPtr.Zero,new IntPtr(-1)); // EM_SETSEL: select the existing name.
    SendText(edit,0xC2,new IntPtr(1),file);          // EM_REPLACESEL: edit, notify the combo parent.
    var written=new StringBuilder(32768);
    ReadText(edit,0xD,new IntPtr(written.Capacity),written);
    if(!string.Equals(written.ToString(),file,StringComparison.OrdinalIgnoreCase))return false;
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
if($KeepDirty.IsPresent){
  $candidates=@([Phase18Dialogs]::Owned($Owner) | Where-Object {
    [Phase18Dialogs]::Class($_) -eq 'Chrome_WidgetWin_1' -and
    [Phase18Dialogs]::IsWindowVisible($_) -and
    [Phase18Dialogs]::Caption($_) -like 'LLM Deployment Lab*'
  })
  if($candidates.Count -ne 1){throw "Expected exactly one visible LLM Deployment Lab window for PID $Owner, found $($candidates.Count)"}
  $main=$candidates[0]
  if(![Phase18Dialogs]::CloseWindow($main)){throw 'Could not post WM_CLOSE to the verified Electron main window'}
  $keep='继续编辑'
  $discard='退出并放弃'
  $observed=@()
  for($i=0;$i -lt 55;$i++){
    foreach($h in [Phase18Dialogs]::Owned($Owner)){
      try{
        if($h -eq $main -or [Phase18Dialogs]::Class($h) -ne '#32770' -or ![Phase18Dialogs]::IsWindowVisible($h)){continue}
        # On the hosted Windows desktop the modal can be captioned just
        # "Electron". Require both unique action labels on this owned
        # dialog, and never activate an unknown or discard button.
        if([Phase18Dialogs]::KeepEditing($h,$keep,$discard)){
          Write-Output 'Native dirty close: verified the owned warning dialog and chose Continue editing (Win32)'
          exit 0
        }
        $dialog=[Windows.Automation.AutomationElement]::FromHandle($h)
        if(!$dialog){continue}
        $found=@{}
        $accessible=@()
        $buttons=$dialog.FindAll([Windows.Automation.TreeScope]::Descendants,
          [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::Button))
        foreach($button in $buttons){
          $label=($button.Current.Name -replace '&','').Trim()
          $accessible+=$label
          if($button.Current.IsEnabled -and $label -in @($keep,$discard)){
            if($found.ContainsKey($label)){$found[$label]=$null}else{$found[$label]=$button}
          }
        }
        $target=$found[$keep];$invoke=$null
        if($target -and $found[$discard] -and $target.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern,[ref]$invoke)){
          $invoke.Invoke()
          Write-Output 'Native dirty close: verified the owned warning dialog and chose Continue editing (UIA)'
          exit 0
        }
        $surface=$dialog.Current.Name+' / Win32: '+[Phase18Dialogs]::ChildCaptions($h)+' / UIA buttons: '+($accessible -join ', ')
        if($surface -notin $observed){$observed+=$surface}
      }catch [Windows.Automation.ElementNotAvailableException]{continue}
    }
    Start-Sleep -Milliseconds 150
  }
  throw ('Dirty close dialog was not operable. Observed: '+($observed -join '; ')+'; main visible: '+[Phase18Dialogs]::IsWindowVisible($main))
}
$known=@();$classes=@()
for($i=0;$i -lt 50;$i++){
  foreach($h in [Phase18Dialogs]::Owned($Owner)){
    try {
      $class=[Phase18Dialogs]::Class($h)
      if($class -and $class -notin $classes){$classes+=$class}
      if($class -ne '#32770' -or ![Phase18Dialogs]::IsWindowVisible($h)){continue}
      if($Cancel.IsPresent){
        if([Phase18Dialogs]::Cancel($h)){Write-Output 'Native picker: posted Cancel to owned file dialog';exit 0}
        continue
      }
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
      if([Phase18Dialogs]::Use($h,$File,$Saving.IsPresent)){
        Write-Output 'Native picker: verified Win32 filename and posted confirmation'
        exit 0
      }
    }catch [Windows.Automation.ElementNotAvailableException]{continue}
  }
  Start-Sleep -Milliseconds 150
}
Write-Output ('Native picker unavailable; window classes: ' + ($classes -join ', ') + '; controls: ' + ($known -join ', '))
exit 3
