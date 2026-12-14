# cleanup-clashmi.ps1 —— 删除 ClashMi 程序目录与注册表卸载项（不动虚拟网卡）
$ErrorActionPreference = 'Continue'
$log = 'cleanup-clashmi.log'
function W($m) { Add-Content -LiteralPath $log -Value ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }

W 'begin'
Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match 'clashmi|unins' } | ForEach-Object {
    W "kill $($_.ProcessName)"
    try { $_.Kill() } catch {}
}
Start-Sleep -Seconds 2

if (Test-Path 'C:\Program Files\Clash Mi') {
    Remove-Item 'C:\Program Files\Clash Mi' -Recurse -Force -ErrorAction SilentlyContinue
    W ('program dir remains: ' + (Test-Path 'C:\Program Files\Clash Mi'))
} else {
    W 'program dir already gone'
}
if (Test-Path "$env:APPDATA\clashmi") {
    Remove-Item "$env:APPDATA\clashmi" -Recurse -Force -ErrorAction SilentlyContinue
    W ('appdata remains: ' + (Test-Path "$env:APPDATA\clashmi"))
} else {
    W 'appdata already gone'
}

$keys = @(
    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
    'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
    'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
)
Get-ItemProperty $keys -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match 'Clash Mi' } | ForEach-Object {
    W "remove uninstall key: $($_.DisplayName)"
    Remove-Item $_.PSPath -Recurse -Force -ErrorAction SilentlyContinue
}

$svc = Get-Service *clashmi* -ErrorAction SilentlyContinue
if ($svc) {
    foreach ($s in $svc) {
        W "service found: $($s.Name)"
        & sc.exe config $s.Name start= disabled | Out-Null
        & sc.exe delete $s.Name | Out-Null
        W "service deleted: $($s.Name)"
    }
} else {
    W 'no clashmi service'
}
W 'end'