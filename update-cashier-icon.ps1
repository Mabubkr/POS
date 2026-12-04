# Builds the Windows icon and the installer pictures of the cashier from the fixed
# Zimam brand files in D:\POS\branding (NOT from a customer's company logo - the
# company logo only appears inside the app after the device is linked to the company).
#   branding\zimam-icon.png         transparent rounded tile with the Z
#   branding\zimam-word-purple.png  the word on light backgrounds
# Outputs:
#   cashier_app\windows\runner\resources\app_icon.ico   (16..256)
#   installer\wizard-large.bmp / wizard-small.bmp
# Called automatically by build-cashier-installer.bat before building.
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$brand = Join-Path $root 'branding'
$iconSrc = Join-Path $brand 'zimam-icon.png'
$wordSrc = Join-Path $brand 'zimam-word-purple.png'
$icoPath = Join-Path $root 'cashier_app\windows\runner\resources\app_icon.ico'
$largeBmp = Join-Path $root 'installer\wizard-large.bmp'
$smallBmp = Join-Path $root 'installer\wizard-small.bmp'

if (-not (Test-Path (Split-Path $icoPath))) { Write-Host 'Icon: windows folder not created yet - skipped'; exit 0 }
if (-not (Test-Path $iconSrc) -or -not (Test-Path $wordSrc)) { throw "Brand files missing in $brand" }

$stamp = Join-Path $root 'cashier_app\.icon-source'
$want = 'zimam|' + (Get-FileHash $iconSrc -Algorithm SHA1).Hash + '|' + (Get-FileHash $wordSrc -Algorithm SHA1).Hash + '|v3'
if ((Test-Path $stamp) -and ((Get-Content $stamp -Raw).Trim() -eq $want) -and (Test-Path $icoPath) -and (Test-Path $largeBmp) -and (Test-Path $smallBmp)) {
  Write-Host 'Icon: up to date'; exit 0
}

Add-Type -AssemblyName System.Drawing

function New-Canvas([int]$w, [int]$h) {
  $b = New-Object System.Drawing.Bitmap $w, $h
  $g = [System.Drawing.Graphics]::FromImage($b)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  return @{ Bmp = $b; G = $g }
}

$icon = [System.Drawing.Image]::FromFile($iconSrc)
$word = [System.Drawing.Image]::FromFile($wordSrc)
try {
  # ---- icon: several sizes, each a PNG inside the ICO container
  $sizes = 16, 24, 32, 48, 64, 128, 256
  $pngs = @()
  foreach ($sz in $sizes) {
    $c = New-Canvas $sz $sz
    $c.G.Clear([System.Drawing.Color]::Transparent)
    $c.G.DrawImage($icon, 0, 0, $sz, $sz)
    $c.G.Dispose()
    $ms = New-Object System.IO.MemoryStream
    $c.Bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $pngs += , $ms.ToArray()
    $c.Bmp.Dispose()
  }
  $out = New-Object System.IO.MemoryStream
  $bw = New-Object System.IO.BinaryWriter $out
  $bw.Write([UInt16]0); $bw.Write([UInt16]1); $bw.Write([UInt16]$sizes.Count)
  $offset = 6 + 16 * $sizes.Count
  for ($i = 0; $i -lt $sizes.Count; $i++) {
    $sz = $sizes[$i]; $b = if ($sz -ge 256) { 0 } else { $sz }
    $bw.Write([Byte]$b); $bw.Write([Byte]$b); $bw.Write([Byte]0); $bw.Write([Byte]0)
    $bw.Write([UInt16]1); $bw.Write([UInt16]32)
    $bw.Write([UInt32]$pngs[$i].Length); $bw.Write([UInt32]$offset)
    $offset += $pngs[$i].Length
  }
  foreach ($p in $pngs) { $bw.Write($p) }
  $bw.Flush()
  [System.IO.File]::WriteAllBytes($icoPath, $out.ToArray())

  # ---- installer side picture: Z tile, then the word under it
  $lc = New-Canvas 164 314
  $lc.G.Clear([System.Drawing.Color]::White)
  $lc.G.DrawImage($icon, 22, 78, 120, 120)
  $ww = 110; $wh = [int]($word.Height * $ww / $word.Width)
  $lc.G.DrawImage($word, [int]((164 - $ww) / 2), 214, $ww, $wh)
  $lc.G.Dispose()
  $lc.Bmp.Save($largeBmp, [System.Drawing.Imaging.ImageFormat]::Bmp)
  $lc.Bmp.Dispose()

  # ---- installer corner picture: the Z tile only
  $sc = New-Canvas 55 55
  $sc.G.Clear([System.Drawing.Color]::White)
  $sc.G.DrawImage($icon, 5, 5, 45, 45)
  $sc.G.Dispose()
  $sc.Bmp.Save($smallBmp, [System.Drawing.Imaging.ImageFormat]::Bmp)
  $sc.Bmp.Dispose()

  Set-Content $stamp $want
  Write-Host 'Icon: updated from the Zimam brand files'
} finally {
  $icon.Dispose(); $word.Dispose()
}
