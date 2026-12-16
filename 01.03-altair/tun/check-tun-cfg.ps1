# check-tun-cfg.ps1 —— 只重启 Verge（TUN 关闭），确认 auto-detect-interface 是否被 Verge 改写
. 'tun\lib-tun.ps1'
TLog '===== check tun cfg ====='
Stop-Verge
Start-Sleep -Seconds 3
$ok = Start-Verge
TLog "port=$ok"
Start-Sleep -Seconds 3
$c = Get-Content "$script:VergDir\clash-verge.yaml" -Encoding UTF8
$i = ($c | Select-String -Pattern '^tun:' | Select-Object -First 1).LineNumber
$block = if ($i) { ($c[($i-1)..($i+13)] -join ' | ') } else { 'NO TUN SECTION' }
TLog ("runtime tun: " + $block)
TLog ("source tun: " + ((Get-Content "$script:VergDir\config.yaml" -Encoding UTF8) -match 'auto-detect-interface: false' ? 'auto-detect=false OK' : 'not persisted'))