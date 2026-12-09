@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Start-Debugger.ps1" %*
set "DEBUGGER_EXIT_CODE=%ERRORLEVEL%"
echo.
echo Debugger exited. Press any key to close this window.
pause >nul
exit /b %DEBUGGER_EXIT_CODE%
