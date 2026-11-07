@echo off
title POS Dashboard (DEV)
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
echo.
echo Dashboard: http://localhost:3001
echo The browser will open in a few seconds...
start "" cmd /c "timeout /t 12 >nul & start http://localhost:3001"
call npm run dev
pause
