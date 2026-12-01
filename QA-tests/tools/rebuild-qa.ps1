$ErrorActionPreference = 'Continue'
Set-Location D:\POS\backend
cmd /c "npm run build" 2>&1 | Select-Object -Last 5
"backend build exit: $LASTEXITCODE"
Set-Location D:\POS\dashboard
$env:NEXT_DIST_DIR = '.next-qa'
$env:NEXT_PUBLIC_SAME_ORIGIN = '1'
cmd /c "npx.cmd next build" 2>&1 | Select-Object -Last 8
"dashboard build exit: $LASTEXITCODE"
