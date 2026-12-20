# Build dsh-deltachat.xdc from webxdc/index.html + webxdc/realtime.js + webxdc/markdown.js + webxdc/manifest.toml + webxdc/icon.png
# Entry names must be flat, forward-slash names: index.html, realtime.js, markdown.js, manifest.toml, icon.png
$ErrorActionPreference = 'Stop'

$srcDir = $PSScriptRoot
$repoRoot = Split-Path -Parent $srcDir
$indexFile = Join-Path $srcDir 'index.html'
$realtimeFile = Join-Path $srcDir 'realtime.js'
$markdownFile = Join-Path $srcDir 'markdown.js'
$manifestFile = Join-Path $srcDir 'manifest.toml'
$iconFile = Join-Path $srcDir 'icon.png'
$outFile = Join-Path $repoRoot 'dsh-deltachat.xdc'

foreach ($f in @($indexFile, $realtimeFile, $markdownFile, $manifestFile, $iconFile)) {
  if (-not (Test-Path -LiteralPath $f)) { throw "Missing source file: $f" }
}

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

if (Test-Path -LiteralPath $outFile) { Remove-Item -LiteralPath $outFile -Force }

$fs = [System.IO.File]::Open($outFile, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
try {
  $zip = New-Object System.IO.Compression.ZipArchive($fs, [System.IO.Compression.ZipArchiveMode]::Create, $true)
  try {
    $items = @(
      @{ File = $indexFile;    Name = 'index.html' },
      @{ File = $realtimeFile; Name = 'realtime.js' },
      @{ File = $markdownFile; Name = 'markdown.js' },
      @{ File = $manifestFile; Name = 'manifest.toml' },
      @{ File = $iconFile;      Name = 'icon.png' }
    )
    foreach ($it in $items) {
      $entry = $zip.CreateEntry($it.Name, [System.IO.Compression.CompressionLevel]::Optimal)
      $es = $entry.Open()
      try {
        $bytes = [System.IO.File]::ReadAllBytes($it.File)
        $es.Write($bytes, 0, $bytes.Length)
      } finally { $es.Dispose() }
    }
  } finally { $zip.Dispose() }
} finally { $fs.Dispose() }

Write-Host "Packed: $outFile"
Write-Host ("Size:   " + (Get-Item -LiteralPath $outFile).Length + " bytes")

# Self-check: list entries and validate names
$names = @()
$archive = [System.IO.Compression.ZipFile]::OpenRead($outFile)
try {
  Write-Host 'Entries:'
  foreach ($e in $archive.Entries) {
    $names += $e.FullName
    $flag = ''
    if ($e.FullName -match '[\\/]') { $flag = '  << INVALID (path separator)' }
    Write-Host ('  - ' + $e.FullName + '  (' + $e.Length + ' bytes uncompressed, ' + $e.CompressedLength + ' bytes compressed)' + $flag)
  }
} finally { $archive.Dispose() }

$expected = @('index.html', 'realtime.js', 'markdown.js', 'manifest.toml', 'icon.png')
$ok = ($names.Count -eq 5)
foreach ($n in $names) { if ($expected -notcontains $n) { $ok = $false } }

if ($ok) {
  Write-Host 'SELF-CHECK: PASS (exactly index.html + realtime.js + markdown.js + manifest.toml + icon.png, no path separators)'
  exit 0
} else {
  Write-Host 'SELF-CHECK: FAIL'
  exit 1
}
