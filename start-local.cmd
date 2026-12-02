@echo off
setlocal
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\start-local.ps1" %*
set "daonResult=%errorlevel%"
if not "%daonResult%"=="0" if "%~1"=="" pause
exit /b %daonResult%
