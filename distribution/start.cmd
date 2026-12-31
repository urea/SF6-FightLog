@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0" || exit /b 1
set "PSModulePath="
set "NODE_OPTIONS="
set "NODE_PATH="
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File ".\setup\install.ps1" -Launch
set "result=%errorlevel%"
if not "%result%"=="0" pause
exit /b %result%
