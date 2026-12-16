<#
  audit_writes.ps1 — 未走门写入的探针（阶段 V）

  ------------------------------------------------------------
  现实：本机单人 + 管理员权限，没有任何东西能物理阻止一个 AI 直接写文件。
  所以 enforce 不是"拦住"，而是"写了一定被抓到"：
    基线快照（size+mtime）→ 下次比对 → 变更路径必须能在 changes.jsonl 里
    找到基线之后对应的 applied 记录，否则记为"未走门"。

  基线格式用 TSV（path<TAB>size<TAB>ticks）不是图省事：7.6 万条 JSON 让
  ConvertFrom-Json 跑掉两分半，TSV 逐行切分只要几秒。

  用法：
    pwsh -File audit_writes.ps1 -Snapshot      # 建立/刷新基线（在确认干净时跑）
    pwsh -File audit_writes.ps1                # 比对，报告未走门写入
    pwsh -File audit_writes.ps1 -Quiet         # 只写 audit.json，不打印

  产出：gate\data\manifest.tsv、gate\data\audit.json
  退出码：0 = 干净或无基线　5 = 发现未走门写入　1 = 自身出错
#>
[CmdletBinding()]
param(
    [switch]$Snapshot,
    [switch]$Quiet
)

$ErrorActionPreference = 'Stop'
$ToolsDir = Split-Path -Parent $PSCommandPath
$GateDir  = [System.IO.Path]::GetFullPath((Join-Path $ToolsDir '..\gate'))
$Root     = [System.IO.Path]::GetFullPath((Get-Content -LiteralPath (Join-Path $GateDir 'rules.json') -Raw -Encoding UTF8 | ConvertFrom-Json).root).TrimEnd('\')
$DataDir  = Join-Path $GateDir 'data'
$ManPath  = Join-Path $DataDir 'manifest.tsv'
$AudPath  = Join-Path $DataDir 'audit.json'
$LogPath  = Join-Path $GateDir 'changes.jsonl'
$utf8 = New-Object System.Text.UTF8Encoding($false)

# 只盯"内容区"：索引、令牌、会话记录、运行时状态本身每天在变，盯它们等于天天报假警
# 机制层已独立到 <install-dir>，不在这里审计；机制自身由 system.sha256 管。
$Zones = @('10_SOURCE', '20_WORK', '30_OUTPUT', '40_ARCHIVE', '90_INBOX')
$ZoneExclude = @('\\23_草稿\\看页\\', '\\\.git\\', '\\node_modules\\', '\\__pycache__\\',
                 '(^|\\)_REGISTRY\\gate\\data\\', '(^|\\)_REGISTRY\\gate\\changes\.jsonl$', '(^|\\)_REGISTRY\\sessions\\',
                 '(^|\\)_REGISTRY\\index\\files\.jsonl$', '(^|\\)_REGISTRY\\index\\units\.jsonl$',
                 '(^|\\)_REGISTRY\\index\\stamp\.json$', '(^|\\)_REGISTRY\\index\\content\\',
                 '(^|\\)_REGISTRY\\index\\dup_report\.json$', '(^|\\)_REGISTRY\\index\\queries\.jsonl$',
                 '\\gatekeeper\\logs\\', '\\live-ui-browser-[0-9]+\\',
                 # 元层（维护文档与指纹文件）由工具/维护性编辑直接写，记录在 git 提交与会话文档里，不进内容审计
                 '(^|\\)_REGISTRY\\STATUS\.md$', '(^|\\)_REGISTRY\\教训\.md$', '(^|\\)_REGISTRY\\\.constitution\.sha256$',
                 '(^|\\)_REGISTRY\\_入口\.md$')

# 注意：本脚本必须能在 Windows PowerShell 5.1 上跑（计划任务、asset.cmd 都可能走 5.1）。
# 所以不能用 System.IO.EnumerationOptions（.NET Core 专有），下面用手工栈遍历。

function Get-Manifest {
    # 为什么用手工栈而不是 EnumerateFiles：库里有一个目录已经损坏
    # （20_WORK\21_工程\entry-infinity\...\Autofill，读它报"文件或目录损坏且无法读取"），
    # 枚举器一旦抛异常会中断整个区的扫描；逐目录 try 才能"跳过坏目录、继续干活"。
    $h = @{}
    $script:scanErrors = New-Object System.Collections.Generic.List[string]
    foreach ($z in $Zones) {
        $p = Join-Path $Root $z
        if (-not (Test-Path -LiteralPath $p)) { continue }
        $stack = New-Object System.Collections.Generic.Stack[string]
        $stack.Push($p)
        while ($stack.Count -gt 0) {
            $d = $stack.Pop()
            $relD = if ($d.Length -gt $Root.Length) { $d.Substring($Root.Length + 1) + '\' } else { '' }
            $skipD = $false
            foreach ($x in $ZoneExclude) { if ($relD -match $x) { $skipD = $true; break } }
            if ($skipD) { continue }
            try { $files = [System.IO.Directory]::GetFiles($d) } catch { $script:scanErrors.Add($d); continue }
            foreach ($f in $files) {
                $rel = $f.Substring($Root.Length + 1)
                $skip = $false
                foreach ($x in $ZoneExclude) { if ($rel -match $x) { $skip = $true; break } }
                if ($skip) { continue }
                try {
                    $fi = New-Object System.IO.FileInfo($f)
                    $h[$rel] = '{0}:{1}' -f $fi.Length, $fi.LastWriteTimeUtc.Ticks
                } catch { $script:scanErrors.Add($f) }
            }
            try {
                foreach ($sd in [System.IO.Directory]::GetDirectories($d)) {
                    # 跳过 junction / 符号链接：node_modules 里大量指向同级的联接会让
                    # 手工栈反复进出同一棵树（或直接报"文件或目录损坏"），既慢又假报。
                    try {
                        $di = New-Object System.IO.DirectoryInfo($sd)
                        if ($di.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { continue }
                    } catch { continue }
                    $stack.Push($sd)
                }
            } catch { $script:scanErrors.Add($d) }
        }
    }
    return $h
}
$scanStarted = Get-Date
$cur = Get-Manifest

if ($Snapshot) {
    # 先写临时文件再原子替换：写到一半出错会在库里留下半份基线，
    # 下次比对会把没写进去的文件全部报成"新增/变更"，比不写更糟。
    $tmpPath = $ManPath + '.tmp'
    try {
        $sw = New-Object System.IO.StreamWriter($tmpPath, $false, $utf8)
        # ts 必须是「扫描开始」的时刻。写成扫描结束时刻，扫描期间发生的合规写入
        # （日志时间早于 ts）就会被判成「未走门」——J 组假阳性的根因。
        $sw.WriteLine('# ts=' + $scanStarted.ToString('yyyy-MM-ddTHH:mm:sszzz'))
        foreach ($k in $cur.Keys) { $sw.WriteLine($k + "`t" + $cur[$k]) }
        $sw.Close()
        if (Test-Path -LiteralPath $ManPath) { Remove-Item -LiteralPath $ManPath -Force }
        Move-Item -LiteralPath $tmpPath -Destination $ManPath -Force
    } catch {
        Write-Host ("基线写入失败，已放弃（原基线保留）：" + $_.Exception.Message) -ForegroundColor Red
        if (Test-Path -LiteralPath $tmpPath) { Remove-Item -LiteralPath $tmpPath -Force -ErrorAction SilentlyContinue }
        exit 1
    }
    Write-Host "基线已刷新：$($cur.Count) 个文件 → $ManPath" -ForegroundColor Green
    exit 0
}

# 基线存在性要重试：刚做完 -Snapshot 紧接着读，偶尔会读到 False（D 盘瞬时抖动），
# 直接报"还没有基线"会让人以为快照没落盘，白跑一遍 40 秒的扫描。
$manOk = $false
for ($try = 0; $try -lt 5; $try++) {
    if (Test-Path -LiteralPath $ManPath) { $manOk = $true; break }
    Start-Sleep -Milliseconds 200
}
if (-not $manOk) {
    if (Test-Path -LiteralPath ($ManPath + '.tmp')) {
        if (-not $Quiet) { Write-Host "基线文件不见了，但 .tmp 还在：上次 -Snapshot 没落盘，重跑一次 -Snapshot。" -ForegroundColor Red }
        exit 1
    }
    if (-not $Quiet) { Write-Host "还没有基线。先跑一次 -Snapshot（确认此刻库是干净的）。" -ForegroundColor Yellow }
    exit 0
}

# 读基线（逐行切分，别碰 ConvertFrom-Json）
$baseMap = @{}
$baseTs = $null
try {
    $baseLines = [System.IO.File]::ReadLines($ManPath)
} catch {
    Write-Host ("基线读取失败：" + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
foreach ($line in $baseLines) {
    if (-not $line) { continue }
    if ($line.StartsWith('# ts=')) { $baseTs = [datetime]::Parse(($line.Substring(5) -replace '\.\d+', '')); continue }
    $i = $line.LastIndexOf("`t")
    if ($i -lt 1) { continue }
    $baseMap[$line.Substring(0, $i)] = $line.Substring($i + 1)
}
if ($null -eq $baseTs) { $baseTs = [datetime]::MinValue }

# 允许清单：基线之后、经 apply 真正写下去的路径
# 为什么卡时间：同一个文件以前走过门，不等于今天这次改动也走过门。
$allowed = @{}
if (Test-Path -LiteralPath $LogPath) {
    foreach ($line in [System.IO.File]::ReadLines($LogPath)) {
        if (-not $line.Trim()) { continue }
        try { $e = $line | ConvertFrom-Json } catch { continue }
        if ($e.event -ne 'applied' -or -not $e.target) { continue }
        try { $ts = [datetime]::Parse(([string]$e.ts -replace '\.\d+', '')) } catch { continue }
        if ($ts -lt $baseTs) { continue }
        $allowed[[string]$e.target] = $true
    }
}

$changed = New-Object System.Collections.Generic.List[string]
foreach ($k in $cur.Keys) {
    $old = $baseMap[$k]
    if ($null -eq $old -or $old -ne $cur[$k]) { $changed.Add($k) }
}
# 走门弃置的文件会从原位置消失；它已经被 approved 过，不该再报成"删除"噪音
$deleted = @($baseMap.Keys | Where-Object { -not $cur.ContainsKey($_) -and -not $allowed.ContainsKey($_) })

$viol = @($changed | Where-Object { -not $allowed.ContainsKey($_) })


$res = [ordered]@{
    ts = (Get-Date).ToString('yyyy-MM-ddTHH:mm:sszzz')
    baseline_ts = $baseTs.ToString('yyyy-MM-ddTHH:mm:sszzz')
    baseline_count = $baseMap.Count
    current_count = $cur.Count
    changed = $changed.Count
    deleted = $deleted.Count
    violations = $viol.Count
    samples = @($viol | Select-Object -First 20)
    deleted_samples = @($deleted | Select-Object -First 10)
    scan_errors = @($script:scanErrors | Select-Object -First 10)
}
[System.IO.File]::WriteAllText($AudPath, ($res | ConvertTo-Json -Depth 4), $utf8)

if (-not $Quiet) {
    Write-Host ""
    Write-Host "写入审计　基线 $($baseTs.ToString('yyyy-MM-ddTHH:mm:ss'))（$($baseMap.Count) 个文件）" -ForegroundColor Cyan
    Write-Host ("-" * 60)
    Write-Host "  变更 $($changed.Count)　删除 $($deleted.Count)　未走门 $($viol.Count)"
    if ($script:scanErrors.Count) { Write-Host ("  读不动的路径 " + $script:scanErrors.Count + " 个（已跳过，见 audit.json 的 scan_errors）") -ForegroundColor Yellow }
    if ($viol.Count) {
        Write-Host "  未走门的路径（前 20 条）：" -ForegroundColor Yellow
        $viol | Select-Object -First 20 | ForEach-Object { Write-Host "    $_" -ForegroundColor Yellow }
        Write-Host "  含义：这些文件变了，但基线之后没有对应的 applied 记录。" -ForegroundColor DarkGray
        Write-Host "  处理：补一份提案走 apply 记账；确认是自己手改的 → -Snapshot 重立基线。" -ForegroundColor DarkGray
    } else {
        Write-Host "  所有变更都能对上账。" -ForegroundColor Green
    }
    Write-Host ""
}

if ($viol.Count -gt 0) { exit 5 }
exit 0