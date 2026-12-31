@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0" || exit /b 1
set "PSModulePath="
set "NODE_OPTIONS="
set "NODE_PATH="
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -STA -ExecutionPolicy RemoteSigned -File ".\lib\storage-ui.ps1"
if errorlevel 1 pause
