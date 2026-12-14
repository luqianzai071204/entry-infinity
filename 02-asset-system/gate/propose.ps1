<#
  propose.ps1 — 提交一份变更提案（推荐的唯一姿势）
  ------------------------------------------------------------
  用法（想改一个文件）：
    pwsh -NoProfile -File propose.ps1 `
      -Agent "dsh-harness" -Intent update `
      -Targets "20_WORK\21_工程\dsh\docs\run.md" `
      -Reason "补齐 8090 端口的启动顺序说明，原文档缺 systemd 依赖"

  想改多个：
    -Targets "a.md","b.md"

  只生成提案文件、不判定：加 -DraftOnly

  本脚本不碰任何资产文件，只写一份提案 JSON 再交给 gate.ps1。
#>
[CmdletBinding()]
param(
    [string]$Agent = '',
    [ValidateSet('create', 'update', 'delete', 'move', 'rename')][string]$Intent = '',
    [string[]]$Targets = @(),
    [string]$Reason = '',
    [int]$Bytes = 0,
    [switch]$DraftOnly,
    [switch]$Help,
    [ValidateSet('record', 'enforce', '')][string]$Mode = '',
    [string]$Owner = ''
)

# 无参或 -Help：打印用法直接退出，绝不交互等待。
# 为什么改：这组参数原来是 Mandatory，`pwsh -File propose.ps1` 不带参数会弹交互提示，
# 无人值守的 AI 窗口会一直挂在那里（冷启动走查实测：40 秒不返回，只能强杀）。
$script:Usage = @"
propose.ps1 —— 提交一份变更提案（唯一推荐姿势）

  pwsh -File <install-dir>\_REGISTRY\gate\propose.ps1 -Agent "<你是谁>" -Intent create|update -Targets "<相对库根的路径>" -Reason "<为什么改，至少 15 字>"

  -Intent 共五个值：create / update / delete / move / rename。
          后三个一定会判 OWNER——那是给人做的动作，AI 只负责留痕，不要绕。
  -DraftOnly  只生成提案文件，不判定
  -Mode       record（默认，只记账）/ enforce（真的拦）

  判定：ALLOW=退出码0 可写 ｜ OWNER=2 找人点头并写进 sessions 待办 ｜ DENY=3 换方案
  唯一免门写入点：_REGISTRY\sessions\（只新建自己那份 .md、只追加、不改别人的）
"@

if ($Help -or (-not $Agent -and -not $Intent -and @($Targets).Count -eq 0 -and -not $Reason)) {
    Write-Host $script:Usage
    exit 0
}

$missing = @()
if (-not $Agent)            { $missing += '-Agent' }
if (-not $Intent)           { $missing += '-Intent' }
if (@($Targets).Count -eq 0) { $missing += '-Targets' }
if (-not $Reason)           { $missing += '-Reason' }
if ($missing.Count -gt 0) {
    Write-Host ("缺参数：" + ($missing -join ' ')) -ForegroundColor Red
    Write-Host $script:Usage
    exit 1
}

$ErrorActionPreference = 'Stop'
$GateDir = Split-Path -Parent $PSCommandPath
$PropDir = Join-Path $GateDir 'data\proposals'
if (-not (Test-Path -LiteralPath $PropDir)) { New-Item -ItemType Directory -Path $PropDir -Force | Out-Null }

# 用 pwsh -File 调用时，`-Targets "a","b"` 会被当成一个含引号和逗号的字符串传进来，
# 不会变成数组。所以在脚本内部再做一次规范化，别指望调用方写对。
$clean = @()
foreach ($t in $Targets) {
    foreach ($part in ([string]$t -split ',')) {
        $v = $part.Trim().Trim('"').Trim("'").Trim()
        if ($v) { $clean += $v }
    }
}
if ($clean.Count -eq 0) { Write-Host "FATAL 没有有效的 targets" -ForegroundColor Red; exit 1 }
$Targets = $clean

$id = (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + (-join ((48..57) + (97..122) | Get-Random -Count 4 | ForEach-Object { [char]$_ }))
$obj = [ordered]@{
    id      = $id
    agent   = $Agent
    intent  = $Intent
    reason  = $Reason
    targets = @($Targets)
    expect  = [ordered]@{ files = $Targets.Count; bytes = $Bytes }
    at      = (Get-Date).ToString('yyyy-MM-ddTHH:mm:sszzz')
}
$path = Join-Path $PropDir "$id.json"
$utf8 = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($path, ($obj | ConvertTo-Json -Depth 4), $utf8)

Write-Host "提案已生成：$path" -ForegroundColor Cyan
if ($DraftOnly) { Write-Host "  -DraftOnly：未提交判定。" -ForegroundColor DarkGray; return }

if ([string]::IsNullOrWhiteSpace($Mode)) {
    & (Join-Path $GateDir 'gate.ps1') -Proposal $path -Owner $Owner
} else {
    & (Join-Path $GateDir 'gate.ps1') -Proposal $path -Mode $Mode -Owner $Owner
}
exit $LASTEXITCODE