# fire2.ps1 —— 决定性实验：TUN 开启时，给节点 IP 加一条走物理网关的 /32 主机路由，看代理是否恢复
# 结论指向：内核自环（自身出站被 TUN 捕获）→ 用 route-exclude 思路解决
$ErrorActionPreference = 'Continue'
. 'tun\lib-tun.ps1'

# 物理网关：动态取默认路由下一跳，不写死内网地址
$gw = (Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty NextHop)
if (-not $gw) { throw 'no default route' }

$log = 'tun\fire2.log'
function W($m) { Add-Content -LiteralPath $log -Value ('[{0}] {1}' -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value '' -Encoding UTF8
W '=== fire2 start ==='

New-Item -ItemType File -Path '.guard-pause' -Force | Out-Null
W 'guard paused'
Set-Armed 10

# 保险丝任务
$dm = 'tun\deadman.ps1'
if (-not (Get-ScheduledTask -TaskName TunDeadman -ErrorAction SilentlyContinue)) {
    schtasks /Create /TN TunDeadman /TR ("`"C:\Program Files\PowerShell\7\pwsh.exe`" -NoProfile -ExecutionPolicy Bypass -File `"$dm`"") /SC MINUTE /MO 1 /RL HIGHEST /F | Out-Null
    W 'deadman task created'
}

# 提取当前选中节点的 server:port
$runtime = '<programdata>\clash-verge-service\users\<service-user>\runtime\config.yaml'
$servers = @()
if (Test-Path $runtime) {
    $txt = Get-Content $runtime -Raw -Encoding UTF8
    $blocks = [regex]::Matches($txt, '(?ms)^\s*-\s*name:\s*(.+?)\r?\n(.*?)(?=^\s*-\s*name:|\z)')
    foreach ($b in $blocks) {
        $nm = $b.Groups[1].Value.Trim().Trim('"',"'")
        $body = $b.Groups[2].Value
        $sv = [regex]::Match($body, '(?m)^\s*server:\s*(\S+)').Groups[1].Value
        $pt = [regex]::Match($body, '(?m)^\s*port:\s*(\d+)').Groups[1].Value
        if ($sv -and $pt) { $servers += [pscustomobject]@{ Name = $nm; Server = $sv; Port = [int]$pt } }
    }
}
W ("proxies parsed=" + $servers.Count)
$now = $null
try {
    $px = Invoke-RestMethod 'http://127.0.0.1:9097/proxies' -Headers @{ Authorization = 'Bearer set-your-secret' } -TimeoutSec 6
    $now = $px.proxies.'自动选择'.now
} catch { W ("api err: " + $_.Exception.Message) }
W ("current node = " + $now)
$target = $servers | Where-Object { $_.Name -eq $now } | Select-Object -First 1
if (-not $target) { $target = $servers | Select-Object -First 1 }
W ("target = " + $target.Name + " " + $target.Server + ":" + $target.Port)

# ===== 开 TUN =====
Set-VergeTun $true
Stop-Verge
Start-Sleep -Seconds 2
$up = Start-Verge
W ("verge relaunched, port7897=" + $up)

$tun = $null
for ($i = 0; $i -lt 45; $i++) {
    Start-Sleep -Seconds 2
    $tun = Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq 'Mihomo' -and $_.Status -eq 'Up' } | Select-Object -First 1
    if ($tun) { break }
}
W ("tun up = " + [bool]$tun)
if ($tun) {
    W ("tun ifIndex=" + $tun.ifIndex)
    $bind = Get-NetAdapterBinding -Name 'Mihomo' -ErrorAction SilentlyContinue | Where-Object { $_.Enabled -and $_.ComponentID -notlike 'ms_*' }
    W ("tun third-party bindings = " + (($bind | ForEach-Object { $_.ComponentID }) -join ','))
    W ("default routes = " + ((Get-NetRoute -DestinationPrefix '0.0.0.0/0' | ForEach-Object { "$($_.ifIndex)/$($_.NextHop)/m$($_.RouteMetric)" }) -join ' '))
    W ("half routes = " + @(Get-NetRoute | Where-Object { $_.DestinationPrefix -in '0.0.0.0/1','128.0.0.0/1' }).Count)
}

Start-Sleep -Seconds 3

# ===== 探针 A：TUN 下现状 =====
$baidu = & curl.exe -s -o NUL -w "%{http_code}" --max-time 8 --ssl-no-revoke --noproxy '*' https://www.baidu.com
$prox  = & curl.exe -s -o NUL -w "%{http_code}" --max-time 10 --ssl-no-revoke -x http://127.0.0.1:7897 https://www.google.com/generate_204
W "A) baidu-direct=$baidu google-via7897=$prox"

# 直连探测节点 TCP
function Test-Tcp($ip, $port, $ms = 4000) {
    $c = New-Object Net.Sockets.TcpClient
    try { $t = $c.ConnectAsync($ip, $port); if ($t.Wait($ms) -and $c.Connected) { 'ok' } else { 'fail' } }
    catch { 'fail' } finally { $c.Close() }
}
$hostIp = $target.Server
if ($hostIp -notmatch '^\d+\.\d+\.\d+\.\d+$') {
    try { $hostIp = (Resolve-DnsName $target.Server -Type A -ErrorAction Stop | Where-Object IPAddress | Select-Object -First 1).IPAddress } catch { $hostIp = $null }
}
W ("node ip = " + $hostIp)
$tcpA = if ($hostIp) { Test-Tcp $hostIp $target.Port } else { 'n/a' }
W "A) node tcp = $tcpA"

# ===== 探针 B：加 /32 主机路由走物理网关 =====
if ($hostIp) {
    & route.exe add $hostIp mask 255.255.255.255 $gw metric 1 if 17 | Out-Null
    W "added host route $hostIp -> $gw if 17"
    Start-Sleep -Seconds 2
    $tcpB = Test-Tcp $hostIp $target.Port
    W "B) node tcp = $tcpB"
    $proxB = & curl.exe -s -o NUL -w "%{http_code}" --max-time 12 --ssl-no-revoke -x http://127.0.0.1:7897 https://www.google.com/generate_204
    W "B) google-via7897=$proxB"
    try { $d = Invoke-RestMethod ("http://127.0.0.1:9097/proxies/" + [uri]::EscapeDataString('自动选择') + "/delay?url=https%3A%2F%2Fwww.gstatic.com%2Fgenerate_204&timeout=5000") -Headers @{ Authorization = 'Bearer set-your-secret' } -TimeoutSec 10; W ("B) api delay = " + $d.delay) } catch { W ("B) api delay err: " + $_.Exception.Message) }
    $tunB = & curl.exe -s -o NUL -w "%{http_code}" --max-time 10 --ssl-no-revoke https://www.google.com/generate_204
    W "B) google-via-tun=$tunB"
    & route.exe delete $hostIp mask 255.255.255.255 | Out-Null
    W "removed host route"
}

W '=== revert ==='
Revert-Tun 'fire2-done'
W '=== fire2 end ==='