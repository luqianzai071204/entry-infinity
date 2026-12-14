# fire4.ps1 —— 排除列表生效后完整验收：等收敛 → 关系统代理 → 四项红线探查
$ErrorActionPreference = 'Continue'
. 'tun\lib-tun.ps1'

$log = 'tun\fire4.log'
function W($m) { Add-Content -LiteralPath $log -Value ('[{0}] {1}' -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value '' -Encoding UTF8
W '=== fire4 start ==='

New-Item -ItemType File -Path '.guard-pause' -Force | Out-Null
Set-Armed 12
if (-not (Get-ScheduledTask -TaskName TunDeadman -ErrorAction SilentlyContinue)) {
    schtasks /Create /TN TunDeadman /TR ("`"C:\Program Files\PowerShell\7\pwsh.exe`" -NoProfile -ExecutionPolicy Bypass -File `"tun\deadman.ps1`"") /SC MINUTE /MO 1 /RL HIGHEST /F | Out-Null
}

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
if (-not $tun) { Revert-Tun 'no-tun'; W '=== fire4 end ==='; return }

W '等待 20 秒收敛...'
Start-Sleep -Seconds 20
$half = @(Get-NetRoute -ErrorAction SilentlyContinue | Where-Object { $_.DestinationPrefix -in '0.0.0.0/1','128.0.0.0/1' })
W ("half routes = " + (($half | ForEach-Object { "$($_.DestinationPrefix)@if$($_.ifIndex)/$($_.NextHop)" }) -join ' '))
W ("default routes = " + ((Get-NetRoute -DestinationPrefix '0.0.0.0/0' | ForEach-Object { "if$($_.ifIndex)/$($_.NextHop)/m$($_.RouteMetric)" }) -join ' '))
W ("fakeip route = " + ((Get-NetRoute -ErrorAction SilentlyContinue | Where-Object { $_.DestinationPrefix -like '198.18*' } | ForEach-Object { "$($_.DestinationPrefix)@if$($_.ifIndex)" }) -join ' '))
W ("dns servers = " + ((Get-DnsClientServerAddress -AddressFamily IPv4 | Where-Object { $_.ServerAddresses } | ForEach-Object { $_.InterfaceAlias + ':' + ($_.ServerAddresses -join ',') }) -join ' | '))

# 关系统代理，走纯 TUN
Set-SysProxy $false
Start-Sleep -Seconds 2

$baidu  = & curl.exe -s -o NUL -w "%{http_code}" --max-time 10 --ssl-no-revoke --noproxy '*' https://www.baidu.com
$gg     = & curl.exe -s -o NUL -w "%{http_code}" --max-time 15 --ssl-no-revoke --noproxy '*' https://www.google.com/generate_204
$gh     = & curl.exe -s -o NUL -w "%{http_code}" --max-time 20 --ssl-no-revoke --noproxy '*' https://github.com
$oai    = & curl.exe -s -o NUL -w "%{http_code}" --max-time 20 --ssl-no-revoke --noproxy '*' https://chatgpt.com
W "TUN-only: baidu=$baidu google=$gg github=$gh chatgpt=$oai"

try {
    $d = Invoke-RestMethod ("http://127.0.0.1:9097/proxies/" + [uri]::EscapeDataString('自动选择') + "/delay?url=https%3A%2F%2Fwww.gstatic.com%2Fgenerate_204&timeout=5000") -Headers @{ Authorization = 'Bearer set-your-secret' } -TimeoutSec 12
    W ("api delay = " + $d.delay)
} catch { W ("api delay err: " + $_.Exception.Message) }

$c1 = [int]$baidu; $c2 = [int]$gg
$ok = ($c1 -eq 200) -and ($c2 -eq 204)
W ("VERDICT = " + $(if ($ok) { 'SUCCESS' } else { 'FAIL' }))

if ($ok) {
    W 'TUN 通过验收，保持运行；系统代理保持关闭'
} else {
    Revert-Tun 'fire4-fail'
}
W '=== fire4 end ==='