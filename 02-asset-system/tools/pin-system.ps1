<#
  pin-system.ps1 —— 给机制代码本身钉指纹
  作用：控制面（gate/tools/index/50_SERVICE）的代码一旦被人或模型改过，
        check 的 §16 就会 FAIL。防止"改代码而不是改流程"。
  用法：pwsh -NoProfile -File <install-dir>\_REGISTRY\tools\pin-system.ps1
  改完机制代码 → 跑本脚本 → 跑 check → 在 sessions 记一笔为什么改。
#>
param([switch]$Quiet)
$ErrorActionPreference = 'Stop'
$SysReg  = $PSScriptRoot | Split-Path -Parent
$SysRoot = $SysReg | Split-Path -Parent

$targets = @()
# -Include 只有在 -Path 带通配符时才生效；用 -LiteralPath + 后缀过滤才是稳的。
# 顺带排除 gate\data（基线、令牌、提案每天都在变，钉它等于天天报假警）。
$extOk = @('.ps1', '.py')
foreach ($d in @('gate', 'tools', 'index')) {
    $p = Join-Path $SysReg $d
    if (Test-Path -LiteralPath $p) {
        $targets += Get-ChildItem -LiteralPath $p -Recurse -File -ErrorAction SilentlyContinue |
            Where-Object {
                $extOk -contains $_.Extension -and
                $_.FullName -notmatch '\\__pycache__\\' -and
                $_.FullName -notmatch '\\gate\\data\\' -and
                $_.Name -ne 'pin-system.ps1'
            }
    }
}
$svc = Join-Path $SysRoot '50_SERVICE'
# 接口契约也算机制：它规定别人怎么动手，被悄悄改掉等同于改规矩。
$apiP = Join-Path $SysReg 'API.md'
if (Test-Path -LiteralPath $apiP) { $targets += Get-Item -LiteralPath $apiP }

if (Test-Path -LiteralPath $svc) {
    $targets += Get-ChildItem -LiteralPath $svc -Recurse -File -ErrorAction SilentlyContinue |
        Where-Object {
            # .vbs 也算机制代码：hidden.vbs 决定"计划任务是否弹窗、退出码是否可信"，
            # 它被偷偷改掉，等于控制面的可见性被偷偷改掉。
            (@('.ps1', '.py', '.cmd', '.vbs') -contains $_.Extension) -and
            $_.FullName -notmatch '\\__pycache__\\' -and
            $_.FullName -notmatch '\\state\\'
        }
}

$lines = foreach ($f in ($targets | Sort-Object FullName)) {
    $rel = $f.FullName.Substring($SysRoot.Length).TrimStart('\')
    $h = (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash.ToLower()
    "$h  $rel"
}
$out = Join-Path $SysReg '.system.sha256'
[IO.File]::WriteAllText($out, ($lines -join "`n") + "`n", (New-Object Text.UTF8Encoding($false)))
if (-not $Quiet) {
    Write-Host ("已钉 {0} 个机制文件 → {1}" -f @($lines).Count, $out) -ForegroundColor Green
    Write-Host "下一步：tools\check.ps1（§16 应全对），并确认 selftest 仍 19/19" -ForegroundColor DarkGray
}
