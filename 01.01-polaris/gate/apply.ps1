<#
  apply.ps1 — 令牌消费方：拿着 gate 签发的 approval，真正把文件写下去（阶段 V）

  ------------------------------------------------------------
  为什么要有它：gate.ps1 在 enforce 模式下会给 ALLOW 签发 approval，
  但此前没有任何东西去消费它——令牌签发完就躺着，写入还是随便写。
  本脚本是唯一"按规矩写"的执行端：验令牌 → 核指纹 → 单次消费 → 落盘 → 记账。

  用法：
    # 1) 先提案（拿 id）
    pwsh -File propose.ps1 -Agent "main-agent" -Intent update -Targets "30_OUTPUT\x.md" -Reason "..."

    # 2) 把要写的正文先落到暂存文件（不在库里）
    # 3) 消费令牌，把暂存文件覆盖到目标
    pwsh -File apply.ps1 -Token 20261213-101500-abcd -Payload <tmp>\new.md

    # 目标多于一个时，逐个 apply，每个目标消费一次；全部消费完令牌才作废

  退出码：0 已写入　2 令牌不可用（过期/指纹不符/目标不在令牌内）　3 已消费或校验失败
#>
[CmdletBinding()]
param(
    [string]$Token = '',
    [string]$Payload = '',
    [string]$Target = '',
    [string]$MoveTo = '',
    [string]$Agent = 'main-agent',
    [switch]$DryRun,
    [switch]$Help
)

$script:Usage = @"
apply.ps1 —— 令牌消费方（唯一按规矩写文件的入口）

  pwsh -File <install-dir>\_REGISTRY\gate\apply.ps1 -Token <approval id> -Payload <暂存文件绝对路径> [-Target <相对库根路径>]

  -Target  令牌里有多个目标时必填；只有一个目标时可省
  -MoveTo  仅 move/rename：新路径（必须也在令牌 targets 里）
  -DryRun  只验令牌、不写盘

  delete 不需要 -Payload：会弃置到 TRASH\<日期>-<理由>\<原路径>，不真删。
"@

if ($Help -or (-not $Token -and -not $Payload -and -not $MoveTo)) { Write-Host $script:Usage; exit 0 }
if (-not $Token)   { Write-Host "缺 -Token（gate 签发的那串 id）" -ForegroundColor Red; exit 3 }

$ErrorActionPreference = 'Stop'
$GateDir   = Split-Path -Parent $PSCommandPath
$RulesPath = Join-Path $GateDir 'rules.json'
$OkDir     = Join-Path $GateDir 'data\approvals'
$LogPath   = Join-Path $GateDir 'changes.jsonl'

