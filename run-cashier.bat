@echo off
title POS Cashier
cd /d "%~dp0cashier_app"
set PATH=%PATH%;C:\src\flutter\bin

if not exist windows (
  echo First run: generating platform folders...
  call flutter create . --project-name pos_cashier --platforms=windows,android,ios
  if exist test\widget_test.dart del test\widget_test.dart
)

rem Company logo from the dashboard becomes the app icon
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0update-cashier-icon.ps1"

call flutter pub get
echo Building (errors are saved to cashier-log.txt)...
call flutter build windows --debug > "%~dp0cashier-log.txt" 2>&1
if errorlevel 1 (
  type "%~dp0cashier-log.txt"
  echo.
  echo BUILD FAILED - tell Claude to read cashier-log.txt
  pause
  exit /b 1
)
call flutter run -d windows
pause
