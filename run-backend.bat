@echo off
title POS Backend
cd /d "%~dp0backend"
echo Applying database updates (if any)...
call npx prisma migrate dev --name update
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
