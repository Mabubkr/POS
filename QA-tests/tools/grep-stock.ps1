[Console]::OutputEncoding=[Text.Encoding]::UTF8
Select-String -Path 'D:\POS\dashboard\app\inventory\stock\page.tsx' -Pattern 'unitCost|cost' | ForEach-Object { "$($_.LineNumber): $($_.Line.Trim())" }
