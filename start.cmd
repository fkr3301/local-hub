@echo off
rem 双击启动本地集线器，并打开页面。关闭窗口即停止服务。
setlocal
set "NODE=C:\Users\24451\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
if not exist "%NODE%" set "NODE=node"
start "" http://127.0.0.1:7801
"%NODE%" "%~dp0server.mjs"
endlocal
