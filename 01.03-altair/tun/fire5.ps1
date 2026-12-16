# fire5.ps1 —— 出站绑定物理网卡 + 节点/DNS 排除，双重保险下验收 DIRECT 与代理
$ErrorActionPreference = 'Continue'
. 'tun\lib-tun.ps1'

$log = 'tun\fire5.log'
function W($m) { Add-Content -LiteralPath $log -Value ('[{0}] {1}' -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Set-Content -LiteralPath $log -Value '' -Encoding UTF8
W '=== fire5 start ==='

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
if (-not $tun) { Revert-Tun 'no-tun'; W '=== fire5 end ==='; return }

Start-Sleep -Seconds 25
Set-SysProxy $false
Start-Sleep -Seconds 2

$baidu = & curl.exe -s -o NUL -w "%{http_code}" --max-time 10 --ssl-no-revoke --noproxy '*' https://www.baidu.com
$qq    = & curl.exe -s -o NUL -w "%{http_code}" --max-time 10 --ssl-no-revoke --noproxy '*' https://www.qq.com
$gg    = & curl.exe -s -o NUL -w "%{http_code}" --max-time 15 --ssl-no-revoke --noproxy '*' https://www.google.com/generate_204
$gh    = & curl.exe -s -o NUL -w "%{http_code}" --max-time 20 --ssl-no-revoke --noproxy '*' https://github.com
$oai   = & curl.exe -s -o NUL -w "%{http_code}" --max-time 20 --ssl-no-revoke --noproxy '*' https://chatgpt.com
W "TUN-only: baidu=$baidu qq=$qq google=$gg github=$gh chatgpt=$oai"

try {
    $d = Invoke-RestMethod ("http://127.0.0.1:9097/proxies/" + [uri]::EscapeDataString('自动选择') + "/delay?url=https%3A%2F%2Fwww.gstatic.com%2Fgenerate_204&timeout=5000") -Headers @{ Authorization = 'Bearer set-your-secret' } -TimeoutSec 12
    W ("api delay = " + $d.delay)
} catch { W ("api delay err: " + $_.Exception.Message) }

$ok = ([int]$baidu -eq 200) -and ([int]$gg -eq 204) -and ([int]$qq -eq 200)
W ("VERDICT = " + $(if ($ok) { 'SUCCESS' } else { 'FAIL' }))
if (-not $ok) { Revert-Tun 'fire5-fail' } else { W '验收通过，保持 TUN 运行' }
W '=== fire5 end ==='