# 飞鸟云订阅自动探测/更新（Verge 侧落地）
# 用法：pwsh -File sub-update.ps1 [-Apply] [-OpenBrowser]
#  - 从 GitHub 公开防失联页取候选域名（无需登录）
#  - 用当前 token 逐个探测 /api/v1/client/subscribe
#  - 命中则校验 YAML 结构，通过后备份 → 覆盖订阅正文 → 写回 url → 重启 Verge → 验证 Google 204
param(
  [switch]$Apply,
  [switch]$OpenBrowser
)
$ErrorActionPreference = 'Stop'
$vd = Join-Path $env:APPDATA 'io.github.clash-verge-rev.clash-verge-rev'
$profilesYaml = Join-Path $vd 'profiles.yaml'
$uid = 'RpVIinTwuUXd'
$body = Join-Path $vd "profiles\$uid.yaml"
$logDir = ''
$logFile = Join-Path $logDir 'sub-update.log'
$proxy = 'http://127.0.0.1:7897'
$ua = 'clash-verge/v2.5.10'

function Log($msg) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
  Write-Host $line
  Add-Content -LiteralPath $logFile -Value $line -Encoding UTF8
}

function Get-Text($url, [switch]$ViaProxy) {
  $h = New-Object System.Net.Http.HttpClientHandler
  $h.AllowAutoRedirect = $true
  if ($ViaProxy) { $h.Proxy = New-Object System.Net.WebProxy($proxy); $h.UseProxy = $true }
  else { $h.UseProxy = $false }
  $c = New-Object System.Net.Http.HttpClient($h)
  $c.Timeout = [TimeSpan]::FromSeconds(20)
  $c.DefaultRequestHeaders.TryAddWithoutValidation('User-Agent', $ua) | Out-Null
  try {
    $r = $c.GetAsync($url).GetAwaiter().GetResult()
    if (-not $r.IsSuccessStatusCode) { return $null }
    return $r.Content.ReadAsStringAsync().GetAwaiter().GetResult()
  } catch { return $null } finally { $c.Dispose() }
}

# 1) 取当前 token 与订阅 url
$py = Get-Content -LiteralPath $profilesYaml -Raw -Encoding UTF8
$mUrl = [regex]::Match($py, "token=([0-9a-f]{16,})")
if (-not $mUrl.Success) { Log '未能从 profiles.yaml 解析出 token，退出'; exit 1 }
$token = $mUrl.Groups[1].Value
$curUrlMatch = [regex]::Match($py, "url:\s*(https://[^\s]*token=$token[^\s]*)")
$curUrl = if ($curUrlMatch.Success) { $curUrlMatch.Groups[1].Value } else { '' }
$curHost = if ($curUrl) { ([uri]$curUrl).Host } else { '' }
Log "当前 token: $token  面板域: $curHost"

# 2) 从 GitHub 防失联页收集候选域名
$readmeUrls = @(
  'https://raw.githubusercontent.com/feiniaoyun/feiniaoyun/main/README.md',
  'https://raw.githubusercontent.com/feiniaoyun/azyun/main/README.md'
)
$domains = New-Object System.Collections.Generic.List[string]
foreach ($u in $readmeUrls) {
  $t = Get-Text $u -ViaProxy
  if (-not $t) { $t = Get-Text $u }
  if (-not $t) { Log "抓取失败: $u"; continue }
  Log ("抓到 " + $u.Split('/')[4] + " 页面 " + $t.Length + " 字节")
  foreach ($m in [regex]::Matches($t, '(?i)\b(?:https?://)?([a-z0-9][a-z0-9\-\.]{3,60}\.(?:xyz|top|com|net|cc|io|me|vip|club|site|online))\b')) {
    $d = $m.Groups[1].Value.ToLower()
    if ($d -match 'github|githubusercontent|google|cloudflare|jsdelivr|w3\.org|schema\.org|gstatic') { continue }
    if (-not $domains.Contains($d)) { $domains.Add($d) }
  }
}
if ($curHost -and -not $domains.Contains($curHost)) { $domains.Insert(0, $curHost) }
Log ("候选域名 " + $domains.Count + " 个: " + ($domains -join ', '))

# 3) 逐域探测订阅接口
$hit = $null
foreach ($d in $domains) {
  $u = "https://$d/api/v1/client/subscribe?token=$token&flag=meta"
  $r = Get-Text $u
  if (-not $r) { $r = Get-Text $u -ViaProxy }
  if (-not $r) { Log "  $d  无响应"; continue }
  $len = $r.Length
  $okYaml = ($r -match '(?m)^proxies:') -and ($r -match '(?m)^proxy-groups:')
  $nodeCnt = ([regex]::Matches($r, '(?m)^\s*-\s*\{?\s*name:')).Count
  Log "  $d  ${len}B  合法=$okYaml  节点行=$nodeCnt"
  if ($okYaml -and $len -gt 8000 -and $nodeCnt -ge 5) { $hit = @{ url = $u; body = $r; host = $d }; break }
}

if (-not $hit) {
  Log '所有候选域均未取到有效订阅。说明 token 失效或面板已换域，需要人工登录面板取新 token。'
  if ($OpenBrowser) {
    $entry = if ($domains.Count -gt 0) { "https://$($domains[0])" } else { 'https://github.com/feiniaoyun/feiniaoyun' }
    Log "打开浏览器: $entry"
    Start-Process $entry
  }
  exit 2
}

Log ("命中: " + $hit.host + "  " + $hit.body.Length + "B")

if (-not $Apply) {
  Log '仅探测（未加 -Apply），不改动 Verge。'
  $hit.url | Out-File -LiteralPath (Join-Path $logDir 'sub-candidate.txt') -Encoding UTF8
  exit 0
}

# 4) 落地：备份 → 覆盖正文 → 写回 url → 重启 → 验证
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
Copy-Item $body "$body.bak_$stamp" -Force
Copy-Item $profilesYaml "$profilesYaml.bak_$stamp" -Force
[IO.File]::WriteAllText($body, $hit.body, (New-Object Text.UTF8Encoding($false)))
if ($curUrl -and $curUrl -ne $hit.url) {
  $py2 = $py.Replace($curUrl, $hit.url)
  [IO.File]::WriteAllText($profilesYaml, $py2, (New-Object Text.UTF8Encoding($false)))
  Log "订阅 url 已更新为 $($hit.url)"
} else {
  Log '订阅 url 未变，仅刷新正文'
}

. 'route-lib.ps1'
Restart-Verge
Start-Sleep 8

# 5) 验证
$ok = $false
for ($i = 1; $i -le 3; $i++) {
  & curl.exe -s -o NUL -w "%{http_code}" --noproxy '*' --max-time 20 https://www.google.com/generate_204 2>$null | Tee-Object -Variable code | Out-Null
  Log "第 $i 次验证 google: $code"
  if ($code -eq '204') { $ok = $true; break }
  Start-Sleep 5
}
if ($ok) { Log '更新完成且链路正常。'; exit 0 }
Log '更新后验证失败，回滚订阅正文与 url。'
Copy-Item "$body.bak_$stamp" $body -Force
Copy-Item "$profilesYaml.bak_$stamp" $profilesYaml -Force
Restart-Verge
exit 3