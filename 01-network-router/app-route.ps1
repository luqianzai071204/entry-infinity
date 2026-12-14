# app-route.ps1 -- 应用级分流菜单（ProxiFyre + Clash Verge / mihomo）
#   代理 = 该进程全部流量交给 mihomo（127.0.0.1:7897），由 mihomo 按规则选节点或 DIRECT
#   直连 = 该进程完全不走代理，从物理网卡直接出网（mihomo 不知情）
# 配置落盘：C:\Program Files\ProxiFyre\app-config.json
# 用法：
#   pwsh -File app-route.ps1              交互菜单
#   pwsh -File app-route.ps1 -List        只看名单
#   pwsh -File app-route.ps1 -Add chrome,Gemini
#   pwsh -File app-route.ps1 -Remove chrome
#   pwsh -File app-route.ps1 -Test        连通性自检

param(
    [switch]$List,
    [string[]]$Add,
    [string[]]$Remove,
    [switch]$Test,
    [switch]$Apply
)

$ErrorActionPreference = 'Stop'

# 配置在 C:\Program Files 下，必须有管理员权限；不是管理员就自己提权重开
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    $argsList = @('-NoProfile','-ExecutionPolicy','Bypass','-File', $PSCommandPath) + $args
    Start-Process -FilePath (Get-Process -Id $PID).Path -ArgumentList $argsList -Verb RunAs
    return
}

$cfgPath  = 'C:\Program Files\ProxiFyre\app-config.json'
$svcName  = 'ProxiFyreService'
$backupDir = 'proxifyre\backups'

function Read-Cfg {
    if (-not (Test-Path -LiteralPath $cfgPath)) { throw "配置文件不存在: $cfgPath" }
    Get-Content -LiteralPath $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json
}

function Save-Cfg($cfg) {
    New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
    Copy-Item -LiteralPath $cfgPath -Destination (Join-Path $backupDir ("app-config.{0}.json" -f (Get-Date -Format 'yyyyMMdd_HHmmss'))) -Force
    $cfg | ConvertTo-Json -Depth 8 | Out-File -LiteralPath $cfgPath -Encoding UTF8
}

function Apply-Cfg {
    Restart-Service $svcName -Force
    Start-Sleep -Seconds 3
    $s = (Get-Service $svcName).Status
    Write-Host ("  服务已重启: {0}" -f $s) -ForegroundColor Green
}

function Get-ProxyNames($cfg) { @($cfg.proxies[0].appNames) }
function Get-Excludes($cfg)   { @($cfg.excludes) }

function Show-List {
    $cfg = Read-Cfg
    Write-Host ''
    Write-Host '==== 当前分流状态 ====' -ForegroundColor Cyan
    $sp = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings').ProxyEnable
    Write-Host ("  系统代理        : {0}" -f $(if ($sp -eq 0) { '关闭（正确，按进程分流不受它影响）' } else { '已开启（会破坏分应用语义，应由守护脚本关掉）' }))
    $svc = Get-Service $svcName -ErrorAction SilentlyContinue
    Write-Host ("  ProxiFyre 服务  : {0}" -f $(if ($svc) { $svc.Status } else { '未安装' }))
    $nd = Get-Service ndisrd -ErrorAction SilentlyContinue
    Write-Host ("  WinpkFilter 驱动: {0}" -f $(if ($nd) { $nd.Status } else { '未安装' }))
    $core = [bool](Get-NetTCPConnection -State Listen -LocalPort 7897 -ErrorAction SilentlyContinue)
    Write-Host ("  mihomo 内核     : {0}" -f $(if ($core) { '7897 监听中' } else { '未监听！' }))
    Write-Host ''
    Write-Host '  [走代理] 这些进程的流量进 mihomo：' -ForegroundColor Yellow
    $i = 1
    foreach ($n in Get-ProxyNames $cfg) { Write-Host ("    {0,2}. {1}" -f $i, $n); $i++ }
    Write-Host '  [强制直连] 这些进程永不进代理：' -ForegroundColor DarkGray
    $j = 1
    foreach ($n in Get-Excludes $cfg) { Write-Host ("    {0,2}. {1}" -f $j, $n); $j++ }
    Write-Host ''
    Write-Host '  其余所有进程（未列名）= 物理网卡直连，与代理完全隔离。' -ForegroundColor DarkGray
    Write-Host ''
}

function Invoke-SelfTest {
    Write-Host ''
    Write-Host '==== 连通性自检 ====' -ForegroundColor Cyan
    $res = @{}
    foreach ($u in @('https://www.google.com/generate_204','https://github.com','https://www.baidu.com','https://chatgpt.com')) {
        $c = & curl.exe -s -o NUL -w '%{http_code}' --noproxy '*' --max-time 20 $u 2>$null
        if (-not $c) { $c = '000' }
        $res[$u] = $c
        $color = if ($c -in @('200','204')) { 'Green' } else { 'Red' }
        Write-Host ("  curl（代理名单内）{0,-45} -> {1}" -f $u, $c) -ForegroundColor $color
    }
    Write-Host '  提示：curl.exe 在代理名单里，所以上面是"经 mihomo"的结果。' -ForegroundColor DarkGray
    Write-Host ''
}

