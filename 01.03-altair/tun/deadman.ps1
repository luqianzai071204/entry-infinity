# deadman.ps1 —— TUN 保险丝：每分钟跑一次，条件不满足就整机回滚
. 'tun\lib-tun.ps1'

$deadline = Get-ArmedDeadline
if (-not $deadline) { exit }          # 未武装，直接退出

$st = Get-TunState
$baidu = & curl.exe -s -o NUL -w "%{http_code}" --max-time 6 --ssl-no-revoke --noproxy '*' https://www.baidu.com
$gs    = & curl.exe -s -o NUL -w "%{http_code}" --max-time 8 --ssl-no-revoke --noproxy '*' https://www.gstatic.com/generate_204

$stateFile = 'tun\deadman-state.json'
$bad = 0
if (Test-Path -LiteralPath $stateFile) {
    try { $bad = [int](Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json).bad } catch { $bad = 0 }
}

TLog ("CHECK tunUp={0} half={1} tunDefault={2} port={3} proxy={4} baidu={5} gstatic={6}" -f $st.AdapterUp, $st.HalfRoutes, $st.TunDefault, [int]$st.Port7897, $st.SysProxy, $baidu, $gs)

$reason = $null
if ((Get-Date) -gt $deadline) { $reason = 'deadline-expired' }
elseif ($st.AdapterUp -and ($baidu -ne '200')) { $bad++; $reason = if ($bad -ge 2) { 'baidu-down' } else { $null } }
elseif ($st.AdapterUp -and $st.Port7897 -and ($gs -notin '204','200')) { $bad++; $reason = if ($bad -ge 2) { 'proxy-chain-down' } else { $null } }
else { $bad = 0 }

@{ bad = $bad } | ConvertTo-Json | Set-Content -LiteralPath $stateFile -Encoding utf8

if ($reason) {
    TLog "TRIGGER $reason (bad=$bad)"
    Revert-Tun $reason
    Remove-Item -LiteralPath $stateFile -Force -ErrorAction SilentlyContinue
} else {
    TLog "ok (bad streak=$bad, deadline in $([math]::Round(($deadline - (Get-Date)).TotalMinutes,1)) min)"
}