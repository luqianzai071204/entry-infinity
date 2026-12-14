# route-menu.ps1 —— Clash Verge 分流命令行菜单
# 用法：双击 route-menu.cmd，或在 pwsh 里跑本文件
$ErrorActionPreference = 'Continue'
. 'route-lib.ps1'

function Show-Header {
    Clear-Host
    $tun = Get-VergeSetting 'enable_tun_mode'
    $sys = Get-VergeSetting 'enable_system_proxy'
    Write-Host '==============================' -ForegroundColor DarkCyan
    Write-Host '  Clash Verge 分流菜单' -ForegroundColor Cyan
    Write-Host "  系统代理: $sys   TUN: $tun" -ForegroundColor DarkGray
    Write-Host '==============================' -ForegroundColor DarkCyan
    Write-Host ''
}

function Show-Apps {
    $apps = Get-RouteApps
    if ($apps.Count -eq 0) {
        Write-Host '  （还没有自定义规则）' -ForegroundColor DarkGray
        return
    }
    Write-Host ('  {0,-4} {1,-16} {2,-28} {3}' -f '序号', '类型', '值', '去向') -ForegroundColor DarkGray
    for ($i = 0; $i -lt $apps.Count; $i++) {
        $a = $apps[$i]
        $dest = if ($a.dest -eq 'PROXY') { '走代理' } else { '直连' }
        $color = if ($a.dest -eq 'PROXY') { 'Yellow' } else { 'Green' }
        Write-Host ('  {0,-4} {1,-16} {2,-28} ' -f ($i + 1), $a.type, $a.value) -NoNewline
        Write-Host $dest -ForegroundColor $color
    }
}

function Read-ProcessName {
    Write-Host ''
    Write-Host '  正在运行的进程（去重，按名称排序）：' -ForegroundColor DarkGray
    $names = Get-Process | Where-Object { $_.ProcessName } | Select-Object -ExpandProperty ProcessName -Unique | Sort-Object
    $i = 0
    foreach ($n in $names) {
        $i++
        Write-Host ('   {0,3}. {1}' -f $i, $n) -NoNewline
        if ($i % 3 -eq 0) { Write-Host '' }
    }
    if ($i % 3 -ne 0) { Write-Host '' }
    Write-Host ''
    $sel = Read-Host '  输入序号，或直接输入进程名（不带 .exe 也行）'
    if ($sel -match '^\d+$') {
        $idx = [int]$sel
        if ($idx -ge 1 -and $idx -le $names.Count) { return ($names[$idx - 1] + '.exe') }
    }
    if ($sel) {
        if ($sel -notmatch '\.exe$') { $sel = $sel + '.exe' }
        return $sel
    }
    return $null
}

function Add-Rule($type, $dest) {
    $apps = @(Get-RouteApps)
    $value = $null
    if ($type -eq 'PROCESS-NAME') {
        $value = Read-ProcessName
    } else {
        $value = Read-Host '  输入域名（例如 example.com，会自动匹配子域）'
        $value = $value.Trim()
    }
    if (-not $value) { Write-Host '  已取消' -ForegroundColor Red; Start-Sleep 1; return }
    if ($apps | Where-Object { $_.type -eq $type -and $_.value -eq $value -and $_.dest -eq $dest }) {
        Write-Host '  这条规则已经存在' -ForegroundColor Yellow
        Start-Sleep 2
        return
    }
    $apps += [pscustomobject]@{ type = $type; value = $value; dest = $dest }
    Save-RouteApps $apps
    Write-Host "  已添加：$value -> $(if ($dest -eq 'PROXY') { '走代理' } else { '直连' })" -ForegroundColor Green
    Write-Host '  记得回主菜单选 6 应用并重启内核' -ForegroundColor DarkYellow
    Start-Sleep 2
}

function Remove-Rule {
    $apps = @(Get-RouteApps)
    if ($apps.Count -eq 0) { Write-Host '  没有可删的规则' -ForegroundColor Yellow; Start-Sleep 2; return }
    Show-Apps
    Write-Host ''
    $sel = Read-Host '  输入要删除的序号（回车取消）'
    if ($sel -notmatch '^\d+$') { return }
    $idx = [int]$sel
    if ($idx -lt 1 -or $idx -gt $apps.Count) { Write-Host '  序号不对' -ForegroundColor Red; Start-Sleep 2; return }
    $gone = $apps[$idx - 1]
    $apps = @($apps | Where-Object { -not ($_.type -eq $gone.type -and $_.value -eq $gone.value) })
    Save-RouteApps $apps
    Write-Host "  已删除：$($gone.value)" -ForegroundColor Green
    Start-Sleep 2
}

function Apply-Rules {
    $apps = @(Get-RouteApps)
    Write-Host '  正在生成规则…' -ForegroundColor DarkGray
    $path = Write-RulesOverlay $apps
    Write-Host "  已写入：$path" -ForegroundColor Green
    Write-Host '  正在重启内核（约 20-30 秒，期间网页会短暂断一下）…' -ForegroundColor DarkYellow
    Restart-Verge
    Start-Sleep -Seconds 2
    $r = Test-Connectivity
    Write-Host ''
    Write-Host "  baidu(直连)=$($r.baidu)   github(代理)=$($r.github)   google(代理)=$($r.google)" -ForegroundColor Cyan
    if ($r.github -eq '200' -and $r.baidu -eq '200') {
        Write-Host '  分流已生效' -ForegroundColor Green
    } else {
        Write-Host '  有项目不通，请检查订阅是否到期或节点是否可用' -ForegroundColor Red
    }
    Read-Host '  回车返回'
}

