<#
  heartbeat.ps1 —— 系统心跳：把"现在什么状态"落成一份 JSON，供人和界面读。

  为什么要有它：以前只有人敲 doctor 才知道系统好坏，人不开窗口，系统就是黑箱。
  这个脚本由计划任务定时唤起，跑完就退（不常驻、不占显存），产物是：
    state\status.json     最新一次快照（界面和 AI 都读这个）
    state\heartbeat.jsonl 历史流水，一行一次，便于看趋势

  用法：
    pwsh -File heartbeat.ps1            # 轻量：doctor + 各探针（约 3 s）
    pwsh -File heartbeat.ps1 -Full      # 连周检一起跑（约 60 s）

  退出码：doctor 有 BAD → 1；否则 0。计划任务据此判成败。
#>
param(
  [switch]$Full,
  [string]$Root = ''
)

$ErrorActionPreference = 'Continue'
# 解析可用的 PowerShell：系统里可能只有 5.1（没有 pwsh 7），
# 写死 pwsh 会让计划任务里的子调用静默失败——报成功、实际什么也没做。
$PS = if (Get-Command pwsh -ErrorAction SilentlyContinue) { (Get-Command pwsh).Source } else { (Get-Command powershell).Source }
# 机制根从本文件位置推出（不再写死）；库根只从 rules.json 取，全系统唯一出处。
$SysRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$SysReg  = Join-Path $SysRoot '_REGISTRY'
$SysSvc  = Join-Path $SysRoot '50_SERVICE'
if (-not $Root) { $Root = ([IO.File]::ReadAllText((Join-Path $SysReg 'gate\rules.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json).root.TrimEnd('\') }


$t0 = Get-Date
$stateDir = Join-Path $SysSvc 'state'
if (-not (Test-Path -LiteralPath $stateDir)) { $null = New-Item -ItemType Directory -Path $stateDir -Force }
$statusP = Join-Path $stateDir 'status.json'
$hbP = Join-Path $stateDir 'heartbeat.jsonl'

$u8 = New-Object System.Text.UTF8Encoding($false)   # 无 BOM：Python 的 json.load 才好读

# ---- 1 doctor（结构化） ----
$doc = $null
try {
  $raw = & $PS -NoProfile -File (Join-Path $SysReg 'tools\doctor.ps1') -Json | Out-String
  $doc = $raw | ConvertFrom-Json
} catch { $doc = $null }

# ---- 2 索引 ----
$index = [pscustomobject]@{ files = 0; with_summary = 0; age_h = $null; at = $null }
$stampP = Join-Path $SysReg 'index\stamp.json'
$filesP = Join-Path $SysReg 'index\files.jsonl'
if (Test-Path -LiteralPath $stampP) {
  try {
    $st = Get-Content -LiteralPath $stampP -Raw -Encoding UTF8 | ConvertFrom-Json
    $index.at = $st.at
    if ($st.at_ts) { $index.age_h = [math]::Round(([DateTimeOffset]::Now.ToUnixTimeSeconds() - [double]$st.at_ts) / 3600, 1) }
    else { $index.age_h = [int](((Get-Date) - [datetime]$st.at).TotalHours) }
    $index.files = [int]$st.files
  } catch {}
}
if (Test-Path -LiteralPath $filesP) {
  $n = 0; $s = 0
  foreach ($ln in [IO.File]::ReadLines($filesP)) {
    if ([string]::IsNullOrWhiteSpace($ln)) { continue }
    $n++
    if ($ln -match '"s"\s*:\s*"[^"]') { $s++ }
  }
  if ($n -gt 0) { $index.files = $n }
  $index.with_summary = $s
}

# ---- 2b 内容层（书的正文有没有进索引） ----
# 为什么单独一节：文件索引只证明"文件在"，不证明"内容可搜"。
# 一本扫描书在文件索引里完全正常，但 nav/search 对它一个字也看不见。
$content = [pscustomobject]@{ docs = 0; chars = 0; text_layer = 0; no_text = 0
                             ocr_pages = 0; need_pages = 0; age_h = $null; at = $null }
$cMeta = Join-Path $SysReg 'index\content\meta.jsonl'
if (Test-Path -LiteralPath $cMeta) {
  $ocrP = 0; $needP = 0; $tl = 0; $nt = 0; $ch = 0; $n = 0
  foreach ($ln in [IO.File]::ReadLines($cMeta)) {
    if ([string]::IsNullOrWhiteSpace($ln)) { continue }
    try { $o = $ln | ConvertFrom-Json } catch { continue }
    $n++
    $ch += [int]($o.chars + $o.ocr_chars)
    if ($o.text_layer -eq $true) { $tl++ }
    if ($o.kind -eq 'pdf' -and -not $o.chars -and $o.pages) { $nt++; $needP += [int]$o.pages }
    elseif (-not $o.chars -and -not $o.ocr_chars) { $nt++ }
    if ($o.ocr_pages) { $ocrP += [int]$o.ocr_pages }
  }
  $content.docs = $n; $content.chars = $ch; $content.text_layer = $tl; $content.no_text = $nt
  $content.ocr_pages = $ocrP; $content.need_pages = $needP
}
$cStamp = Join-Path $SysReg 'index\content\stamp.json'
if (Test-Path -LiteralPath $cStamp) {
  try {
    $cs = Get-Content -LiteralPath $cStamp -Raw -Encoding UTF8 | ConvertFrom-Json
    $content.at = $cs.at
    # 字数以 stamp 为准（只算原生文字层），和 doctor 报的口径保持一致；
    # OCR 字另计，否则两处数字对不上，人会以为哪个坏了。
    if ($null -ne $cs.chars) { $content.chars = [int]$cs.chars }
    if ($cs.at_ts) { $content.age_h = [math]::Round(([DateTimeOffset]::Now.ToUnixTimeSeconds() - [double]$cs.at_ts) / 3600, 1) }
  } catch {}
}

# ---- 3 闸门 ----
$gate = [pscustomobject]@{ changes = 0; last = $null; proposals_total = 0; proposals_unjudged = 0 }
$chP = Join-Path $SysReg 'gate\changes.jsonl'
if (Test-Path -LiteralPath $chP) {
  $lines = @([IO.File]::ReadAllLines($chP) | Where-Object { $_.Trim() })
  $gate.changes = $lines.Count
  if ($lines.Count -gt 0) {
    try { $gate.last = ($lines[-1] | ConvertFrom-Json).at } catch { $gate.last = $null }
  }
}
$propDir = Join-Path $SysReg 'gate\data\proposals'
if (Test-Path -LiteralPath $propDir) {
  $pf = @(Get-ChildItem -LiteralPath $propDir -Filter *.json -File)
  $gate.proposals_total = $pf.Count
  # "未判定"= 提案文件存在，但 changes.jsonl 里没有对应判定记录。
  # 不能把目录里的文件数直接当成待办：那会把历史存档误报成积压。
  $judged = @{}
  if (Test-Path -LiteralPath $chP) {
    foreach ($ln in [IO.File]::ReadAllLines($chP)) {
      try { $o = $ln | ConvertFrom-Json; if ($o.proposal) { $judged[[IO.Path]::GetFileNameWithoutExtension($o.proposal)] = 1 } } catch {}
    }
  }
  $gate.proposals_unjudged = @($pf | Where-Object { -not $judged.ContainsKey($_.BaseName) }).Count
}

# ---- 4 收件箱 ----
$ib = Join-Path $Root '90_INBOX'
$inbox = [pscustomobject]@{ count = 0; oldest_days = $null; over_limit = $false }
if (Test-Path -LiteralPath $ib) {
  $fs = @(Get-ChildItem -LiteralPath $ib -Recurse -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne '.gitkeep' })
  $inbox.count = $fs.Count
  $inbox.over_limit = ($inbox.count -gt 20)
  if ($fs.Count -gt 0) {
    $oldest = $fs | Sort-Object LastWriteTime | Select-Object -First 1
    $inbox.oldest_days = [int]((Get-Date) - $oldest.LastWriteTime).TotalDays
  }
}

# ---- 5 决策链 ----
$sessions = [pscustomobject]@{ count = 0; latest = $null; latest_days = $null }
$sd = Join-Path $SysReg 'sessions'
if (Test-Path -LiteralPath $sd) {
  $ms = @(Get-ChildItem -LiteralPath $sd -Filter *.md -File | Where-Object { $_.Name -ne 'README.md' })
  $sessions.count = $ms.Count
  if ($ms.Count -gt 0) {
    $lastS = $ms | Sort-Object Name -Descending | Select-Object -First 1
    $sessions.latest = $lastS.Name
    $sessions.latest_days = [int]((Get-Date) - $lastS.LastWriteTime).TotalDays
  }
}

# ---- 6 仓库 ----
$git = [pscustomobject]@{}
foreach ($repo in @('_REGISTRY', '30_OUTPUT', '50_SERVICE')) {
  $rp = switch ($repo) { '_REGISTRY' { $SysReg } '50_SERVICE' { $SysSvc } default { Join-Path $Root $repo } }
  if (-not (Test-Path -LiteralPath (Join-Path $rp '.git'))) {
    $git | Add-Member -NotePropertyName ($repo -replace '^30_OUTPUT$', 'output' -replace '^_REGISTRY$', 'registry' -replace '^50_SERVICE$', 'service') `
                      -NotePropertyValue ([pscustomobject]@{ git = $false; dirty = 0 })
    continue
  }
  $dirty = @(git -C $rp status --porcelain 2>$null).Count
  $git | Add-Member -NotePropertyName ($repo -replace '^30_OUTPUT$', 'output' -replace '^_REGISTRY$', 'registry' -replace '^50_SERVICE$', 'service') `
                    -NotePropertyValue ([pscustomobject]@{ git = $true; dirty = $dirty })
}

# ---- 7 周检（可选） ----
$check = $null
if ($Full) {
  try {
    $craw = & $PS -NoProfile -File (Join-Path $SysReg 'tools\check.ps1') -Json | Out-String
    $check = $craw | ConvertFrom-Json | Select-Object at, ok, fail, warn
  } catch { $check = [pscustomobject]@{ at = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'); ok = $false; fail = -1; warn = -1 } }
}

# ---- 7b 写入审计 + 索引自更新 ----
$audit = [pscustomobject]@{ ran = $false; violations = $null; changed = $null; at = $null; samples = @() }
try {
  & $PS -NoProfile -File (Join-Path $SysReg 'tools\audit_writes.ps1') -Quiet | Out-Null
  $ap = Join-Path $SysReg 'gate\data\audit.json'
  if (Test-Path -LiteralPath $ap) {
    $a = Get-Content -LiteralPath $ap -Raw -Encoding UTF8 | ConvertFrom-Json
    $audit = [pscustomobject]@{ ran = $true; violations = [int]$a.violations; changed = [int]$a.changed; at = $a.ts; samples = @($a.samples) }
  }
} catch {}

$watch = [pscustomobject]@{ at = $null; need = $null; age_min = $null }
$wp = Join-Path $SysSvc 'state\watch.json'
if (Test-Path -LiteralPath $wp) {
  try {
    $w = Get-Content -LiteralPath $wp -Raw -Encoding UTF8 | ConvertFrom-Json
    $watch.at = $w.at
    $watch.need = $w.need
    $watch.age_min = [int]((Get-Date) - [datetime]::Parse(($w.at -replace 'T', ' '))).TotalMinutes
  } catch {}
}

# ---- 7c 保洁（令牌归档 / 日志轮转 / 弃置区与收件箱统计） ----
# 为什么挂在这里：这些都是"每天一次就够"的动作，另起一个计划任务等于多一个会挂的钟。
# gc.py 只搬家不删除，最坏情况是没搬成，不会丢证据。
$gcInfo = [pscustomobject]@{ ran = $false; served = $null; rotated = 0; trash = $null; at = $null; sec = $null }
$gcPy = Join-Path $SysSvc 'bin\gc.py'
$pyExe = '<python>\python.exe'
if ((Test-Path -LiteralPath $gcPy) -and (Test-Path -LiteralPath $pyExe)) {
  try {
    & $pyExe $gcPy 2>&1 | Out-Null
    $gp = Join-Path $SysSvc 'state\gc.json'
    if (Test-Path -LiteralPath $gp) {
      $g = Get-Content -LiteralPath $gp -Raw -Encoding UTF8 | ConvertFrom-Json
      $gcInfo = [pscustomobject]@{
        ran = $true; served = [int]$g.approvals.moved; rotated = @($g.rotated).Count
        trash = $g.trash; at = $g.at; sec = $g.sec
      }
    }
  } catch {}
}

# ---- 7d 计划任务体检（静默之后，失败只剩这里看得见） ----
# 静默化的代价：任务崩了不会有人看见弹窗。所以把五个任务的最后一次结果搬进面板，
# 并把 Windows 那几个"看着像错、其实是正常"的返回码翻译成人话。
$taskInfo = @()
try {
  foreach ($tn in @('AssetLibrary-Heartbeat','AssetLibrary-WeeklyCheck','AssetLibrary-IndexWatch','AssetLibrary-Scheduler','AssetLibrary-Panel')) {
    $t = Get-ScheduledTask -TaskName $tn -ErrorAction SilentlyContinue
    if (-not $t) { continue }
    $i = $t | Get-ScheduledTaskInfo
    $rc = [int64]$i.LastTaskResult
    $rcTxt = switch ($rc) {
      0          { '成功' }
      267009     { '正在运行' }
      267011     { '尚未运行过' }
      2147946720 { '已在运行（拒绝新实例，正常）' }
      default    { ('返回码 ' + $rc) }
    }
    $taskInfo += [pscustomobject]@{
      name = $tn; state = [string]$t.State; hidden = [bool]$t.Settings.Hidden
      last = $(if ($i.LastRunTime) { $i.LastRunTime.ToString('yyyy-MM-dd HH:mm:ss') } else { $null })
      rc = $rc; rc_text = $rcTxt
    }
  }
} catch {}

# ---- 7e 机制层镜像（只随周检跑：135 MB 级 io 没必要每天来一次） ----
$mirror = $null
if ($Full) {
  $mw = Join-Path $SysSvc 'bin\mirror.ps1'
  if (Test-Path -LiteralPath $mw) {
    try {
      & $PS -NoProfile -File $mw -Quiet | Out-Null
      $mp = '<mirror-dir>\manifest.json'
      if (Test-Path -LiteralPath $mp) {
        $mm = Get-Content -LiteralPath $mp -Raw -Encoding UTF8 | ConvertFrom-Json
        $mirror = [pscustomobject]@{ at = $mm.at; ok = $mm.ok; files = $mm.files; mb = $mm.mb; dest = $mm.dest }
      }
    } catch {}
  }
}

# ---- 8 汇总 ----
$bad = if ($doc) { [int]$doc.bad } else { 99 }
$warn = if ($doc) { [int]$doc.warn } else { 0 }
$concl = if (-not $doc) { '自检没跑起来（doctor 输出无法解析）' }
         elseif ($bad -gt 0) { "不能开工（$bad 个 BAD / $warn 个 WARN）" }
         elseif ($warn -gt 0) { "可以开工（$warn 个提醒）" }
         else { '干净，可以开工' }

$status = [pscustomobject]@{
  at         = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
  at_ts      = [DateTimeOffset]::Now.ToUnixTimeSeconds()
  root       = $Root
  ok         = ($bad -eq 0)
  conclusion = $concl
  doctor     = [pscustomobject]@{ bad = $bad; warn = $warn; items = $(if ($doc) { @($doc.items) } else { @() }) }
  index      = $index
  content    = $content
  gate       = $gate
  audit      = $audit
  watch      = $watch
  inbox      = $inbox
  sessions   = $sessions
  git        = $git
  gc         = $gcInfo
  tasks      = @($taskInfo)
  mirror     = $mirror
  check      = $check
  duration_ms = [int]((Get-Date) - $t0).TotalMilliseconds
}

[IO.File]::WriteAllText($statusP, ($status | ConvertTo-Json -Depth 8), $u8)

$line = [pscustomobject]@{ at = $status.at; ok = $status.ok; bad = $bad; warn = $warn
                           inbox = $inbox.count; index_files = $index.files; ms = $status.duration_ms } | ConvertTo-Json -Compress
[IO.File]::AppendAllText($hbP, $line + "`n", $u8)

# 流水只留最近 1000 行，避免无限增长
try {
  $all = [IO.File]::ReadAllLines($hbP)
  if ($all.Count -gt 1000) { [IO.File]::WriteAllLines($hbP, $all[($all.Count - 1000)..($all.Count - 1)], $u8) }
} catch {}

Write-Host ("心跳已写：" + $statusP) -ForegroundColor Green
Write-Host ("  " + $status.at + "  " + $concl + "  索引 " + $index.files + " 条  收件箱 " + $inbox.count + " 件  用时 " + $status.duration_ms + " ms")
Write-Host ("  内容 " + $content.docs + " 份/" + [math]::Round($content.chars / 10000) + " 万字；OCR " + $content.ocr_pages + "/" + $content.need_pages + " 页；不可搜 " + $content.no_text + " 份")
if ($Full -and $check) { Write-Host ("  周检 FAIL " + $check.fail + " / WARN " + $check.warn) }
if ($audit.ran) { Write-Host ("  写入审计 未走门 " + $audit.violations + " 条；索引自更新 " + $(if ($null -ne $watch.age_min) { $watch.age_min.ToString() + " 分钟前" } else { '未跑过' })) }

if ($bad -gt 0) { exit 1 } else { exit 0 }