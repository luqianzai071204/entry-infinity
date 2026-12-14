# finalize.ps1 —— 开机自启 + 重启内核 + 校验（用 pwsh 7 运行）
$ErrorActionPreference = 'Continue'
$d = "$env:APPDATA\io.github.clash-verge-rev.clash-verge-rev"
$log = 'finalize.log'
function W($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }

W '======== begin ========'

# 1) 开机自启：避免重启后 Verge 不在、但系统代理仍指向 7897 导致全网瘫痪
$vy = Get-Content -LiteralPath "$d\verge.yaml" -Raw
$vy = $vy -replace 'enable_auto_launch: false', 'enable_auto_launch: true'
$vy = $vy -replace 'enable_tun_mode: true', 'enable_tun_mode: false'
$vy = $vy -replace 'enable_system_proxy: false', 'enable_system_proxy: true'
[IO.File]::WriteAllText("$d\verge.yaml", $vy, (New-Object Text.UTF8Encoding($false)))
W ('auto_launch=' + [regex]::Match($vy, 'enable_auto_launch: (\w+)').Groups[1].Value +
   ' tun=' + [regex]::Match($vy, 'enable_tun_mode: (\w+)').Groups[1].Value +
   ' sysproxy=' + [regex]::Match($vy, 'enable_system_proxy: (\w+)').Groups[1].Value)

# 2) 重启内核让设置落地
Get-Process clash-verge, verge-mihomo -ErrorAction SilentlyContinue | ForEach-Object { try { $_.Kill() } catch {} }
Start-Sleep -Seconds 3
Start-Process 'explorer.exe' -ArgumentList '"C:\Program Files\Clash Verge\clash-verge.exe"'
for ($i = 0; $i -lt 25; $i++) {
    Start-Sleep -Seconds 2
    if (Get-NetTCPConnection -State Listen -LocalPort 7897 -ErrorAction SilentlyContinue) { break }
}
Start-Sleep -Seconds 3

# 3) 校验
$runKey = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -ErrorAction SilentlyContinue
$autostart = $false
if ($runKey) {
    foreach ($p in $runKey.PSObject.Properties) {
        if ($p.Value -match 'clash-verge') { $autostart = $true; W "run-key: $($p.Name) = $($p.Value)" }
    }
}
if (-not $autostart) {
    Set-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'clash-verge' -Value '"C:\Program Files\Clash Verge\clash-verge.exe"'
    W 'run-key: 手动补写'
}

$p = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
Set-ItemProperty -Path $p -Name ProxyEnable -Value 1 -Type DWord
Set-ItemProperty -Path $p -Name ProxyServer -Value '127.0.0.1:7897'

$cv = Get-Content "$d\clash-verge.yaml" -Raw -ErrorAction SilentlyContinue
$cnt = [regex]::Matches($cv, '(?m)^\s*- (DOMAIN|PROCESS|GEOSITE|GEOIP|IP-CIDR|MATCH|RULE-SET)').Count
$tail = ([regex]::Matches($cv, '(?m)^\s*- (MATCH,[^,\r\n]+)') | ForEach-Object { $_.Groups[1].Value }) -join ' | '
W "rules=$cnt tail=$tail"

$g = & curl.exe -s -o NUL -w "%{http_code}" --max-time 12 -x http://127.0.0.1:7897 https://www.google.com/generate_204 2>$null
$h = & curl.exe -s -o NUL -w "%{http_code}" --max-time 12 -x http://127.0.0.1:7897 https://github.com 2>$null
$b = & curl.exe -s -o NUL -w "%{http_code}" --max-time 10 --noproxy '*' https://www.baidu.com 2>$null
W "test google=$g github=$h baiduDirect=$b"
& ipconfig /flushdns | Out-Null
W '======== end ========'