# 由 data\units.csv + 决策表 生成 registry.json
# 决策表是唯一的人判入口；扫描只提供体积与时间，不提供判定。
# 用法：pwsh -File seed-registry.ps1

param(
  [string]$Root = ''
)
# 机制根从本文件位置推出；库根只从 rules.json 取。
$SysRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$SysReg  = Join-Path $SysRoot '_REGISTRY'
if (-not $Root) { $Root = ([IO.File]::ReadAllText((Join-Path $SysReg 'gate\rules.json'), [Text.Encoding]::UTF8) | ConvertFrom-Json).root.TrimEnd('\') }


$ErrorActionPreference = 'Stop'
$csv  = Join-Path $Root '_REGISTRY\data\units.csv'
$out  = Join-Path $Root '_REGISTRY\registry.json'
if (-not (Test-Path -LiteralPath $csv)) { throw "先跑 scan.ps1 生成 $csv" }

# ---- 决策表：前缀 → 判定 ----
# class: project / library / env / reference / dead
# status: living / frozen / dead / pending
# 顺序敏感，先匹配到的生效
$decisions = @(
  @{ p='00_迁移';                              proj='P-MIG';  cls='archive';  st='frozen';  ver='2026-12-09'; ttl=365; note='迁移证据，留证即止' }
  @{ p='01_影像资产';                          proj='L1';     cls='library';  st='frozen';  ver='';           ttl=365; note='个人影像，只读' }
  @{ p='02_开发工程\01_entry-infinity\_workspace'; proj='P1/P3'; cls='project'; st='living'; ver='4.5.3/59';   ttl=14;  note='三真源之二，含 app-android 与 corpus；未发布' }
  @{ p='02_开发工程\01_entry-infinity\live-20261209'; proj='P2'; cls='project'; st='living'; ver='20261210-qqsearch'; ttl=14; note='站点真源' }
  @{ p='02_开发工程\01_entry-infinity\entryinfinity-next'; proj='P7'; cls='project'; st='living'; ver='0.15.5'; ttl=30; note='RenPy 另一产品线' }
  @{ p='02_开发工程\01_entry-infinity\codex-2026-11-11'; proj='P1'; cls='archive'; st='frozen'; ver='0.6.1'; ttl=365; note='上一代 Android，无 git' }
  @{ p='02_开发工程\01_entry-infinity\ei-release'; proj='P1'; cls='archive'; st='frozen'; ver=''; ttl=365; note='发布包历史' }
  @{ p='02_开发工程\01_entry-infinity';        proj='P1';     cls='archive';  st='frozen';  ver='';           ttl=365; note='变体/草稿/空壳' }
  @{ p='02_开发工程\02_chat-infinity';         proj='P4';     cls='archive';  st='frozen';  ver='1.0.0/47';   ttl=365; note='已退役，并入 P3' }
  @{ p='02_开发工程\03_dsh';                   proj='P5';     cls='archive';  st='frozen';  ver='';           ttl=180; note='已停用；edge-wbos 待判' }
  @{ p='02_开发工程\04_wbos';                  proj='P6';     cls='project';  st='pending'; ver='';           ttl=30;  note='边界未定，不得写入' }
  @{ p='02_开发工程\05_apk';                   proj='P8';     cls='reference';st='frozen';  ver='';           ttl=365; note='反编译只读参考' }
  @{ p='02_开发工程\06_原型与设计稿';           proj='P8';     cls='reference';st='frozen';  ver='';           ttl=365; note='概念稿' }
  @{ p='02_开发工程\07_研究资料';               proj='P9';     cls='library';  st='frozen';  ver='';           ttl=180; note='CVE 与调研' }
  @{ p='02_开发工程\_repos';                   proj='P1';     cls='project';  st='pending'; ver='';           ttl=30;  note='与 _workspace 关系待判' }
  @{ p='02_开发工程';                          proj='-';      cls='project';  st='pending'; ver='';           ttl=30;  note='未归类' }
  @{ p='03_工具与环境';                        proj='ENV';    cls='env';      st='living';  ver='';           ttl=180; note='可重装，不算资产' }
  @{ p='04_AI语料与客户端\01_GPT官方导出';      proj='L2';     cls='library';  st='frozen';  ver='2026-11-28'; ttl=365; note='受限：个人隐私' }
  @{ p='04_AI语料与客户端\02_旧对话归档';       proj='L2';     cls='library';  st='frozen';  ver='';           ttl=365; note='受限' }
  @{ p='04_AI语料与客户端\05_账单与用量';       proj='L2';     cls='library';  st='frozen';  ver='';           ttl=365; note='' }
  @{ p='04_AI语料与客户端';                    proj='ENV';    cls='env';      st='living';  ver='';           ttl=180; note='模型权重与客户端' }
  @{ p='05_交付与文档\03_工程交付';             proj='P1/P2';  cls='project';  st='living';  ver='';           ttl=30;  note='交付物' }
  @{ p='05_交付与文档\02_创作\不连续环';        proj='P7';     cls='project';  st='living';  ver='';           ttl=60;  note='三部合集' }
  @{ p='05_交付与文档';                        proj='L3/L4';  cls='library';  st='frozen';  ver='';           ttl=365; note='学业与创作' }
  @{ p='06_服务器与运维\02_备份';               proj='P2';     cls='archive';  st='frozen';  ver='20261210';   ttl=30;  note='受限：含明文密钥，永不入 git' }
  @{ p='06_服务器与运维\01_代码快照';           proj='P2';     cls='archive';  st='frozen';  ver='';           ttl=365; note='历史服务器代码' }
  @{ p='06_服务器与运维\03_凭据与笔记';         proj='P2';     cls='project';  st='living';  ver='';           ttl=30;  note='受限：唯一可写凭据位' }
  @{ p='06_服务器与运维';                      proj='P2';     cls='archive';  st='frozen';  ver='';           ttl=180; note='' }
  @{ p='07_设备与系统\03_隔离区';               proj='-';      cls='dead';     st='dead';    ver='';           ttl=0;   note='无结论隔离物，进 TRASH' }
  @{ p='07_设备与系统';                        proj='L5/ENV'; cls='library';  st='frozen';  ver='';           ttl=365; note='ROM 可再下载' }
  @{ p='08_归档与待清理\02_重复副本';           proj='-';      cls='dead';     st='dead';    ver='';           ttl=0;   note='chatgpt.rar 与 GPT 导出同源，验后进 TRASH' }
  @{ p='08_归档与待清理';                      proj='P-LEG';  cls='archive';  st='frozen';  ver='2026-10-25'; ttl=365; note='历史归档，含旧版 tar.gz' }
  @{ p='09_收件箱\01_待分类';                   proj='-';      cls='dead';     st='dead';    ver='';           ttl=0;   note='11 月一次性产物，进 TRASH' }
  @{ p='09_收件箱\02_临时脚本与截图';           proj='-';      cls='inbox';    st='pending'; ver='';           ttl=30;  note='需逐个看，有价值的进 docs\scripts' }
  @{ p='09_收件箱';                            proj='-';      cls='inbox';    st='pending'; ver='';           ttl=30;  note='' }
)

$units = Import-Csv -LiteralPath $csv

function Resolve-Decision([string]$unit) {
  foreach ($d in $decisions) {
    if ($unit -eq $d.p -or $unit.StartsWith($d.p + '\')) { return $d }
  }
  return @{ p='?'; proj='-'; cls='unknown'; st='pending'; ver=''; ttl=30; note='未登记' }
}

$today = (Get-Date).ToString('yyyy-MM-dd')
$entries = foreach ($u in $units) {
  $d = Resolve-Decision $u.unit
  [PSCustomObject]@{
    unit        = $u.unit
    level       = [int]$u.level
    project     = $d.proj
    class       = $d.cls
    status      = $d.st
    version     = $d.ver
    verified_at = if ($d.st -in @('dead','pending')) { '' } else { $today }
    ttl_days    = [int]$d.ttl
    files       = [int]$u.files
    mb          = [double]$u.mb
    gen_mb      = [double]$u.gen_mb
    newest      = $u.newest
    git         = ($u.git -eq 'True')
    note        = $d.note
    decision_via= $d.p
  }
}

$lvl1 = $entries | Where-Object { $_.level -eq 1 }
$obj = [PSCustomObject]@{
  generated_at = (Get-Date).ToString('s')
  root         = $Root
  note         = '本文件由 tools\seed-registry.ps1 生成；人判在脚本内的 decisions 表，机器量在 data\units.csv；totals 只统计 level=1，避免与 level=2 重复计数'
  totals       = [PSCustomObject]@{
    units  = ($entries | Measure-Object).Count
    files  = ($lvl1 | Measure-Object -Property files -Sum).Sum
    gb     = [math]::Round((($lvl1 | Measure-Object -Property mb -Sum).Sum)/1024, 2)
  }
  entries      = $entries
}

$obj | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $out -Encoding UTF8

$byStatus = $entries | Where-Object { $_.level -eq 2 } | Group-Object status | ForEach-Object { "$($_.Name)=$($_.Count)" }
"registry.json 已生成：$($entries.Count) 条，$($obj.totals.gb) GB / $($obj.totals.files) 文件"
"status 分布（二级单元）：$($byStatus -join '  ')"