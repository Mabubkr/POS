@echo off
setlocal
title Build POS Cashier installer
cd /d "%~dp0"
set PATH=%PATH%;C:\src\flutter\bin

rem Default server address shown in the cashier setup screen (editable there)
set SERVER_URL=https://pos-dili.onrender.com/api/v1
for /f "tokens=2 delims=: " %%v in ('findstr /b "version:" cashier_app\pubspec.yaml') do set FULLVER=%%v
for /f "tokens=1 delims=+" %%v in ("%FULLVER%") do set APPVER=%%v

set ISCC=%ProgramFiles(x86)%\Inno Setup 6\ISCC.exe
if not exist "%ISCC%" set ISCC=%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe
if not exist "%ISCC%" (
  echo Inno Setup 6 is not installed: winget install JRSoftware.InnoSetup
  pause
  exit /b 1
)

echo [1/3] Building cashier %APPVER% (release)...
cd cashier_app
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0update-cashier-icon.ps1"
call flutter pub get > "%~dp0cashier-log.txt" 2>&1
call flutter build windows --release --no-tree-shake-icons --dart-define=SERVER_URL=%SERVER_URL% >> "%~dp0cashier-log.txt" 2>&1
if errorlevel 1 (
  type "%~dp0cashier-log.txt"
  echo BUILD FAILED - tell Claude to read cashier-log.txt
  pause
  exit /b 1
)
cd ..

echo [2/3] Collecting Visual C++ runtime...
if not exist installer\vcredist mkdir installer\vcredist
for %%f in (msvcp140.dll vcruntime140.dll vcruntime140_1.dll) do copy /y "%SystemRoot%\System32\%%f" installer\vcredist\ >nul

echo [3/3] Creating installer...
rem an old setup file that is open or being scanned by antivirus blocks the compiler (EndUpdateResource 110)
del /q "installer\output\Zimam-Cashier-Setup-%APPVER%.exe" 2>nul
"%ISCC%" /Q /DAppVersion=%APPVER% installer\cashier.iss
if errorlevel 1 (
  echo Retrying in 5 seconds...
  timeout /t 5 /nobreak >nul
  del /q "installer\output\Zimam-Cashier-Setup-%APPVER%.exe" 2>nul
  "%ISCC%" /Q /DAppVersion=%APPVER% installer\cashier.iss
)
if errorlevel 1 (
  echo INSTALLER FAILED - close any open copy of the setup file, or exclude the installer\output folder from antivirus
  pause
  exit /b 1
)
echo.
echo Done: installer\output\Zimam-Cashier-Setup-%APPVER%.exe
explorer installer\output
