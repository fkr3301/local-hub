@echo off
chcp 65001 >nul
rem 手机模式：局域网可访问 + 口令保护。关闭窗口即停止服务。
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-phone.ps1"
pause