function Show-Status {
    $r = Test-Connectivity
    Write-Host ''
    Write-Host "  系统代理: " -NoNewline; Write-Host (Get-VergeSetting 'enable_system_proxy') -ForegroundColor Cyan
    Write-Host "  TUN 模式: " -NoNewline; Write-Host (Get-VergeSetting 'enable_tun_mode') -ForegroundColor Cyan
    $p = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
    Write-Host "  注册表代理: ProxyEnable=$($p.ProxyEnable) ProxyServer=$($p.ProxyServer)"
    $listen = (Get-NetTCPConnection -State Listen -LocalPort 7897 -ErrorAction SilentlyContinue | Measure-Object).Count
    Write-Host "  7897 监听: $listen"
    Write-Host "  baidu(直连)=$($r.baidu)  github(代理)=$($r.github)  google(代理)=$($r.google)" -ForegroundColor Cyan
    Write-Host ''
    Write-Host '  网卡优先级：' -ForegroundColor DarkGray
    Get-NetIPInterface -AddressFamily IPv4 | Where-Object { $_.InterfaceAlias -in 'WLAN', '以太网' } |
        Select-Object InterfaceAlias, InterfaceMetric, ConnectionState | Format-Table -AutoSize | Out-String | Write-Host
    Read-Host '  回车返回'
}

function Set-CliProxy {
    Write-Host ''
    Write-Host '  给命令行工具写死代理（7897），这样 git/pip/npm 不依赖系统代理也能走 VPN' -ForegroundColor DarkGray
    $a = Read-Host '  1=写入代理  2=清除代理  （回车取消）'
    if ($a -eq '1') {
        & git config --global http.proxy 'http://127.0.0.1:7897' 2>$null
        & git config --global https.proxy 'http://127.0.0.1:7897' 2>$null
        & npm config set proxy 'http://127.0.0.1:7897' 2>$null
        & npm config set https-proxy 'http://127.0.0.1:7897' 2>$null
        & pip config set global.proxy 'http://127.0.0.1:7897' 2>$null
        Write-Host '  已写入 git / npm / pip 代理' -ForegroundColor Green
    } elseif ($a -eq '2') {
        & git config --global --unset http.proxy 2>$null
        & git config --global --unset https.proxy 2>$null
        & npm config delete proxy 2>$null
        & npm config delete https-proxy 2>$null
        & pip config unset global.proxy 2>$null
        Write-Host '  已清除' -ForegroundColor Green
    }
    Start-Sleep 2
}

function Make-Launcher {
    Write-Host ''
    Write-Host '  为单个应用做启动器：双击启动器就等于“这个应用走代理/直连”' -ForegroundColor DarkGray
    Write-Host '  （对认 HTTP_PROXY 环境变量的程序有效，例如 curl/git/python/部分 Electron 应用）' -ForegroundColor DarkGray
    $exe = Read-Host '  输入程序完整路径（可把 exe 拖进窗口），回车取消'
    $exe = $exe.Trim('"').Trim()
    if (-not $exe) { return }
    if (-not (Test-Path -LiteralPath $exe)) { Write-Host '  路径不存在' -ForegroundColor Red; Start-Sleep 2; return }
    $m = Read-Host '  1=走代理  2=直连  （回车取消）'
    if ($m -ne '1' -and $m -ne '2') { return }
    $mode = if ($m -eq '1') { 'PROXY' } else { 'DIRECT' }
    $p = New-AppLauncher $exe $mode
    Write-Host "  已生成：$p" -ForegroundColor Green
    Read-Host '  回车返回'
}

function Toggle-GuardPause {
    $f = '.guard-pause'
    Write-Host ''
    if (Test-Path -LiteralPath $f) {
        Remove-Item -LiteralPath $f -Force
        Write-Host '  已恢复自愈：崩溃/退出后会自动把 Verge 拉起来' -ForegroundColor Green
    } else {
        Set-Content -LiteralPath $f -Value ("pause " + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss')) -Encoding UTF8
        Write-Host '  已暂停自愈：你可以随便关 Verge 或手动测 TUN，脚本不会插手' -ForegroundColor Yellow
        Write-Host '  注意：自愈仍会保证「内核不在就把系统代理关掉」，所以不会出现整机断网' -ForegroundColor DarkGray
    }
    Read-Host '  回车返回'
}

# 首次运行：从当前覆盖层不需要导入，直接从空清单开始
while ($true) {
    Show-Header
    Write-Host '  [1] 查看自定义规则'
    Write-Host '  [2] 添加：应用走代理'
    Write-Host '  [3] 添加：应用直连'
    Write-Host '  [4] 添加：域名走代理'
    Write-Host '  [5] 删除一条规则'
    Write-Host '  [6] 应用并重启内核'
    Write-Host '  [7] 状态与连通性'
    Write-Host '  [8] 命令行工具代理(git/npm/pip)'
    Write-Host '  [9] 给单个应用做启动器（强制走代理/直连）'
    Write-Host '  [10] 暂停 / 恢复自愈'
    Write-Host '  [0] 退出'
    Write-Host ''
    $c = Read-Host '  选择'
    switch ($c) {
        '1' { Clear-Host; Write-Host '  自定义规则：' -ForegroundColor Cyan; Write-Host ''; Show-Apps; Write-Host ''; Read-Host '  回车返回' }
        '2' { Add-Rule 'PROCESS-NAME' 'PROXY' }
        '3' { Add-Rule 'PROCESS-NAME' 'DIRECT' }
        '4' { Add-Rule 'DOMAIN-SUFFIX' 'PROXY' }
        '5' { Remove-Rule }
        '6' { Apply-Rules }
        '7' { Show-Status }
        '8' { Set-CliProxy }
        '9' { Make-Launcher }
        '10' { Toggle-GuardPause }
        '0' { return }
        default { }
    }
}