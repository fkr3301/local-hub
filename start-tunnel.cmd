@echo off
chcp 65001 >nul
rem 手机随时访问（不需要开防火墙）：先以手机模式启动集线器，再起一条 Cloudflare 临时隧道。
rem 窗口里会打印 https://xxxx.trycloudflare.com 地址，把它连同 ?token=... 一起在手机上打开。
cd /d "%~dp0"
if not exist "cloudflared.exe" (
  echo 缺少 cloudflared.exe。
  echo 下载：https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe
  echo 保存到本目录后重新运行本脚本。
  pause
  exit /b 1
)
start "" /min powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-phone.ps1"
timeout /t 4 >nul
echo.
echo 隧道启动中，下面出现的 https://...trycloudflare.com 就是手机地址（后面记得加 ?token=...）。
echo 关闭这个窗口即断开隧道。
echo.
"%~dp0cloudflared.exe" tunnel --url http://127.0.0.1:7801 --no-autoupdate
pause
