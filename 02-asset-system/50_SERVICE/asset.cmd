@echo off
rem asset.cmd - neutral launcher for the asset library facade.
rem Why: this machine has NO system-wide PowerShell 7. The `pwsh` we use inside
rem the agent sandbox is a sandbox binary and its path changes, so a scheduled
rem task must never point at it. This wrapper picks whatever is available:
rem   pwsh (7.x) if present, otherwise the built-in powershell.exe (5.1).
rem Usage: asset.cmd status | heartbeat | doctor | check | find "..." | inbox | propose ...
setlocal
set "PS1=%~dp0asset.ps1"
where pwsh >nul 2>nul
if %ERRORLEVEL%==0 (
  pwsh -NoProfile -NoLogo -ExecutionPolicy Bypass -File "%PS1%" %*
) else (
  powershell -NoProfile -NoLogo -WindowStyle Hidden -ExecutionPolicy Bypass -File "%PS1%" %*
)
exit /b %ERRORLEVEL%