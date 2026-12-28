@echo off
setlocal
call "%~dp0start-local.cmd" -Full %*
set "daonResult=%errorlevel%"
if not "%daonResult%"=="0" if "%~1"=="" pause
exit /b %daonResult%
