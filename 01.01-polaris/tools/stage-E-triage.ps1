# 阶段 E：90_INBOX 分诊
# 原则：可重建的生成物进 TRASH（保留 30 天，可恢复）；有证据价值的进 40_ARCHIVE；
#       有复用价值的进 20_WORK\23_草稿。逐条写入 CSV 清单，供追溯与回滚。
# 用法：pwsh -File stage-E-triage.ps1 [-DryRun]

param([switch]$DryRun)

$Root  = ''
$Inbox = Join-Path $Root '90_INBOX'
$Trash = Join-Path $Root ('TRASH\2026-12-12_收件箱生成物')
$Log   = Join-Path $Root '_REGISTRY\data\triage-20261212.csv'

# src 相对 90_INBOX；dest 为绝对目录或 'TRASH'
$plan = @(
  # ---- 可重建生成物：解包产物、依赖、缓存、二进制 ----
  @{ s='待分类\_tmp\codex-app.bin';            d='TRASH'; why='二进制 blob 384MB，无来源说明，可重新下载' }
  @{ s='待分类\_tmp\apk\dec';                  d='TRASH'; why='APK 反编译 smali 输出，可重建；正式参考已在 13_参考\反编译参考' }
  @{ s='待分类\_tmp\apkx';                     d='TRASH'; why='APK 解包试验输出，可重建' }
  @{ s='待分类\_tmp\apk064';                   d='TRASH'; why='APK 解包试验输出，可重建' }
  @{ s='待分类\_tmp\jsd\node_modules';         d='TRASH'; why='npm 依赖，package-lock 可还原' }
  @{ s='待分类\_tmp\vendor\package';           d='TRASH'; why='npm 包解包目录，tgz 可重装' }
  @{ s='待分类\_tmp\vendor\pdfjs-dist-4.10.38.tgz'; d='TRASH'; why='第三方依赖包，可重装' }
  @{ s='待分类\_tmp_dshops\package';           d='TRASH'; why='npm 包解包目录，可重装' }
  @{ s='临时\edge-临时';                        d='TRASH'; why='Edge CDP/临时 profile 目录，浏览器缓存' }
  @{ s='待分类\.codex-remote-attachments';      d='TRASH'; why='客户端附件缓存，可再生' }
  @{ s='待分类\.workbuddy';                     d='TRASH'; why='客户端缓存，可再生' }
  @{ s='待分类\Microsoft';                      d='TRASH'; why='客户端缓存，可再生' }

  # ---- 旧版构建产物：只留最新，其余进 TRASH ----
  @{ s='待分类\_tmp\ei-v14.tgz';               d='TRASH'; why='旧版构建，已被 ei-v17/v22 取代' }
  @{ s='待分类\_tmp\ei-v15.tgz';               d='TRASH'; why='旧版构建，已被取代' }
  @{ s='待分类\_tmp\ei-v16.tgz';               d='TRASH'; why='旧版构建，已被取代' }
  @{ s='待分类\_tmp\v20.tar';                  d='TRASH'; why='旧版构建，已被 v22.tgz 取代' }

  # ---- 有证据价值：站点快照与最新构建 ----
  @{ s='待分类\_tmp\20261116-website-v20';     d='40_ARCHIVE\06_站点与构建快照'; why='P2 站点 11-16 快照' }
  @{ s='待分类\_tmp\20261124-website-v21';     d='40_ARCHIVE\06_站点与构建快照'; why='P2 站点 11-24 v21' }
  @{ s='待分类\_tmp\20261124-website-v22';     d='40_ARCHIVE\06_站点与构建快照'; why='P2 站点 11-24 v22' }
  @{ s='待分类\_tmp\20261124-website-v23';     d='40_ARCHIVE\06_站点与构建快照'; why='P2 站点 11-24 v23（最新）' }
  @{ s='待分类\_tmp\ei-v17.tgz';               d='40_ARCHIVE\02_旧版APK'; why='11 月最新构建产物，留作发布链证据' }
  @{ s='待分类\_tmp\v22.tgz';                  d='40_ARCHIVE\02_旧版APK'; why='v22 构建产物（最新）' }
  @{ s='待分类\d\d<workspace>\ei-release';      d='40_ARCHIVE\02_旧版APK\ei-release-20261112'; why='11-12 发布产物，运行现场只保留当前态，历史态应有归档' }

  # ---- 截图：调试证据 ----
  @{ s='临时\shots';                            d='40_ARCHIVE\07_截图'; why='10-22~11-12 调试截图 82 张' }

  # ---- 有复用价值：脚本与源码草稿 ----
  @{ s='临时\scripts\dsh-root';                 d='20_WORK\23_草稿\scripts-dsh-root'; why='10-23~11-13 运维脚本，可复用' }
  @{ s='待分类\会话草稿';                        d='20_WORK\23_草稿\会话草稿'; why='会话草稿原件' }
  @{ s='待分类\_tmp\jsd\big95.mjs';             d='20_WORK\23_草稿\jsd'; why='11-15 调试脚本' }
  @{ s='待分类\_tmp\jsd\boot.mjs';              d='20_WORK\23_草稿\jsd'; why='11-15 调试脚本' }
  @{ s='待分类\_tmp\jsd\cndoc.mjs';             d='20_WORK\23_草稿\jsd'; why='11-15 调试脚本' }
  @{ s='待分类\_tmp\jsd\dbg.mjs';               d='20_WORK\23_草稿\jsd'; why='11-15 调试脚本' }
  @{ s='待分类\_tmp\jsd\dbgtext.mjs';           d='20_WORK\23_草稿\jsd'; why='11-15 调试脚本' }
  @{ s='待分类\_tmp\jsd\longdoc.mjs';           d='20_WORK\23_草稿\jsd'; why='11-15 调试脚本' }
  @{ s='待分类\_tmp\jsd\package-lock.json';     d='20_WORK\23_草稿\jsd'; why='依赖锁，还原 node_modules 用' }
  @{ s='待分类\_tmp\smoke';                     d='20_WORK\23_草稿\_tmp-杂项'; why='冒烟测试残留' }
  @{ s='待分类\_tmp\smoke2';                    d='20_WORK\23_草稿\_tmp-杂项'; why='冒烟测试残留' }
  @{ s='待分类\_tmp\v14ui';                     d='20_WORK\23_草稿\_tmp-杂项'; why='v14 UI 草稿' }
  @{ s='待分类\_tmp\ei';                        d='20_WORK\23_草稿\_tmp-杂项'; why='ei 小样目录' }
  @{ s='待分类\_tmp\proj';                      d='20_WORK\23_草稿\_tmp-杂项'; why='临时工程目录' }
  @{ s='待分类\_tmp\agy3';                      d='20_WORK\23_草稿\_tmp-杂项'; why='临时目录' }
  @{ s='待分类\_tmp_dshops\cordis-index.js';    d='20_WORK\23_草稿\_tmp-杂项'; why='dsh-ops 入口脚本' }
  @{ s='待分类\_tmp_dshops\dsh-ops-0.4.4.tgz';  d='20_WORK\23_草稿\_tmp-杂项'; why='dsh-ops 0.4.4 构建产物' }
  @{ s='待分类\_tmp_dshops\v032';               d='20_WORK\23_草稿\_tmp-杂项'; why='dsh-ops v0.3.2 草稿' }
)
# 机制根从本文件位置推出；库根只从 rules.json 取。
$SysRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$SysReg  = Join-Path $SysRoot '_REGISTRY'
if (-not $Root) { $Root = ([IO.File]::ReadAllText((Join-Path $SysReg 'gate\rules.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json).root.TrimEnd('\') }


$rows = New-Object System.Collections.ArrayList
$ok = 0; $fail = 0; $skip = 0

foreach ($p in $plan) {
  $src = Join-Path $Inbox $p.s
  if (-not (Test-Path -LiteralPath $src)) {
    $skip++; [void]$rows.Add([PSCustomObject]@{ 源=$p.s; 去向=$p.d; 结果='SKIP 源不存在'; 文件数=0; 理由=$p.why }); continue
  }
  $isDir = (Get-Item -LiteralPath $src).PSIsContainer
  $n = if ($isDir) { @(Get-ChildItem -LiteralPath $src -Recurse -File -Force -EA SilentlyContinue).Count } else { 1 }

  if ($p.d -eq 'TRASH') {
    $target = Join-Path $Trash ($p.s -replace '\\','__')
    if (-not $DryRun) {
      if (-not (Test-Path -LiteralPath $Trash)) { New-Item -ItemType Directory -Path $Trash -Force | Out-Null }
      $destDir = if ($isDir) { $target } else { $Trash }
    }
  } else {
    $destDir = Join-Path $Root $p.d
    $target  = Join-Path $destDir (Split-Path $p.s -Leaf)
    if (-not $DryRun) {
      if (-not (Test-Path -LiteralPath $destDir)) { New-Item -ItemType Directory -Path $destDir -Force | Out-Null }
    }
  }

  if ($DryRun) {
    $ok++; [void]$rows.Add([PSCustomObject]@{ 源=$p.s; 去向=$p.d; 结果='DRYRUN'; 文件数=$n; 理由=$p.why }); continue
  }

  try {
    if ($isDir) {
      if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Recurse -Force -EA SilentlyContinue }
      Move-Item -LiteralPath $src -Destination $target -Force -ErrorAction Stop
    } else {
      Move-Item -LiteralPath $src -Destination $target -Force -ErrorAction Stop
    }
    $ok++; [void]$rows.Add([PSCustomObject]@{ 源=$p.s; 去向=$p.d; 结果='OK'; 文件数=$n; 理由=$p.why })
  } catch {
    $fail++; [void]$rows.Add([PSCustomObject]@{ 源=$p.s; 去向=$p.d; 结果="FAIL $($_.Exception.Message)"; 文件数=$n; 理由=$p.why })
  }
}

$rows | Export-Csv -LiteralPath $Log -NoTypeInformation -Encoding UTF8
"分诊：成功 $ok / 失败 $fail / 跳过 $skip　→ 清单 $Log"
Write-Output "`n=== 90_INBOX 残留 ==="
$left = @(Get-ChildItem -LiteralPath $Inbox -Recurse -File -Force -EA SilentlyContinue)
"残留 $($left.Count) 文件"
$left | ForEach-Object { $_.FullName.Substring($Inbox.Length+1) } | Group-Object { ($_ -split '\\')[0] } |
  Sort-Object Count -Descending | ForEach-Object { "  $($_.Name): $($_.Count)" }