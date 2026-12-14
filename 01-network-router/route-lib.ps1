# route-lib.ps1 —— Clash Verge 分流规则库（供 route-menu.ps1 调用）
# 设计：所有分应用/分域名规则存在 route-apps.json 里，规则覆盖层由程序生成，避免手改 YAML 出错。
# 注：只做规则层，不碰 TUN、不碰虚拟网卡。

$script:VergeDir  = "$env:APPDATA\io.github.clash-verge-rev.clash-verge-rev"
$script:AppsFile  = 'route-apps.json'
$script:GroupName = '飞鸟云'
# Google 系强制锁台湾：走这个组（fallback：台湾节点全挂才落到 自动选择）
$script:GoogleGroup = '台湾锁'
$script:VergeExe  = 'C:\Program Files\Clash Verge\clash-verge.exe'

function Get-CurrentProfileInfo {
    $pf = Join-Path $script:VergeDir 'profiles.yaml'
    if (-not (Test-Path -LiteralPath $pf)) { throw "找不到 profiles.yaml，Verge 可能没装或路径变了" }
    $lines = Get-Content -LiteralPath $pf -Encoding UTF8
    $cur = $null
    foreach ($l in $lines) { if ($l -match '^current:\s*(\S+)') { $cur = $Matches[1]; break } }
    if (-not $cur) { throw "profiles.yaml 里找不到 current" }
    $start = -1
    for ($i = 0; $i -lt $lines.Count; $i++) {
        if ($lines[$i] -match '^-\s*uid:\s*(\S+)' -and $Matches[1] -eq $cur) { $start = $i; break }
    }
    if ($start -lt 0) { throw "找不到当前订阅 $cur" }
    $end = $lines.Count - 1
    for ($i = $start + 1; $i -lt $lines.Count; $i++) {
        if ($lines[$i] -match '^-\s*uid:') { $end = $i - 1; break }
    }
    $rulesUid = $null
    $fileName = $null
    for ($i = $start; $i -le $end; $i++) {
        if (-not $rulesUid -and $lines[$i] -match '^\s+rules:\s*(\S+)') { $rulesUid = $Matches[1] }
        if (-not $fileName -and $lines[$i] -match '^\s+file:\s*(\S+)') { $fileName = $Matches[1] }
    }
    [pscustomobject]@{
        Uid      = $cur
        RulesUid = $rulesUid
        File     = $fileName
        ProfilePath = if ($fileName) { Join-Path $script:VergeDir "profiles\$fileName" } else { $null }
        RulesPath   = if ($rulesUid) { Join-Path $script:VergeDir "profiles\$rulesUid.yaml" } else { $null }
    }
}

function Get-OverlayRulesPath {
    $info = Get-CurrentProfileInfo
    if (-not $info.RulesPath) { throw "当前订阅没有绑定规则覆盖层，请先在 Verge 界面新建一个 Rules 覆盖层" }
    return $info.RulesPath
}

# 订阅正文最后那条 MATCH 规则（订阅更新后可能变名，删除时要用真实值，否则兜底直连会失效）
function Get-SubscriptionMatchRule {
    try {
        $info = Get-CurrentProfileInfo
        if (-not $info.ProfilePath -or -not (Test-Path -LiteralPath $info.ProfilePath)) { return "MATCH,$($script:GroupName)" }
        $hit = Select-String -LiteralPath $info.ProfilePath -Pattern '^\s*-\s*[''"]?(MATCH,[^''"\s]+)' | Select-Object -Last 1
        if ($hit) { return $hit.Matches[0].Groups[1].Value }
    } catch {}
    return "MATCH,$($script:GroupName)"
}

function Get-RouteApps {
    if (Test-Path -LiteralPath $script:AppsFile) {
        $raw = Get-Content -LiteralPath $script:AppsFile -Raw -Encoding UTF8
        if ($raw.Trim()) { return @($raw | ConvertFrom-Json) }
    }
    return @()
}

function Save-RouteApps($apps) {
    $list = @($apps)
    if ($list.Count -eq 0) {
        '[]' | Set-Content -LiteralPath $script:AppsFile -Encoding utf8
    } else {
        ConvertTo-Json -InputObject $list -Depth 5 | Set-Content -LiteralPath $script:AppsFile -Encoding utf8
    }
}

function Get-Target($dest) {
    if ($dest -eq 'PROXY') { $script:GroupName } else { 'DIRECT' }
}

