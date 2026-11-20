@echo off
title POS Cashier
cd /d "%~dp0cashier_app"
set PATH=%PATH%;C:\src\flutter\bin

if not exist windows (
  echo First run: generating platform folders...
  call flutter create . --project-name pos_cashier --platforms=windows,android,ios
  if exist test\widget_test.dart del test\widget_test.dart
)

rem Close a cashier that is already running (installed or local) so both do not share the same data
taskkill /im pos_cashier.exe /f >nul 2>&1

rem Company logo from the dashboard becomes the app icon
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0update-cashier-icon.ps1"

call flutter pub get
echo Building (errors are saved to cashier-log.txt)...
rem Release build: starts in seconds, unlike debug mode
call flutter build windows --release --no-tree-shake-icons > "%~dp0cashier-log.txt" 2>&1
if errorlevel 1 (
  type "%~dp0cashier-log.txt"
  echo.
  echo BUILD FAILED - tell Claude to read cashier-log.txt
  pause
  exit /b 1
)
echo Starting the cashier...
start "" "%~dp0cashier_app\build\windows\x64\runner\Release\pos_cashier.exe"
