' Hidden launcher: run a command with no visible window. Waits and returns the real exit code,
' so Task Scheduler sees the child's result instead of an instant "success" from the launcher.
'
' Two calling styles:
'   1) one quoted argument = a full command line (what the AssetLibrary tasks use):
'        wscript.exe //nologo hidden.vbs "cmd /c C:\...\asset.cmd heartbeat"
'   2) several arguments = program + its own arguments (no cmd needed, avoids cmd /c quoting traps):
'        wscript.exe //nologo hidden.vbs "C:\Program Files\PowerShell\7\pwsh.exe" -NoProfile -File X.ps1
Option Explicit

Dim sh, n, i, a, cmdline, rc
n = WScript.Arguments.Count
If n = 0 Then
  WScript.Quit 2
End If

If n = 1 Then
  cmdline = WScript.Arguments(0)
Else
  cmdline = ""
  For i = 0 To n - 1
    a = WScript.Arguments(i)
    If i = 0 And InStr(a, " ") > 0 Then a = """" & a & """"
    If i > 0 Then cmdline = cmdline & " "
    cmdline = cmdline & a
  Next
End If

' 0 = hidden window, True = wait for the child, rc = child exit code
Set sh = CreateObject("WScript.Shell")
rc = sh.Run(cmdline, 0, True)
Set sh = Nothing
WScript.Quit rc