function Build-RulesContent($apps) {
    $out = New-Object System.Collections.Generic.List[string]
    $out.Add('# 由 route-menu.ps1 自动生成，手改会在下次应用时被覆盖')
    $out.Add('# 模型：白名单——写进这里的走代理，其余全部直连')
    $out.Add('prepend:')
    # 基础直连：订阅服务器、内网、回环
    $out.Add('  - DOMAIN,vsacx.908970.xyz,DIRECT')
    $out.Add('  - GEOSITE,private,DIRECT')
    foreach ($cidr in '127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', '169.254.0.0/16') {
        $out.Add("  - IP-CIDR,$cidr,DIRECT,no-resolve")
    }
    # 先放用户自定义的直连项，保证优先级最高
    foreach ($a in ($apps | Where-Object { $_.dest -eq 'DIRECT' })) {
        $out.Add("  - $($a.type),$($a.value),DIRECT")
    }
    # 再放用户自定义的代理项
    foreach ($a in ($apps | Where-Object { $_.dest -eq 'PROXY' })) {
        $out.Add("  - $($a.type),$($a.value),$($script:GroupName)")
    }
    # ======== 第 4 层：必须直连（在代理规则之前，先挡住）========
    # 国内 AI 客户端：直连，VPN 挂了也不能断
    foreach ($cn in 'deepseek.com', 'doubao.com', 'zijieapi.com', 'volces.com') {
        $out.Add("  - DOMAIN-SUFFIX,$cn,DIRECT")
    }
    # Steam 下载 CDN（必须排在 steampowered 之前，否则被商店规则吃掉）
    foreach ($cdn in 'steamcontent.com', 'content.steampowered.com', 'steamcdn-a.akamaihd.net', 'steamusercontent.com') {
        $out.Add("  - DOMAIN-SUFFIX,$cdn,DIRECT")
    }
    $out.Add('  - DOMAIN-KEYWORD,steamcontent,DIRECT')
    # EA / Origin 下载 CDN（大文件走代理既慢又费流量）
    foreach ($eca in 'eaassets-a.akamaihd.net', 'akamaihd.net', 'akamaized.net') {
        $out.Add("  - DOMAIN-SUFFIX,$eca,DIRECT")
    }

    # ======== 第 5 层：必须走代理（被墙，直连就是打不开）========
    foreach ($g in 'google', 'youtube') {
        $out.Add("  - GEOSITE,$g,$($script:GoogleGroup)")
    }
    foreach ($g in 'github', 'openai', 'anthropic', 'telegram') {
        $out.Add("  - GEOSITE,$g,$($script:GroupName)")
    }
    # Google 系散装域名也锁台湾
    foreach ($gdom in 'gemini.google.com', 'aistudio.google.com', 'notebooklm.google.com', 'accounts.google.com', 'googleusercontent.com', 'ggpht.com', 'withgoogle.com', 'googlevideo.com', 'gvt1.com', 'gvt2.com') {
        $out.Add("  - DOMAIN-SUFFIX,$gdom,$($script:GoogleGroup)")
    }
    foreach ($dom in 'githubusercontent.com', 'githubcopilot.com', 'ghcr.io', 'github.dev', 'githubassets.com', 'github.io', 'huggingface.co', 'hf.co', 'openai.com', 'chatgpt.com', 'oaistatic.com', 'oaiusercontent.com', 'anthropic.com', 'claude.ai', 'perplexity.ai', 'z-library.sk', 'z-lib.fm', 'z-lib.gd', '1lib.sk', 'singlelogin.re', 'z-library.by', 'z-library.is', 'z-lib.id', 'marketplace.visualstudio.com', 'vscode-cdn.net', 'vscode-unpkg.net', 'update.code.visualstudio.com') {
        $out.Add("  - DOMAIN-SUFFIX,$dom,$($script:GroupName)")
    }

    # ======== 第 6 层：建议走代理（国内能开，但慢/功能残缺）========
    # Steam 商店、社区、好友、登录
    foreach ($sd in 'steampowered.com', 'steamcommunity.com', 'steamstatic.com', 'steam-chat.com', 'steam.tv') {
        $out.Add("  - DOMAIN-SUFFIX,$sd,$($script:GroupName)")
    }
    # EA app 的商店/账号/云存档页面（游戏本体流量不走域名，仍走直连）
    foreach ($ea in 'ea.com', 'origin.com', 'eaplay.com') {
        $out.Add("  - DOMAIN-SUFFIX,$ea,$($script:GroupName)")
    }
    # 游戏平台登录/更新（战争雷霆；首次登录和启动器更新被墙时才需要）
    foreach ($gj in 'gaijin.net', 'warthunder.com') {
        $out.Add("  - DOMAIN-SUFFIX,$gj,$($script:GroupName)")
    }

    # ======== 第 7 层：可灵活切换（默认直连，需要跨服联机时取消注释）========
    # 游戏对战流量走 UDP + 裸 IP，域名规则管不到；要让某款游戏走代理，
    # 请把它加进 ProxiFyre 的 appNames（或桌面菜单里选它），这里不用改。
    # - DOMAIN-SUFFIX,battlefield.com,$($script:GroupName)
    # - DOMAIN-SUFFIX,bandainamcoent.com,$($script:GroupName)
    $out.Add('delete:')
    $out.Add("  - $(Get-SubscriptionMatchRule)")
    $out.Add('append:')
    $out.Add('  - MATCH,DIRECT')
    return $out.ToArray()
}

