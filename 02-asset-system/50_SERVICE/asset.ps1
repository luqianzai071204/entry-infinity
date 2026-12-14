<#
  asset.ps1 —— 资产库门面：所有动作收敛成一个入口，人和 AI 用同一套命令。

  为什么要有它：封装调研发现，人有 5 条命令要记、AI 每次要自己拼路径，
  谁都可能记错。这里把"做什么"和"怎么做"分开：你只说做什么，路径和参数在这里。

  用法：
    pwsh -File <install-dir>\50_SERVICE\asset.ps1 status            # 看系统现在怎样
    pwsh -File <install-dir>\50_SERVICE\asset.ps1 status -Json      # 同上，机器读
    pwsh -File <install-dir>\50_SERVICE\asset.ps1 doctor            # 开工前自检
    pwsh -File <install-dir>\50_SERVICE\asset.ps1 check             # 全库周检（约 50 s）
    pwsh -File <install-dir>\50_SERVICE\asset.ps1 heartbeat         # 立刻采一次并写状态
    pwsh -File <install-dir>\50_SERVICE\asset.ps1 find "守门模型"    # 查东西叫什么
    pwsh -File <install-dir>\50_SERVICE\asset.ps1 inbox             # 收件箱积压与最老一件
    pwsh -File <install-dir>\50_SERVICE\asset.ps1 propose -Agent x -Intent update -Targets a.md -Reason "..." -Bytes 100
    pwsh -File <install-dir>\50_SERVICE\asset.ps1 serve [端口]      # 起本地面板（按需，不常驻）
    pwsh -File <install-dir>\50_SERVICE\asset.ps1 lan on|off|status # 跨机接入开关（on = 同网段可连，仍要 key）
    pwsh -File <install-dir>\50_SERVICE\asset.ps1 selftest        # 门禁自检（19 例，约 40 s）

  退出码：沿用被调用工具（doctor/check/gate 的 0/1/2/3），门面自己不发明退出码。
#>
param(
  [Parameter(Position = 0)][string]$Cmd = 'help',
  [Parameter(Position = 1, ValueFromRemainingArguments = $true)]$Rest
)

$ErrorActionPreference = 'Continue'
# 解析可用的 PowerShell：系统里可能只有 5.1（没有 pwsh 7），
# 写死 pwsh 会让计划任务里的子调用静默失败——报成功、实际什么也没做。
$PS = if (Get-Command pwsh -ErrorAction SilentlyContinue) { (Get-Command pwsh).Source } else { (Get-Command powershell).Source }

