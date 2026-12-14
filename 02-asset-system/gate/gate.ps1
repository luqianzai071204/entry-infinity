<#
  gate.ps1 — 单一写入口校验器（阶段 F）
  ------------------------------------------------------------
  作用：任何模型/脚本想动内容根（rules.json 的 root），先把变更写成一份提案 JSON，
        再交给本脚本判定。本脚本只判定、只记账，自己不改任何资产文件。

  判定 = 【路径范围】∩【扩展名风险分级】∩【动作类型】∩【体积/数量上限】

  用法：
    pwsh -NoProfile -File gate.ps1 -Proposal .\data\proposals\xxx.json
    pwsh -NoProfile -File gate.ps1 -Proposal xxx.json -Mode enforce

  退出码：0 = ALLOW　2 = OWNER（需人确认）　3 = DENY（拒绝）　1 = 自身出错
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$Proposal,
    [ValidateSet('record', 'enforce', '')][string]$Mode = '',
    [string]$Owner = '',
    [switch]$Quiet,
    [switch]$NoLog
)

$ErrorActionPreference = 'Stop'
$GateDir   = Split-Path -Parent $PSCommandPath
$RulesPath = Join-Path $GateDir 'rules.json'
$DataDir   = Join-Path $GateDir 'data'
$LogPath   = Join-Path $GateDir 'changes.jsonl'
$OkDir     = Join-Path $DataDir 'approvals'

if (-not (Test-Path -LiteralPath $RulesPath)) { Write-Host "FATAL 找不到 rules.json：$RulesPath" -ForegroundColor Red; exit 1 }
$Rules = Get-Content -LiteralPath $RulesPath -Raw -Encoding UTF8 | ConvertFrom-Json
if ([string]::IsNullOrWhiteSpace($Mode)) { $Mode = $Rules.mode }

foreach ($d in @($DataDir, (Join-Path $DataDir 'proposals'), $OkDir)) {
    if (-not (Test-Path -LiteralPath $d)) { New-Item -ItemType Directory -Path $d -Force | Out-Null }
}

