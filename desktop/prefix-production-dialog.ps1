param([int]$Owner,[string]$File)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$root=[Windows.Automation.AutomationElement]::RootElement
for($i=0;$i -lt 60;$i++){
  foreach($dlg in $root.FindAll([Windows.Automation.TreeScope]::Children,[Windows.Automation.Condition]::TrueCondition)){
    if($dlg.Current.ProcessId -ne $Owner -or $dlg.Current.ClassName -ne '#32770'){continue}
    $members=$dlg.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)
    $field=$null;$submit=$null
    foreach($item in $members){
      if($item.Current.ControlType -eq [Windows.Automation.ControlType]::Edit -and $item.Current.AutomationId -in @('1001','1148')){$field=$item}
      if($item.Current.ControlType -eq [Windows.Automation.ControlType]::Button -and $item.Current.AutomationId -eq '1'){$submit=$item}
    }
    if($field -and $submit){
      $value=$field.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
      $value.SetValue($File)
      $submit.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
      exit 0
    }
  }
  Start-Sleep -Milliseconds 150
}
throw 'Native Windows file picker did not expose file name and confirm controls.'
