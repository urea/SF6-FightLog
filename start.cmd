@echo off
cd /d "%~dp0"
echo SF6-FightLog http://127.0.0.1:4289/
node server.mjs
if errorlevel 1 pause