function Write-RulesOverlay($apps) {
    $path = Get-OverlayRulesPath
    $bkDir = Join-Path $script:VergeDir ('backup-menu-' + (Get-Date -Format 'yyyyMMdd_HHmmss'))
    New-Item -ItemType Directory -Force $bkDir | Out-Null
    if (Test-Path -LiteralPath $path) { Copy-Item -LiteralPath $path -Destination $bkDir -Force }
    $lines = Build-RulesContent $apps
    [IO.File]::WriteAllLines($path, $lines, (New-Object Text.UTF8Encoding($false)))
    return $path
}

function Set-SystemProxy([bool]$on) {
    $p = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
    if ($on) {
        Set-ItemProperty -Path $p -Name ProxyServer -Value '127.0.0.1:7897'
        Set-ItemProperty -Path $p -Name ProxyEnable -Value 1 -Type DWord
    } else {
        Set-ItemProperty -Path $p -Name ProxyEnable -Value 0 -Type DWord
    }
}

function Restart-Verge {
    # 维护锁：自愈任务看到这把锁在 5 分钟窗口内就不动手，避免和人工/菜单的操作打架
    Set-Content -LiteralPath '.restart-lock' -Value (Get-Date -Format 'o') -Encoding UTF8
    # 先关系统代理：这样在"内核已死、还没起来"的十几秒里，整机仍然是直连可用，而不是全部应用报错
    Set-SystemProxy $false
    Get-Process clash-verge, verge-mihomo -ErrorAction SilentlyContinue | ForEach-Object {
        try { $_.Kill() } catch {}
    }
    Start-Sleep -Seconds 3
    Start-Process 'explorer.exe' -ArgumentList ('"' + $script:VergeExe + '"')
    for ($i = 0; $i -lt 25; $i++) {
        Start-Sleep -Seconds 2
        if (Get-NetTCPConnection -State Listen -LocalPort 7897 -ErrorAction SilentlyContinue) { break }
    }
    Start-Sleep -Seconds 3
    # 现役架构是按进程分流（ProxiFyre），系统代理必须始终关闭，不能在这里重新打开
    Set-SystemProxy $false
    Set-Content -LiteralPath '.restart-lock' -Value (Get-Date -Format 'o') -Encoding UTF8
}

function Test-Connectivity {
    $r = [ordered]@{}
    $r.baidu  = (& curl.exe -s -o NUL -w "%{http_code}" --max-time 10 --noproxy '*' https://www.baidu.com 2>$null)
    $r.github = (& curl.exe -s -o NUL -w "%{http_code}" --max-time 12 -x http://127.0.0.1:7897 https://github.com 2>$null)
    $r.google = (& curl.exe -s -o NUL -w "%{http_code}" --max-time 12 -x http://127.0.0.1:7897 https://www.google.com/generate_204 2>$null)
    return [pscustomobject]$r
}

function Get-VergeSetting($key) {
    $vy = Get-Content -LiteralPath (Join-Path $script:VergeDir 'verge.yaml') -Raw -Encoding UTF8
    if ($vy -match "(?m)^${key}:\s*(\S+)") { return $Matches[1] }
    return $null
}

# 为单个应用生成启动器：用环境变量强制走代理 / 强制不走代理
function New-AppLauncher($exePath, $mode) {
    if (-not (Test-Path -LiteralPath $exePath)) { throw "找不到这个程序：$exePath" }
    $dir = 'launchers'
    New-Item -ItemType Directory -Force $dir | Out-Null
    $name = [IO.Path]::GetFileNameWithoutExtension($exePath)
    $tag = if ($mode -eq 'PROXY') { '走代理' } else { '直连' }
    $cmdPath = Join-Path $dir ("$name-$tag.cmd")
    $lines = @('@echo off', 'chcp 65001 >nul')
    if ($mode -eq 'PROXY') {
        $lines += 'set "HTTP_PROXY=http://127.0.0.1:7897"'
        $lines += 'set "HTTPS_PROXY=http://127.0.0.1:7897"'
        $lines += 'set "ALL_PROXY=http://127.0.0.1:7897"'
        $lines += 'set "NO_PROXY=localhost,127.0.0.1,::1"'
    } else {
        $lines += 'set "HTTP_PROXY="'
        $lines += 'set "HTTPS_PROXY="'
        $lines += 'set "ALL_PROXY="'
    }
    $lines += ('start "" "{0}"' -f $exePath)
    [IO.File]::WriteAllLines($cmdPath, $lines, (New-Object Text.UTF8Encoding($false)))
    return $cmdPath
}