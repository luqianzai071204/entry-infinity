# tools/check-index.ps1 — 检查内容导航索引是否还新鲜（阶段 2）
# 单独成文件，避免把周检主脚本写坏：check.ps1 只负责调用并解释结果。
# 退出码：0 = 新鲜或无索引（WARN），1 = 有文件比索引新（需要增量重建）

$ErrorActionPreference = 'Stop'
$SysRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$SysReg  = Join-Path $SysRoot '_REGISTRY'
$root    = ([IO.File]::ReadAllText((Join-Path $SysReg 'gate\rules.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json).root.TrimEnd('\')
$idx    = Join-Path $SysReg 'index\files.jsonl'
$stampP = Join-Path $SysReg 'index\stamp.json'

if (-not (Test-Path -LiteralPath $idx)) { 'WARN  索引还没建（跑 _REGISTRY\index\build.py）'; exit 0 }
if (-not (Test-Path -LiteralPath $stampP)) { 'WARN  索引存在但缺 stamp.json，无法判断新鲜度'; exit 0 }

$stamp = Get-Content -LiteralPath $stampP -Raw -Encoding UTF8 | ConvertFrom-Json
# PowerShell 的 ConvertFrom-Json 会先把 ISO 串自动转成 DateTime，这里两种都接住
if ($stamp.at -is [datetime]) { $at = $stamp.at }
else { $at = [datetime]::ParseExact(($stamp.at -replace '\.\d+$', ''), 'yyyy-MM-ddTHH:mm:ss', $null) }

$skip = '\\(\.git|node_modules|_repos|TRASH|_PRIVATE|models|bin\\llama|_sources|edge-wbos|\.venv|_REGISTRY\\index|site-packages|dist)\\'
$kw   = '交接|总览|方案|规划|报告|说明|README|判定|复盘|清单|计划|索引|规范|制度|流程|readme|overview|handoff|plan|report|index|notes|guide'
$prefix = '^(30_OUTPUT|90_INBOX|_REGISTRY|20_WORK\\21_工程\\设定集|20_WORK\\23_草稿|20_WORK\\21_工程\\chat-infinity|20_WORK\\22_工具)\\'

$fresh = @(Get-ChildItem -LiteralPath $root -File -Recurse -ErrorAction SilentlyContinue |
  Where-Object {
    @('.md', '.txt') -contains $_.Extension.ToLower() -and
    $_.LastWriteTime -gt $at -and
    $_.FullName -notmatch $skip -and
    ( ($_.FullName.Substring($root.Length + 1)) -match $prefix -or
      $_.Name -match $kw )
  })

if ($fresh.Count -eq 0) {
  'OK    索引新鲜（{0} 条入册 / {1} 条带摘要，建于 {2}）' -f $stamp.files, $stamp.summarized, $stamp.at
  exit 0
}
'WARN  有 {0} 个文件比索引新，跑一次 build.py 增量补上' -f $fresh.Count
$fresh | Select-Object -First 5 | ForEach-Object { '        ' + $_.FullName.Replace($root + '\', '') }
exit 1