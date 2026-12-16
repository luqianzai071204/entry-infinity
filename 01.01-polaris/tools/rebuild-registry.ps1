# 由 units.csv 重建 registry.json，与七区骨架同构
# 旧 77 条指向已不存在的路径，故不再逐条改写，而是整体重建；
# 旧→新 的对应关系写进 legacy_map，供追溯。
# 用法：pwsh -File rebuild-registry.ps1

param(
  [string]$Root = ''
)

$ErrorActionPreference = 'Stop'
$SysReg = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) '_REGISTRY'
if (-not $Root) { $Root = ([IO.File]::ReadAllText((Join-Path $SysReg 'gate\rules.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json).root.TrimEnd('\') }
$csv = Join-Path $SysReg 'data\units.csv'
$out = Join-Path $SysReg 'registry.json'

$units = Import-Csv -LiteralPath $csv

function Get-Meta([string]$u) {
  $z = $u.Split('\')[0]
  switch -Regex ($u) {
    '^_REGISTRY'              { return @{ status='living';    cls='meta';    ttl=7   } }
    '^_PRIVATE'               { return @{ status='restricted';cls='private'; ttl=365 } }
    '^10_SOURCE\\13_参考'     { return @{ status='frozen';    cls='source';  ttl=365 } }
    '^10_SOURCE\\12_导入'     { return @{ status='frozen';    cls='source';  ttl=365 } }
    '^10_SOURCE\\14_设备'     { return @{ status='frozen';    cls='source';  ttl=730 } }
    '^10_SOURCE'              { return @{ status='frozen';    cls='source';  ttl=365 } }
    '^20_WORK\\24_RUN'        { return @{ status='generated'; cls='run';     ttl=1   } }
    '^20_WORK\\21_工程'       { return @{ status='living';    cls='project'; ttl=14  } }
    '^20_WORK\\22_工具'       { return @{ status='living';    cls='env';     ttl=30  } }
    '^20_WORK'                { return @{ status='living';    cls='work';    ttl=30  } }
    '^30_OUTPUT'              { return @{ status='living';    cls='output';  ttl=90  } }
    '^40_ARCHIVE'             { return @{ status='frozen';    cls='archive'; ttl=730 } }
    '^90_INBOX'               { return @{ status='pending';   cls='inbox';   ttl=30  } }
    '^03_工具与环境'           { return @{ status='frozen';    cls='env';     ttl=365 } }
    '^07_设备与系统'           { return @{ status='frozen';    cls='library'; ttl=730 } }
    default                   { return @{ status='pending';   cls='other';   ttl=90  } }
  }
}

$entries = foreach ($r in $units) {
  if ($r.unit -eq 'TRASH') { continue }
  $m = Get-Meta $r.unit
  [PSCustomObject]@{
    unit        = $r.unit
    level       = [int]$r.level
    class       = $m.cls
    status      = $m.status
    ttl_days    = $m.ttl
    verified_at = '2026-12-12'
    files       = [int]$r.files
    mb          = [double]$r.mb
    gen_mb      = [double]$r.gen_mb
    oldest      = $r.oldest
    newest      = $r.newest
    git         = ($r.git -eq 'True')
    version     = ''
    note        = ''
  }
}

# 旧 → 新 映射（追溯用，不再参与统计）
$legacy = @(
  @{ old='00_迁移';                        new='40_ARCHIVE\03_迁移脚本' },
  @{ old='01_影像资产\03_翻拍與作品';        new='' },
  @{ old='01_影像资产\03_翻拍与作品';        new='10_SOURCE\11_素材\翻拍与作品' },
  @{ old='01_影像资产\04_录音档案';          new='10_SOURCE\11_素材\录音' },
  @{ old='01_影像资产（相册）';              new='<media-dir>\相册（在库外，同一物理盘）' },
  @{ old='02_开发工程\_repos';              new='20_WORK\21_工程\_repos' },
  @{ old='02_开发工程\01_entry-infinity';   new='20_WORK\21_工程\entry-infinity' },
  @{ old='02_开发工程\02_chat-infinity';    new='20_WORK\21_工程\chat-infinity' },
  @{ old='02_开发工程\03_dsh';              new='20_WORK\21_工程\dsh' },
  @{ old='02_开发工程\04_wbos';             new='20_WORK\21_工程\wbos' },
  @{ old='02_开发工程\05_apk';              new='10_SOURCE\13_参考\反编译参考' },
  @{ old='02_开发工程\06_原型与设计稿';       new='20_WORK\21_工程\design' },
  @{ old='02_开发工程\07_研究资料';          new='10_SOURCE\13_参考\研究资料' },
  @{ old='02_开发工程\server-operations.md'; new='_PRIVATE\凭据\server-operations.md' },
  @{ old='03_工具与环境';                    new='（原地不动，环境区，非资产）' },
  @{ old='04_AI语料与客户端\01_GPT官方导出';  new='10_SOURCE\12_导入\01_GPT导出' },
  @{ old='04_AI语料与客户端\02_旧对话归档';   new='10_SOURCE\12_导入\02_旧对话' },
  @{ old='04_AI语料与客户端\03_本地模型';     new='20_WORK\22_工具\环境\本地模型' },
  @{ old='04_AI语料与客户端\04_客户端';       new='10_SOURCE\12_导入\04_客户端' },
  @{ old='04_AI语料与客户端\05_账单与用量';   new='_PRIVATE\账单\用量' },
  @{ old='05_交付与文档\01_学业';             new='30_OUTPUT\31_交付\学业' },
  @{ old='05_交付与文档\02_创作';             new='30_OUTPUT\31_交付\创作' },
  @{ old='05_交付与文档\03_工程交付';         new='30_OUTPUT\31_交付\工程' },
  @{ old='05_交付与文档\04_资料包';           new='30_OUTPUT\31_交付\资料包' },
  @{ old='06_服务器与运维\01_代码快照';       new='40_ARCHIVE\05_服务器快照' },
  @{ old='06_服务器与运维\02_备份';           new='_PRIVATE\备份\服务器备份' },
  @{ old='06_服务器与运维\03_凭据与笔记';     new='_PRIVATE\凭据\笔记' },
  @{ old='06_服务器与运维\04_站点与域名';     new='40_ARCHIVE\05_服务器快照\站点与域名' },
  @{ old='07_设备与系统';                    new='（原地不动，设备镜像，非资产）' },
  @{ old='08_归档与待清理\01_历史归档';       new='40_ARCHIVE\01_历史归档' },
  @{ old='08_归档与待清理\02_重复副本';       new='40_ARCHIVE\02_重复副本' },
  @{ old='09_收件箱\01_待分类';              new='90_INBOX\待分类' },
  @{ old='09_收件箱\02_临时脚本与截图';       new='90_INBOX\临时' }
) | Where-Object { $_.new -ne '' }

$t1 = @($entries | Where-Object { $_.level -eq 1 })
$totMb = ($t1 | Measure-Object -Property mb -Sum).Sum
$totF  = ($t1 | Measure-Object -Property files -Sum).Sum

$reg = [PSCustomObject]@{
  generated_at   = '2026-12-12'
  root           = $Root
  schema         = 'v3-七区同构'
  note           = '本表由 scan.ps1 的 units.csv 重建，与七区骨架一一对应。旧 v1 的 77 条曾指向 00_~09_ 路径，那些路径已不存在，对应关系见 legacy_map。'
  caliber        = '文件数与 GB 不含 .git 内部对象；磁盘占用以 Get-Volume 为准'
  # 阶段 E 已把 90_INBOX 清到 0，基线随之归零；
  # 此后超过 200 就说明真的又堆起来了，不再是"已知存量"
  inbox_baseline = 0
  totals         = [PSCustomObject]@{
    units = ($entries | Measure-Object).Count
    files = [int]$totF
    gb    = [math]::Round($totMb/1024, 2)
  }
  legacy_map     = $legacy
  entries        = $entries
}

$reg | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $out -Encoding UTF8
"重建完成：$($reg.totals.units) 条 / $($reg.totals.files) 文件 / $($reg.totals.gb) GB"
"legacy_map: $($legacy.Count) 条"