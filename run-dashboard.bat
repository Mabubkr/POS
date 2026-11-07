@echo off
title POS Dashboard
cd /d "%~dp0dashboard"
echo Checking dashboard packages (first run takes 1-3 minutes)...
call npm install --no-fund --no-audit > "%~dp0dashboard-log.txt" 2>&1
if errorlevel 1 (
  type "%~dp0dashboard-log.txt"
  echo.
  echo INSTALL FAILED - tell Claude to read dashboard-log.txt
  pause
  exit /b 1
)
echo Building the dashboard (fast mode, takes 1-2 minutes after each update)...
call npm run build >> "%~dp0dashboard-log.txt" 2>&1
if errorlevel 1 (
  type "%~dp0dashboard-log.txt"
  echo.
  echo BUILD FAILED - tell Claude to read dashboard-log.txt
  pause
  exit /b 1
)
echo.
echo Dashboard: http://localhost:3001
echo The browser will open in a few seconds...
start "" cmd /c "timeout /t 6 >nul & start http://localhost:3001"
call npm run start
pause