function Add-Apps([string[]]$names) {
    $cfg = Read-Cfg
    $cur = Get-ProxyNames $cfg
    $add = @()
    foreach ($n in $names) {
        $n = ($n -replace '\.exe$','').Trim()
        if (-not $n) { continue }
        if ($cur -contains $n) { Write-Host ("  已在名单: {0}" -f $n) -ForegroundColor DarkGray; continue }
        $add += $n
    }
    if ($add.Count -eq 0) { Write-Host '  没有新增项。' -ForegroundColor DarkGray; return }
    $cfg.proxies[0].appNames = @($cur + $add)
    Save-Cfg $cfg
    Write-Host ("  已加入代理: {0}" -f ($add -join ', ')) -ForegroundColor Green
    Apply-Cfg
}

function Remove-Apps([string[]]$names) {
    $cfg = Read-Cfg
    $cur = Get-ProxyNames $cfg
    $drop = @()
    foreach ($n in $names) {
        $n = ($n -replace '\.exe$','').Trim()
        if ($cur -contains $n) { $drop += $n }
    }
    if ($drop.Count -eq 0) { Write-Host '  名单里没有这些进程。' -ForegroundColor DarkGray; return }
    $cfg.proxies[0].appNames = @($cur | Where-Object { $drop -notcontains $_ })
    Save-Cfg $cfg
    Write-Host ("  已移出代理（改为直连）: {0}" -f ($drop -join ', ')) -ForegroundColor Green
    Apply-Cfg
}

function Pick-RunningApp {
    $procs = Get-Process | Where-Object { $_.ProcessName -notmatch '^(System|Idle|Registry|Memory Compression)$' } |
             Select-Object -ExpandProperty ProcessName -Unique | Sort-Object
    Write-Host ''
    Write-Host '正在运行的进程（输入编号，多个用逗号分隔，直接回车取消）：' -ForegroundColor Cyan
    $i = 1
    $map = @{}
    foreach ($p in $procs) { $map[$i] = $p; Write-Host ("  {0,3}. {1}" -f $i, $p); $i++ }
    $in = Read-Host '编号'
    if (-not $in) { return @() }
    $picked = @()
    foreach ($t in ($in -split '[,\s]+')) {
        if ($t -match '^\d+$' -and $map.ContainsKey([int]$t)) { $picked += $map[[int]$t] }
        elseif ($t) { $picked += $t }
    }
    $picked
}

# ---------------- 非交互入口 ----------------
if ($List)   { Show-List; exit 0 }
if ($Test)   { Invoke-SelfTest; exit 0 }
if ($Add)    { Add-Apps $Add; exit 0 }
if ($Remove) { Remove-Apps $Remove; exit 0 }
if ($Apply)  { Apply-Cfg; exit 0 }

# ---------------- 交互菜单 ----------------
while ($true) {
    Show-List
    Write-Host '  1. 把应用加入代理名单（从运行中的进程选）'
    Write-Host '  2. 手动输入进程名加入代理名单'
    Write-Host '  3. 把应用移出代理名单（改走直连）'
    Write-Host '  4. 连通性自检'
    Write-Host '  5. 重启分流服务（应用当前配置）'
    Write-Host '  6. 一键暂停分流（所有应用改走直连，VPN 挂了时用）'
    Write-Host '  7. 一键恢复分流'
    Write-Host '  0. 退出'
    Write-Host ''
    $c = Read-Host '选择'
    switch ($c) {
        '1' { $p = Pick-RunningApp; if ($p.Count) { Add-Apps $p } }
        '2' { $n = Read-Host '  进程名（不带 .exe，多个用逗号分隔）'; if ($n) { Add-Apps ($n -split '[,\s]+') } }
        '3' { $n = Read-Host '  要移出的进程名（多个用逗号分隔）'; if ($n) { Remove-Apps ($n -split '[,\s]+') } }
        '4' { Invoke-SelfTest }
        '5' { Apply-Cfg }
        '6' {
            Stop-Service $svcName -Force -EA SilentlyContinue
            Write-Host '  已暂停：所有应用现在都走物理网卡直连。' -ForegroundColor Yellow
            Start-Sleep -Seconds 2
        }
        '7' {
            Start-Service $svcName -EA SilentlyContinue
            Start-Sleep -Seconds 2
            Write-Host ('  已恢复分流，服务状态: ' + (Get-Service $svcName).Status) -ForegroundColor Green
        }
        '0' { break }
        default { Write-Host '  无效选择' -ForegroundColor Red; Start-Sleep -Seconds 1 }
    }
}