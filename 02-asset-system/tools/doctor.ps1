# doctor.ps1 —— 新窗口一键自检：这套系统现在到底能不能开工。
# 为什么要有它：冷启动走查发现，新 AI 要跑 5 条命令、还不知道先跑哪条，
# 中间任何一条路径不对就会误判"系统坏了"。这里把判断收敛成一条命令 + 一句结论。
param([switch]$Json)

$ErrorActionPreference = 'Continue'
# 机制根从本文件位置推出；库根只从 rules.json 取。
$SysRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$SysReg  = Join-Path $SysRoot '_REGISTRY'
$root = ([IO.File]::ReadAllText((Join-Path $SysReg 'gate\rules.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json).root.TrimEnd('\')
$script:bad = 0
$script:warn = 0
$script:quiet = $Json.IsPresent
$script:items = New-Object System.Collections.ArrayList
function _Add([string]$lv, [string]$m) { $null = $script:items.Add([pscustomobject]@{ level = $lv; msg = $m }) }
function OK([string]$m) { _Add 'OK' $m;   if (-not $script:quiet) { Write-Host "  [OK]   $m" -ForegroundColor Green } }
function W([string]$m)  { _Add 'WARN' $m; $script:warn++; if (-not $script:quiet) { Write-Host "  [WARN] $m" -ForegroundColor Yellow } }
function B([string]$m)  { _Add 'BAD' $m;  $script:bad++;  if (-not $script:quiet) { Write-Host "  [BAD]  $m" -ForegroundColor Red } }

if (-not $Json) { Write-Host ("`n=== 资产库自检  " + (Get-Date -Format 'yyyy-MM-dd HH:mm') + " ===") -ForegroundColor Cyan }

if (-not (Test-Path -LiteralPath $root)) { B "库根不可达：$root"; exit 1 }
if ((Get-Location).Path.TrimEnd('\') -ne $root) {
  W "当前目录不是库根（$((Get-Location).Path)）——相对路径会失败，先 cd $root"
} else { OK '当前目录是库根' }

$const = Join-Path $SysReg 'CONSTITUTION.md'
if (Test-Path -LiteralPath $const) {
  $ct = [IO.File]::ReadAllText($const, [Text.Encoding]::UTF8)
  $ver = if ($ct -match '版本\s*([0-9]+\.[0-9]+)') { $Matches[1] } else { '?' }
  OK "宪法在（v$ver）"
  $pin = Join-Path $SysReg '.constitution.sha256'
  if (Test-Path -LiteralPath $pin) {
    $h = (([Security.Cryptography.SHA256]::Create().ComputeHash([IO.File]::ReadAllBytes($const))) | ForEach-Object { $_.ToString('x2') }) -join ''
    if ((Get-Content -LiteralPath $pin -Raw -Encoding UTF8) -match [regex]::Escape($h)) { OK '宪法指纹未变' }
    else { B '宪法被改过但没重钉 → tools\pin-constitution.ps1' }
  } else { B '还没有宪法指纹（.constitution.sha256）' }
} else { B '缺宪法 —— 先别开工' }

# 解释器可用性：本机可能根本没有 PowerShell 7，只有系统自带 5.1。
# 写死 pwsh 的脚本在计划任务里会静默失败（报成功、什么也没做），所以这里要显式报出来。
$pwshCmd = Get-Command pwsh -ErrorAction SilentlyContinue
if (-not $pwshCmd) {
  W '系统没有 pwsh 7：脚本走 powershell 5.1（功能不变，稍慢）——请用 asset.cmd 而非 pwsh'
} elseif ($pwshCmd.Source -match 'sandbox_runtime') {
  # 沙箱自带 pwsh：当前窗口能跑，但计划任务/外部终端不能依赖这个路径。
  # 这条不算问题——asset.cmd 就是为这种情况做的——所以不报 WARN，免得每窗都见一次黄字。
  OK 'pwsh 来自 Agent 沙箱（当前窗口可用）；计划任务与外部终端走 asset.cmd，别绑这个路径'
} else {
  OK "pwsh 7 可用：$($pwshCmd.Source)"
}

$rules = Join-Path $SysReg 'gate\rules.json'
$gateP = Join-Path $SysReg 'gate\gate.ps1'
$propP = Join-Path $SysReg 'gate\propose.ps1'
foreach ($f in @($rules, $gateP, $propP)) {
  if (-not (Test-Path -LiteralPath $f)) { B ("缺 " + [IO.Path]::GetFileName($f)) }
}
if (Test-Path -LiteralPath $rules) {
  try { $r = Get-Content -LiteralPath $rules -Raw -Encoding UTF8 | ConvertFrom-Json
        OK "门禁模式 $($r.mode)，$(@($r.scopes).Count) 个登记区" }
  catch { B 'rules.json 解析失败' }
}

$stamp = Join-Path $SysReg 'index\stamp.json'
if (Test-Path -LiteralPath $stamp) {
  try {
    $st = Get-Content -LiteralPath $stamp -Raw -Encoding UTF8 | ConvertFrom-Json
    $ageH = [int](((Get-Date) - [datetime]$st.at).TotalHours)
    if ($ageH -le 72) { OK "索引 $($st.files) 条，$ageH 小时前重建" }
    else { W "索引 $ageH 小时没更新 —— python $root\_REGISTRY\index\build.py" }
  } catch { W 'stamp.json 读不出来' }
} else { W '还没有索引（_REGISTRY\index\stamp.json 不存在）' }

# 内容层：只查"在不在、新不新"，不查质量——质量要真跑检索才知道
$cstamp = Join-Path $SysReg 'index\content\stamp.json'
if (Test-Path -LiteralPath $cstamp) {
  try {
    $cs = Get-Content -LiteralPath $cstamp -Raw -Encoding UTF8 | ConvertFrom-Json
    $cAge = [int](((Get-Date) - [datetime]$cs.at).TotalHours)
    if ($cAge -le 168) { OK "内容索引 $($cs.docs) 份 / $([math]::Round([double]$cs.chars/10000)) 万字，$cAge 小时前" }
    else { W "内容索引 $cAge 小时没更新 —— python $root\_REGISTRY\index\content_build.py" }
  } catch { W 'content\stamp.json 读不出来' }
} else { W '还没有内容索引（书里的字还不能搜）' }

$up = @()
foreach ($pt in @(18080, 18081, 18084, 18085, 18086)) {
  $c = New-Object Net.Sockets.TcpClient
  try { if ($c.ConnectAsync('127.0.0.1', $pt).Wait(150)) { $up += $pt } } catch {} finally { $c.Dispose() }
}
if ($up.Count -gt 0) { OK ("本地模型服务在跑：端口 " + ($up -join ',')) } else { OK '本地模型服务未启动（按需起，正常）' }
$models = Join-Path $root '20_WORK\23_草稿\gatekeeper\models'
if (Test-Path -LiteralPath $models) { OK ("模型文件 " + @(Get-ChildItem -LiteralPath $models -Filter *.gguf).Count + " 个") }
else { W '找不到 gatekeeper\models' }

$sd = Join-Path $SysReg 'sessions'
if (Test-Path -LiteralPath $sd) {
  $last = Get-ChildItem -LiteralPath $sd -Filter *.md -File | Where-Object { $_.Name -ne 'README.md' } |
          Sort-Object Name -Descending | Select-Object -First 1
  if ($last) {
    $d = [int]((Get-Date) - $last.LastWriteTime).TotalDays
    if ($d -le 14) { OK "最近决策链：$($last.Name)（$d 天前）" } else { W "决策链 $d 天没更新（最新 $($last.Name)）" }
  } else { W 'sessions 还是空的 —— 决策链断供' }
} else { B '缺 sessions\ 目录' }

$n = @(Get-ChildItem -LiteralPath (Join-Path $root '90_INBOX') -Recurse -File -ErrorAction SilentlyContinue |
       Where-Object { $_.Name -ne '.gitkeep' }).Count
if ($n -le 20) { OK "收件箱 $n 个文件" } else { W "收件箱积压 $n 个 —— 先分诊" }

foreach ($repo in @('_REGISTRY', '30_OUTPUT')) {
  $rp = if ($repo -eq '_REGISTRY') { $SysReg } else { Join-Path $root $repo }
  if (Test-Path -LiteralPath (Join-Path $rp '.git')) {
    $dirty = @(git -C $rp status --porcelain 2>$null).Count
    if ($dirty -eq 0) { OK "$repo 已提交" } else { W "$repo 有 $dirty 个未提交改动" }
  } else { W "$repo 不是 git 仓库" }
}

if ($Json) {
  $concl = if ($script:bad -gt 0) { "不能开工（$($script:bad) 个 BAD / $($script:warn) 个 WARN）" }
           elseif ($script:warn -gt 0) { "可以开工（$($script:warn) 个提醒）" }
           else { '干净，可以开工' }
  [pscustomobject]@{
    tool       = 'doctor'
    at         = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
    root       = $root
    ok         = ($script:bad -eq 0)
    bad        = $script:bad
    warn       = $script:warn
    conclusion = $concl
    items      = @($script:items)
  } | ConvertTo-Json -Depth 5
  if ($script:bad -gt 0) { exit 1 } else { exit 0 }
}

Write-Host ''
Write-Host '接口契约：<install-dir>\_REGISTRY\API.md（命令 / 退出码 / 跨机接法，动手前看一眼）' -ForegroundColor DarkGray
if ($script:bad -gt 0) {
  Write-Host ("结论：不能开工（{0} 个 BAD / {1} 个 WARN）—— 先修 BAD" -f $script:bad, $script:warn) -ForegroundColor Red
  exit 1
} elseif ($script:warn -gt 0) {
  Write-Host ("结论：可以开工（{0} 个提醒，看一眼再动手）" -f $script:warn) -ForegroundColor Yellow
  exit 0
} else {
  Write-Host '结论：干净，可以开工' -ForegroundColor Green
  exit 0
}
