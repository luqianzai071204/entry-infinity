# fire3.ps1 —— 验证 route-exclude-address（节点 IP 与 DNS 不进 TUN）是否打破内核自环
$ErrorActionPreference = 'Continue'
. 'tun\lib-tun.ps1'

$log = 'tun\fire3.log'
function W($m) { Add-Content -LiteralPath $log -Value ('[{0}] {1}' -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value '' -Encoding UTF8
W '=== fire3 start ==='

New-Item -ItemType File -Path '.guard-pause' -Force | Out-Null
Set-Armed 10
if (-not (Get-ScheduledTask -TaskName TunDeadman -ErrorAction SilentlyContinue)) {
    schtasks /Create /TN TunDeadman /TR ("`"C:\Program Files\PowerShell\7\pwsh.exe`" -NoProfile -ExecutionPolicy Bypass -File `"tun\deadman.ps1`"") /SC MINUTE /MO 1 /RL HIGHEST /F | Out-Null
}

$sample = '<probe-host>'

Set-VergeTun $true
Stop-Verge
Start-Sleep -Seconds 2
W ("port7897=" + (Start-Verge))

$tun = $null
for ($i = 0; $i -lt 45; $i++) {
    Start-Sleep -Seconds 2
    $tun = Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq 'Mihomo' -and $_.Status -eq 'Up' } | Select-Object -First 1
    if ($tun) { break }
}
W ("tun up = " + [bool]$tun)
if ($tun) {
    $r = Get-NetRoute -ErrorAction SilentlyContinue | Where-Object { $_.DestinationPrefix -like "$sample*" }
    W ("route for $sample = " + (($r | ForEach-Object { "if$($_.ifIndex)/$($_.NextHop)/m$($_.RouteMetric)" }) -join ' | '))
    W ("default routes = " + ((Get-NetRoute -DestinationPrefix '0.0.0.0/0' | ForEach-Object { "$($_.ifIndex)/$($_.NextHop)/m$($_.RouteMetric)" }) -join ' '))
}

Start-Sleep -Seconds 3

$baidu  = & curl.exe -s -o NUL -w "%{http_code}" --max-time 8 --ssl-no-revoke --noproxy '*' https://www.baidu.com
$prox   = & curl.exe -s -o NUL -w "%{http_code}" --max-time 12 --ssl-no-revoke -x http://127.0.0.1:7897 https://www.google.com/generate_204
$tunG   = & curl.exe -s -o NUL -w "%{http_code}" --max-time 12 --ssl-no-revoke https://www.google.com/generate_204
W "baidu-direct=$baidu  google-via7897=$prox  google-via-tun=$tunG"

try {
    $d = Invoke-RestMethod ("http://127.0.0.1:9097/proxies/" + [uri]::EscapeDataString('自动选择') + "/delay?url=https%3A%2F%2Fwww.gstatic.com%2Fgenerate_204&timeout=5000") -Headers @{ Authorization = 'Bearer set-your-secret' } -TimeoutSec 12
    W ("api delay = " + $d.delay)
} catch { W ("api delay err: " + $_.Exception.Message) }

$nodeTest = & curl.exe -s -o NUL -w "%{http_code}" --max-time 6 -k "https://$($sample):8443/"
W "node 8443 tcp/tls probe = $nodeTest"

# 关键判定：baidu 200 且 google 204 → 通
$ok = ($baidu -eq '200') -and ($prox -eq '204')
W ("VERDICT = " + $(if ($ok) { 'SUCCESS' } else { 'FAIL' }))

if (-not $ok) { Revert-Tun 'fire3-fail' } else { W '保持 TUN 运行，等待人工确认' }
W '=== fire3 end ==='