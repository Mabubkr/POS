# POS dev environment setup (Windows)
# Run by double-clicking setup.bat. Full output is saved to D:\POS\setup-log.txt
$ErrorActionPreference = 'Continue'
$root = $PSScriptRoot
Start-Transcript -Path (Join-Path $root 'setup-log.txt') -Force | Out-Null

function Step($t) { Write-Host "`n==== $t ====" -ForegroundColor Cyan }
function Ok($t)   { Write-Host "[OK]   $t" -ForegroundColor Green }
function Bad($t)  { Write-Host "[FAIL] $t" -ForegroundColor Red }

# ---------------------------------------------------------------- 1. Flutter
Step 'Flutter'
$flutterCandidates = @(
  'C:\src\flutter\bin',
  "$env:USERPROFILE\Downloads\flutter_windows_3.47.9-stable\flutter\bin"
)
$flutterBin = $flutterCandidates | Where-Object { Test-Path (Join-Path $_ 'flutter.bat') } | Select-Object -First 1
if ($flutterBin) {
  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  if (-not ($userPath -split ';' | Where-Object { $_ -eq $flutterBin })) {
    [Environment]::SetEnvironmentVariable('Path', ($userPath.TrimEnd(';') + ';' + $flutterBin), 'User')
    Ok "Added to user PATH: $flutterBin"
  } else { Ok "Already in PATH: $flutterBin" }
  if (-not ($env:Path -split ';' | Where-Object { $_ -eq $flutterBin })) { $env:Path += ";$flutterBin" }
} else { Bad 'Flutter folder not found in expected locations' }

# ---------------------------------------------------------------- 2. Node.js
Step 'Node.js'
$hasNode = [bool](Get-Command node -ErrorAction SilentlyContinue)
if ($hasNode) { Ok ("node " + (node -v)) } else { Bad 'Node.js not installed -> https://nodejs.org (LTS). Backend steps will be skipped.' }

# ---------------------------------------------------------------- 3. PostgreSQL
Step 'PostgreSQL'
$psql = Get-ChildItem 'C:\Program Files\PostgreSQL\*\bin\psql.exe' -ErrorAction SilentlyContinue |
        Sort-Object FullName -Descending | Select-Object -First 1
$dbReady = $false
if (-not $psql) {
  Bad 'psql.exe not found under C:\Program Files\PostgreSQL'
} else {
  Ok "Found $($psql.FullName)"
  $sec = Read-Host -AsSecureString 'Enter the password you chose for the "postgres" user during PostgreSQL install'
  $env:PGPASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))

  $sqlRole = "DO `$`$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='pos') THEN CREATE ROLE pos LOGIN PASSWORD 'pos_dev_password' CREATEDB; END IF; END `$`$;"
  & $psql.FullName -U postgres -h localhost -d postgres -v ON_ERROR_STOP=1 -c $sqlRole
  if ($LASTEXITCODE -eq 0) {
    Ok 'Role "pos" ready'
    $exists = & $psql.FullName -U postgres -h localhost -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='pos'"
    if ($exists -ne '1') { & $psql.FullName -U postgres -h localhost -d postgres -c 'CREATE DATABASE pos OWNER pos;' }
    if ($LASTEXITCODE -eq 0) { Ok 'Database "pos" ready'; $dbReady = $true } else { Bad 'Could not create database "pos"' }
  } else { Bad 'Could not connect as postgres (wrong password?)' }
  Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue
}

# ---------------------------------------------------------------- 4. Backend
Step 'Backend (NestJS)'
if ($hasNode -and $dbReady) {
  Push-Location (Join-Path $root 'backend')
  if (-not (Test-Path '.env')) { Copy-Item '.env.example' '.env'; Ok 'Created .env' }
  npm install --no-fund --no-audit
  if ($LASTEXITCODE -eq 0) { Ok 'npm install' } else { Bad 'npm install failed' }
  npx prisma migrate dev --name init
  if ($LASTEXITCODE -eq 0) { Ok 'Database tables created' } else { Bad 'prisma migrate failed' }
  # Seed only once (it creates a new demo company each run)
  if (-not (Test-Path '.seeded')) {
    npm run seed
    if ($LASTEXITCODE -eq 0) { New-Item '.seeded' -ItemType File | Out-Null; Ok 'Demo data created (see DEVICE_ID / DEVICE_TOKEN above)' }
    else { Bad 'seed failed' }
  } else { Ok 'Seed already done earlier - skipped' }
  Pop-Location
} else { Write-Host 'Skipped (needs Node.js and the database).' }

# ---------------------------------------------------------------- 5. Flutter doctor
Step 'flutter doctor'
if ($flutterBin) { & (Join-Path $flutterBin 'flutter.bat') doctor -v }

Step 'Done'
Write-Host "Log saved to $root\setup-log.txt"
Stop-Transcript | Out-Null
Read-Host 'Press Enter to close'
