# test-apply.ps1 —— 完整走一遍「菜单第 6 项：应用并重启内核」，验证不靠人工也不卡通道
$ErrorActionPreference = 'Continue'
$log = 'test-apply.log'
function W($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
W '======== begin ========'
. 'route-lib.ps1'

try {
    $w = Write-RulesOverlay @(Get-RouteApps)
    W "overlay written: $w"
} catch {
    W "overlay FAILED: $($_.Exception.Message)"
    return
}

Restart-Verge
W 'restart done'

$procs = (Get-Process clash-verge, verge-mihomo -ErrorAction SilentlyContinue | ForEach-Object { "$($_.ProcessName)#$($_.Id)" }) -join ','
W "processes: $procs"
W ("port7897=" + ((Get-NetTCPConnection -State Listen -LocalPort 7897 -ErrorAction SilentlyContinue | Measure-Object).Count))

$cv = Get-Content "$env:APPDATA\io.github.clash-verge-rev.clash-verge-rev\clash-verge.yaml" -Raw -ErrorAction SilentlyContinue
$cnt = [regex]::Matches($cv, '(?m)^\s*- (DOMAIN|PROCESS|GEOSITE|GEOIP|IP-CIDR|MATCH|RULE-SET)').Count
$tail = (([regex]::Matches($cv, '(?m)^\s*- (MATCH,[^,\r\n]+)') | ForEach-Object { $_.Groups[1].Value }) -join ' | ')
W "rules=$cnt tail=$tail"

$g = & curl.exe -s -o NUL -w "%{http_code}" --max-time 12 --ssl-no-revoke -x http://127.0.0.1:7897 https://www.google.com/generate_204 2>$null
$h2 = & curl.exe -s -o NUL -w "%{http_code}" --max-time 12 --ssl-no-revoke -x http://127.0.0.1:7897 https://github.com 2>$null
$b = & curl.exe -s -o NUL -w "%{http_code}" --max-time 10 --ssl-no-revoke --noproxy '*' https://www.baidu.com 2>$null
W "test google=$g github=$h2 baiduDirect=$b"

$reg = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
W "registry ProxyEnable=$($reg.ProxyEnable) ProxyServer=$($reg.ProxyServer)"
W '======== end ========'