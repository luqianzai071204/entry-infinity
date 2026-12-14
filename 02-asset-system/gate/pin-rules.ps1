<#
  pin-rules.ps1 — 把当前 rules.json 的指纹钉进 data\fingerprint.json
  ------------------------------------------------------------
  什么时候跑：**有意识地**改完 rules.json 之后。改完不钉，周检第 10 项会报 FAIL，
  意思是"规则变了，但没人承认变过"——这正是那一项要拦的东西。

  诚实边界：这是防误改、防无声漂移，不是防恶意。人手里有同样的写权限，
  能同时改规则和指纹。真要防，得靠 git 历史 + 定期把指纹抄到库外。
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$GateDir = Split-Path -Parent $PSCommandPath
$RulesPath = Join-Path $GateDir 'rules.json'
$DataDir   = Join-Path $GateDir 'data'
if (-not (Test-Path -LiteralPath $DataDir)) { New-Item -ItemType Directory -Path $DataDir -Force | Out-Null }
$FpPath    = Join-Path $DataDir 'fingerprint.json'

$sha = (Get-FileHash -LiteralPath $RulesPath -Algorithm SHA256).Hash
$old = if (Test-Path -LiteralPath $FpPath) { (Get-Content -LiteralPath $FpPath -Raw -Encoding UTF8 | ConvertFrom-Json).rules_sha256 } else { '(无)' }

$obj = [ordered]@{
    rules_sha256 = $sha
    pinned_at    = (Get-Date).ToString('yyyy-MM-ddTHH:mm:sszzz')
    pinned_by    = 'owner'
    previous     = $old
    note         = '改 rules.json 后必须重钉；未重钉即视为无声漂移，周检第 10 项报 FAIL'
}
[System.IO.File]::WriteAllText($FpPath, ($obj | ConvertTo-Json -Depth 4), (New-Object System.Text.UTF8Encoding($false)))

Write-Host "已钉：" -ForegroundColor Green
Write-Host "  新 $sha"
Write-Host "  旧 $old" -ForegroundColor DarkGray
Write-Host "  → $FpPath"