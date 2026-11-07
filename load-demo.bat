@echo off
title POS Demo Data
cd /d "%~dp0backend"
echo Loading integrated demo data into a SEPARATE demo company (your real data is not touched)...
call npx ts-node --transpile-only prisma/demo.ts
echo.
echo Login to the dashboard with: demo@pos.local / demo1234
pause
