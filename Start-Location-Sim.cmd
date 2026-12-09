@echo off
setlocal
set "NODE=%~dp0WMPFDebugger\.runtime\node-v22.23.5-win-x64\node.exe"
if not exist "%NODE%" (
    where node.exe >nul 2>&1
    if errorlevel 1 (
        echo Node.js 22 or newer is required. Install it, then run Setup.ps1.
        pause
        exit /b 1
    )
    set "NODE=node.exe"
)
"%NODE%" "%~dp0controller.cjs" --run
pause
