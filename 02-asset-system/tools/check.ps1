# 全库周检（check.ps1）v3 —— 十项硬判，任一 FAIL 退出码 1
# 用法：pwsh -File check.ps1
# 建议：每周一次，15 分钟；连续两周 FAIL 0 视为常态达成
#
# v3 改动（2026-12-12）：新增 [10] gate 规则指纹 + gate 自检。
#   这一项拦的是"规则被无声改掉"和"gate 自己坏了还照样报平安"。
#
# v2 改动（2026-12-12）：对齐七区骨架。
#   [3] _LIVE/_ARCHIVE → _ALIAS（并加到期日硬判，见 教训 L9）
#   [4] 收件箱主判 90_INBOX，09_收件箱 作为过渡期存量一并报出
#   [6] session 登记 → 工程目录在 PROJECTS.md 的覆盖
#   [9] 新增：骨架完整性（用 units.csv 读回，不是 Test-Path，见 教训 L12）

param(
  [switch]$Json = $false,
  [string]$Root = '',
  [int]$InboxLimit = 200,
  [string]$AliasExpire = '2027-03-12'
)

# 解析可用的 PowerShell：系统里可能只有 5.1（没有 pwsh 7）。
# 写死 pwsh 会让计划任务里的子调用静默失败——报成功、实际什么也没做。
$PS = if (Get-Command pwsh -ErrorAction SilentlyContinue) { (Get-Command pwsh).Source } else { (Get-Command powershell).Source }
# 机制根从本文件位置推出（不再写死）；库根只从 rules.json 取，全系统唯一出处。
$SysRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$SysReg  = Join-Path $SysRoot '_REGISTRY'
$SysSvc  = Join-Path $SysRoot '50_SERVICE'
if (-not $Root) { $Root = ([IO.File]::ReadAllText((Join-Path $SysReg 'gate\rules.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json).root.TrimEnd('\') }

$fail = 0
$warn = 0
$today = Get-Date
$script:quiet = $Json.IsPresent
$script:sec = '0'
$script:secTitle = ''
$script:items = New-Object System.Collections.ArrayList
function _Add([string]$lv, [string]$m) {
  $null = $script:items.Add([pscustomobject]@{ sec = $script:sec; secTitle = $script:secTitle; level = $lv; msg = $m })
}
function Sec([string]$id, [string]$t) {
  $script:sec = $id; $script:secTitle = $t
  if (-not $script:quiet) { Write-Host "`n[$id] $t" -ForegroundColor Cyan }
}
function Ok([string]$m)   { _Add 'PASS' $m; if (-not $script:quiet) { Write-Host "  PASS  $m" -ForegroundColor Green } }
function Bad([string]$m)  { _Add 'FAIL' $m; $script:fail++; if (-not $script:quiet) { Write-Host "  FAIL  $m" -ForegroundColor Red } }
function Warn([string]$m) { _Add 'WARN' $m; $script:warn++; if (-not $script:quiet) { Write-Host "  WARN  $m" -ForegroundColor Yellow } }

$regPath = Join-Path $SysReg 'registry.json'
if (-not (Test-Path -LiteralPath $regPath)) { Write-Host "缺 registry.json，先跑 seed-registry.ps1" -ForegroundColor Red; exit 1 }
$reg = Get-Content -LiteralPath $regPath -Raw -Encoding UTF8 | ConvertFrom-Json
$living = @($reg.entries | Where-Object { $_.status -eq 'living' })

Sec '1' "living 必须有复核日期"
$noDate = @($living | Where-Object { [string]::IsNullOrWhiteSpace($_.verified_at) })
if ($noDate.Count -eq 0) { Ok "$($living.Count) 条 living 全部有 verified_at" }
else { Bad "$($noDate.Count) 条缺 verified_at：$(($noDate | ForEach-Object { $_.unit }) -join '，')" }

Sec '2' "living 是否过期（stale）"
$stale = @()
foreach ($e in $living) {
  if ([string]::IsNullOrWhiteSpace($e.verified_at)) { continue }
  $d = [datetime]::ParseExact($e.verified_at, 'yyyy-MM-dd', $null)
  $age = ($today - $d).Days
  if ($age -gt [int]$e.ttl_days) { $stale += "$($e.unit)（$age 天 > ttl $($e.ttl_days)）" }
}
if ($stale.Count -eq 0) { Ok "无过期项" } else { Bad "过期 $($stale.Count) 条：$($stale -join '；')" }

Sec '3' "兼容层：不建 _ALIAS、不建软链（2026-12-12 决议）"
$alias = Join-Path $Root '_ALIAS'
if (-not (Test-Path -LiteralPath $alias)) {
  # 决议：所有文件集中 D 盘，同盘不需要跳转；旧路径去向靠 registry 的 legacy_map 反查。
  # 所以"没有 _ALIAS"是期望状态，不是待办。只有在它被建出来时才需要判到期。
  Ok "未建 _ALIAS（符合决议：同盘不建联接）"
} else {
  if ($today -gt [datetime]::ParseExact($AliasExpire, 'yyyy-MM-dd', $null)) {
    Bad "_ALIAS 已过到期日，必须删除（双实现会分叉，见 教训 L9）"
  } else {
    Ok "_ALIAS 未到期（剩 $(([datetime]::ParseExact($AliasExpire,'yyyy-MM-dd',$null) - $today).Days) 天）"
  }
  $broken = @()
  foreach ($j in (Get-ChildItem -LiteralPath $alias -Force -ErrorAction SilentlyContinue)) {
    if ($j.LinkType -in @('Junction','SymbolicLink')) {
      if (-not (Test-Path -LiteralPath $j.Target[0])) { $broken += $j.Name }
    } elseif ($j.PSIsContainer) {
      $broken += "$($j.Name)（不是联接，是实体目录）"
    }
  }
  if ($broken.Count -eq 0) { Ok "全部联接可解析" } else { Bad "异常 $($broken.Count) 个：$($broken -join '，')" }
}

Sec '4' "收件箱是否失控（阈值 $InboxLimit；存量按基线判增长）"
$inboxNew = Join-Path $Root '90_INBOX'
$nNew = @(Get-ChildItem -LiteralPath $inboxNew -Recurse -File -Force -ErrorAction SilentlyContinue).Count
# 存量待分诊期（阶段 E 之前）：不判绝对值，只判"有没有又涨"
# 理由：绝对阈值会让一条已知的遗留问题每周报红，最终把人训练成无视红灯
$baseline = if ($reg.inbox_baseline) { [int]$reg.inbox_baseline } else { $null }
if ($nNew -le $InboxLimit) {
  Ok "90_INBOX $nNew 个文件"
} elseif ($null -ne $baseline) {
  if ($nNew -le $baseline) { Warn "90_INBOX $nNew 个文件，存量待分诊（基线 $baseline，阶段 E 处置）" }
  else { Bad "90_INBOX $nNew 个文件，较基线 $baseline 增加 $($nNew-$baseline)，有新的堆积" }
} else {
  Bad "90_INBOX $nNew 个文件，超阈值且未设基线"
}

Sec '5' "TRASH 是否有超 30 天未清项"
$trash = Join-Path $Root 'TRASH'
if (-not (Test-Path -LiteralPath $trash)) { Warn "未建 TRASH" }
else {
  $old = @(Get-ChildItem -LiteralPath $trash -Directory -Force -ErrorAction SilentlyContinue | Where-Object { ($today - $_.CreationTime).Days -gt 30 })
  if ($old.Count -eq 0) { Ok "无超期项" } else { Bad "$($old.Count) 个目录超 30 天：$(($old | ForEach-Object { $_.Name }) -join '，')" }
}

Sec '6' "工程目录必须在 PROJECTS.md 登记"
$projRoot = Join-Path $Root '20_WORK\21_工程'
$projectsMd = Join-Path $SysReg 'PROJECTS.md'
if (-not (Test-Path -LiteralPath $projRoot)) { Warn "未建 21_工程（阶段 A 之前正常）" }
else {
  # 骨架里预留但还没内容的项目位不算孤儿
  $planned = @('entry-infinity','chat-infinity','dsh','wbos','site','design','设定集','_repos')
  $md = if (Test-Path -LiteralPath $projectsMd) { Get-Content -LiteralPath $projectsMd -Raw -Encoding UTF8 } else { '' }
  $orphan = @(Get-ChildItem -LiteralPath $projRoot -Directory -Force -ErrorAction SilentlyContinue |
              Where-Object { $md -notmatch [regex]::Escape($_.Name) } |
              Where-Object { $planned -notcontains $_.Name })
  if ($orphan.Count -eq 0) { Ok "无孤儿工程" } else { Bad "未登记：$(($orphan | ForEach-Object { $_.Name }) -join '，')" }
}

Sec '7' "同一 unit 不得登记两次"
$dup = @($reg.entries | Group-Object unit | Where-Object { $_.Count -gt 1 })
if ($dup.Count -eq 0) { Ok "无重复条目" } else { Bad "重复：$(($dup | ForEach-Object { $_.Name }) -join '，')" }

Sec '8' "living 的代码项目必须有 git"
# 空占位目录不算项目（0 文件的壳还没成为项目）；容器本身也不算（它只是父目录）
$noGit = @($living | Where-Object { $_.class -eq 'project' -and $_.unit -ne '20_WORK\21_工程' -and $_.git -eq $false -and [int]$_.files -gt 0 -and $_.unit -notmatch '凭据|交付|docs|sessions' })
if ($noGit.Count -eq 0) { Ok "全部有 git" } else { Warn "$($noGit.Count) 个 living 项目无 git：$(($noGit | ForEach-Object { $_.unit }) -join '，')" }

Sec '9' "骨架完整性（读回 units.csv，不认 Test-Path）"
$unitsCsv = Join-Path $SysReg 'data\units.csv'
if (-not (Test-Path -LiteralPath $unitsCsv)) { Bad "缺 units.csv，先跑 scan.ps1" }
else {
  $units = Import-Csv -LiteralPath $unitsCsv
  $needTop = @('10_SOURCE','20_WORK','30_OUTPUT','40_ARCHIVE','90_INBOX','_PRIVATE')
  $have = @($units | Select-Object -ExpandProperty unit)
  $missTop = @($needTop | Where-Object { $have -notcontains $_ })
  if ($missTop.Count -gt 0) { Bad "缺顶层区：$($missTop -join '，')" } else { Ok "6 个顶层区齐全" }

  $leaf = @($units | Where-Object { $_.level -eq '3' })
  # 声明值而非派生值：结构一变就必须有人来这里确认并改数，这正是这一项要拦的。
  # 2026-12-12：24 → 23，因为 31_交付\资料包 内容全部迁走后空壳删除（来源原件去了 10_SOURCE\13_参考\设定集原件）。
  $ExpectedLeaf = 23
  if ($leaf.Count -eq $ExpectedLeaf) { Ok "三级叶节点 $($leaf.Count) 个（与声明一致）" }
  elseif ($leaf.Count -gt $ExpectedLeaf) { Warn "三级叶节点 $($leaf.Count) 个，多于声明的 $ExpectedLeaf，确认后改声明值" }
  else { Bad "三级叶节点仅 $($leaf.Count) 个，少于声明的 $ExpectedLeaf" }

  $bogus = @($units | Where-Object { $_.unit -match '\.(jpg|png|pdf|md|txt|zip|docx|epub)$' })
  if ($bogus.Count -eq 0) { Ok "无以文件名命名的假单元" } else { Bad "假单元 $($bogus.Count) 个" }
}

Sec '10' "写入口 gate 的规则指纹与自检"
# 这一项拦的是"规则被无声改掉"：规则变了但没人重钉指纹，说明有人绕过了 gate 的正常流程。
# 注意它是防误改、防漂移，不是防恶意——同一个人有写权限就能同时改规则和指纹。
$gateDir  = Join-Path $SysReg 'gate'
$rulesP   = Join-Path $gateDir 'rules.json'
$fpP      = Join-Path $gateDir 'data\fingerprint.json'
$logP     = Join-Path $gateDir 'changes.jsonl'
if (-not (Test-Path -LiteralPath $rulesP)) {
  Bad "缺 gate\rules.json（阶段 F 未建或已被删）"
} elseif (-not (Test-Path -LiteralPath $fpP)) {
  Bad "缺 rules 指纹，跑 gate\pin-rules.ps1 钉一次"
} else {
  $shaNow = (Get-FileHash -LiteralPath $rulesP -Algorithm SHA256).Hash
  $shaPin = (Get-Content -LiteralPath $fpP -Raw -Encoding UTF8 | ConvertFrom-Json).rules_sha256
  if ($shaNow -eq $shaPin) { Ok "rules.json 指纹与钉住的一致" }
  else { Bad "rules.json 已被改动但未重钉（现 $($shaNow.Substring(0,12))… / 钉 $($shaPin.Substring(0,12))…）；若确属有意修改，跑 gate\pin-rules.ps1" }

  # 自检：13 个用例必须全过。gate 自己坏了比没有 gate 更危险——它会给出假的安心。
  $st = Join-Path $gateDir 'selftest.ps1'
  if (Test-Path -LiteralPath $st) {
    & $PS -NoProfile -File $st *> $null
    if ($LASTEXITCODE -eq 0) { Ok "gate 自检 16 例全过" }
    else { Bad "gate 自检未通过（exit $LASTEXITCODE），gate 本身可能已坏" }
  } else { Warn "缺 selftest.ps1，gate 正确性无人验证" }

  if (Test-Path -LiteralPath $logP) {
    $n = @(Get-Content -LiteralPath $logP -ErrorAction SilentlyContinue).Count
    Ok "变更日志 $n 条（gate\changes.jsonl）"
  } else { Warn "变更日志为空——gate 建好后还没有任何提案经过" }
}

Sec '11' "内容导航索引新鲜度"
$ci = Join-Path $PSScriptRoot 'check-index.ps1'
if (Test-Path -LiteralPath $ci) {
  $out = & $PS -NoProfile -File $ci
  $code = $LASTEXITCODE
  $out | Where-Object { $_ -match '^(OK|WARN)' } | ForEach-Object {
    if ($_ -match '^OK') { Ok ($_ -replace '^OK\s+', '') } else { Warn ($_ -replace '^WARN\s+', '') }
  }
  if (-not $script:quiet) { $out | Where-Object { $_ -match '^\s{8}' } | ForEach-Object { Write-Host $_ -ForegroundColor DarkGray } }
  $sawWarn = @($out | Where-Object { $_ -match '^WARN' }).Count -gt 0
  if ($code -ne 0 -and -not $sawWarn) { Warn '索引检查异常退出' }
} else { Warn '缺 check-index.ps1，索引腐坏无人发现' }

Sec '12' "脚本编码（UTF-8 无 BOM + 中文 = 在 PowerShell 5.1 下写出乱码路径）"
$encRoots = @(
  ($SysReg),
  (Join-Path $root '20_WORK\23_草稿\gatekeeper\bin'),
  (Join-Path $root '40_ARCHIVE\03_迁移脚本')
)
$badEnc = @()
foreach ($r in $encRoots) {
  Get-ChildItem -LiteralPath $r -Recurse -Filter *.ps1 -File -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -notmatch '\\TRASH\\|\\_repos\\|node_modules' } | ForEach-Object {
      $b = [IO.File]::ReadAllBytes($_.FullName)
      $hasBom = ($b.Length -ge 3 -and $b[0] -eq 239 -and $b[1] -eq 187 -and $b[2] -eq 191)
      if (-not $hasBom -and [Text.Encoding]::UTF8.GetString($b) -match '[^\x00-\x7F]') {
        $badEnc += $_.FullName.Replace($root + '\', '')
      }
    }
}
if ($badEnc.Count -eq 0) { Ok '自家脚本编码一致（含中文的都有 BOM）' }
else {
  Warn "$($badEnc.Count) 个脚本是 UTF-8 无 BOM 且含中文，用 5.1 跑会写出乱码目录"
  if (-not $script:quiet) { $badEnc | Select-Object -First 6 | ForEach-Object { Write-Host ('        ' + $_) -ForegroundColor DarkGray } }
}

Sec '13' "宪法与薄壳（CONSTITUTION 是全库最高约束，改它必须重钉）"
function _Sha([string]$path) {
  (([Security.Cryptography.SHA256]::Create().ComputeHash([IO.File]::ReadAllBytes($path))) |
    ForEach-Object { $_.ToString('x2') }) -join ''
}

$const = Join-Path $SysReg 'CONSTITUTION.md'
$pinF  = Join-Path $SysReg '.constitution.sha256'
$shellList = @(
  @{ name = 'AGENTS.md'; path = (Join-Path $root 'AGENTS.md'); needVer = $false },
  @{ name = 'CLAUDE.md'; path = (Join-Path $root 'CLAUDE.md'); needVer = $false },
  @{ name = 'SKILL.md';  path = (Join-Path $env:USERPROFILE '.agents\skills\d-pan-asset-library\SKILL.md'); needVer = $true }
)

$pinned = @{}
if (Test-Path -LiteralPath $pinF) {
  foreach ($ln in (Get-Content -LiteralPath $pinF)) {
    if ($ln -match '^\s*#') { continue }
    $f = ($ln.Trim() -split '\s+')
    if ($f.Count -ge 2) { $pinned[$f[1]] = $f[0] }
  }
}

if (-not (Test-Path -LiteralPath $const)) { Bad '缺 CONSTITUTION.md——全库失去最高约束' }
else {
  $ver = 'unknown'
  $ctext = [IO.File]::ReadAllText($const, [Text.Encoding]::UTF8)
  if ($ctext -match '版本\s*([0-9]+\.[0-9]+)') { $ver = $Matches[1] }
  $hNow = _Sha $const

  if (-not $pinned.ContainsKey('CONSTITUTION.md')) { Bad '宪法从未钉过（缺 .constitution.sha256 里的记录）' }
  elseif ($hNow -eq $pinned['CONSTITUTION.md']) { Ok "宪法 v$ver 指纹一致（$($hNow.Substring(0,12))…）" }
  else { Bad "宪法被改过但没重钉（现 $($hNow.Substring(0,12))… ≠ 钉 $($pinned['CONSTITUTION.md'].Substring(0,12))…）→ 跑 pin-constitution.ps1，并在 sessions 写修订记录" }

  foreach ($sh in $shellList) {
    if (-not (Test-Path -LiteralPath $sh.path)) { Warn "薄壳缺失：$($sh.name)"; continue }
    $st = [IO.File]::ReadAllText($sh.path, [Text.Encoding]::UTF8)
    if ($st -notmatch 'CONSTITUTION\.md') { Warn "$($sh.name) 没指向宪法"; continue }
    $hSh = _Sha $sh.path
    if (-not $pinned.ContainsKey($sh.name)) { Warn "$($sh.name) 没被钉过，改它不会被发现" }
    elseif ($hSh -ne $pinned[$sh.name]) { Bad "$($sh.name) 被改过但没重钉 → 跑 pin-constitution.ps1" }
    else { Ok "薄壳在位且未改：$($sh.name)" }

    if ($sh.needVer) {
      if ($st -match '宪法版本[：:]\s*([0-9]+\.[0-9]+)') {
        if ($Matches[1] -ne $ver) { Warn "skill 薄壳写的是 v$($Matches[1])，宪法是 v$ver" }
      } else { Warn 'skill 薄壳没写版本号' }
    }
  }

  $sd = Join-Path $SysReg 'sessions'
  if (-not (Test-Path -LiteralPath $sd)) { Bad '缺 sessions\ 目录——决策链无处落地' }
  else {
    $lastS = Get-ChildItem -LiteralPath $sd -Filter '*.md' -File |
      Where-Object { $_.Name -ne 'README.md' } | Sort-Object Name -Descending | Select-Object -First 1
    if (-not $lastS) { Warn 'sessions 里没有任何窗口记录——决策链断供' }
    else {
      $d = [int]((Get-Date) - $lastS.LastWriteTime).TotalDays
      if ($d -le 14) { Ok "决策链最近一份：$($lastS.Name)（$d 天前）" }
      else { Warn "决策链已 $d 天没更新（最新 $($lastS.Name)）——要么没干活，要么收工没写" }
    }
  }
}

Sec '14' "新窗口友好度（一条命令能不能自检、决策链区是否干净、收件箱是否积压）"
$doc = Join-Path $SysReg 'tools\doctor.ps1'
if (Test-Path -LiteralPath $doc) { Ok 'doctor.ps1 在位（新窗口一条命令自检）' }
else { Bad '缺 tools\doctor.ps1 —— 新窗口只能自己摸环境，容易误判系统坏了' }

$sd2 = Join-Path $SysReg 'sessions'
if (Test-Path -LiteralPath $sd2) {
  $junk = @(Get-ChildItem -LiteralPath $sd2 -File | Where-Object { $_.Extension -ne '.md' })
  if ($junk.Count -eq 0) { Ok 'sessions 只有 .md（免门区没有夹带别的东西）' }
  else { Warn "sessions 里有 $($junk.Count) 个非 .md 文件：$(($junk | ForEach-Object { $_.Name }) -join ', ')" }
}

$inbox = Join-Path $root '90_INBOX'
if (Test-Path -LiteralPath $inbox) {
  $nIn = @(Get-ChildItem -LiteralPath $inbox -Recurse -File -ErrorAction SilentlyContinue |
           Where-Object { $_.Name -ne '.gitkeep' }).Count
  if ($nIn -le 20) { Ok "收件箱 $nIn 个文件" }
  else { Warn "收件箱积压 $nIn 个（阈值 20）——先分诊再往回放新东西" }
}

$propP2 = Join-Path $SysReg 'gate\propose.ps1'
if (Test-Path -LiteralPath $propP2) {
  $pt2 = [IO.File]::ReadAllText($propP2, [Text.Encoding]::UTF8)
  if ($pt2 -match 'Mandatory\s*=\s*\$true' -and $pt2 -notmatch 'Usage') { Warn 'propose.ps1 仍用 Mandatory 参数：无参调用会挂住等人输入' }
  else { Ok 'propose.ps1 无参不会挂住（有用法提示）' }
}
Sec '15' "写入校验是否真的咬住（enforce + 未消费令牌 + 未走门审计 + 索引自更新）"
$rulesP = Join-Path $SysReg 'gate\rules.json'
$gateMode = 'record'
if (Test-Path -LiteralPath $rulesP) { $gateMode = (Get-Content -LiteralPath $rulesP -Raw -Encoding UTF8 | ConvertFrom-Json).mode }
if ($gateMode -eq 'enforce') { Ok 'gate 处于 enforce（ALLOW 才签发令牌，apply 才写）' }
else { Warn "gate 仍是 $gateMode 模式：写入不会被抓，建议切 enforce" }

$apDir = Join-Path $SysReg 'gate\data\approvals'
if (Test-Path -LiteralPath $apDir) {
  $nowT = Get-Date
  $open = @(Get-ChildItem -LiteralPath $apDir -Filter *.json -File -ErrorAction SilentlyContinue | Where-Object {
      try { $a = Get-Content -LiteralPath $_.FullName -Raw -Encoding UTF8 | ConvertFrom-Json } catch { return $false }
      (-not $a.used_at) -and ([datetime]::Parse(($a.expires -replace '\.\d+', '')) -gt $nowT)
    })
  if ($open.Count -le 5) { Ok "未消费且未过期的令牌 $($open.Count) 个（正常水位 ≤5）" }
  else { Warn "有 $($open.Count) 个令牌签了没用：要么忘记 apply，要么提案写得过宽" }
}

$audP = Join-Path $SysReg 'gate\data\audit.json'
if (-not (Test-Path -LiteralPath $audP)) { Warn '还没有写入审计结果：先跑 audit -Snapshot 立基线' }
else {
  $aud = Get-Content -LiteralPath $audP -Raw -Encoding UTF8 | ConvertFrom-Json
  $audDays = [int](((Get-Date) - [datetime]::Parse(($aud.ts -replace '\.\d+', ''))).TotalDays)
  if ($aud.violations -gt 0) { Bad "未走门写入 $($aud.violations) 条（见 gate\data\audit.json 的 samples）" }
  elseif ($audDays -le 9) { Ok "写入审计干净（0 条未走门，$audDays 天前）" }
  else { Warn "写入审计已 $audDays 天没跑：未走门写入可能错过" }
}

$watchP = Join-Path $SysSvc 'state\watch.json'
if (Test-Path -LiteralPath $watchP) {
  $w = Get-Content -LiteralPath $watchP -Raw -Encoding UTF8 | ConvertFrom-Json
  $wMin = [int](((Get-Date) - [datetime]::Parse(($w.at -replace '[T]', ' '))).TotalMinutes)
  if ($wMin -le 40) { Ok "索引自更新在跑（最近一次 $wMin 分钟前，本次重算 $($w.need) 条）" }
  else { Warn "索引自更新 $wMin 分钟没跑了：查计划任务 AssetLibrary-IndexWatch" }
} else { Warn '索引自更新还没跑过：跑一次 asset.ps1 watch' }

Sec '16' '控制面自身有没有被悄悄改过（机制代码指纹）'
$sysShaP = Join-Path $SysReg '.system.sha256'
if (-not (Test-Path -LiteralPath $sysShaP)) { Warn '还没有机制代码指纹：跑 tools\pin-system.ps1 立一份' }
else {
  $bad = 0; $miss = 0; $tot = 0
  foreach ($line in (Get-Content -LiteralPath $sysShaP -Encoding UTF8)) {
    if (-not $line.Trim()) { continue }
    $parts = $line -split '\s{2,}', 2
    if ($parts.Count -lt 2) { continue }
    $want = $parts[0].Trim(); $rel = $parts[1].Trim()
    $abs = Join-Path $SysRoot $rel
    $tot++
    if (-not (Test-Path -LiteralPath $abs)) { $miss++; continue }
    $h = (Get-FileHash -LiteralPath $abs -Algorithm SHA256).Hash.ToLower()
    if ($h -ne $want.ToLower()) { $bad++; Write-Host ("    改过: " + $rel) -ForegroundColor Yellow }
  }
  if ($bad -eq 0 -and $miss -eq 0) { Ok "机制代码指纹全对（$tot 个文件）" }
  else { Bad "机制代码被动过：改 $bad 个、缺 $miss 个（共 $tot 个）——不是维护窗口就是绕过流程改了控制面" }
}

if ($Json) {
  [pscustomobject]@{
    tool  = 'check'
    at    = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
    root  = $Root
    ok    = ($fail -eq 0)
    fail  = $fail
    warn  = $warn
    items = @($script:items)
  } | ConvertTo-Json -Depth 5
  if ($fail -gt 0) { exit 1 } else { exit 0 }
}

Write-Host ("`n结果：FAIL {0} / WARN {1}" -f $fail, $warn) -ForegroundColor $(if ($fail -gt 0) { 'Red' } else { 'Green' })
if ($fail -gt 0) { exit 1 } else { exit 0 }