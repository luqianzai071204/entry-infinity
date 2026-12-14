# lib-tun.ps1 —— TUN 实验的公共函数：状态探测 / 回滚 / 保险丝
$ErrorActionPreference = 'Continue'

$script:VergDir = "$env:APPDATA\io.github.clash-verge-rev.clash-verge-rev"
$script:Root    = ''
$script:TunLog  = 'tun\tun.log'
$script:ArmFile = '.tun-armed'
$script:PauseFile = '.guard-pause'
$script:RegPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
$script:Exe     = 'C:\Program Files\Clash Verge\clash-verge.exe'

function TLog($msg) {
    $line = '[{0}] {1}' -f (Get-Date -Format 'HH:mm:ss'), $msg
    Add-Content -LiteralPath $script:TunLog -Value $line -Encoding UTF8
}

function Get-TunAdapter {
    Get-NetAdapter -ErrorAction SilentlyContinue |
        Where-Object { $_.InterfaceDescription -like '*Wintun*' -or $_.Name -eq 'Mihomo' -or $_.Name -eq 'ClashTun' }
}

function Get-TunState {
    $ad = Get-TunAdapter
    $up = @($ad | Where-Object Status -eq 'Up')
    $half = @(Get-NetRoute -ErrorAction SilentlyContinue | Where-Object { $_.DestinationPrefix -in '0.0.0.0/1','128.0.0.0/1' })
    $tunIf = @($half | Select-Object -ExpandProperty ifIndex -Unique)
    $tunDefault = @(Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue |
        Where-Object { $up.ifIndex -contains $_.ifIndex })
    $port = @(Get-NetTCPConnection -State Listen -LocalPort 7897 -ErrorAction SilentlyContinue)
    $reg = Get-ItemProperty -Path $script:RegPath -ErrorAction SilentlyContinue
    [pscustomobject]@{
        AdapterName = ($ad | ForEach-Object Name) -join ','
        AdapterUp   = ($up.Count -gt 0)
        HalfRoutes  = $half.Count
        TunIfIndex  = ($tunIf -join ',')
        TunDefault  = $tunDefault.Count
        Port7897    = ($port.Count -gt 0)
        SysProxy    = $reg.ProxyEnable
        ProxyServer = $reg.ProxyServer
    }
}

function Set-Armed([int]$minutes = 12) {
    (Get-Date).AddMinutes($minutes).ToString('o') | Set-Content -LiteralPath $script:ArmFile -Encoding utf8
    TLog "ARMED deadline=+${minutes}min"
}

function Clear-Armed { Remove-Item -LiteralPath $script:ArmFile -Force -ErrorAction SilentlyContinue }

function Get-ArmedDeadline {
    if (-not (Test-Path -LiteralPath $script:ArmFile)) { return $null }
    try { return [datetime]::Parse((Get-Content -LiteralPath $script:ArmFile -Raw).Trim()) } catch { return $null }
}

function Set-VergeTun([bool]$on) {
    $vy = Join-Path $script:VergDir 'verge.yaml'
    Copy-Item -LiteralPath $vy -Destination ("$vy.bak_tun_" + (Get-Date -Format 'HHmmss')) -Force
    $t = Get-Content -LiteralPath $vy -Raw -Encoding UTF8
    if ($t -match '(?m)^enable_tun_mode:') {
        $t = [regex]::Replace($t, '(?m)^enable_tun_mode:\s*\S+', ('enable_tun_mode: ' + $on.ToString().ToLower()))
    } else {
        $t = $t.TrimEnd() + "`r`nenable_tun_mode: " + $on.ToString().ToLower() + "`r`n"
    }
    [IO.File]::WriteAllText($vy, $t, (New-Object Text.UTF8Encoding($false)))
    TLog "verge.yaml enable_tun_mode=$on"
}

function Remove-HalfRoutes {
    foreach ($p in '0.0.0.0/1', '128.0.0.0/1') {
        $rs = @(Get-NetRoute -DestinationPrefix $p -ErrorAction SilentlyContinue)
        foreach ($r in $rs) {
            try { Remove-NetRoute -DestinationPrefix $p -NextHop $r.NextHop -ifIndex $r.ifIndex -Confirm:$false -ErrorAction Stop; TLog "removed half-route $p if=$($r.ifIndex)" }
            catch { TLog "remove half-route failed: $($_.Exception.Message)" }
        }
    }
}

function Stop-Verge {
    Get-Process clash-verge, verge-mihomo -ErrorAction SilentlyContinue | ForEach-Object {
        try { $_.Kill(); TLog "killed $($_.ProcessName)($($_.Id))" } catch { TLog "kill failed: $($_.Exception.Message)" }
    }
}

function Start-Verge {
    Start-Process 'explorer.exe' -ArgumentList ('"' + $script:Exe + '"')
    TLog 'verge relaunched'
    $ok = $false
    for ($i = 0; $i -lt 30; $i++) {
        Start-Sleep -Seconds 2
        if (Get-NetTCPConnection -State Listen -LocalPort 7897 -ErrorAction SilentlyContinue) { $ok = $true; break }
    }
    TLog "port7897 ready=$ok"
    return $ok
}

function Set-SysProxy([bool]$on) {
    if ($on) {
        Set-ItemProperty -Path $script:RegPath -Name ProxyServer -Value '127.0.0.1:7897'
        Set-ItemProperty -Path $script:RegPath -Name ProxyEnable -Value 1 -Type DWord
    } else {
        Set-ItemProperty -Path $script:RegPath -Name ProxyEnable -Value 0 -Type DWord
    }
    TLog ("system proxy -> " + [int]$on)
}

# 一键回到"没有 TUN 的安全状态"
function Revert-Tun([string]$reason) {
    TLog "=== REVERT start reason=$reason ==="
    Clear-Armed
    try { Set-VergeTun $false } catch { TLog "set-verge-tun-false failed: $($_.Exception.Message)" }
    Stop-Verge
    Start-Sleep -Seconds 2
    Remove-HalfRoutes
    foreach ($a in Get-TunAdapter) {
        try { Disable-NetAdapter -Name $a.Name -Confirm:$false -ErrorAction Stop; TLog "disabled adapter $($a.Name)" }
        catch { TLog "disable adapter failed: $($_.Exception.Message)" }
    }
    $up = Start-Verge
    Start-Sleep -Seconds 3
    Set-SysProxy $true
    & ipconfig /flushdns | Out-Null
    $baidu = & curl.exe -s -o NUL -w "%{http_code}" --max-time 10 --ssl-no-revoke --noproxy '*' https://www.baidu.com
    $g = & curl.exe -s -o NUL -w "%{http_code}" --max-time 12 --ssl-no-revoke -x http://127.0.0.1:7897 https://www.google.com/generate_204
    TLog "post-revert baidu=$baidu google=$g port=$up"
    # 保险丝烧断后把常规自愈交还回去
    Remove-Item -LiteralPath $script:PauseFile -Force -ErrorAction SilentlyContinue
    TLog '=== REVERT end (guard unpaused) ==='
}