$Root = [System.IO.Path]::GetFullPath($Rules.root).TrimEnd('\')

# ---------- 工具函数 ----------
function Get-Tier([string]$ext) {
    if ([string]::IsNullOrWhiteSpace($ext)) { return 'unknown' }
    $e = $ext.ToLowerInvariant()
    foreach ($t in @('secret', 'binary', 'code', 'safe')) {
        if ($Rules.tiers.$t -contains $e) { return $t }
    }
    return 'unknown'
}

function Resolve-Target([string]$t) {
    if ([string]::IsNullOrWhiteSpace($t)) { return $null }
    $t = $t.Replace('/', '\').Trim()
    if ($t -match '^[A-Za-z]:') { return $null }          # 绝对路径一律不收
    if ($t -match '(^|\\)\.\.(\\|$)') { return $null }    # 不许向上越界
    # 整段只由点组成的目录名（".."、"..."、"...."）一律不收：模型会把 ../../ 归一化成
    # "..../...."，那不是合法目录，放进来等于给穿越开后门。
    if ($t -match '(^|\\)\.+(\\|$)') { return $null }
    # 冒号一律不收：NTFS 备用数据流（a.md:evil）能挂出看不见的内容，正经文件用不上。
    if ($t.Contains(':')) { return $null }
    # 每段尾部的点或空格，Windows 会静默吃掉；吃掉之后可能变成另一个名字（_PRIVATE. -> _PRIVATE）。
    foreach ($seg in $t.Split('\')) {
        if ($seg -match '[ .]$') { return $null }
        if ($seg -match '^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)') { return $null }
    }
    $t = $t.TrimStart('\')
    $full = [System.IO.Path]::GetFullPath((Join-Path $Root $t))
    if (-not $full.StartsWith($Root + '\', [StringComparison]::OrdinalIgnoreCase)) { return $null }
    return $full.Substring($Root.Length + 1)
}

function Find-Scope([string]$rel) {
    $best = $null
    foreach ($s in $Rules.scopes) {
        $p = $s.path
        if ($rel -ieq $p -or $rel.StartsWith($p + '\', [StringComparison]::OrdinalIgnoreCase)) {
            if ($null -eq $best -or $p.Length -gt $best.path.Length) { $best = $s }
        }
    }
    return $best
}

$TierRank = @{ none = 0; safe = 1; code = 2; binary = 3; secret = 3; unknown = 2 }

# 单目标判定：返回 @{ verdict; why }
function Test-Target([string]$rawTarget, [string]$action) {
    $rel = Resolve-Target $rawTarget
    if ($null -eq $rel) {
        return @{ verdict = 'DENY'; why = '路径非法或试图越出库根' }
    }

    # 1) 保护区
    foreach ($p in $Rules.hard_deny_prefix) {
        if ($rel -ieq $p -or $rel.StartsWith($p + '\', [StringComparison]::OrdinalIgnoreCase)) {
            return @{ verdict = 'DENY'; why = "命中保护区 $p" }
        }
    }
    foreach ($f in $Rules.deny_path_fragments) {
        if ($rel.IndexOf($f, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
            return @{ verdict = 'DENY'; why = "路径含禁止片段 $f" }
        }
    }

    # 2) 扩展名
    $ext = [System.IO.Path]::GetExtension($rel)
    # .NET 对 ".env" 这类点文件返回空扩展名（把它当"无扩展名"），会让 .env 绕过
    # deny_ext_anywhere 变成 OWNER。这里把整段点文件当扩展名补回来。
    if (-not $ext -and [System.IO.Path]::GetFileName($rel).StartsWith('.')) {
        $ext = [System.IO.Path]::GetFileName($rel)
    }
    $tier = Get-Tier $ext
    if ($Rules.deny_ext_anywhere -contains $ext.ToLowerInvariant()) {
        return @{ verdict = 'DENY'; why = "凭据类扩展名 $ext，永不进 gate" }
    }
    if ($tier -eq 'binary') {
        # 唯一例外：某 scope 显式声明 max_tier=binary（目前只有 gk）。二进制不可 diff，
        # 所以永远不能靠"默认放行"进来，必须是某个区自己写明了承担这个风险。
        $sc = Find-Scope $rel
        if ($null -ne $sc -and $TierRank[$sc.max_tier] -ge 3 -and ($sc.actions -contains $action)) {
            return @{ verdict = 'ALLOW'; why = "$($sc.id) 显式允许 binary（$ext）" }
        }
        return @{ verdict = 'DENY'; why = "二进制 $ext，不可 diff、不可回溯，须人工搬" }
    }
    if ($tier -eq 'secret') {
        return @{ verdict = 'DENY'; why = "疑似凭据 $ext" }
    }
    if ($tier -eq 'unknown') {
        return @{ verdict = 'OWNER'; why = "扩展名 $ext 未登记，须人工确认归类" }
    }

    # 3) 动作
    if ($Rules.owner_only_actions -contains $action) {
        return @{ verdict = 'OWNER'; why = "动作 $action 只能由人执行" }
    }

    # 4) 路径范围
    $scope = Find-Scope $rel
    if ($null -eq $scope) {
        return @{ verdict = 'DENY'; why = '不在映射表内——停下来问，不要自己发明归位规则' }
    }
    if (-not ($scope.actions -contains $action)) {
        return @{ verdict = 'DENY'; why = "范围 $($scope.id) 不接受 $action" }
    }

    # 5) 分级
    $need = $TierRank[$tier]
    $cap  = $TierRank[$scope.max_tier]
    if ($need -gt $cap) {
        return @{ verdict = 'OWNER'; why = "$tier 超出 $($scope.id) 的 $($scope.max_tier) 上限" }
    }

    return @{ verdict = 'ALLOW'; why = "$($scope.id) / $tier" }
}

# ---------- 读提案 ----------
if (-not (Test-Path -LiteralPath $Proposal)) { Write-Host "FATAL 找不到提案：$Proposal" -ForegroundColor Red; exit 1 }
$P = Get-Content -LiteralPath $Proposal -Raw -Encoding UTF8 | ConvertFrom-Json

$id     = if ($P.id)    { [string]$P.id }    else { 'p' + (Get-Date -Format 'yyyyMMddHHmmss') }
$agent  = if ($P.agent) { [string]$P.agent } else { 'unknown' }
$intent = if ($P.intent) { [string]$P.intent } else { 'update' }
$reason = [string]$P.reason
$targets = @($P.targets)

if ($targets.Count -eq 0) { Write-Host "FATAL 提案没有 targets" -ForegroundColor Red; exit 1 }

# 理由门槛：没写清为什么的变更不算变更（教训：结论没有依据等于没有结论）
$reasonLen = ($reason -replace '\s', '').Length
$reasonVerdict = if ($reasonLen -ge 15) { 'ok' } else { 'weak' }

# 上限
$overCount = $targets.Count -gt $Rules.limits.max_files
$declaredMb = 0
if ($P.expect -and $P.expect.bytes) { $declaredMb = [double]$P.expect.bytes / 1MB }
$overSize = $declaredMb -gt $Rules.limits.max_mb

# ---------- 逐目标判定 ----------
$rows = @()
foreach ($t in $targets) {
    $r = Test-Target ([string]$t) $intent
    $rows += [pscustomobject]@{ target = [string]$t; verdict = $r.verdict; why = $r.why }
}

$verdicts = $rows.verdict
$final = if ($verdicts -contains 'DENY') { 'DENY' }
         elseif ($verdicts -contains 'OWNER') { 'OWNER' }
         else { 'ALLOW' }

$blockers = @()
if ($overCount) { $blockers += "目标数 $($targets.Count) 超上限 $($Rules.limits.max_files)"; $final = 'DENY' }
if ($overSize)  { $blockers += "声明体积 $([math]::Round($declaredMb,1)) MB 超上限 $($Rules.limits.max_mb) MB"; $final = 'DENY' }
if ($reasonVerdict -eq 'weak') { $blockers += '理由过短（少于 15 个非空白字符）'; if ($final -eq 'ALLOW') { $final = 'OWNER' } }

# OWNER 的人确认通道：-Owner "<确认人>" 到场即视为人已点头（必须是人在终端里跑的）。
# 只有 OWNER 能被确认；DENY 不行——拒绝是规则说的，人不该用一句话盖掉规则。
if ($Owner -and $final -eq 'OWNER') { $final = 'ALLOW' }

# ---------- 记账 ----------
$rulesSha = (Get-FileHash -LiteralPath $RulesPath -Algorithm SHA256).Hash
$entry = [ordered]@{
    ts        = (Get-Date).ToString('yyyy-MM-ddTHH:mm:sszzz')
    id        = $id
    agent     = $agent
    intent    = $intent
    mode      = $Mode
    decision  = $final
    blockers  = $blockers
    owner     = $Owner
    reason    = $reason
    targets   = $rows
    rules_sha = $rulesSha
    proposal  = (Split-Path -Leaf $Proposal)
}
$line = ($entry | ConvertTo-Json -Depth 6 -Compress)
$utf8 = New-Object System.Text.UTF8Encoding($false)
# -NoLog 只给自检用：测试条目混进 changes.jsonl 会把"谁改了什么"这条线索冲淡
if (-not $NoLog) { [System.IO.File]::AppendAllText($LogPath, $line + "`n", $utf8) }

# ---------- enforce 才落权 ----------
$approvalPath = $null
if ($Mode -eq 'enforce' -and $final -eq 'ALLOW') {
    $approvalPath = Join-Path $OkDir "$id.json"
    $ok = [ordered]@{
        id = $id; agent = $agent; intent = $intent
        issued_at = (Get-Date).ToString('yyyy-MM-ddTHH:mm:sszzz')
        expires   = (Get-Date).AddHours(24).ToString('yyyy-MM-ddTHH:mm:sszzz')
        rules_sha = $rulesSha
        reason    = $reason
        owner     = $Owner
        owner_at  = $(if ($Owner) { (Get-Date).ToString('yyyy-MM-ddTHH:mm:sszzz') } else { $null })
        targets   = @($rows | ForEach-Object { $_.target })
    }
    [System.IO.File]::WriteAllText($approvalPath, ($ok | ConvertTo-Json -Depth 4), $utf8)
}

# ---------- 输出 ----------
if (-not $Quiet) {
    $color = @{ ALLOW = 'Green'; OWNER = 'Yellow'; DENY = 'Red' }[$final]
    Write-Host ""
    Write-Host "提案 $id　提交者 $agent　动作 $intent　模式 $Mode" -ForegroundColor Cyan
    Write-Host ("-" * 68)
    foreach ($row in $rows) {
        $c = @{ ALLOW = 'Green'; OWNER = 'Yellow'; DENY = 'Red' }[$row.verdict]
        Write-Host ("  {0,-6} {1}" -f $row.verdict, $row.target) -ForegroundColor $c
        Write-Host ("         └ {0}" -f $row.why) -ForegroundColor DarkGray
    }
    Write-Host ("-" * 68)
    Write-Host ("判定：{0}　目标 {1} 个" -f $final, $targets.Count) -ForegroundColor $color
    foreach ($b in $blockers) { Write-Host "  阻断：$b" -ForegroundColor Red }
    if ($Mode -eq 'record') { Write-Host "  record 模式：未写任何文件、未签发令牌，仅记账。" -ForegroundColor DarkGray }
    if ($approvalPath) { Write-Host "  已签发 approval：$approvalPath" -ForegroundColor Green }
    Write-Host ""
}

switch ($final) {
    'ALLOW' { exit 0 }
    'OWNER' { exit 2 }
    default { exit 3 }
}