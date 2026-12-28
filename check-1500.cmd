@echo off
setlocal
call "%~dp0start-full.cmd" -PrepareOnly
if errorlevel 1 goto failed
set "node=%~dp0.local\node-v24.22.3\node.exe"
set "PATH=%~dp0.local\node-v24.22.3;%PATH%"
pushd "%~dp0source" || goto failed
if defined CHROMIUM_PATH goto start
"%node%" node_modules\playwright\cli.js install chromium --only-shell
if errorlevel 1 goto failedPop
:start
"%node%" scripts\qa\run.mjs
if errorlevel 1 goto failedPop
popd
echo Completed. See source\test-results for the local reports.
pause
exit /b 0
:failedPop
popd
:failed
echo Check failed. See the output above.
pause
exit /b 1
