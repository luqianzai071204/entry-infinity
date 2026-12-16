# apply-clash.ps1  —— 用 pwsh 7 运行，UTF-8
# 作用：写入白名单规则 + 打开外部控制 + 重启 Verge + 自检 + 兜底系统代理
$ErrorActionPreference = 'Continue'
$d = "$env:APPDATA\io.github.clash-verge-rev.clash-verge-rev"
$log = 'apply-clash.log'
$ts = Get-Date -Format 'yyyyMMdd_HHmmss'

function W($m) {
    $line = "[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m
    Add-Content -LiteralPath $log -Value $line -Encoding UTF8
}

W "======== begin $ts ========"

# 1) 备份
$bk = Join-Path $d "backup-menu-$ts"
New-Item -ItemType Directory -Force $bk | Out-Null
foreach ($f in 'verge.yaml', 'profiles\rgeOfrQyTkr5.yaml', 'profiles\mbYMMaaKhir7.yaml') {
    $src = Join-Path $d $f
    if (Test-Path $src) { Copy-Item $src (Join-Path $bk (Split-Path $f -Leaf)) -Force }
}
W "backup -> $bk"

# 2) verge.yaml：关 TUN、开系统代理、打开外部控制口
$vy = Get-Content "$d\verge.yaml" -Raw
$vy = $vy -replace 'enable_tun_mode: true', 'enable_tun_mode: false'
$vy = $vy -replace 'enable_system_proxy: false', 'enable_system_proxy: true'
$vy = $vy -replace 'enable_external_controller: false', 'enable_external_controller: true'
[IO.File]::WriteAllText("$d\verge.yaml", $vy, (New-Object Text.UTF8Encoding($false)))
W ("verge.yaml => tun=" + [regex]::Match($vy, 'enable_tun_mode: (\w+)').Groups[1].Value + " sysproxy=" + [regex]::Match($vy, 'enable_system_proxy: (\w+)').Groups[1].Value + " extctl=" + [regex]::Match($vy, 'enable_external_controller: (\w+)').Groups[1].Value)

# 3) 规则覆盖层：白名单 + 末尾兜底直连
$rules = @(
    '# Profile Enhancement Rules for Clash Verge'
    '# 白名单模型：只有列出的域名/进程走代理，其余全部直连'
    'prepend:'
    '  - DOMAIN,vsacx.908970.xyz,DIRECT'
    '  - GEOSITE,private,DIRECT'
    '  - IP-CIDR,127.0.0.0/8,DIRECT,no-resolve'
    '  - IP-CIDR,10.0.0.0/8,DIRECT,no-resolve'
    '  - IP-CIDR,172.16.0.0/12,DIRECT,no-resolve'
    '  - IP-CIDR,192.168.0.0/16,DIRECT,no-resolve'
    '  - IP-CIDR,100.64.0.0/10,DIRECT,no-resolve'
    '  - IP-CIDR,169.254.0.0/16,DIRECT,no-resolve'
    '  - PROCESS-NAME,Gemini.exe,飞鸟云'
    '  - PROCESS-NAME,Antigravity.exe,飞鸟云'
    '  - PROCESS-NAME,codex.exe,飞鸟云'
    '  - PROCESS-NAME,codex-core-command-runner.exe,飞鸟云'
    '  - PROCESS-NAME,codex-chrome-native-host.exe,飞鸟云'
    '  - PROCESS-NAME,extension-host.exe,飞鸟云'
    '  - PROCESS-NAME,Z-Library.exe,飞鸟云'
    '  - GEOSITE,google,飞鸟云'
    '  - GEOSITE,youtube,飞鸟云'
    '  - GEOSITE,github,飞鸟云'
    '  - GEOSITE,openai,飞鸟云'
    '  - DOMAIN-SUFFIX,githubusercontent.com,飞鸟云'
    '  - DOMAIN-SUFFIX,githubcopilot.com,飞鸟云'
    '  - DOMAIN-SUFFIX,ghcr.io,飞鸟云'
    '  - DOMAIN-SUFFIX,github.dev,飞鸟云'
    '  - DOMAIN-SUFFIX,huggingface.co,飞鸟云'
    '  - DOMAIN-SUFFIX,hf.co,飞鸟云'
    '  - DOMAIN-SUFFIX,openai.com,飞鸟云'
    '  - DOMAIN-SUFFIX,chatgpt.com,飞鸟云'
    'delete:'
    '  - MATCH,飞鸟云'
    'append:'
    '  - MATCH,DIRECT'
)
[IO.File]::WriteAllLines("$d\profiles\rgeOfrQyTkr5.yaml", $rules, (New-Object Text.UTF8Encoding($false)))
W "rules overlay written"

# 4) merge 覆盖层：进程规则必须 always 才生效
[IO.File]::WriteAllLines("$d\profiles\mbYMMaaKhir7.yaml", @('find-process-mode: always'), (New-Object Text.UTF8Encoding($false)))
W "merge overlay written"

# 5) 重启 Verge
Get-Process clash-verge, verge-mihomo -ErrorAction SilentlyContinue | ForEach-Object {
    W "kill $($_.ProcessName)"
    try { $_.Kill() } catch {}
}
Start-Sleep -Seconds 4
Start-Process 'explorer.exe' -ArgumentList '"C:\Program Files\Clash Verge\clash-verge.exe"'
W "launch sent"
Start-Sleep -Seconds 25

# 6) 校验
$procs = (Get-Process clash-verge, verge-mihomo -ErrorAction SilentlyContinue | ForEach-Object { "$($_.ProcessName)#$($_.Id)" }) -join ','
W "processes: $procs"
$listen = (Get-NetTCPConnection -State Listen -LocalPort 7897 -ErrorAction SilentlyContinue | Measure-Object).Count
W "port7897=$listen"
$cv = Get-Content "$d\clash-verge.yaml" -Raw -ErrorAction SilentlyContinue
if ($cv) {
    $cnt = [regex]::Matches($cv, '(?m)^\s*- (DOMAIN|PROCESS|GEOSITE|GEOIP|IP-CIDR|MATCH|RULE-SET)').Count
    $tail = ([regex]::Matches($cv, '(?m)^\s*- (MATCH,[^,\r\n]+)') | ForEach-Object { $_.Groups[1].Value }) -join ' | '
    $fpm = [regex]::Match($cv, 'find-process-mode: (\w+)').Groups[1].Value
    W "rules=$cnt tail=$tail find-process-mode=$fpm"
}
try {
    $v = Invoke-RestMethod 'http://127.0.0.1:9097/version' -TimeoutSec 4
    W "extctl OK version=$($v.version)"
} catch {
    W "extctl FAIL"
}

# 7) 系统代理兜底
$p = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
Set-ItemProperty $p ProxyEnable 1 -Type DWord
Set-ItemProperty $p ProxyServer '127.0.0.1:7897'
W "proxy registry reasserted"

# 8) 连通性
$g = & curl.exe -s -o NUL -w "%{http_code}" --max-time 12 -x http://127.0.0.1:7897 https://www.google.com/generate_204 2>$null
$h = & curl.exe -s -o NUL -w "%{http_code}" --max-time 12 -x http://127.0.0.1:7897 https://github.com 2>$null
$b = & curl.exe -s -o NUL -w "%{http_code}" --max-time 10 --noproxy '*' https://www.baidu.com 2>$null
W "test google=$g github=$h baiduDirect=$b"
ipconfig /flushdns | Out-Null
W "dns flushed"
W "======== end ========"