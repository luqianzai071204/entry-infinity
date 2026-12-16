# clash-guard.ps1 -- self-healing network guard, runs every 5 minutes
# Never enables TUN, never touches subscription, only repairs what is broken.
# Log: clash-guard.log

$ErrorActionPreference = 'SilentlyContinue'
$log      = 'clash-guard.log'
$stateF   = '.guard-state.json'
$vergeExe = 'C:\Program Files\Clash Verge\clash-verge.exe'
$regPath  = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
$ssids    = @('<home-ssid-a>', '<home-ssid-b>')

function W($m) {
    $line = "[{0}] {1}" -f (Get-Date -Format 'MM-dd HH:mm:ss'), $m
    Add-Content -LiteralPath $log -Value $line -Encoding UTF8
}

# rotate log at 512 KB
if ((Test-Path -LiteralPath $log) -and ((Get-Item -LiteralPath $log).Length -gt 512KB)) {
    Move-Item -LiteralPath $log -Destination "$log.1" -Force
}

$action = $false
$notes  = New-Object System.Collections.Generic.List[string]

# ---------- probes ----------
$portOk = ((Get-NetTCPConnection -State Listen -LocalPort 7897 | Measure-Object).Count -gt 0)
$baidu  = (& curl.exe -s -o NUL -w "%{http_code}" --max-time 8 --noproxy '*' https://www.baidu.com 2>$null)
$gstat  = (& curl.exe -s -o NUL -w "%{http_code}" --max-time 10 --noproxy '*' https://www.gstatic.com/generate_204 2>$null)

if (-not $baidu) { $baidu = '000' }
if (-not $gstat) { $gstat = '000' }

$netUp    = ($baidu -eq '200')
$proxyUp  = ($gstat -eq '204' -or $gstat -eq '200')

# ---------- repair: physical network ----------
if (-not $netUp) {
    $notes.Add("direct-dead")
    $action = $true
    # 1. drop leftover half routes that hijack the default path
    foreach ($d in '0.0.0.0/1', '128.0.0.0/1') {
        $rr = Get-NetRoute -DestinationPrefix $d
        if ($rr) {
            $rr | Remove-NetRoute -Confirm:$false
            $notes.Add("drop-route:$d")
        }
    }
    # 2. disable leftover wintun / tun adapters (they must stay off)
    Get-NetAdapter | Where-Object { $_.InterfaceDescription -match 'Wintun|TAP-Windows' -and $_.Status -eq 'Up' } | ForEach-Object {
        Disable-NetAdapter -Name $_.Name -Confirm:$false
        $notes.Add("disable-nic:$($_.Name)")
    }
    # 3. wifi adapter up + reconnect saved profile
    $wlan = Get-NetAdapter -Name 'WLAN'
    if ($wlan -and $wlan.Status -ne 'Up') {
        Enable-NetAdapter -Name 'WLAN' -Confirm:$false
        $notes.Add('enable-wlan')
        Start-Sleep -Seconds 3
    }
    $wip = (Get-NetIPAddress -InterfaceAlias 'WLAN' -AddressFamily IPv4 | Select-Object -First 1).IPAddress
    if (-not $wip -or $wip -like '169.254.*') {
        foreach ($s in $ssids) {
            & netsh wlan connect name="$s" interface="WLAN" | Out-Null
            Start-Sleep -Seconds 6
            $wip = (Get-NetIPAddress -InterfaceAlias 'WLAN' -AddressFamily IPv4 | Select-Object -First 1).IPAddress
            if ($wip -and $wip -notlike '169.254.*') { $notes.Add("wlan-join:$s"); break }
        }
    }
    & ipconfig /flushdns | Out-Null
    $notes.Add('dns-flush')
    Start-Sleep -Seconds 2
    $baidu = (& curl.exe -s -o NUL -w "%{http_code}" --max-time 8 --noproxy '*' https://www.baidu.com 2>$null)
    if (-not $baidu) { $baidu = '000' }
}

# ---------- repair: proxy chain ----------
$proxyUp = ($gstat -eq '204' -or $gstat -eq '200')
$portOk = [bool](Get-NetTCPConnection -State Listen -LocalPort 7897 -ErrorAction SilentlyContinue)
$paused = Test-Path -LiteralPath '.guard-pause'

# 内核没在监听 = 系统代理指向空气。先把系统代理关掉，保证整机立刻能用，再去救 Verge
if (-not $portOk) {
    $pNow = Get-ItemProperty -Path $regPath
    if ($pNow.ProxyEnable -ne 0) {
        Set-ItemProperty -Path $regPath -Name ProxyEnable -Value 0 -Type DWord
        & ipconfig /flushdns | Out-Null
        $notes.Add('proxy-off-kernel-down')
        $action = $true
    }
}

if (-not $proxyUp) {
    $lockF = '.restart-lock'
    $locked = $false
    if (Test-Path -LiteralPath $lockF) {
        try {
            $lt = [datetime]::Parse((Get-Content -LiteralPath $lockF -Raw).Trim())
            if (((Get-Date) - $lt).TotalMinutes -lt 5) { $locked = $true }
        } catch {}
    }
    if ($locked) {
        $notes.Add('skip-lock')
        Start-Sleep -Seconds 20
        $gstat = (& curl.exe -s -o NUL -w "%{http_code}" --max-time 10 --noproxy '*' https://www.gstatic.com/generate_204 2>$null)
        if (-not $gstat) { $gstat = '000' }
        $proxyUp = ($gstat -eq '204' -or $gstat -eq '200')
    }
}
if (-not $proxyUp) {
    $lastRestart = $null
    if (Test-Path -LiteralPath $stateF) {
        try { $lastRestart = (Get-Content -LiteralPath $stateF -Raw | ConvertFrom-Json).lastRestart } catch {}
    }
    $cool = $true
    if ($lastRestart) {
        $age = (Get-Date) - [datetime]::Parse($lastRestart)
        if ($age.TotalMinutes -lt 10) { $cool = $false }
    }
    if ($paused) {
        $notes.Add('skip-paused')
    } elseif ($cool) {
        $action = $true
        $notes.Add('restart-verge')
        try {
            if ((Get-Service clash_verge_service -ErrorAction Stop).Status -ne 'Running') {
                Start-Service clash_verge_service -ErrorAction Stop
                $notes.Add('start-service-first')
                Start-Sleep -Seconds 3
            }
        } catch {}
        Get-Process clash-verge, verge-mihomo | ForEach-Object { try { $_.Kill() } catch {} }
        Start-Sleep -Seconds 3
        Start-Process 'explorer.exe' -ArgumentList ('"' + $vergeExe + '"')
        for ($i = 0; $i -lt 25; $i++) {
            Start-Sleep -Seconds 2
            if (Get-NetTCPConnection -State Listen -LocalPort 7897) { break }
        }
        Start-Sleep -Seconds 3
        @{ lastRestart = (Get-Date).ToString('o') } | ConvertTo-Json | Set-Content -LiteralPath $stateF -Encoding utf8
        & ipconfig /flushdns | Out-Null
        $gstat = (& curl.exe -s -o NUL -w "%{http_code}" --max-time 10 --noproxy '*' https://www.gstatic.com/generate_204 2>$null)
        if (-not $gstat) { $gstat = '000' }
    } else {
        $notes.Add('restart-skipped-cooldown')
    }
}

# 重启可能已经把内核拉起来了，重新判断一次再决定系统代理开关
$portOk = [bool](Get-NetTCPConnection -State Listen -LocalPort 7897 -ErrorAction SilentlyContinue)

# ---------- repair: service + GUI presence ----------
if (-not $paused) {
try {
    $svc = Get-Service clash_verge_service -ErrorAction Stop
    if ($svc.Status -ne 'Running') {
        Start-Service clash_verge_service -ErrorAction Stop
        $notes.Add('start-service')
        $action = $true
        Start-Sleep -Seconds 3
    }
} catch {
    $notes.Add('service-missing')
}
if (-not (Get-Process clash-verge -ErrorAction SilentlyContinue)) {
    try {
        Start-Process 'explorer.exe' -ArgumentList ('"' + $vergeExe + '"')
        $notes.Add('start-gui')
        $action = $true
        Start-Sleep -Seconds 6
    } catch { $notes.Add('start-gui-failed') }
    $portOk = [bool](Get-NetTCPConnection -State Listen -LocalPort 7897 -ErrorAction SilentlyContinue)
}
}

# ---------- system proxy must stay OFF ----------
# 现役架构：ProxiFyre 按进程重定向 -> mihomo 7897。系统代理一旦打开，会把所有走 WinINET 的应用
# 一起塞进代理，破坏"每个应用自己选走代理还是直连"的语义。这里只保证它是关的。
$p = Get-ItemProperty -Path $regPath
if ($p.ProxyEnable -ne 0) {
    Set-ItemProperty -Path $regPath -Name ProxyEnable -Value 0 -Type DWord
    $notes.Add('sysproxy-forced-off')
    $action = $true
}

# ---------- per-app layer: ProxiFyre service + WinpkFilter driver ----------
$pfSvc = Get-Service -Name 'ProxiFyreService' -ErrorAction SilentlyContinue
if (-not $pfSvc) {
    $notes.Add('proxifyre-missing')
} else {
    if ($pfSvc.Status -ne 'Running') {
        try {
            Start-Service ProxiFyreService -ErrorAction Stop
            $notes.Add('proxifyre-restarted')
            $action = $true
        } catch { $notes.Add('proxifyre-start-failed') }
    }
    if ($pfSvc.StartType -ne 'Automatic') {
        Set-Service ProxiFyreService -StartupType Automatic -ErrorAction SilentlyContinue
        $notes.Add('proxifyre-starttype-fixed')
    }
}
$ndis = Get-Service -Name 'ndisrd' -ErrorAction SilentlyContinue
if ($ndis -and $ndis.Status -ne 'Running') {
    try { Start-Service ndisrd -ErrorAction Stop; $notes.Add('ndisrd-restarted') } catch { $notes.Add('ndisrd-start-failed') }
}

# ---------- heal: sniffer must exist in the runtime config ----------
# 按进程分流只会把"目的 IP"交给 mihomo（ProxiFyre 是包级重定向）。没有 sniffer 把 TLS SNI 还原成域名，
# 25 条 DOMAIN-SUFFIX / 4 条 GEOSITE 规则全部失效，google 会直接 000。这是静默失效，必须每次核对。
try {
    $rtDir = '<programdata>\clash-verge-service\users\<service-user>\runtime'
    $rtCfg = Join-Path $rtDir 'config.yaml'
    if (Test-Path -LiteralPath $rtCfg) {
        $rtSrc = Get-Content -LiteralPath $rtCfg -Raw -Encoding UTF8
        if ($rtSrc -notmatch '(?m)^sniffer:') {
            $head = "sniffer:`r`n  enable: true`r`n  force-dns-mapping: true`r`n  parse-pure-ip: true`r`n  override-destination: true`r`n  sniff:`r`n    TLS:`r`n      ports: [443]`r`n    HTTP:`r`n      ports: [80]`r`n`r`n"
            Copy-Item -LiteralPath $rtCfg -Destination "$rtCfg.bak_guard" -Force
            [IO.File]::WriteAllText($rtCfg, $head + $rtSrc, (New-Object Text.UTF8Encoding($false)))
            W "REPAIRED sniffer-injected into runtime config"
            try { Restart-Service clash_verge_service -Force -ErrorAction Stop; W "core restarted to apply sniffer" } catch { W "WARN core-restart-failed $($_.Exception.Message)" }
        }
    }
} catch {
    W "WARN sniffer-check-failed $($_.Exception.Message)"
}
# ---------- heartbeat ----------
$tag = if ($action) { 'REPAIRED' } else { 'OK' }
if (-not $portOk) { $tag = if ($paused) { 'PAUSED' } else { $tag } }
$msg = "baidu=$baidu gstatic=$gstat port7897=$([int]$portOk)"
if ($notes.Count -gt 0) { $msg = $msg + ' actions=' + ($notes -join ',') }
W "$tag $msg"

# ---------- rule integrity: never end up proxying everything ----------
$cvPath = "$env:APPDATA\io.github.clash-verge-rev.clash-verge-rev\clash-verge.yaml"
if (Test-Path -LiteralPath $cvPath) {
    $cv = Get-Content -LiteralPath $cvPath -Raw
    $mm = [regex]::Matches($cv, '(?m)^\s*- (MATCH,[^,\r\n]+)')
    $tail = (($mm | ForEach-Object { $_.Groups[1].Value }) -join ' | ')
    if ($mm.Count -ne 1 -or $mm[0].Groups[1].Value -ne 'MATCH,DIRECT') {
        W "WARN match-rules=$tail  (open route-menu and choose 6 to re-apply)"
    }
}

# ---------- heal: rules overlay file (lost after profile re-import) ----------
$vDir = "$env:APPDATA\io.github.clash-verge-rev.clash-verge-rev"
$profYaml = Join-Path $vDir 'profiles.yaml'
$rulesUid = $null
if (Test-Path -LiteralPath $profYaml) {
    $plines = @(Get-Content -LiteralPath $profYaml)
    $cur = $null
    foreach ($l in $plines) { if ($l -match '^current:\s*(\S+)') { $cur = $Matches[1]; break } }
    if ($cur) {
        $ci = -1
        for ($i = 0; $i -lt $plines.Count; $i++) {
            if ($plines[$i] -match '^-\s*uid:\s*(\S+)' -and $Matches[1] -eq $cur) { $ci = $i; break }
        }
        if ($ci -ge 0) {
            for ($i = $ci; $i -lt $plines.Count; $i++) {
                if ($i -gt $ci -and $plines[$i] -match '^-\s*uid:') { break }
                if ($plines[$i] -match '^\s+rules:\s*(\S+)') { $rulesUid = $Matches[1]; break }
            }
        }
    }
}
$overlayOk = $false
$overlayPath = $null
if ($rulesUid) {
    $overlayPath = Join-Path $vDir ("profiles\" + $rulesUid + '.yaml')
    if (Test-Path -LiteralPath $overlayPath) {
        $oc = Get-Content -LiteralPath $overlayPath -Raw
        if ($oc -match 'MATCH,DIRECT') { $overlayOk = $true }
    }
}
if (-not $overlayOk) {
    try {
        . 'route-lib.ps1'
        $np = Write-RulesOverlay @(Get-RouteApps)
        W "REPAIRED overlay-rewritten path=$np  (apply may need one restart)"
    } catch {
        W "WARN overlay-rewrite-failed $($_.Exception.Message)"
    }
}

# ---------- heal: runtime rules must keep a single MATCH -> DIRECT ----------
$rtBad = $false
$rtTail = ''
try {
    $hdr = @{ Authorization = 'Bearer set-your-secret' }
    $rr = Invoke-RestMethod 'http://127.0.0.1:9097/rules' -Headers $hdr -TimeoutSec 6
    $mrs = @($rr.rules | Where-Object { $_.type -eq 'Match' })
    $rtTail = 'count=' + $mrs.Count + ' proxy=' + (($mrs | ForEach-Object { $_.proxy }) -join '|')
    if ($mrs.Count -ne 1 -or $mrs[0].proxy -ne 'DIRECT') { $rtBad = $true }
} catch {
    $rtBad = $false   # api down is handled by the proxy-chain branch above
}
if ($rtBad) {
    $lockF2 = '.restart-lock'
    $lockFresh = $false
    if (Test-Path -LiteralPath $lockF2) {
        try {
            $lt2 = [datetime]::Parse((Get-Content -LiteralPath $lockF2 -Raw).Trim())
            if (((Get-Date) - $lt2).TotalMinutes -lt 5) { $lockFresh = $true }
        } catch {}
    }
    $cool2 = $true
    if (Test-Path -LiteralPath $stateF) {
        try {
            $lr = (Get-Content -LiteralPath $stateF -Raw | ConvertFrom-Json).lastRestart
            if ($lr -and ((Get-Date) - [datetime]::Parse($lr)).TotalMinutes -lt 10) { $cool2 = $false }
        } catch {}
    }
    if ($lockFresh) {
        W "WARN rules-bad $rtTail (skip: maintenance lock)"
    } elseif (-not $cool2) {
        W "WARN rules-bad $rtTail (skip: cooldown)"
    } else {
        W "REPAIRED rules-restart start ($rtTail)"
        . 'route-lib.ps1'
        try { $null = Write-RulesOverlay @(Get-RouteApps); W "rules-overlay-rebuilt before restart" } catch { W "WARN overlay-rebuild-failed $($_.Exception.Message)" }
        Restart-Verge
        @{ lastRestart = (Get-Date).ToString('o') } | ConvertTo-Json | Set-Content -LiteralPath $stateF -Encoding utf8
        & ipconfig /flushdns | Out-Null
        try {
            $rr2 = Invoke-RestMethod 'http://127.0.0.1:9097/rules' -Headers @{ Authorization = 'Bearer set-your-secret' } -TimeoutSec 8
            $m2 = @($rr2.rules | Where-Object { $_.type -eq 'Match' })
            W ("rules-after-restart " + 'count=' + $m2.Count + ' proxy=' + (($m2 | ForEach-Object { $_.proxy }) -join '|'))
        } catch {
            W "WARN rules-after-restart api-failed $($_.Exception.Message)"
        }
    }
}