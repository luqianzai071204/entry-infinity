# diag.ps1 —— TUN 开启后的深度诊断（约 40 秒），结束自动回滚
. 'tun\lib-tun.ps1'
$h = @{ Authorization = 'Bearer set-your-secret' }

# 物理网关：动态取默认路由下一跳，不写死内网地址
$gw = (Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty NextHop)
if (-not $gw) { $gw = '127.0.0.1' }

TLog '===== DIAG begin ====='
'TUN 诊断' | Set-Content -LiteralPath '.guard-pause' -Encoding utf8
Set-Armed 10

Set-VergeTun $true
Stop-Verge
Start-Sleep -Seconds 3
$null = Start-Verge

$ok = $false
for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Seconds 3
    $s = Get-TunState
    if ($s.AdapterUp -and ($s.TunDefault -gt 0 -or $s.HalfRoutes -gt 0)) { $ok = $true; break }
}
TLog "tun established=$ok"
if (-not $ok) { Revert-Tun 'diag-not-established'; exit }

# A. 控制接口是否活着（不依赖系统路由）
try { $v = Invoke-RestMethod 'http://127.0.0.1:9097/version' -Headers $h -TimeoutSec 5; TLog ("api version=" + $v.version) } catch { TLog "api version failed: $($_.Exception.Message)" }
try {
    $cfg = Invoke-RestMethod 'http://127.0.0.1:9097/configs' -Headers $h -TimeoutSec 5
    TLog ("api configs tun.enable=" + $cfg.tun.enable + " stack=" + $cfg.tun.stack + " iface=" + $cfg.tun.'interface-name' + " autoDetect=" + $cfg.tun.'auto-detect-interface')
} catch { TLog "api configs failed: $($_.Exception.Message)" }

# B. 内核自己能不能出网（API 延迟测试，纯 localhost，不受 TUN 路由影响）
try {
    $dl = Invoke-RestMethod 'http://127.0.0.1:9097/proxies/%E8%87%AA%E5%8A%A8%E9%80%89%E6%8B%A9/delay?url=https%3A%2F%2Fwww.gstatic.com%2Fgenerate_204&timeout=5000' -Headers $h -TimeoutSec 12
    TLog ("api delay auto=" + ($dl.delay) + "msg=" + $dl.message)
} catch { TLog "api delay failed: $($_.Exception.Message)" }

# C. 内核 DNS 能不能解析
try {
    $dq = Invoke-RestMethod 'http://127.0.0.1:9097/dns/query?name=www.google.com&type=A' -Headers $h -TimeoutSec 10
    TLog ("api dns google=" + (($dq.Answer | ForEach-Object { $_.data }) -join ','))
} catch { TLog "api dns failed: $($_.Exception.Message)" }

# D. 系统侧解析与连通
$r = Resolve-DnsName www.google.com -Type A -ErrorAction SilentlyContinue | Where-Object { $_.Type -eq 'A' } | Select-Object -First 3 -ExpandProperty IPAddress
TLog ("system dns google=" + ($r -join ','))
TLog ("ping gateway=" + $gw + " ok=" + (Test-Connection $gw -Count 1 -Quiet))
TLog ("proxy-side google=" + (& curl.exe -s -o NUL -w "%{http_code}" --max-time 8 --ssl-no-revoke -x http://127.0.0.1:7897 https://www.google.com/generate_204))
TLog ("tun-side baidu=" + (& curl.exe -s -o NUL -w "%{http_code}" --max-time 8 --ssl-no-revoke --noproxy '*' https://www.baidu.com))
TLog ("tun-side gstatic=" + (& curl.exe -s -o NUL -w "%{http_code}" --max-time 8 --ssl-no-revoke --noproxy '*' https://www.gstatic.com/generate_204))

# E. TUN 网卡详情
$ad = Get-TunAdapter | Where-Object Status -eq 'Up' | Select-Object -First 1
if ($ad) {
    $ipc = Get-NetIPConfiguration -InterfaceIndex $ad.ifIndex -ErrorAction SilentlyContinue
    TLog ("tun adapter " + $ad.Name + " ip=" + (($ipc.IPv4Address.IPAddress) -join ',') + " gw=" + (($ipc.IPv4DefaultGateway.NextHop) -join ',') + " dns=" + (($ipc.DNSServer | Where-Object AddressFamily -eq 2).ServerAddresses -join ','))
}

# F. 内核日志尾部
$lf = Get-ChildItem "$script:VergDir\logs\sidecar" -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if ($lf) { Add-Content -LiteralPath $script:TunLog -Value ('--- sidecar ' + $lf.Name + ' ---') -Encoding UTF8; Get-Content $lf.FullName -Tail 25 -Encoding UTF8 | Add-Content -LiteralPath $script:TunLog -Encoding UTF8 }

TLog '===== DIAG end, reverting ====='
Revert-Tun 'diag-finished'