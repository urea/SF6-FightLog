@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0" || exit /b 1
set "PSModulePath="
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File ".\setup\uninstall.ps1"
if errorlevel 1 pause
