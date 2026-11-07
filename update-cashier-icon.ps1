# Converts the latest company logo (uploaded from the dashboard) into the
# Windows icon of the cashier app: cashier_app\windows\runner\resources\app_icon.ico
# Called automatically by run-cashier.bat before building.
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$logoDir = Join-Path $root 'backend\uploads\company'
$icoPath = Join-Path $root 'cashier_app\windows\runner\resources\app_icon.ico'

if (-not (Test-Path (Split-Path $icoPath))) { Write-Host 'Icon: windows folder not created yet - skipped'; exit 0 }
$logo = Get-ChildItem $logoDir -File -Include *.png, *.jpg -Recurse -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $logo) { Write-Host 'Icon: no company logo uploaded - default icon kept'; exit 0 }

$stamp = Join-Path $root 'cashier_app\.icon-source'
if ((Test-Path $stamp) -and ((Get-Content $stamp -Raw).Trim() -eq "$($logo.Name)") -and (Test-Path $icoPath)) {
  Write-Host 'Icon: up to date'; exit 0
}

Add-Type -AssemblyName System.Drawing
$src = [System.Drawing.Image]::FromFile($logo.FullName)
try {
  # square 256x256 canvas, transparent background, logo centered and scaled to fit
  $size = 256
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.Clear([System.Drawing.Color]::Transparent)
  $scale = [Math]::Min($size / $src.Width, $size / $src.Height)
  $w = [int]($src.Width * $scale); $h = [int]($src.Height * $scale)
  $g.DrawImage($src, [int](($size - $w) / 2), [int](($size - $h) / 2), $w, $h)
  $g.Dispose()

  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $png = $ms.ToArray()
  $bmp.Dispose()

  # ICO container holding one 256x256 PNG image
  $out = New-Object System.IO.MemoryStream
  $bw = New-Object System.IO.BinaryWriter $out
  $bw.Write([UInt16]0); $bw.Write([UInt16]1); $bw.Write([UInt16]1)        # header: reserved, type=icon, count
  $bw.Write([Byte]0); $bw.Write([Byte]0); $bw.Write([Byte]0); $bw.Write([Byte]0)  # 256x256, no palette
  $bw.Write([UInt16]1); $bw.Write([UInt16]32)                             # planes, bits per pixel
  $bw.Write([UInt32]$png.Length); $bw.Write([UInt32]22)                   # size, offset
  $bw.Write($png)
  $bw.Flush()
  [System.IO.File]::WriteAllBytes($icoPath, $out.ToArray())
  Set-Content $stamp $logo.Name
  Write-Host "Icon: updated from $($logo.Name)"
} finally {
  $src.Dispose()
}
