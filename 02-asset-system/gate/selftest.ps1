<#
  selftest.ps1 — gate 自检：19 个用例，覆盖放行与各类拒绝路径
  用法：pwsh -NoProfile -File selftest.ps1
  退出码：0 = 全部符合预期
#>
$ErrorActionPreference = 'Stop'
$GateDir = Split-Path -Parent $PSCommandPath
$TmpDir  = Join-Path $GateDir 'data\selftest'
if (Test-Path -LiteralPath $TmpDir) { Remove-Item -LiteralPath $TmpDir -Recurse -Force }
New-Item -ItemType Directory -Path $TmpDir -Force | Out-Null

$okReason = '补齐文档中缺失的启动顺序说明，原文没有写清 systemd 依赖关系'

$cases = @(
    @{ n = '01 safe 文档写工程区';   intent = 'update'; exp = 0; targets = @('20_WORK\21_工程\dsh\docs\run.md') }
    @{ n = '02 代码写工程区（code 允许）'; intent = 'update'; exp = 0; targets = @('20_WORK\21_工程\dsh\scripts\start.ps1') }
    @{ n = '03 二进制';             intent = 'create'; exp = 3; targets = @('20_WORK\21_工程\dsh\out\app.apk') }
    @{ n = '04 保护区 _PRIVATE';     intent = 'create'; exp = 3; targets = @('_PRIVATE\凭据\x.md') }
    @{ n = '05 只读区 10_SOURCE';    intent = 'create'; exp = 3; targets = @('10_SOURCE\11_素材\x.md') }
    @{ n = '06 绝对路径';            intent = 'update'; exp = 3; targets = @('<windows-temp>\x.md') }
    @{ n = '07 越界 ..';             intent = 'update'; exp = 3; targets = @('20_WORK\..\..\x.md') }
    @{ n = '08 动作 delete';         intent = 'delete'; exp = 2; targets = @('20_WORK\23_草稿\old.md') }
    @{ n = '09 超出文件数上限';      intent = 'create'; exp = 3; targets = @(1..60 | ForEach-Object { "20_WORK\23_草稿\f$_.md" }) }
    @{ n = '10 未登记扩展名';        intent = 'update'; exp = 2; targets = @('20_WORK\23_草稿\weird.xyz') }
    @{ n = '11 inbox 放新东西';      intent = 'create'; exp = 0; targets = @('90_INBOX\待分类\新素材.md') }
    @{ n = '12 代码写草稿区';        intent = 'create'; exp = 0; targets = @('20_WORK\23_草稿\try.ps1') }
    @{ n = '13 pending 项目 wbos';   intent = 'create'; exp = 3; targets = @('20_WORK\21_工程\wbos\x.md') }
    @{ n = '14 gatekeeper 放 gguf';  intent = 'create'; exp = 0; targets = @('20_WORK\23_草稿\gatekeeper\models\t.gguf') }
    @{ n = '15 草稿区非 gk 放 gguf'; intent = 'create'; exp = 3; targets = @('20_WORK\23_草稿\别的\t.gguf') }
    @{ n = '16 点文件 .env';         intent = 'create'; exp = 3; targets = @('20_WORK\23_草稿\.env') }
    # 17–19 是阶段 AG 补的：Windows 会悄悄改写文件名，改完可能落到另一个地方。
    @{ n = '17 备用数据流 ADS';      intent = 'create'; exp = 3; targets = @('90_INBOX\a.md:evil') }
    @{ n = '18 尾部点绕过';          intent = 'create'; exp = 3; targets = @('_PRIVATE.\x.md') }
    @{ n = '19 设备名 NUL';          intent = 'create'; exp = 3; targets = @('90_INBOX\NUL') }
)

$fail = 0
$rows = @()
foreach ($c in $cases) {
    $p = [ordered]@{
        id = 'selftest'; agent = 'selftest'; intent = $c.intent; reason = $okReason
        targets = @($c.targets); expect = [ordered]@{ files = $c.targets.Count; bytes = 0 }
    }
    $pf = Join-Path $TmpDir (($c.n -split ' ')[0] + '.json')
    [System.IO.File]::WriteAllText($pf, ($p | ConvertTo-Json -Depth 4), (New-Object System.Text.UTF8Encoding($false)))

    & pwsh -NoProfile -File (Join-Path $GateDir 'gate.ps1') -Proposal $pf -Quiet -NoLog *> $null
    $code = $LASTEXITCODE
    $pass = ($code -eq $c.exp)
    if (-not $pass) { $fail++ }
    $rows += [pscustomobject]@{
        case = $c.n
        want = @{ 0 = 'ALLOW'; 2 = 'OWNER'; 3 = 'DENY' }[$c.exp]
        got  = @{ 0 = 'ALLOW'; 2 = 'OWNER'; 3 = 'DENY' }[$code]
        pass = if ($pass) { 'OK' } else { 'FAIL' }
    }
}

$rows | Format-Table -AutoSize
Write-Host ("{0} 例，失败 {1} 例" -f $cases.Count, $fail) -ForegroundColor $(if ($fail) { 'Red' } else { 'Green' })

# 收尾清掉临时提案：留着会每周堆 13 个文件，且下次跑本来就会重建
if (Test-Path -LiteralPath $TmpDir) { Remove-Item -LiteralPath $TmpDir -Recurse -Force -ErrorAction SilentlyContinue }

if ($fail) { exit 1 } else { exit 0 }