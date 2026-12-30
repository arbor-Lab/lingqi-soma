Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
base = fso.GetParentFolderName(WScript.ScriptFullName)
electron = base & "\..\tools\electron\electron.exe"
If Not fso.FileExists(electron) Then
  electron = base & "\node_modules\electron\dist\electron.exe"
End If
If Not fso.FileExists(electron) Then
  MsgBox "Electron 未安装。请先运行 desktop\start.cmd 查看说明。", 16, "CompanionBot"
  WScript.Quit 1
End If
shell.Run """" & electron & """ """ & base & """", 0, False
