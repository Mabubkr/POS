@echo off
title POS Backend
cd /d "%~dp0backend"
echo Applying database updates (if any)...
rem deploy applies committed migrations only (dev generated an empty 'update' migration on every start)
call npx prisma migrate deploy
if errorlevel 1 (
  echo.
  echo DATABASE UPDATE FAILED - make sure no other backend window is open, then try again.
  pause
  exit /b 1
)
echo Starting POS backend on http://localhost:3000/api/v1 ...
echo Keep this window open while using the cashier app.
call npm run start:dev
pause
