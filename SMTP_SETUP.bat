@echo off
setlocal
cd /d "%~dp0"
node setup-smtp.mjs
pause
endlocal
