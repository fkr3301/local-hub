# 手机模式：监听局域网地址 + 口令保护。
# 双击 start-phone.cmd 运行；关闭窗口即停止服务。
$ErrorActionPreference = 'Stop'
Set-Location -Path $PSScriptRoot

$tokenFile = Join-Path $PSScriptRoot 'phone-token.txt'
if (Test-Path -LiteralPath $tokenFile) {
  $token = (Get-Content -LiteralPath $tokenFile -Raw).Trim()
} else {
  $bytes = New-Object byte[] 12
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $token = ($bytes | ForEach-Object { $_.ToString('x2') }) -join ''
  Set-Content -LiteralPath $tokenFile -Value $token -Encoding ascii
}

$env:LOCAL_HUB_HOST = '0.0.0.0'
$env:LOCAL_HUB_TOKEN = $token

Write-Host ''
Write-Host '  本地集线器 · 手机模式' -ForegroundColor Cyan
Write-Host "  口令：$token"
Write-Host "  本机：http://127.0.0.1:7801/?token=$token"
$addresses = Get-NetIPAddress -AddressFamily IPv4 |
  Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254*' }
foreach ($address in $addresses) {
  Write-Host ("  手机：http://{0}:7801/?token={1}    ({2})" -f $address.IPAddress, $token, $address.InterfaceAlias)
}
Write-Host ''
Write-Host '  手机打不开时，用管理员 PowerShell 执行一次：' -ForegroundColor Yellow
Write-Host '  New-NetFirewallRule -DisplayName "local-hub 7801" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 7801'
Write-Host ''

& node server.mjs