$Rules = Get-Content -LiteralPath $RulesPath -Raw -Encoding UTF8 | ConvertFrom-Json
$Root  = [System.IO.Path]::GetFullPath($Rules.root).TrimEnd('\')
$utf8  = New-Object System.Text.UTF8Encoding($false)
$now   = Get-Date

# ---------- 1) 令牌本体 ----------
$apPath = Join-Path $OkDir ($Token + '.json')
if (-not (Test-Path -LiteralPath $apPath)) {
    Write-Host "令牌不存在：$Token" -ForegroundColor Red
    Write-Host "  enforce 模式下，ALLOW 才会签发 approval；record 模式不签发。" -ForegroundColor DarkGray
    exit 2
}
$AP = Get-Content -LiteralPath $apPath -Raw -Encoding UTF8 | ConvertFrom-Json

# ---------- 2) 指纹（改过 rules 就必须重新提案） ----------
$rulesSha = (Get-FileHash -LiteralPath $RulesPath -Algorithm SHA256).Hash
if ($AP.rules_sha -ne $rulesSha) {
    Write-Host "令牌失效：rules.json 已变更（令牌 $($AP.rules_sha.Substring(0,8)) / 当前 $($rulesSha.Substring(0,8))）" -ForegroundColor Red
    Write-Host "  规则变了就得重新提案——这是设计，不是故障。" -ForegroundColor DarkGray
    exit 2
}

# ---------- 3) 过期 ----------
$expires = [datetime]::Parse(($AP.expires -replace '\.\d+', ''))
if ($now -gt $expires) { Write-Host "令牌已过期：$($AP.expires)" -ForegroundColor Red; exit 2 }

# ---------- 4) 选目标并核对该目标在令牌内 ----------
$targets = @($AP.targets)
$applied = @()
if ($AP.applied) { $applied = @($AP.applied) }
$pending = @($targets | Where-Object { $applied -notcontains $_ })

if ($Target) {
    $norm = ($Target -replace '/', '\').Trim().TrimStart('\')
    $hit = @($pending | Where-Object { $_ -ieq $norm })
    if ($hit.Count -eq 0) {
        Write-Host "目标不在令牌内（或已消费）：$norm" -ForegroundColor Red
        Write-Host ("  令牌待消费目标：" + ($(if ($pending.Count) { $pending -join '、' } else { '（无，全部已消费）' }))) -ForegroundColor DarkGray
        exit 2
    }
    $target = $hit[0]
} else {
    if ($pending.Count -eq 0) { Write-Host "令牌已全部消费完：$Token" -ForegroundColor Red; exit 3 }
    if ($pending.Count -gt 1) {
        Write-Host "令牌含 $($pending.Count) 个目标，必须用 -Target 指定本次写哪一个：" -ForegroundColor Red
        $pending | ForEach-Object { Write-Host "  $_" -ForegroundColor DarkGray }
        exit 2
    }
    $target = $pending[0]
}

# ---------- 5) 动作语义：写正文 / 弃置 / 搬移 ----------
$intent  = [string]$AP.intent
$isMove  = $intent -in @('delete', 'move', 'rename')
$paySha  = '-'
$size    = 0

if (-not $isMove) {
    if (-not $Payload) { Write-Host "动作 $intent 需要 -Payload（要写入的正文文件，绝对路径）" -ForegroundColor Red; exit 3 }
    if (-not (Test-Path -LiteralPath $Payload)) { Write-Host "找不到 -Payload：$Payload" -ForegroundColor Red; exit 3 }
    $payloadFull = (Resolve-Path -LiteralPath $Payload).Path
    if ($payloadFull.StartsWith($Root + '\', [StringComparison]::OrdinalIgnoreCase)) {
        Write-Host "暂存文件不能放在库里（否则它自己成了一次未走门的写入）：$payloadFull" -ForegroundColor Red
        exit 3
    }
    $size   = (New-Object System.IO.FileInfo($payloadFull)).Length
    $paySha = (Get-FileHash -LiteralPath $payloadFull -Algorithm SHA256).Hash
    $dest   = Join-Path $Root $target
} else {
    $src = Join-Path $Root $target
    if (-not (Test-Path -LiteralPath $src)) { Write-Host "源不存在：$target" -ForegroundColor Red; exit 3 }
    if ($intent -eq 'delete') {
        $why  = [string]$AP.reason
        $slug = ($why -replace '[\\/:*?"<>|\s]+', '-')
        if ($slug.Length -gt 24) { $slug = $slug.Substring(0, 24) }
        if (-not $slug) { $slug = 'no-reason' }
        # 目录名带时分秒：同一天、同理由弃置两次时不能撞在同一个文件夹里
        $destRel = "TRASH\$($now.ToString('yyyyMMdd-HHmmss'))-$slug\$target"
    } else {
        if (-not $MoveTo) { Write-Host "动作 $intent 需要 -MoveTo <相对库根的新路径>" -ForegroundColor Red; exit 3 }
        $destRel = ($MoveTo -replace '/', '\').Trim().TrimStart('\')
        if (@($targets) -notcontains $destRel) {
            Write-Host "新路径不在令牌内：$destRel" -ForegroundColor Red
            Write-Host "  提案时把新旧路径都写进 -Targets（逗号分隔），令牌才覆盖这次搬移。" -ForegroundColor DarkGray
            exit 2
        }
    }
    $dest = Join-Path $Root $destRel
    $size = (New-Object System.IO.FileInfo($src)).Length
    if ($intent -ne 'delete') { $paySha = (Get-FileHash -LiteralPath $src -Algorithm SHA256).Hash }
}

if (-not ([System.IO.Path]::GetFullPath($dest).StartsWith($Root + '\', [StringComparison]::OrdinalIgnoreCase))) {
    Write-Host "目标越界：$target" -ForegroundColor Red; exit 3
}

if ($DryRun) {
    if ($isMove) { Write-Host "DryRun 通过：$intent $target → $destRel" -ForegroundColor Green }
    else { Write-Host "DryRun 通过：令牌可用，目标 $target，正文 $([math]::Round($size/1KB,1)) KB" -ForegroundColor Green }
    exit 0
}

# ---------- 6) 落盘 ----------
if ($isMove) {
    if (Test-Path -LiteralPath $dest) { Write-Host "目标已存在，拒绝覆盖：$destRel" -ForegroundColor Red; exit 3 }
}
$destDir = Split-Path -Parent $dest
if (-not (Test-Path -LiteralPath $destDir)) { New-Item -ItemType Directory -Path $destDir -Force | Out-Null }
if ($isMove) { Move-Item -LiteralPath $src -Destination $dest }
else { Copy-Item -LiteralPath $payloadFull -Destination $dest -Force }

# ---------- 7) 令牌记账（单次消费） ----------
$done = @($applied) + @($target)
# 搬移是一次动作、两个目标（旧路径 + 新路径）：两条一起记为已消费，
# 否则令牌永远剩一个"未消费目标"，下一个 agent 会拿着它去写一个不存在的源。
if ($isMove -and $intent -ne 'delete') { $done += $destRel }
$AP | Add-Member -NotePropertyName applied -NotePropertyValue $done -Force
$AP | Add-Member -NotePropertyName last_apply_at -NotePropertyValue ($now.ToString('yyyy-MM-ddTHH:mm:sszzz')) -Force
if (@($targets | Where-Object { $done -notcontains $_ }).Count -eq 0) {
    $AP | Add-Member -NotePropertyName used_at -NotePropertyValue ($now.ToString('yyyy-MM-ddTHH:mm:sszzz')) -Force
}
[System.IO.File]::WriteAllText($apPath, ($AP | ConvertTo-Json -Depth 4), $utf8)

# ---------- 8) 变更账 ----------
$entry = [ordered]@{
    ts = $now.ToString('yyyy-MM-ddTHH:mm:sszzz'); id = $Token; agent = $Agent
    event = 'applied'; action = $intent; target = $(if ($isMove -and $intent -ne 'delete') { $destRel } else { $target }); bytes = $size; sha256 = $paySha
}
if ($isMove) { $entry.src = $target; $entry.dest = $destRel }
[System.IO.File]::AppendAllText($LogPath, (($entry | ConvertTo-Json -Compress) + "`n"), $utf8)

if ($isMove) {
    Write-Host "已$([string]$(if ($intent -eq 'delete') { '弃置' } else { '搬移' }))：$target → $destRel（$([math]::Round($size/1KB,1)) KB）" -ForegroundColor Green
} else {
    Write-Host "已写入：$target（$([math]::Round($size/1KB,1)) KB，sha $($paySha.Substring(0,8))）" -ForegroundColor Green
}
$left = @($targets | Where-Object { $done -notcontains $_ })
if ($left.Count) { Write-Host ("  令牌还剩 " + $left.Count + " 个目标未消费：" + ($left -join '、')) -ForegroundColor DarkGray }
else { Write-Host "  令牌已用完，后续再用会被拒。" -ForegroundColor DarkGray }
exit 0