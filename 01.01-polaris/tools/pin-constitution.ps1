# pin-constitution.ps1 —— 重钉宪法与薄壳的指纹。
# 什么时候跑：改过 _REGISTRY\CONSTITUTION.md，或改过 AGENTS.md / CLAUDE.md / skill 薄壳之后。
# 为什么：宪法是所有窗口共用的契约；薄壳是它的入口，改薄壳等于改宪法。
$ErrorActionPreference = 'Stop'
# 机制根从本文件位置推出；库根只从 rules.json 取。
$SysRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$SysReg  = Join-Path $SysRoot '_REGISTRY'
$root = ([IO.File]::ReadAllText((Join-Path $SysReg 'gate\rules.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json).root.TrimEnd('\')
$out  = Join-Path $SysReg '.constitution.sha256'

$targets = @(
  @{ name = 'CONSTITUTION.md'; path = (Join-Path $SysReg 'CONSTITUTION.md') },
  @{ name = 'AGENTS.md';       path = (Join-Path $root 'AGENTS.md') },
  @{ name = 'CLAUDE.md';       path = (Join-Path $root 'CLAUDE.md') },
  @{ name = 'SKILL.md';        path = (Join-Path $env:USERPROFILE '.agents\skills\d-pan-asset-library\SKILL.md') }
)

$text = [IO.File]::ReadAllText((Join-Path $SysReg 'CONSTITUTION.md'), [Text.Encoding]::UTF8)
$ver  = if ($text -match '版本\s*([0-9]+\.[0-9]+)') { $Matches[1] } else { 'unknown' }
$now  = [DateTime]::Now.ToString('yyyy-MM-dd HH:mm')

$lines = @("# v$ver  pinned $now")
foreach ($t in $targets) {
  if (-not (Test-Path -LiteralPath $t.path)) { Write-Host ("缺 " + $t.name) -ForegroundColor Yellow; continue }
  $h = ([Security.Cryptography.SHA256]::Create().ComputeHash([IO.File]::ReadAllBytes($t.path)) |
        ForEach-Object { $_.ToString('x2') }) -join ''
  $lines += ("{0}  {1}" -f $h, $t.name)
  Write-Host ("钉 {0}  {1}" -f $h.Substring(0,12), $t.name) -ForegroundColor Green
}
[IO.File]::WriteAllText($out, ($lines -join "`r`n") + "`r`n", (New-Object Text.UTF8Encoding $false))
Write-Host "-> $out" -ForegroundColor DarkGray
