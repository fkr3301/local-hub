@echo off
chcp 65001 >nul
rem 双击启动本地集线器，并打开页面。关闭窗口即停止服务。
rem 默认使用 PATH 里的 node；也可以设置 LOCAL_HUB_NODE 指向具体的 node.exe。
setlocal
cd /d "%~dp0"
if defined LOCAL_HUB_NODE (
  set "NODE=%LOCAL_HUB_NODE%"
) else (
  set "NODE=node"
)
start "" http://127.0.0.1:7801
"%NODE%" server.mjs
endlocal
