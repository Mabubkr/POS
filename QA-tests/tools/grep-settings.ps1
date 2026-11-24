[Console]::OutputEncoding=[Text.Encoding]::UTF8
Select-String -Path 'D:\POS\dashboard\app\settings\page.tsx' -Pattern 'vatNumber|maxLength|slice\(0|\\D' | ForEach-Object { "$($_.LineNumber): $($_.Line.Trim())" }
