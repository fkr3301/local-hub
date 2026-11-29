@echo off
chcp 65001 >nul
rem 打印当前所有访问地址（本机/局域网/隧道），并检查是否活着。
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0where.ps1"
pause
