' 以隐藏窗口启动本地集线器，日志追加到 hub.log。
' 双击本文件即可启动；重复双击不会启动第二个（端口占用会直接退出）。
Dim sh, fso, dir
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dir
sh.Run "cmd /c node server.mjs >> hub.log 2>&1", 0, False