# 机制根 = 本文件所在目录（<sys>\50_SERVICE）的上一级；库根只从 rules.json 取。
$svc = $PSScriptRoot
$sys = Split-Path -Parent $svc
$reg = Join-Path $sys '_REGISTRY'
$root = ([IO.File]::ReadAllText((Join-Path $reg 'gate\rules.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json).root.TrimEnd('\')
$state = Join-Path $svc 'state'
$statusP = Join-Path $state 'status.json'

function Usage {
  @'
资产库门面（50_SERVICE\asset.ps1）

  status [-Json]        系统现在怎样（读 state\status.json，不现场跑重活）
  heartbeat [-Full]     立刻采集一次；-Full 连周检一起跑
  doctor [-Json]        开工前自检（2 s）
  check [-Json]         全库周检 14 项（约 50 s）
  find <词> [--zone x]  反查"这东西叫什么、在哪"
  inbox                 收件箱积压 + 最老一件等了几天
  propose <参数>        提一份变更提案（参数原样透传给 gate\propose.ps1）
  apply -Token <id> -Payload <文件>   消费令牌，按规矩把文件写下去
  audit [-Snapshot]     未走门写入审计（-Snapshot 重立基线）
  e2e [--keep]          正式验收：判定矩阵、令牌、弃置/搬移、审计、索引、调度器、面板、计划任务
  watch [--once|--status]  索引自更新（默认跑一次增量）
  serve [端口]          起本地面板，默认 8899（不常驻，Ctrl+C 结束）
  help                  本说明
'@
}

function Show-Status([bool]$AsJson) {
  if (-not (Test-Path -LiteralPath $statusP)) {
    if ($AsJson) {
      [pscustomobject]@{ ok = $false; reason = 'state\status.json 不存在'; hint = '先跑 heartbeat' } | ConvertTo-Json
    } else {
      Write-Host '还没有状态文件。先跑一次：' -ForegroundColor Yellow
      Write-Host "  pwsh -File $svc\asset.ps1 heartbeat" -ForegroundColor Yellow
    }
    return 2
  }
  $s = Get-Content -LiteralPath $statusP -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($AsJson) { $s | ConvertTo-Json -Depth 8; return 0 }

  $ageH = [int](((Get-Date) - [datetime]$s.at).TotalHours)
  $color = if ($s.ok) { 'Green' } else { 'Red' }
  Write-Host ("`n资产库状态  " + $s.at + "（" + $ageH + " 小时前）") -ForegroundColor Cyan
  Write-Host ("  结论   " + $s.conclusion) -ForegroundColor $color
  Write-Host ("  探针   BAD " + $s.doctor.bad + " / WARN " + $s.doctor.warn)
  Write-Host ("  索引   " + $s.index.files + " 条，带摘要 " + $s.index.with_summary + " 条，新鲜度 " + $s.index.age_h + " h")
  Write-Host ("  收件箱 " + $s.inbox.count + " 件" + $(if ($s.inbox.oldest_days -ne $null) { "，最老一件等了 " + $s.inbox.oldest_days + " 天" } else { '' }))
  Write-Host ("  闸门   " + $s.gate.changes + " 条判定，提案存档 " + $s.gate.proposals_total + " 份，未判定 " + $s.gate.proposals_unjudged)
  if ($s.audit -and $s.audit.ran) {
    $color2 = if ([int]$s.audit.violations -gt 0) { 'Yellow' } else { 'Gray' }
    Write-Host ("  审计   未走门 " + $s.audit.violations + " 条 / 变更 " + $s.audit.changed + " 条") -ForegroundColor $color2
  }
  if ($s.watch -and $null -ne $s.watch.age_min) { Write-Host ("  索引自更新   " + $s.watch.age_min + " 分钟前（重算 " + $s.watch.need + " 条）") }
  Write-Host ("  仓库   _REGISTRY 未提交 " + $s.git.registry.dirty + " 项 / 30_OUTPUT 未提交 " + $s.git.output.dirty + " 项")
  if ($s.check) { Write-Host ("  周检   FAIL " + $s.check.fail + " / WARN " + $s.check.warn + "（" + $s.check.at + "）") }
  if ($ageH -ge 48) { Write-Host "  提醒   状态已 $ageH 小时没更新，定时任务可能没跑" -ForegroundColor Yellow }
  Write-Host ''
  if ($s.ok) { return 0 } else { return 1 }
}

switch ($Cmd.ToLower()) {
  'status' {
    $asJson = @($Rest) -contains '-Json' -or @($Rest) -contains '--json'
    exit (Show-Status $asJson)
  }
  'heartbeat' {
    & $PS -NoProfile -File (Join-Path $svc 'bin\heartbeat.ps1') @Rest
    exit $LASTEXITCODE
  }
  'doctor' {
    & $PS -NoProfile -File (Join-Path $reg 'tools\doctor.ps1') @Rest
    exit $LASTEXITCODE
  }
  'check' {
    & $PS -NoProfile -File (Join-Path $reg 'tools\check.ps1') @Rest
    exit $LASTEXITCODE
  }
  'find' {
    if (-not $Rest -or $Rest.Count -eq 0) { Write-Host '用法：asset.ps1 find "要查的意思"' -ForegroundColor Yellow; exit 1 }
    python (Join-Path $reg 'index\nav.py') @Rest
    exit $LASTEXITCODE
  }
  'inbox' {
    $ib = Join-Path $root '90_INBOX'
    $fs = @(Get-ChildItem -LiteralPath $ib -Recurse -File -Force -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -ne '.gitkeep' })
    Write-Host ("`n收件箱：" + $fs.Count + " 件（阈值 20，超过就该分诊）") -ForegroundColor Cyan
    if ($fs.Count -gt 0) {
      $oldest = $fs | Sort-Object LastWriteTime | Select-Object -First 1
      Write-Host ("  最老一件：" + $oldest.Name + "（等了 " + [int]((Get-Date) - $oldest.LastWriteTime).TotalDays + " 天）") -ForegroundColor $(if (((Get-Date) - $oldest.LastWriteTime).TotalDays -gt 7) { 'Yellow' } else { 'Gray' })
      Write-Host '  分诊去向：10_SOURCE（素材）/ 20_WORK（要做的东西）/ 30_OUTPUT（成品）/ TRASH（不要了）'
    }
    Write-Host ''
    exit 0
  }
  'propose' {
    & $PS -NoProfile -File (Join-Path $reg 'gate\propose.ps1') @Rest
    exit $LASTEXITCODE
  }
  'apply' {
    & $PS -NoProfile -File (Join-Path $reg 'gate\apply.ps1') @Rest
    exit $LASTEXITCODE
  }
  'e2e' {
    $py = '<python>\python.exe'
    if (-not (Test-Path -LiteralPath $py)) { $py = 'python' }
    & $py (Join-Path $reg 'tools\e2e.py') @Rest
    exit $LASTEXITCODE
  }
  'audit' {
    & $PS -NoProfile -File (Join-Path $reg 'tools\audit_writes.ps1') @Rest
    exit $LASTEXITCODE
  }
  'watch' {
    $py = '<python>\python.exe'
    if (-not (Test-Path -LiteralPath $py)) { $py = 'python' }
    $w = Join-Path $reg 'index\watch.py'
    if (-not (@($Rest) -contains '--status') -and -not (@($Rest) -contains '--loop')) { $Rest = @($Rest) + '--once' }
    & $py $w @Rest
    exit $LASTEXITCODE
  }
  'sched' {
    # 调度器的生命周期。动作：start | stop | status | key
    $act = if ($Rest -and @($Rest).Count -gt 0) { ([string]@($Rest)[0]).ToLower() } else { 'status' }
    $py = '<python>\python.exe'
    if (-not (Test-Path -LiteralPath $py)) { $py = 'python' }
    $schedPy = Join-Path $svc 'scheduler\sched.py'
    $keyP = Join-Path $state 'sched.key'
    $base = 'http://127.0.0.1:8898'
    switch ($act) {
      'key' {
        if (Test-Path -LiteralPath $keyP) { (Get-Content -LiteralPath $keyP -Raw).Trim() } else { Write-Host '还没有 key：先 sched start' -ForegroundColor Yellow; exit 1 }
        exit 0
      }
      'start' {
        try { $h = Invoke-RestMethod "$base/health" -TimeoutSec 2; Write-Host ("已在跑：pid " + $h.pid + "  " + $base) -ForegroundColor Green; exit 0 } catch {}
        Start-Process -FilePath $py -ArgumentList @("`"$schedPy`"") -WindowStyle Hidden
        for ($i = 0; $i -lt 25; $i++) {
          Start-Sleep -Milliseconds 300
          try {
            $h = Invoke-RestMethod "$base/health" -TimeoutSec 2
            $k = if (Test-Path -LiteralPath $keyP) { (Get-Content -LiteralPath $keyP -Raw).Trim() } else { '（未生成）' }
            Write-Host ("已启动：pid " + $h.pid + "  " + $base) -ForegroundColor Green
            Write-Host ("  key  " + $k + "（文件 " + $keyP + "）") -ForegroundColor DarkGray
            exit 0
          } catch {}
        }
        Write-Host '启动失败：看 50_SERVICE\state\sched.jsonl' -ForegroundColor Red
        exit 1
      }
      'stop' {
        $pidP = Join-Path $state 'sched.pid'
        if (-not (Test-Path -LiteralPath $pidP)) { Write-Host '没有 pid 文件，可能没在跑。' -ForegroundColor Yellow; exit 2 }
        $p = [int]((Get-Content -LiteralPath $pidP -Raw).Trim())
        try { Stop-Process -Id $p -Force -ErrorAction Stop; Write-Host ("已停止 pid " + $p) -ForegroundColor Green } catch { Write-Host ("停不掉 pid " + $p + "：" + $_.Exception.Message) -ForegroundColor Red; exit 1 }
        Start-Sleep -Milliseconds 300
        Remove-Item -LiteralPath $pidP -Force -ErrorAction SilentlyContinue
        exit 0
      }
      default {
        try {
          $h = Invoke-RestMethod "$base/health" -TimeoutSec 2
          Write-Host ("调度器在跑　pid " + $h.pid + "　已运行 " + [int]($h.uptime_s / 60) + " 分钟　" + $base) -ForegroundColor Green
          Write-Host ("  key 文件  " + $keyP)
          Write-Host '  接口     GET /health /status /find?q=   POST /propose /apply /audit /watch'
          exit 0
        } catch {
          Write-Host '调度器没在跑。起它：asset.cmd sched start' -ForegroundColor Yellow
          exit 2
        }
      }
    }
  }
  'selftest' {
    # 门禁自检。以前只能直接调 gate\selftest.ps1，asset.cmd selftest 会掉进 default 打印用法——
    # 人和 AI 都以为"没有这个功能"。
    $st = Join-Path $reg 'gate\selftest.ps1'
    if (-not (Test-Path -LiteralPath $st)) { Write-Host "缺 $st" -ForegroundColor Red; exit 2 }
    & $PS -NoProfile -File $st @Rest
    exit $LASTEXITCODE
  }
  'lan' {
    # 跨机接入开关。on = 听 0.0.0.0（同网段可连，仍要 key）；off = 只听本机。
    # 选择写进 state\bind.txt，保活重启后仍然有效。
    $act = if ($Rest -and @($Rest).Count -gt 0) { ([string]@($Rest)[0]).ToLower() } else { 'status' }
    $py = '<python>\python.exe'
    if (-not (Test-Path -LiteralPath $py)) { $py = 'python' }
    $schedPy = Join-Path $svc 'scheduler\sched.py'
    $bindP = Join-Path $state 'bind.txt'
    $lanIp = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
              Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254*' } |
              Select-Object -First 1).IPAddress
    function Restart-Sched {
      Get-CimInstance Win32_Process -Filter "Name='pythonw.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -match 'sched\.py' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
      Start-Sleep -Milliseconds 800
      Start-Process -FilePath $py -ArgumentList @("`"$schedPy`"") -WindowStyle Hidden
      for ($i = 0; $i -lt 25; $i++) {
        Start-Sleep -Milliseconds 300
        try { return (Invoke-RestMethod 'http://127.0.0.1:8898/health' -TimeoutSec 2) } catch {}
      }
      return $null
    }
    if ($act -eq 'on' -or $act -eq 'off') {
      $bind = if ($act -eq 'on') { '0.0.0.0' } else { '127.0.0.1' }
      [IO.File]::WriteAllText($bindP, $bind, (New-Object Text.UTF8Encoding($false)))
      $h = Restart-Sched
      if (-not $h) { Write-Host '重启失败：看 state\sched.jsonl' -ForegroundColor Red; exit 1 }
      Write-Host ("绑定已切换：" + $bind + "（pid " + $h.pid + "）") -ForegroundColor Green
      if ($act -eq 'on') {
        Write-Host ("  同网段其它机器用：http://" + $lanIp + ":8898") -ForegroundColor Cyan
        Write-Host '  还要一次放行（管理员执行一次即可）：' -ForegroundColor DarkGray
        Write-Host '  New-NetFirewallRule -DisplayName "AssetSystem Scheduler 8898" -Direction Inbound -Protocol TCP -LocalPort 8898 -Action Allow -Profile Private' -ForegroundColor DarkGray
        Write-Host '  公用 Wi-Fi 下请先 lan off。' -ForegroundColor Yellow
      }
      exit 0
    }
    $cur = try { (Invoke-RestMethod 'http://127.0.0.1:8898/health' -TimeoutSec 2).bind } catch { '（没在跑）' }
    Write-Host ("当前绑定：" + $cur + "　本机地址：" + $lanIp) -ForegroundColor Green
    Write-Host '  lan on = 允许同网段接入（仍要 key）｜lan off = 只本机' -ForegroundColor DarkGray
    exit 0
  }
  'serve' {
    $port = if ($Rest -and $Rest.Count -gt 0) { $Rest[0] } else { '8899' }
    $panel = Join-Path $svc 'panel\panel.py'
    if (-not (Test-Path -LiteralPath $panel)) { Write-Host "面板还没装（$panel 不存在）。P3 再做也不迟。" -ForegroundColor Yellow; exit 2 }
    python $panel $port
    exit $LASTEXITCODE
  }
  default {
    Usage
    if ($Cmd -ne 'help' -and $Cmd -ne '-h' -and $Cmd -ne '--help') { exit 1 } else { exit 0 }
  }
}