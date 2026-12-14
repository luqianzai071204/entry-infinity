# fire.ps1 —— 点火：开 TUN、关系统代理、跑红线测试；任何异常立刻回滚
. 'tun\lib-tun.ps1'

TLog '===== FIRE begin ====='
TLog ("pre: " + ((Get-TunState) | ConvertTo-Json -Compress))

# 0. 前置检查
$pre = Get-TunState
if (-not $pre.Port7897) { TLog 'ABORT: 7897 not listening'; exit }
$b0 = & curl.exe -s -o NUL -w "%{http_code}" --max-time 8 --ssl-no-revoke --noproxy '*' https://www.baidu.com
if ($b0 -ne '200') { TLog "ABORT: baidu=$b0 before fire"; exit }

# 1. 暂停常规自愈，避免两套逻辑打架
'TUN 实验期间暂停' | Set-Content -LiteralPath '.guard-pause' -Encoding utf8
TLog 'guard paused'

# 2. 先武装保险丝（12 分钟上限），再开 TUN
Set-Armed 12
$taskOk = $false
$existing = Get-ScheduledTask -TaskName 'TunDeadman' -ErrorAction SilentlyContinue
if (-not $existing) {
    $tr = '"C:\Program Files\PowerShell\7\pwsh.exe" -NoProfile -ExecutionPolicy Bypass -File "tun\deadman.ps1"'
    schtasks /Create /TN "TunDeadman" /TR $tr /SC MINUTE /MO 1 /RL HIGHEST /IT /F | Out-Null
    Start-Sleep -Seconds 2
    $taskOk = [bool](Get-ScheduledTask -TaskName 'TunDeadman' -ErrorAction SilentlyContinue)
} else {
    $taskOk = $true
}
TLog "deadman task ready=$taskOk"
if (-not $taskOk) { TLog 'ABORT: deadman task missing'; Remove-Item '.guard-pause' -Force -EA SilentlyContinue; exit }

# 3. 打开 TUN
Set-VergeTun $true
Stop-Verge
Start-Sleep -Seconds 3
$up = Start-Verge
if (-not $up) { Revert-Tun 'port-not-ready'; exit }

# 4. 等 TUN 网卡起来（最多 60 秒）
$tunOk = $false
for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Seconds 3
    $s = Get-TunState
    if ($s.AdapterUp -and ($s.HalfRoutes -gt 0 -or $s.TunDefault -gt 0)) { $tunOk = $true; TLog ("tun established: " + ($s | ConvertTo-Json -Compress)); break }
}
if (-not $tunOk) { TLog 'TUN did not establish in 60s'; Revert-Tun 'tun-not-established'; exit }

# 5. 关掉系统代理，走纯 TUN
Set-SysProxy $false
Start-Sleep -Seconds 4
& ipconfig /flushdns | Out-Null

# 6. 红线测试（都不带代理参数，走 OS 路由 = TUN）
$pxg = & curl.exe -s -o NUL -w "%{http_code}" --max-time 10 --ssl-no-revoke -x http://127.0.0.1:7897 https://www.google.com/generate_204
TLog "probe proxy-side google=$pxg"
$r = [ordered]@{}
foreach ($item in @(
    @{ n = 'baidu';    u = 'https://www.baidu.com' },
    @{ n = 'gstatic';  u = 'https://www.gstatic.com/generate_204' },
    @{ n = 'google204';u = 'https://www.google.com/generate_204' },
    @{ n = 'github';   u = 'https://github.com' },
    @{ n = 'bilibili'; u = 'https://www.bilibili.com' },
    @{ n = 'doubao';   u = 'https://www.doubao.com' }
)) {
    $c = & curl.exe -s -o NUL -w "%{http_code}" --max-time 12 --ssl-no-revoke --noproxy '*' $item.u
    $r[$item.n] = $c
    TLog ("probe {0}={1}" -f $item.n, $c)
}

$fail = @()
if ($r['baidu'] -ne '200')    { $fail += 'baidu' }
if ($r['gstatic'] -ne '204')  { $fail += 'gstatic' }
if ($r['google204'] -notin '204','200') { $fail += 'google' }
if ($r['github'] -notin '200','301','302') { $fail += 'github' }

if ($fail.Count -gt 0) {
    TLog ("RED LINE FAILED: " + ($fail -join ','))
    Revert-Tun ('redline-' + ($fail -join '-'))
    exit
}

TLog 'ALL RED LINES PASSED'
TLog ("state after: " + ((Get-TunState) | ConvertTo-Json -Compress))
TLog '===== FIRE ok, keep TUN on ====='