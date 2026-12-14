# 扫描 <content-root> → 登记簿底表（单遍聚合 · 支持指定区下探三级）
# 用法：pwsh -File scan.ps1
# 输出：data\units.csv 、data\units.json
#
# 改动（2026-12-12）：新增 -DeepUnder。v2 骨架把工程与导入放在三级
# （20_WORK\21_工程\entry-infinity、10_SOURCE\12_导入\01_GPT导出），
# 原来只到二级会把 7 个项目压成一个数字，故对指定二级区下探一层。
# 统计口径：每个单元 files/mb 为自身及其所有子单元的合计（roll-up）。

param(
  [string]$Root = '',
  [string]$OutDir = '',
  [string[]]$DeepUnder = @(
    '10_SOURCE\11_素材',
    '10_SOURCE\12_导入',
    '10_SOURCE\13_参考',
    '10_SOURCE\14_设备',
    '20_WORK\21_工程',
    '30_OUTPUT\31_交付'
  )
)
# 机制根从本文件位置推出；库根只从 rules.json 取。
$SysRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$SysReg  = Join-Path $SysRoot '_REGISTRY'
if (-not $Root) { $Root = ([IO.File]::ReadAllText((Join-Path $SysReg 'gate\rules.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json).root.TrimEnd('\') }
if (-not $OutDir) { $OutDir = Join-Path $SysReg 'data' }


$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $OutDir)) { New-Item -ItemType Directory -Path $OutDir -Force | Out-Null }

$genRx     = '(?i)\\(node_modules|\.git|\.gradle|\.kotlin|build|dist|\.idea|\.cache|__pycache__|\.venv|venv|chrome-profile|chrome-shot-profile|tmp|temp|logs?|caches?)\\'
$prefixLen = $Root.Length + 1
$skipTop   = @('_REGISTRY', '_ALIAS', 'TRASH', '$RECYCLE.BIN', 'System Volume Information')
$deepSet   = @{}
foreach ($d in $DeepUnder) { $deepSet[$d.ToLower()] = $true }

# 判定某个相对路径是不是「单元」，返回 $null 表示不是
function Get-UnitKey {
  param([string]$Rel, [hashtable]$DeepSet)
  if ([string]::IsNullOrWhiteSpace($Rel)) { return $null }
  $p = $Rel.Split('\')
  if ($p.Count -eq 1) { return $p[0] }
  $d2 = "$($p[0])\$($p[1])"
  if ($DeepSet.ContainsKey($d2.ToLower())) {
    # 该区下探到三级：三级及更深的文件都归到三级那个单元
    if ($p.Count -ge 3) { return "$d2\$($p[2])" }
    return $d2
  }
  return $d2
}

$own      = @{}   # 单元 → 自身直属统计
$unitMeta = @{}   # 单元 → 是否含 .git

function New-Acc {
  [PSCustomObject]@{ files=0; bytes=[int64]0; genFiles=0; genBytes=[int64]0
                     min=[datetime]::MaxValue; max=[datetime]::MinValue; ext=@{} }
}

foreach ($top in (Get-ChildItem -LiteralPath $Root -Directory -Force)) {
  if ($top.Name -in $skipTop) { continue }

  $files = Get-ChildItem -LiteralPath $top.FullName -Recurse -File -Force -ErrorAction SilentlyContinue
  foreach ($f in $files) {
    # .git 内部对象不算资产，否则每次提交总数都会漂
    if ($f.FullName -match '(?i)\\\.git\\') { continue }
    $rel = $f.FullName.Substring($prefixLen)
    # 用「所在目录」算单元，而不是文件自身路径：
    # 否则某文件直接放在下探容器的根上时，会被当成一个以文件名为名的单元。
    $dirRel = [System.IO.Path]::GetDirectoryName($rel)
    $unit = Get-UnitKey -Rel $dirRel -DeepSet $deepSet
    if ($null -eq $unit) { continue }

    if (-not $own.ContainsKey($unit)) { $own[$unit] = New-Acc }
    $a = $own[$unit]
    $a.files++
    $a.bytes += $f.Length
    if ($f.FullName -match $genRx) { $a.genFiles++; $a.genBytes += $f.Length }
    if ($f.LastWriteTime -lt $a.min) { $a.min = $f.LastWriteTime }
    if ($f.LastWriteTime -gt $a.max) { $a.max = $f.LastWriteTime }
    $e = $f.Extension.ToLower()
    if ($e) { if (-not $a.ext.ContainsKey($e)) { $a.ext[$e]=0 }; $a.ext[$e]++ }
  }
}

# 空目录也要登记（新建骨架必须可见，否则等于没建）
$allDirs = @(Get-ChildItem -LiteralPath $Root -Directory -Recurse -Force -ErrorAction SilentlyContinue |
             Where-Object { $skipTop -notcontains $_.FullName.Substring($prefixLen).Split('\')[0] } |
             Where-Object { $_.Name -ne '.git' })   # .git 本身不登记：其内部文件已被剔除，登记只会剩一个 0 文件的假单元
foreach ($d in $allDirs) {
  $rel  = $d.FullName.Substring($prefixLen)
  $unit = Get-UnitKey -Rel $rel -DeepSet $deepSet
  if ($null -eq $unit) { continue }
  if (-not $own.ContainsKey($unit)) { $own[$unit] = New-Acc }
  if (Test-Path -LiteralPath (Join-Path $d.FullName '.git')) { $unitMeta[$unit] = $true }
}
# 一级区本身也登记
foreach ($top in (Get-ChildItem -LiteralPath $Root -Directory -Force)) {
  if ($top.Name -in $skipTop) { continue }
  if (-not $own.ContainsKey($top.Name)) { $own[$top.Name] = New-Acc }
  if (Test-Path -LiteralPath (Join-Path $top.FullName '.git')) { $unitMeta[$top.Name] = $true }
}

# roll-up：单元合计 = 自身 + 所有下级单元
$keys = @($own.Keys)
$rows = foreach ($k in $keys) {
  $f=0; $b=[int64]0; $gf=0; $gb=[int64]0
  $min=[datetime]::MaxValue; $max=[datetime]::MinValue; $ext=@{}
  $pre = $k + '\'
  foreach ($j in $keys) {
    if ($j -eq $k -or $j.StartsWith($pre, 'OrdinalIgnoreCase')) {
      $x = $own[$j]
      $f += $x.files; $b += $x.bytes; $gf += $x.genFiles; $gb += $x.genBytes
      if ($x.min -lt $min) { $min = $x.min }
      if ($x.max -gt $max) { $max = $x.max }
      foreach ($e in $x.ext.Keys) { if (-not $ext.ContainsKey($e)) { $ext[$e]=0 }; $ext[$e] += $x.ext[$e] }
    }
  }
  $level = $k.Split('\').Count
  [PSCustomObject]@{
    unit      = $k
    level     = $level
    files     = $f
    mb        = [math]::Round($b/1MB, 1)
    gen_files = $gf
    gen_mb    = [math]::Round($gb/1MB, 1)
    oldest    = if ($min -eq [datetime]::MaxValue) { '' } else { $min.ToString('yyyy-MM-dd') }
    newest    = if ($max -eq [datetime]::MinValue) { '' } else { $max.ToString('yyyy-MM-dd') }
    git       = [bool]$unitMeta[$k]
    top_ext   = (($ext.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 4 | ForEach-Object { $_.Key }) -join ' ')
  }
}

$rows = $rows | Sort-Object level, unit
$rows | Export-Csv -LiteralPath (Join-Path $OutDir 'units.csv') -NoTypeInformation -Encoding UTF8
$rows | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $OutDir 'units.json') -Encoding UTF8

$t1 = $rows | Where-Object { $_.level -eq 1 }
$sumMb = ($t1 | Measure-Object -Property mb -Sum).Sum
$sumF  = ($t1 | Measure-Object -Property files -Sum).Sum
"扫描完成：$(($rows|Measure-Object).Count) 个单元｜一级区 $($t1.Count) 个｜合计 $([math]::Round($sumMb/1024,2)) GB / $sumF 文件"
"输出 -> $OutDir\units.csv"