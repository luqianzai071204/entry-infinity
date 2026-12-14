# 阶段 E 第二波：处理第一波未覆盖的散件
# 按"扩展名 + 所在位置"规则分派，不按文件名猜内容。
# 特别注意：auth.json / owner.token 是凭据，必须进 _PRIVATE，不能混进草稿。

param([switch]$DryRun)

$Root  = ''
$Inbox = Join-Path $Root '90_INBOX'
$Trash = Join-Path $Root 'TRASH\2026-12-12_收件箱生成物'
$Log   = Join-Path $Root '_REGISTRY\data\triage-20261212-wave2.csv'

function Move-Safe($src, $destDir, $newName) {
  if (-not (Test-Path -LiteralPath $destDir)) { New-Item -ItemType Directory -Path $destDir -Force | Out-Null }
  $target = Join-Path $destDir $(if ($newName) { $newName } else { Split-Path $src -Leaf })
  if ($DryRun) { return "DRYRUN → $destDir" }
  Move-Item -LiteralPath $src -Destination $target -Force -ErrorAction Stop
  return "OK → $destDir"
}

$rows = New-Object System.Collections.ArrayList
$ok = 0; $fail = 0

# 规则表：匹配条件 → 目标目录
$rules = @(
  @{ pat='^待分类\\_tmp\\[^\\]+\.(py|sh|mjs|js|html|md)$';        dest='20_WORK\23_草稿\_tmp-杂项';    why='11-15~11-24 诊断/补丁脚本' }
  @{ pat='^待分类\\_tmp\\jsd\\';                                   dest='20_WORK\23_草稿\jsd';           why='jsd 调试脚本剩余件' }
  @{ pat='^待分类\\_tmp\\apk\\[^\\]+\.png$';                       dest='40_ARCHIVE\07_截图\ei-ui-v14';  why='Entry Infinity v14 UI 评审截图' }
  @{ pat='^待分类\\_tmp\\apk\\[^\\]+\.md$';                        dest='20_WORK\23_草稿\_tmp-杂项';    why='测试用长文档' }
  @{ pat='^待分类\\_tmp\\apk\\uber-apk-signer\.jar$';              dest='20_WORK\22_工具\自建\apk-signer'; why='APK 签名工具，可复用' }
  @{ pat='^待分类\\_tmp\\(gongan-[^\\]+|waitpage)\.png$';          dest='40_ARCHIVE\07_截图';            why='11-24 站点/守卫页截图' }
  @{ pat='^待分类\\_tmp\\ei-base\.tgz$';                           dest='40_ARCHIVE\02_旧版APK';         why='基础构建包' }
  @{ pat='^待分类\\_tmp\\eidbg\\';                                 dest='_PRIVATE\凭据\临时调试';        why='含 auth.json 凭据' }
  @{ pat='^待分类\\_tmp\\proj2\\';                                 dest='20_WORK\23_草稿\_tmp-杂项\proj2'; why='P3 索引试验残留（凭据单独提走）' }
  @{ pat='^临时\\dsh-tmp\\';                                       dest='20_WORK\23_草稿\scripts-dsh-1028'; why='10-28 服务器补丁脚本，记录改过什么' }
  @{ pat='^临时\\[^\\]+\.png$';                                    dest='40_ARCHIVE\07_截图';            why='散落截图' }
)
# 机制根从本文件位置推出；库根只从 rules.json 取。
$SysRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$SysReg  = Join-Path $SysRoot '_REGISTRY'
if (-not $Root) { $Root = ([IO.File]::ReadAllText((Join-Path $SysReg 'gate\rules.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json).root.TrimEnd('\') }


$files = @(Get-ChildItem -LiteralPath $Inbox -Recurse -File -Force -EA SilentlyContinue)

# 先处理凭据：单独提走，避免随目录一起搬进草稿
foreach ($f in $files) {
  $rel = $f.FullName.Substring($Inbox.Length+1)
  if ($rel -match '^待分类\\_tmp\\proj2\\data\\(auth\.json|owner\.token)$') {
    try {
      $r = Move-Safe $f.FullName (Join-Path $Root '_PRIVATE\凭据\proj2') $null
      $ok++; [void]$rows.Add([PSCustomObject]@{ 源=$rel; 结果=$r; 理由='令牌文件，必须进 _PRIVATE' })
    } catch { $fail++; [void]$rows.Add([PSCustomObject]@{ 源=$rel; 结果="FAIL $($_.Exception.Message)"; 理由='凭据' }) }
  }
}

# 再按规则搬其余
foreach ($f in $files) {
  if (-not (Test-Path -LiteralPath $f.FullName)) { continue }
  $rel = $f.FullName.Substring($Inbox.Length+1)
  if ($rel -match '^待分类\\_tmp\\proj2\\data\\(auth\.json|owner\.token)$') { continue }
  foreach ($r in $rules) {
    if ($rel -match $r.pat) {
      try {
        $res = Move-Safe $f.FullName (Join-Path $Root $r.dest) $null
        $ok++; [void]$rows.Add([PSCustomObject]@{ 源=$rel; 结果=$res; 理由=$r.why })
      } catch { $fail++; [void]$rows.Add([PSCustomObject]@{ 源=$rel; 结果="FAIL $($_.Exception.Message)"; 理由=$r.why }) }
      break
    }
  }
}

$rows | Export-Csv -LiteralPath $Log -NoTypeInformation -Encoding UTF8
"第二波：成功 $ok / 失败 $fail"

Write-Output "`n=== 90_INBOX 残留 ==="
$left = @(Get-ChildItem -LiteralPath $Inbox -Recurse -File -Force -EA SilentlyContinue)
"残留 $($left.Count) 文件"
$left | ForEach-Object { $_.FullName.Substring($Inbox.Length+1) } | Select-Object -First 30