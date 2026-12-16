# mirror.ps1 —— 机制层异地镜像
#
# 为什么需要：内容（<content-root>）有一套自己的位置，机制（<install-dir>）却只有一份。
# C 盘掉了，宪法、门禁、决策链、git 历史一起没。镜像不解决"内容备份"，只解决
# "系统怎么重建"——35 MB 的代价换一次可恢复性，值。
#
# 边界（写死，别改）：
#   · 只镜像机制根，镜像到 <mirror-dir>\AssetSystem，**不进内容库**（进了会被审计当未走门写入）。
#   · /MIR 会让镜像和源完全一致，包括删除——所以镜像永远不是"第二份工作区"，只读不改。
#   · state（运行时产物）不进镜像：里面是 pid、日志、快照，恢复后会自动重建，带过去反而制造假状态。
#
# 用法：pwsh -NoProfile -File mirror.ps1 [-Quiet]
# 退出码：0 成功；1 robocopy 报错（>=8）

param([switch]$Quiet)

$ErrorActionPreference = 'Continue'
$Sys = Split-Path -Parent (Split-Path -Parent $PSCommandPath)   # bin 的上一级 = 50_SERVICE，再上一级 = <install-dir>
$Sys = Split-Path -Parent $Sys
if (-not (Test-Path -LiteralPath (Join-Path $Sys '.asset-system'))) {
    $Sys = '<install-dir>'
}
$Dest = '<mirror-dir>\AssetSystem'
$Manifest = '<mirror-dir>\manifest.json'

if (-not (Test-Path -LiteralPath '<data-drive>\')) {
    Write-Host '镜像失败：E 盘不在' -ForegroundColor Red
    exit 1
}

$argv = @(
    $Sys, $Dest, '/MIR',
    '/XD', 'state', '__pycache__',
    '/XF', '*.pyc',
    '/R:1', '/W:1', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'
)
$out = & robocopy @argv 2>&1
$code = $LASTEXITCODE

if (-not (Test-Path -LiteralPath $Dest)) {
    Write-Host "镜像失败：$Dest 没建起来" -ForegroundColor Red
    exit 1
}
$m = Get-ChildItem -LiteralPath $Dest -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object Length -Sum
$man = [pscustomobject]@{
    at         = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
    source     = $Sys
    dest       = $Dest
    robocopy   = $code
    ok         = ($code -lt 8)
    files      = $m.Count
    mb         = [math]::Round($m.Sum / 1MB, 1)
    note       = '只读镜像：恢复用，不是第二工作区；state 运行时产物不在其中'
}
try {
    New-Item -ItemType Directory -Path (Split-Path -Parent $Manifest) -Force | Out-Null
    [IO.File]::WriteAllText($Manifest, ($man | ConvertTo-Json -Depth 4), (New-Object System.Text.UTF8Encoding($false)))
} catch {}

if (-not $Quiet) {
    Write-Host ("镜像完成：{0} 文件 {1} MB → {2}（robocopy {3}）" -f $man.files, $man.mb, $Dest, $code) -ForegroundColor Green
}
if ($code -ge 8) { exit 1 } else { exit 0 }