# 打印当前所有可用地址（本机 / 局域网 / 隧道），并检查服务与隧道是否活着。
$dir = $PSScriptRoot
$token = ''
if (Test-Path -LiteralPath (Join-Path $dir 'phone-token.txt')) {
  $token = (Get-Content -LiteralPath (Join-Path $dir 'phone-token.txt') -Raw).Trim()
}

Write-Host ''
Write-Host '  本地集线器 · 当前地址' -ForegroundColor Cyan
if ($token -eq '') {
  Write-Host '  口令：未生成（尚未用手机模式启动过）' -ForegroundColor Yellow
} else {
  Write-Host "  口令：$token"
}

$hubUp = $false
$healthUrl = if ($token -ne '') { "http://127.0.0.1:7801/api/health?token=$token" } else { 'http://127.0.0.1:7801/api/health' }
try {
  $null = Invoke-WebRequest -Uri $healthUrl -UseBasicParsing -TimeoutSec 3
  $hubUp = $true
} catch { $hubUp = $false }
Write-Host ("  服务：{0}" -f $(if ($hubUp) { '运行中 ✓' } else { '未启动 ✗（先跑 start-phone.cmd）' })) -ForegroundColor $(if ($hubUp) { 'Green' } else { 'Red' })

if ($hubUp -and $token -ne '') {
  $listen = Get-NetTCPConnection -LocalPort 7801 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  $scope = if ($listen -and $listen.LocalAddress -eq '0.0.0.0') { '局域网可访问' } else { '仅本机（127.0.0.1）' }
  Write-Host "  监听：$($listen.LocalAddress):7801（$scope）"
  Write-Host "  本机：http://127.0.0.1:7801/?token=$token"
  $addresses = Get-NetIPAddress -AddressFamily IPv4 |
    Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254*' }
  foreach ($address in $addresses) {
    Write-Host ("  局域网：http://{0}:7801/?token={1}    ({2})" -f $address.IPAddress, $token, $address.InterfaceAlias)
  }
}

$tunnelFile = Join-Path $dir 'tunnel-url.txt'
if (Test-Path -LiteralPath $tunnelFile) {
  $tunnelUrl = (Get-Content -LiteralPath $tunnelFile -Raw).Trim()
  $alive = $false
  if ($tunnelUrl -ne '') {
    try {
      $null = Invoke-WebRequest -Uri $tunnelUrl -UseBasicParsing -TimeoutSec 12
      $alive = $true
    } catch { $alive = $false }
  }
  if ($alive) {
    Write-Host "  隧道：$tunnelUrl  ✓" -ForegroundColor Green
  } else {
    Write-Host "  隧道：$tunnelUrl  ✗ 已失效（重启 start-tunnel.cmd 会给出新地址）" -ForegroundColor Yellow
  }
} else {
  Write-Host '  隧道：未使用'
}

Write-Host ''
Write-Host '  手机打不开时：确认地址带 ?token=...；确认不是旧地址；仍不行就用同一 Wi-Fi 或 Tailscale。'
Write-Host ''
