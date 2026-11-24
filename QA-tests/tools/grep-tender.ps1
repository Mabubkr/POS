[Console]::OutputEncoding=[Text.Encoding]::UTF8
Write-Output '--- page.tsx'
Select-String -Path 'D:\POS\dashboard\app\payment-methods\page.tsx' -Pattern 'maxLength|slice\(0|MAX|30' | ForEach-Object { "$($_.LineNumber): $($_.Line.Trim())" }
Write-Output '--- backend'
Get-ChildItem D:\POS\backend\src -Recurse -Include *.ts | Select-String -Pattern 'class \w*Tender\w*Dto' | ForEach-Object { "$($_.Path):$($_.LineNumber): $($_.Line.Trim())" }
