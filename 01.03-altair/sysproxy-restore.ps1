$s = Get-Content 'sysproxy-backup.json' -Raw | ConvertFrom-Json
$k = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
Set-ItemProperty $k -Name ProxyEnable -Value ([int]$s.ProxyEnable)
if ($s.ProxyServer) { Set-ItemProperty $k -Name ProxyServer -Value $s.ProxyServer }
if ($s.AutoConfigURL) { Set-ItemProperty $k -Name AutoConfigURL -Value $s.AutoConfigURL }
if ($s.ProxyOverride) { Set-ItemProperty $k -Name ProxyOverride -Value $s.ProxyOverride } else { Remove-ItemProperty $k -Name ProxyOverride -EA SilentlyContinue }
Add-Type -Name W -Namespace I -MemberDefinition '[DllImport("wininet.dll")] public static extern bool InternetSetOption(IntPtr h, int o, IntPtr b, int l);'
[I.W]::InternetSetOption([IntPtr]::Zero, 39, [IntPtr]::Zero, 0) | Out-Null
