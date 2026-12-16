<#
  verify-system.ps1 —— 独立校验机制层完整性（不依赖 asset.ps1 / check.ps1）
  作用：拿 .system.sha256 逐条重算，回答"这份机制层还是不是原来那份"，
        镜像、异地副本、恢复演练都能用同一个裁判。
  用法：pwsh -NoProfile -File <install-dir>\_REGISTRY\tools\verify-system.ps1
        pwsh -NoProfile -File ...\verify-system.ps1 -Root <tmp>\restore-test\AssetSystem
  退出码：0 全部一致 / 1 有缺失或不一致
#>
param(
    [string]$Root = '',
    [switch]$Quiet
)
$ErrorActionPreference = 'Stop'
if (-not $Root) { $Root = $PSScriptRoot | Split-Path -Parent | Split-Path -Parent }
$pin = Join-Path $Root '_REGISTRY\.system.sha256'
if (-not (Test-Path -LiteralPath $pin)) {
    Write-Host "找不到指纹清单：$pin" -ForegroundColor Red
    exit 1
}

$ok = 0; $bad = @(); $miss = @()
foreach ($line in (Get-Content -LiteralPath $pin)) {
    if (-not $line.Trim()) { continue }
    $parts = $line -split '  ', 2
    if ($parts.Count -ne 2) { continue }
    $want = $parts[0].Trim().ToLower(); $rel = $parts[1].Trim()
    $p = Join-Path $Root $rel
    if (-not (Test-Path -LiteralPath $p)) { $miss += $rel; continue }
    $got = (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLower()
    if ($got -eq $want) { $ok++ } else { $bad += $rel }
}

$total = $ok + $bad.Count + $miss.Count
if (-not $Quiet) {
    Write-Host ("机制层 {0}" -f $Root) -ForegroundColor Cyan
    Write-Host ("指纹 {0} 条：一致 {1} / 不一致 {2} / 缺失 {3}" -f $total, $ok, $bad.Count, $miss.Count)
    foreach ($x in $bad) { Write-Host "  不一致  $x" -ForegroundColor Red }
    foreach ($x in $miss) { Write-Host "  缺失    $x" -ForegroundColor Yellow }
    if ($bad.Count -eq 0 -and $miss.Count -eq 0) { Write-Host "结论：这份机制层与指纹一致" -ForegroundColor Green }
    else { Write-Host "结论：这份机制层已偏离指纹，不能当作可信控制面" -ForegroundColor Red }
}
if ($bad.Count -eq 0 -and $miss.Count -eq 0) { exit 0 } else { exit 1 }
