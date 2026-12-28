@echo off
setlocal
set "RUNTIME=%~dp0.local\node-v24.22.3\node.exe"
if exist "%RUNTIME%" goto run
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Run start-local.cmd first, or install Node.js 24.
  pause
  exit /b 1
)
set "RUNTIME=node.exe"
:run
"%RUNTIME%" "%~dp0source\scripts\size-report.mjs"
set "RESULT=%ERRORLEVEL%"
pause
exit /b %RESULT%
